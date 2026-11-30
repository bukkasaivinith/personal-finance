import { Select } from '@/components/select';
import { DatePicker } from '@/components/date-picker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useBlocker } from 'react-router';
import { Check, ChevronRight, Download, Paperclip, RotateCcw, SkipForward, Trash2, X } from 'lucide-react';
import { deleteHabitFile, downloadHabitFile, saveHabitUpdate, uploadHabitFile } from '@/lib/habit-api';
import { blankHabitUpdate, habitDay, habitToday, type Habit, type HabitData, type HabitUpdate, type HabitUpdateData } from '@/lib/habits';
import { ModalShell } from '@/components/ui';

function DailyHabit({habit,day,data,ownerId,onUpdate,onReload,onDirty}:{habit:Habit;day:string;data:HabitData;ownerId:string;onUpdate:(update:HabitUpdate)=>void;onReload:()=>Promise<void>;onDirty:(id:string,dirty:boolean)=>void}) {
  const result=habitDay(habit,day,data);
  const simpleGoal = result.config.kind === 'boolean';
  const limitGoal = result.config.kind === 'limit';
  const [draft,setDraft]=useState<HabitUpdateData>(()=>({...blankHabitUpdate,...result.entry?.data}));
  const [amountText,setAmountText]=useState(()=>result.entry && result.entry.data.status!=='pending'?String(result.entry.data.value):'');
  const [partialText,setPartialText]=useState(()=>result.entry?.data.status==='partial'?String(Math.round(result.entry.data.partial*100)):'');
  const version=useRef(result.entry?.version ?? 0), pending=useRef<HabitUpdateData|null>(null), running=useRef(false), mounted=useRef(true);
  const [saving,setSaving]=useState(false), [saved,setSaved]=useState(false), [error,setError]=useState(''), [fileBusy,setFileBusy]=useState(false);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  async function drain() {
    if(running.current)return; running.current=true;setSaving(true);setError('');
    try {
      while(pending.current){
        const next=pending.current;pending.current=null;
        try {const update=await saveHabitUpdate(habit.id,day,next,version.current);version.current=update.version;onUpdate(update);}
        catch(caught){pending.current ??= next;throw caught;}
      }
      onDirty(habit.id,false); if(mounted.current)setSaved(true);
    }catch(caught){if(mounted.current)setError(caught instanceof Error?caught.message:'Could not save this update.');}
    finally{running.current=false;if(mounted.current)setSaving(false);}
  }
  function update(patch:Partial<HabitUpdateData>){
    const next={...draft,...patch};
    if (patch.status) setPartialText(patch.status === 'partial' ? String(Math.round(next.partial * 100)) : '');
    if (patch.status === 'pending') setAmountText('');
    setDraft(next);setSaved(false);pending.current=next;onDirty(habit.id,true);void drain();
  }
  async function fileAction(action:()=>Promise<void>){setFileBusy(true);setError('');onDirty(habit.id,true);try{await action();await onReload();}catch(caught){setError(caught instanceof Error?caught.message:'Could not update the attachment.');}finally{setFileBusy(false);onDirty(habit.id,!!pending.current);}}
  const files=data.files.filter(file=>file.habit_id===habit.id && file.day===day);
  const updatesDisabled = fileBusy || !!habit.archived_on;
  return <article className="surface-card habit-daily-card" style={{'--habit-color':habit.color} as React.CSSProperties}>
    <div className="habit-daily-row">
      <div className="habit-daily-overview">
        <div className="habit-row-heading">
          <span className="habit-symbol" aria-hidden="true">{habit.emoji}</span>
          <div>
            <h3>{habit.name}</h3>
            <p>{simpleGoal ? 'One small step today' : `${limitGoal ? 'At most' : 'Target'} ${result.target} ${result.config.unit}`}</p>
          </div>
          <span className="habit-save-status" role="status">{saving ? 'Saving…' : saved ? 'Saved' : result.status}</span>
        </div>
        <div className="habit-progress-track"><span style={{width:`${result.fraction*100}%`}}/></div>
        {result.automatic > 0 && <p className="habit-caption">{result.automatic.toLocaleString()} from Athlete Hub</p>}
        {habit.archived_on && <p className="habit-caption">Archived history · read only</p>}
      </div>
      <fieldset className={simpleGoal ? 'habit-daily-controls habit-daily-binary' : 'habit-daily-controls'} disabled={updatesDisabled}>
        {simpleGoal ? (
          <div className="habit-chips" role="group" aria-label="Completion">
            <button type="button" className={`habit-chip ${draft.status === 'done' ? 'selected' : ''}`} aria-pressed={draft.status === 'done'}
              onClick={() => update({ status: 'done' })}><Check size={15}/>Completed</button>
            <button type="button" className={`habit-chip ${draft.status === 'progress' ? 'skipped-selected' : ''}`} aria-pressed={draft.status === 'progress'}
              onClick={() => update({ status: 'progress', value: 0 })}><X size={15}/>Not completed</button>
          </div>
        ) : <>
          <div className="habit-fields">
            <label className="field">{limitGoal ? 'Actual amount' : 'Manual amount'} ({result.config.unit})
              <input type="number" min="0" max="1000000" step="any" value={amountText} placeholder="0"
                onChange={(event) => {
                  setAmountText(event.target.value);
                  if (event.target.value && event.target.validity.valid) update({ status: 'progress', value: Number(event.target.value) });
                }}/>
            </label>
            <div className="habit-remaining">
              <strong>{limitGoal
                ? (amountText === '' ? 'Record your amount' : result.value > result.target ? 'Limit exceeded' : 'Within your limit')
                : `${Math.max(0,result.target-result.value).toLocaleString()} ${result.config.unit} remaining`}</strong>
              <small>{limitGoal ? 'Meeting the limit counts as complete.' : 'Your recorded amount counts toward the target.'}</small>
            </div>
          </div>
          <div className="habit-partial-controls" role="group" aria-label="Partial completion">
            <strong>Partially done</strong>
            <div className="habit-chips">{[25,50,75,95].map((percent) => {
              const selected = draft.status === 'partial' && draft.partial === percent / 100;
              return <button type="button" key={percent} className={`habit-chip ${selected ? 'partial-selected' : ''}`}
                aria-pressed={selected} onClick={() => update({ status: 'partial', partial: percent / 100 })}>{percent}%</button>;
            })}</div>
            <label className="field habit-custom-percent">Custom completion (%)
              <input type="number" min="1" max="99" step="1" value={partialText} placeholder="1–99"
                onChange={(event) => {
                  setPartialText(event.target.value);
                  if (event.target.value && event.target.validity.valid) update({ status: 'partial', partial: Number(event.target.value) / 100 });
                }}/>
            </label>
          </div>
        </>}
        <div className="habit-chips habit-update-actions">
          {!simpleGoal && <button type="button" className={`habit-chip ${draft.status === 'skipped' ? 'skipped-selected' : ''}`}
            aria-pressed={draft.status === 'skipped'} onClick={() => update({ status: 'skipped' })}><SkipForward size={15}/>Skip today</button>}
          <button type="button" className="habit-chip" onClick={() => update({ ...blankHabitUpdate, note: draft.note })}><RotateCcw size={15}/>Reset update</button>
        </div>
      </fieldset>
    </div>
    <div className="habit-daily-extras">
      <details>
        <summary><ChevronRight size={15} aria-hidden="true" /><span>Notes and how you felt</span><small>Optional</small></summary>
        <fieldset className="habit-extra-fields" disabled={updatesDisabled}>
          <label className="field">Habit note<textarea maxLength={2000} value={draft.note} onChange={e=>update({note:e.target.value})}/></label>
          <div className="habit-fields">
            {(['mood','energy','difficulty'] as const).map((key) => <label className="field" key={key}>
              {key[0].toUpperCase()+key.slice(1)}
              <Select value={draft[key]} onChange={e=>update({[key]:Number(e.target.value)})}>
                <option value="0">Not recorded</option>
                {[1,2,3,4,5].map((n) => <option key={n} value={n}>{n} / 5</option>)}
              </Select>
            </label>)}
          </div>
        </fieldset>
      </details>
      <details>
        <summary><ChevronRight size={15} aria-hidden="true" /><Paperclip size={15} aria-hidden="true" /><span>Attachments</span><small>{files.length}/8</small></summary>
        <div className="habit-extra-fields">
          <p>Images, PDF or text. Up to 2 MB each.</p>
          <label className="field">Add attachment
            <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf,text/plain"
              disabled={updatesDisabled || saving || files.length >= 8}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void fileAction(() => uploadHabitFile(habit.id, day, file));
              }}/>
          </label>
          {files.length > 0 && <ul className="habit-file-list">
            {files.map((file) => <li key={file.id}>
              <span>{file.name}</span>
              <button type="button" className="icon-button" aria-label={`Download ${file.name}`}
                onClick={() => void fileAction(() => downloadHabitFile(file, ownerId))}><Download size={16}/></button>
              <button type="button" className="icon-button" aria-label={`Delete ${file.name}`} disabled={updatesDisabled || saving}
                onClick={() => {
                  if (window.confirm(`Permanently delete ${file.name}?`)) void fileAction(() => deleteHabitFile(file));
                }}><Trash2 size={16}/></button>
            </li>)}
          </ul>}
        </div>
      </details>
    </div>
    {error && <div className="habit-error" role="alert">{error}{pending.current && <button className="secondary-button" disabled={saving} onClick={()=>void drain()}>Retry save</button>}</div>}
  </article>;
}
export function HabitDaily({data,ownerId,onUpdate,onReload}:{data:HabitData;ownerId:string;onUpdate:(update:HabitUpdate)=>void;onReload:()=>Promise<void>}){
  const [day,setDay]=useState(habitToday),[dirty,setDirty]=useState<Set<string>>(new Set()),[archives,setArchives]=useState(false);
  const markDirty=useCallback((id:string,value:boolean)=>setDirty(current=>{const next=new Set(current);if(value)next.add(id);else next.delete(id);return next;}),[]);
  const blocker=useBlocker(({currentLocation,nextLocation})=>dirty.size>0 && currentLocation.pathname!==nextLocation.pathname);
  useEffect(()=>{if(!dirty.size)return;const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};window.addEventListener('beforeunload',guard);return()=>window.removeEventListener('beforeunload',guard);},[dirty.size]);
  const habits=data.habits.filter(h=>{const r=habitDay(h,day,data);return (archives || !h.archived_on) && r.eligible && (r.due || !!r.entry || day<habitToday());});
  return <>
    <section className="surface-card habit-toolbar"><div><h2>Your daily check-in</h2><p>Small steps, recorded as you go. Dates use India Standard Time.</p></div><DatePicker label="Date" value={day} max={habitToday()} todayDate={habitToday()} disabled={dirty.size>0} onChange={setDay}/></section>
    <label className="habit-checkbox"><input type="checkbox" checked={archives} disabled={dirty.size>0} onChange={e=>setArchives(e.target.checked)}/>Include archived history</label>
    <div className="habit-daily-grid">{habits.map(habit=><DailyHabit key={habit.id+day} habit={habit} day={day} data={data} ownerId={ownerId} onUpdate={onUpdate} onReload={onReload} onDirty={markDirty}/>)}</div>
    {!habits.length && <div className="surface-card habit-empty"><h2>A little breathing room</h2><p>No habits are scheduled for this date.</p></div>}
    {blocker.state==='blocked' && <ModalShell eyebrow="Daily updates" title="Your update is not saved yet" labelId="habit-unsaved-title" onClose={()=>blocker.reset()}><p>Wait for your updates to finish saving, or retry any failed update before leaving.</p><div className="habit-actions"><button className="secondary-button" onClick={()=>blocker.proceed()}>Leave without saving</button><button className="primary-button" onClick={()=>blocker.reset()}>Stay here</button></div></ModalShell>}
  </>;
}
