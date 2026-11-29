import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Archive, CalendarDays, CheckCircle2, Flame, Pencil, Plus, RefreshCw, Target, Trash2 } from 'lucide-react';
import { loadHabitData, manageHabit } from '@/lib/habit-api';
import { emptyHabitData, habitDaySummary, habitStreaks, habitToday, type Habit, type HabitUpdate } from '@/lib/habits';
import { habitNavigation, viewPaths, type View } from '@/lib/navigation';
import { Metric, ModalShell } from '@/components/ui';
import { HabitForm } from '@/components/habit-form';
import { HabitDaily } from '@/components/habit-daily';
import { HabitProgress } from '@/components/habit-progress';
import './habit-tracker.css';

export function HabitTracker({ownerId,view}:{ownerId:string;view:View}) {
  const [data,setData]=useState(emptyHabitData),[loading,setLoading]=useState(true),[loaded,setLoaded]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [editing,setEditing]=useState<Habit|undefined>(),[archived,setArchived]=useState(false),[deleting,setDeleting]=useState<Habit|null>(null),[confirmation,setConfirmation]=useState(''),[history,setHistory]=useState('');
  const generation=useRef(0),navigate=useNavigate();
  const load=useCallback(async()=>{const request=++generation.current;setError('');try{const next=await loadHabitData(ownerId);if(request===generation.current){setData(next);setLoaded(true);}}catch(caught){if(request===generation.current)setError(caught instanceof Error?caught.message:'Could not load your habits.');throw caught;}finally{if(request===generation.current)setLoading(false);}},[ownerId]);
  useEffect(()=>{void load().catch(()=>{});},[load]);
  useEffect(()=>{setHistory('');setEditing(undefined);},[view]);
  async function action(habit:Habit,kind:'archive'|'restore'|'delete'){setBusy(true);setError('');try{await manageHabit(habit,kind);setDeleting(null);setConfirmation('');await load();}catch(caught){setError(caught instanceof Error?caught.message:'Could not update this habit.');}finally{setBusy(false);}}
  const onUpdate=useCallback((entry:HabitUpdate)=>setData(current=>({...current,updates:[...current.updates.filter(u=>!(u.habit_id===entry.habit_id && u.day===entry.day)),entry]})),[]);
  const today=habitDaySummary(data,habitToday()),active=data.habits.filter(h=>!h.archived_on);
  const longest=active.reduce((best,h)=>Math.max(best,habitStreaks(h,data).longest),0);
  return <div className="habit-tracker">
    <nav className="habit-tabs" aria-label="Habit Tracker pages">
      {habitNavigation.map(item => (
        <Link
          key={item.id}
          to={viewPaths[item.id]}
          className={view === item.id ? 'active' : ''}
          aria-current={view === item.id ? 'page' : undefined}
        >
          <item.icon size={12} aria-hidden="true" />
          {item.label}
        </Link>
      ))}
    </nav>
    {error && <div className="habit-error" role="alert">{error}<button className="secondary-button" disabled={busy} onClick={()=>void load().catch(()=>{})}><RefreshCw size={15}/>Try again</button></div>}
    {loading?<div className="surface-card habit-empty" role="status">Loading your habits…</div>:loaded && <>
      {view==='habit-new' || editing ? <HabitForm key={editing?.id ?? 'new'} habit={editing} data={data} onSaved={async()=>{await load();setEditing(undefined);setArchived(false);navigate(viewPaths.habits);}} onCancel={()=>{setEditing(undefined);navigate(viewPaths.habits);}}/>:
        view==='habit-updates'?<HabitDaily data={data} ownerId={ownerId} onUpdate={onUpdate} onReload={load}/>:
        view==='habit-progress' || history?<><HabitProgress key={history || 'all'} data={data} initialHabit={history}/>{history && <button className="secondary-button" onClick={()=>setHistory('')}>Back to habits</button>}</>:<>
          <div className="habit-dashboard-heading"><div><h2>A little better, every day</h2><p>Your habits at a glance.</p></div><Link to={viewPaths['habit-updates']} className="primary-button">Daily check-in</Link></div>
          <div className="metrics-grid habit-metrics"><Metric label="Habits due today" value={String(today.results.length)} foot="Scheduled for today" icon={<CalendarDays size={18}/>}/><Metric label="Completed today" value={String(today.completed)} foot="Fully completed habits" icon={<CheckCircle2 size={18}/>}/><Metric label="Completion" value={`${Math.round(today.percent)}%`} foot="Includes partial progress" icon={<Target size={18}/>}/><Metric label="Longest streak" value={String(longest)} foot="Fully completed check-ins" icon={<Flame size={18}/>}/></div>
          <section className="surface-card habit-library"><div className="section-heading"><div><h2>{archived?'Archived habits':'Your habits'}</h2><p>{archived?'Your history stays here until you choose to delete it.':'Choose a habit to edit its goal or explore its history.'}</p></div><div className="habit-actions"><button className="secondary-button" onClick={()=>setArchived(!archived)}><Archive size={15}/>{archived?'Active habits':'Archives'}</button><Link className="primary-button" to={viewPaths['habit-new']}><Plus size={15}/>New habit</Link></div></div>
          {data.habits.filter(h=>!!h.archived_on===archived).sort((a,b)=>({high:0,normal:1,low:2}[a.priority]-{high:0,normal:1,low:2}[b.priority])).map(h=>{const streak=habitStreaks(h,data);return <article className="habit-library-row" key={h.id}><button type="button" className="habit-open-history" onClick={()=>setHistory(h.id)}><span className="habit-symbol" style={{color:h.color}}>{h.emoji}</span><span><strong>{h.name}</strong><small>{h.description || `${h.priority} priority`}</small></span></button><div className="habit-streak-badges"><span className="habit-streak-full">{streak.full} full</span><span className="habit-streak-partial">{streak.combined} full + partial</span></div><div className="habit-actions">{archived?<><button className="secondary-button" disabled={busy} onClick={()=>void action(h,'restore')}>Restore</button><button className="icon-button" aria-label={`Permanently delete ${h.name}`} disabled={busy} onClick={()=>{setDeleting(h);setConfirmation('');}}><Trash2 size={16}/></button></>:<><button className="icon-button" aria-label={`Edit ${h.name}`} onClick={()=>setEditing(h)}><Pencil size={16}/></button><button className="icon-button" aria-label={`Archive ${h.name}`} disabled={busy} onClick={()=>void action(h,'archive')}><Archive size={16}/></button></>}</div></article>;})}
          {!data.habits.some(h=>!!h.archived_on===archived) && <div className="habit-empty"><span className="habit-empty-emoji">🌱</span><h3>{archived?'No archived habits':'Start with one small habit'}</h3><p>{archived?'Archived habits will appear here.':'Create a habit, then record your progress in Daily Updates.'}</p></div>}</section>
        </>}
    </>}
    {deleting && <ModalShell eyebrow="Archived habit" title="Permanently delete habit" labelId="delete-habit-title" onClose={()=>{if(!busy)setDeleting(null);}}><p>This removes {deleting.name}, all its updates, and its attachments. Enter the habit name to confirm.</p><label className="field">Habit name<input value={confirmation} onChange={e=>setConfirmation(e.target.value)}/></label><div className="habit-actions"><button className="secondary-button" disabled={busy} onClick={()=>setDeleting(null)}>Cancel</button><button className="primary-button" disabled={busy || confirmation!==deleting.name} onClick={()=>void action(deleting,'delete')}>{busy?'Deleting…':'Delete permanently'}</button></div></ModalShell>}
  </div>;
}
