import { Select } from '@/components/select';
import { DatePicker } from '@/components/date-picker';
import { HabitStreak } from '@/components/habit-streak';
import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { habitDate, habitDateKey, habitDays, habitDaySummary, habitStreaks, habitToday, shiftHabitDay, type HabitData } from '@/lib/habits';

export function HabitProgress({ data, habitId, onHabitChange }: {
  data: HabitData;
  habitId: string;
  onHabitChange: (habitId: string) => void;
}) {
  const today=habitToday();
  const [range,setRange]=useState('month'),[graph,setGraph]=useState('calendar');
  const [month,setMonth]=useState(today.slice(0,7)),[customFrom,setCustomFrom]=useState(today.slice(0,8)+'01'),[customTo,setCustomTo]=useState(today),[hover,setHover]=useState('');
  const [archives,setArchives]=useState(false);
  const archivedSelection = data.habits.some((habit) => habit.id === habitId && !!habit.archived_on);
  const visibleHabits = data.habits.filter((habit) => archives || archivedSelection || !habit.archived_on);
  const monthEnd=habitDateKey(new Date(Date.UTC(habitDate(month+'-01').getUTCFullYear(),habitDate(month+'-01').getUTCMonth()+1,0,12)));
  const from=range==='week'?shiftHabitDay(today,-6):range==='year'?today.slice(0,4)+'-01-01':range==='all'?data.habits.reduce((earliest,h)=>h.starts_on<earliest?h.starts_on:earliest,today):range==='custom'?customFrom:month+'-01';
  const to=range==='custom' && customTo<today?customTo:range==='month' && monthEnd<today?monthEnd:today;
  const selectedData={...data,habits:visibleHabits.filter(h=>!habitId || h.id===habitId)};
  const totals=habitDays(from,to).map(day=>({day,...habitDaySummary(selectedData,day)}));
  const due=totals.reduce((sum,d)=>sum+d.due,0), completed=totals.reduce((sum,d)=>sum+d.completed,0);
  const credit=totals.reduce((sum,d)=>sum+d.results.reduce((s,r)=>s+r.fraction,0),0);
  const first=month+'-01', date=habitDate(first), last=habitDateKey(new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0,12)));
  const days=habitDays(first,last), leading=(date.getUTCDay()+6)%7;
  const detail=hover ? habitDaySummary(selectedData,hover) : null;
  const changeMonth=(offset:number)=>{const d=habitDate(first);d.setUTCMonth(d.getUTCMonth()+offset);setMonth(habitDateKey(d).slice(0,7));setHover('');};
  const samples=totals.length>90?Array.from({length:90},(_,i)=>{const slice=totals.slice(Math.floor(i*totals.length/90),Math.floor((i+1)*totals.length/90));const count=slice.reduce((s,d)=>s+d.due,0);return {day:slice[0].day,percent:count?slice.reduce((s,d)=>s+d.percent*d.due,0)/count:0};}):totals;
  return <>
    <section className="surface-card habit-progress-controls"><div className="habit-fields">
      <label className="field">Habit<Select value={habitId} onChange={e=>onHabitChange(e.target.value)}><option value="">All habits</option>{visibleHabits.map(h=><option key={h.id} value={h.id}>{h.emoji} {h.name}{h.archived_on?' (archived)':''}</option>)}</Select></label>
      <label className="field">Period<Select value={range} onChange={e=>setRange(e.target.value)}><option value="week">Last 7 days</option><option value="month">Selected month</option><option value="year">This year</option><option value="all">All time</option><option value="custom">Custom dates</option></Select></label>
      <label className="field">View<Select value={graph} onChange={e=>setGraph(e.target.value)}><option value="calendar">Calendar heatmap</option><option value="line">Line graph</option><option value="bar">Bar graph</option></Select></label>
      {range==='custom' && <><DatePicker label="From" value={customFrom} max={customTo} todayDate={today} onChange={setCustomFrom}/><DatePicker label="Through" value={customTo} min={customFrom} max={today} todayDate={today} onChange={setCustomTo}/></>}
    </div><label className="habit-checkbox"><input type="checkbox" checked={archives || archivedSelection} onChange={e=>{setArchives(e.target.checked);if(!e.target.checked && archivedSelection)onHabitChange('');}}/>Include archived habits</label></section>
    <div className="surface-card habit-progress-summary"><div><span>Completion</span><strong>{due?Math.round(100*credit/due):0}%</strong></div><div><span>Fully completed</span><strong>{completed.toLocaleString()}</strong></div><div><span>Scheduled check-ins</span><strong>{due.toLocaleString()}</strong></div><p>Partial progress contributes its actual percentage. Rest days are excluded.</p></div>
    <section className="surface-card habit-calendar-card">
      {graph==='calendar'?<>
        <div className="habit-calendar-heading"><div><h2>Your rhythm</h2><p>{new Intl.DateTimeFormat('en-IN',{month:'long',year:'numeric',timeZone:'UTC'}).format(date)}</p></div><div className="habit-actions"><button className="icon-button" aria-label="Previous month" onClick={()=>changeMonth(-1)}><ChevronLeft size={19}/></button><button className="secondary-button" onClick={()=>setMonth(today.slice(0,7))}>Today</button><button className="icon-button" aria-label="Next month" disabled={month>=today.slice(0,7)} onClick={()=>changeMonth(1)}><ChevronRight size={19}/></button></div></div>
        <div className="habit-heatmap">{['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(d=><span className="habit-week-label" key={d}>{d}</span>)}{Array.from({length:leading},(_,i)=><span key={'empty'+i}/>)}{days.map(day=>{const s=habitDaySummary(selectedData,day);const inRange=day>=from && day<=to;const title=`${day}: ${s.completed} completed, ${s.incomplete} not completed. ${s.results.map(r=>`${r.habit.name}: ${r.status} ${Math.round(r.fraction*100)}%`).join('; ')}`;return <button type="button" key={day} disabled={day>today} className={`habit-date ${day===today?'is-today':''} ${!inRange?'outside-range':''}`} style={{'--heat':s.due?Math.max(.08,s.percent/100):0} as React.CSSProperties} title={title} aria-label={title} onMouseEnter={()=>setHover(day)} onFocus={()=>setHover(day)} onClick={()=>setHover(day)}><strong>{Number(day.slice(-2))}</strong><span>{day>today?'Upcoming':s.due?`${s.completed} done`:'Rest'}</span>{day<=today && s.due>0 && <small>{s.incomplete} left</small>}</button>;})}</div>
        <div className="habit-heatmap-legend"><span>Rest</span>{[0,.25,.5,.75,1].map(n=><i key={n} style={{'--heat':n} as React.CSSProperties}/>)}<span>Complete</span></div>
        <div className="habit-day-detail" aria-live="polite">{detail?<><h3>{hover}</h3>{detail.results.length?<ul>{detail.results.map(r=><li key={r.habit.id}><span>{r.habit.emoji} {r.habit.name}</span><strong>{r.status} · {Math.round(r.fraction*100)}%</strong></li>)}</ul>:<p>No habits due.</p>}</>:<p>Hover over or select a date to see each habit’s progress.</p>}</div>
      </>:<><h2>{habitId?'Habit progress':'All habits together'}</h2><p>{from} – {to} · completion percentage{totals.length>90?' · grouped daily averages':''}</p>{!due?<div className="habit-empty">No scheduled check-ins in this period.</div>:<svg className="habit-chart" viewBox="0 0 900 270" role="img" aria-label="Completion percentage over time">{[0,25,50,75,100].map(n=><g key={n}><line x1="45" x2="880" y1={225-n*2} y2={225-n*2} stroke="var(--line)"/><text x="35" y={230-n*2} textAnchor="end">{n}%</text></g>)}{graph==='line'?<polyline fill="none" stroke="var(--green)" strokeWidth="3" points={samples.map((s,i)=>`${50+i*825/Math.max(1,samples.length-1)},${225-s.percent*2}`).join(' ')}/>:null}{samples.map((s,i)=>graph==='bar'?<rect key={s.day} x={50+i*825/samples.length} y={225-s.percent*2} width={Math.max(2,825/samples.length-3)} height={s.percent*2} rx="3" fill="var(--green)"><title>{s.day}: {Math.round(s.percent)}%</title></rect>:<circle key={s.day} cx={50+i*825/Math.max(1,samples.length-1)} cy={225-s.percent*2} r="4" fill="var(--green)"><title>{s.day}: {Math.round(s.percent)}%</title></circle>)}<text x="45" y="257">{from}</text><text x="880" y="257" textAnchor="end">{to}</text></svg>}</>}
    </section>
    <section className="surface-card habit-streaks"><h2>Keep the rhythm going</h2><p>Green badges include partial check-ins. Red badges count full completions. A skipped or missed check-in resets the streak.</p>{selectedData.habits.map(h=>{const streak=habitStreaks(h,data,to);return <div className="habit-streak-row" key={h.id}><strong>{h.emoji} {h.name}</strong><HabitStreak streak={streak} showBest/></div>;})}</section>
  </>;
}
