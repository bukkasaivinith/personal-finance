import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundled=await build({entryPoints:['src/lib/habits.ts'],bundle:true,platform:'node',format:'esm',write:false});
const h=await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const habit={id:'reading',name:'Reading',starts_on:'2026-01-05',ends_on:null,archived_on:null,version:1};
function fixture(config={},updates=[]){return {habits:[habit],revisions:[{habit_id:habit.id,effective_on:habit.starts_on,config:{...h.habitDefaultConfig,...config}}],updates:updates.map(([day,status,value=0,partial=.5])=>({habit_id:habit.id,day,data:{...h.blankHabitUpdate,status,value,partial},version:1})),files:[],workouts:[]};}
test('partial completion contributes actual credit and caps numeric targets',()=>{
 const data=fixture({},[['2026-01-05','partial',0,.95]]);
 assert.equal(h.habitDaySummary(data,'2026-01-05').percent,95);
 data.habits.push({...habit,id:'second'});
 assert.equal(h.habitDaySummary(data,'2026-01-05').percent,47.5);
 const numeric=fixture({kind:'numeric',target:10},[['2026-01-05','progress',50]]);
 assert.equal(h.habitDay(habit,'2026-01-05',numeric).fraction,1);
 const partialTarget=fixture({kind:'numeric',target:10},[['2026-01-05','partial',0,.75]]);
 assert.equal(h.habitDay(habit,'2026-01-05',partialTarget).fraction,.75);
});
test('limit goals require meeting the limit including explicit zero',()=>{
 const data=fixture({kind:'limit',target:2},[['2026-01-05','progress',3],['2026-01-06','progress',0],['2026-01-08','partial',3,.75]]);
 assert.equal(h.habitDay(habit,'2026-01-05',data).fraction,0);
 assert.equal(h.habitDay(habit,'2026-01-06',data).fraction,1);
 assert.equal(h.habitDay(habit,'2026-01-07',data).fraction,0);
 assert.equal(h.habitDay(habit,'2026-01-08',data).fraction,.75);
});
test('a simple goal records an explicit missed completion even with linked progress',()=>{
 const data=fixture({workoutMetric:'count'},[['2026-01-05','progress'],['2026-01-06','done']]);
 data.workouts=[{day:'2026-01-05',kind:'run'}];
 assert.equal(h.habitDay(habit,'2026-01-05',data).status,'Not completed');
 assert.equal(h.habitDay(habit,'2026-01-05',data).fraction,0);
 assert.equal(h.habitDay(habit,'2026-01-06',data).fraction,1);
});
test('rest days preserve streaks, partial breaks full streak, skips break both',()=>{
 const data=fixture({frequency:'weekdays',days:[1,2,3,4,5]},[['2026-01-05','done'],['2026-01-06','partial'],['2026-01-07','done'],['2026-01-08','skipped'],['2026-01-09','done'],['2026-01-12','done']]);
 assert.deepEqual(h.habitStreaks(habit,data,'2026-01-12'),{full:2,combined:2,longest:2,longestCombined:3});
 assert.equal(h.habitDay(habit,'2026-01-10',data).due,false);
});
test('flexible weekly quota permits any days and records missed quota at deadline',()=>{
 const data=fixture({frequency:'weekly',quota:3},[['2026-01-05','done'],['2026-01-07','done']]);
 assert.equal(h.habitDay(habit,'2026-01-06',data).due,false);
 assert.equal(h.habitDay(habit,'2026-01-06',data).eligible,true);
 assert.equal(h.habitDay(habit,'2026-01-11',data).due,true);
 assert.equal(h.habitDay(habit,'2026-01-11',data).slots,1);
 const empty=fixture({frequency:'weekly',quota:3});
 assert.equal(h.habitDaySummary(empty,'2026-01-11').due,3);
 empty.updates.push({habit_id:habit.id,day:'2026-01-11',data:{...h.blankHabitUpdate,status:'partial',partial:.75},version:1});
 assert.equal(h.habitDaySummary(empty,'2026-01-11').percent,25);
 assert.equal(h.habitStreaks(habit,empty,'2026-01-11').combined,0);
 data.updates.push({habit_id:habit.id,day:'2026-01-09',data:{...h.blankHabitUpdate,status:'done'},version:1});
 assert.equal(h.habitDay(habit,'2026-01-11',data).due,false);
});
test('fixed month dates, historical targets, pauses and archived gaps stay intact',()=>{
 const data=fixture({kind:'numeric',target:10},[['2026-01-05','progress',5],['2026-01-06','progress',5]]);
 data.revisions.push({habit_id:habit.id,effective_on:'2026-01-06',config:{...h.habitDefaultConfig,kind:'numeric',target:20,targets:{3:25},pauses:[{from:'2026-01-07',to:'2026-01-08'}]}});
 assert.equal(h.habitDay(habit,'2026-01-05',data).fraction,.5);
 assert.equal(h.habitDay(habit,'2026-01-06',data).fraction,.25);
 assert.equal(h.habitDay(habit,'2026-01-07',data).target,25);
 assert.equal(h.habitDay(habit,'2026-01-07',data).due,false);
 const restored={...habit,archive_periods:[{from:'2026-01-09',to:'2026-01-11'}]};
 assert.equal(h.habitDay(restored,'2026-01-10',data).due,false);
 const monthly=fixture({frequency:'monthly',scheduleMode:'fixed',monthDays:[31]});
 assert.equal(h.habitDay(habit,'2026-02-28',monthly).due,false);
 assert.equal(h.habitDay(habit,'2026-03-31',monthly).due,true);
});
test('workout progress respects owner-scoped input, kind and logged manual amounts',()=>{
 const data=fixture({kind:'numeric',target:30,workoutMetric:'minutes',workoutKind:'run'},[['2026-01-05','progress',10]]);
 data.workouts=[{day:'2026-01-05',kind:'run',minutes:15},{day:'2026-01-05',kind:'walk',minutes:100}];
 assert.equal(h.habitDay(habit,'2026-01-05',data).fraction,25/30);
});
test('archiving keeps same-day recorded history and partial periods use available days',()=>{
 const data=fixture({},[['2026-01-05','done']]);
 assert.equal(h.habitDay({...habit,archived_on:'2026-01-05'},'2026-01-05',data).due,true);
 const short={...habit,starts_on:'2026-01-11'};
 const weekly=fixture({frequency:'weekly',quota:3});weekly.habits=[short];
 assert.equal(h.habitDaySummary(weekly,'2026-01-11').due,1);
});
