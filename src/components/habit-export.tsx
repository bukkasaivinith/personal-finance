import { useState } from 'react';
import { Download } from 'lucide-react';
import { loadHabitData } from '@/lib/habit-api';
import { habitDay, habitDays, habitToday } from '@/lib/habits';
import { downloadReport, type TableReport } from '@/lib/report-export';

export function HabitExport({ownerId}:{ownerId:string}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function exportData(format:'csv'|'xlsx'|'pdf') {
    setBusy(true);setError('');
    try {
      const data=await loadHabitData(ownerId), rows:TableReport['rows']=[];
      for(const habit of data.habits){
        const until=habit.ends_on && habit.ends_on<habitToday()?habit.ends_on:habitToday();
        let added=false;
        for(const day of habitDays(habit.starts_on,until)){
          const r=habitDay(habit,day,data);if(!r.due && !r.entry)continue;
          added=true;rows.push([habit.name,habit.archived_on?'Archived':'Active',day,r.status,r.config.kind,r.target,r.config.unit,r.entry?.data.value ?? 0,r.automatic,Math.round(r.fraction*10000)/100,r.entry?.data.note ?? '',r.entry?.data.mood || '',r.entry?.data.energy || '',r.entry?.data.difficulty || '']);
        }
        if(!added)rows.push([habit.name,habit.archived_on?'Archived':'Active',habit.starts_on,'No check-ins yet','','','','','','','','','','']);
      }
      await downloadReport({title:'Habit Tracker history',filename:'habit-tracker-'+habitToday(),summary:[`${data.habits.length} habits, including archives`,'Dates use India Standard Time. Attachments can be downloaded from Daily Updates.'],headers:['Habit','State','Date','Status','Goal type','Target','Unit','Manual value','Workout value','Completion %','Note','Mood','Energy','Difficulty'],rows},format);
    }catch(caught){setError(caught instanceof Error?caught.message:'Could not export your habits.');}finally{setBusy(false);}
  }
  return <div className="settings-row">
    <div className="settings-row-details">
      <h3>Habit Tracker data</h3>
      <p>Download habit history, including archived habits.</p>
    </div>
    <div className="settings-row-actions">
      {(['csv', 'xlsx', 'pdf'] as const).map((format) => (
        <button key={format} className="secondary-button" type="button" disabled={busy} onClick={() => void exportData(format)}>
          <Download size={15} aria-hidden="true" />
          {busy ? 'Preparing…' : format === 'xlsx' ? 'Excel' : format.toUpperCase()}
        </button>
      ))}
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
  </div>;
}
