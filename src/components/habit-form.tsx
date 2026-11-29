import { useState, type FormEvent } from 'react';
import { ChevronDown, Plus, SlidersHorizontal, Trash2 } from 'lucide-react';
import { CategoryEmojiPicker } from '@/components/category-emoji-picker';
import { DatePicker } from '@/components/date-picker';
import { Select } from '@/components/select';
import { ModalShell } from '@/components/ui';
import { saveHabit } from '@/lib/habit-api';
import { suggestHabitEmojis } from '@/lib/habit-emojis';
import { configOn, habitDefaultConfig, habitToday, type Habit, type HabitConfig, type HabitData } from '@/lib/habits';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const monthDates = Array.from({ length: 31 }, (_, index) => index + 1);
const defaultEmoji = '🌱';

type HabitDetails = Pick<Habit, 'name' | 'description' | 'emoji' | 'color' | 'priority' | 'starts_on'> & { ends_on: string };
type OptionalDetails = Pick<HabitDetails, 'description' | 'color' | 'priority' | 'ends_on'>;

function HabitOptionsDialog({ details, config, editing, today, onClose, onApply }: {
  details: HabitDetails;
  config: HabitConfig;
  editing: boolean;
  today: string;
  onClose: () => void;
  onApply: (details: OptionalDetails, config: HabitConfig) => void;
}) {
  const [options, setOptions] = useState<OptionalDetails>({
    description: details.description, color: details.color, priority: details.priority, ends_on: details.ends_on,
  });
  const [settings, setSettings] = useState(config);
  const pauseDate = details.starts_on > today ? details.starts_on : today;

  function changePause(index: number, pause: Partial<HabitConfig['pauses'][number]>) {
    setSettings((current) => ({
      ...current,
      pauses: current.pauses.map((row, position) => {
        if (position !== index) return row;
        const next = { ...row, ...pause };
        return { ...next, to: next.to < next.from ? next.from : next.to };
      }),
    }));
  }

  function submitOptions(event: FormEvent) {
    event.preventDefault();
    onApply(options, settings);
  }

  return (
    <ModalShell eyebrow="Habit setup" title="Habit options" labelId="habit-options-title" className="habit-form-dialog" onClose={onClose}>
      <form className="habit-options-form" onSubmit={submitOptions}>
        <div className="habit-fields">
          <label className="field habit-wide">
            <span>Description <small className="muted">(optional)</small></span>
            <textarea maxLength={1000} value={options.description} onChange={(event) => setOptions({ ...options, description: event.target.value })} />
          </label>
          <label className="field">Colour<input type="color" value={options.color} onChange={(event) => setOptions({ ...options, color: event.target.value })} /></label>
          <label className="field">Priority
            <Select value={options.priority} onChange={(event) => setOptions({ ...options, priority: event.target.value as Habit['priority'] })}>
              <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
            </Select>
          </label>
          <DatePicker label="End date (optional)" value={options.ends_on} min={details.starts_on} todayDate={today} clearable disabled={editing}
            onChange={(ends_on) => setOptions({ ...options, ends_on })} />
        </div>

        <section className="habit-option-section">
          <h3>Pause dates and rest days</h3>
          <p>Paused days do not affect completion or streaks.</p>
          {settings.pauses.map((pause, index) => (
            <div className="habit-pause" key={index}>
              <DatePicker label="From" value={pause.from} min={details.starts_on} todayDate={today} onChange={(from) => changePause(index, { from })} />
              <DatePicker label="Through" value={pause.to} min={pause.from} todayDate={today} onChange={(to) => changePause(index, { to })} />
              <button type="button" className="icon-button" aria-label="Remove pause" onClick={() => setSettings({
                ...settings, pauses: settings.pauses.filter((_, position) => position !== index),
              })}><Trash2 size={16} /></button>
            </div>
          ))}
          <button type="button" className="secondary-button" onClick={() => setSettings({
            ...settings, pauses: [...settings.pauses, { from: pauseDate, to: pauseDate }],
          })}><Plus size={15} />Add pause</button>
        </section>

        {config.kind !== 'boolean' && <section className="habit-option-section">
          <h3>Different targets for weekdays</h3>
          <div className="habit-fields">
            {weekdays.map((day, index) => <label className="field" key={day}>{day}
              <input type="number" min="0.01" max="1000000" step="any" placeholder={String(config.target)}
                value={settings.targets[index] ?? ''} onChange={(event) => {
                  const targets = { ...settings.targets };
                  if (event.target.value) targets[index] = Number(event.target.value);
                  else delete targets[index];
                  setSettings({ ...settings, targets });
                }} />
            </label>)}
          </div>
        </section>}

        <section className="habit-option-section">
          <h3>Link an Athlete Hub activity</h3>
          <p>Matching workouts add to this habit automatically. Manual amounts are added on top.</p>
          <div className="habit-fields">
            <label className="field">Workout progress
              <Select value={settings.workoutMetric} onChange={(event) => setSettings({ ...settings, workoutMetric: event.target.value as HabitConfig['workoutMetric'] })}>
                <option value="none">No automatic progress</option><option value="count">Number of workouts</option>
                <option value="minutes">Workout minutes</option><option value="kilometres">Distance in kilometres</option>
              </Select>
            </label>
            <label className="field">Activity
              <Select value={settings.workoutKind} onChange={(event) => setSettings({ ...settings, workoutKind: event.target.value })}>
                {['any', 'run', 'walk', 'cycle', 'treadmill', 'race'].map((kind) => <option key={kind} value={kind}>{kind === 'any' ? 'Any activity' : kind}</option>)}
              </Select>
            </label>
          </div>
        </section>
        <div className="habit-actions">
          <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
          <button type="submit" className="primary-button">Apply options</button>
        </div>
      </form>
    </ModalShell>
  );
}

export function HabitForm({ habit, data, onSaved, onCancel }: {
  habit?: Habit; data: HabitData; onSaved: () => Promise<void>; onCancel: () => void;
}) {
  const today = habitToday();
  const [id] = useState(() => habit?.id ?? crypto.randomUUID());
  const [details, setDetails] = useState<HabitDetails>({
    name: habit?.name ?? '', description: habit?.description ?? '', emoji: habit?.emoji ?? defaultEmoji,
    color: habit?.color ?? '#244c3b', priority: habit?.priority ?? 'normal',
    starts_on: habit?.starts_on ?? today, ends_on: habit?.ends_on ?? '',
  });
  const [config, setConfig] = useState<HabitConfig>(() => structuredClone(habit ? configOn(habit, today, data) : habitDefaultConfig));
  const [dialog, setDialog] = useState<'emoji' | 'days' | 'options' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const updateDetails = (patch: Partial<HabitDetails>) => setDetails((current) => ({ ...current, ...patch }));
  const patch = (value: Partial<HabitConfig>) => setConfig((current) => ({ ...current, ...value }));
  const repeating = config.frequency === 'weekly' || config.frequency === 'monthly';
  const hasFixedDays = config.frequency === 'weekdays' || (repeating && config.scheduleMode === 'fixed');
  const monthly = config.frequency === 'monthly';
  const dayListKey = monthly ? 'monthDays' : 'days';
  const dayList = config[dayListKey];
  const daysLabel = monthly ? 'Scheduled month dates' : 'Scheduled weekdays';
  const closeDialog = () => setDialog(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (details.ends_on && details.ends_on < details.starts_on) {
      setError('Choose an end date on or after the start date in Habit options.');
      return;
    }
    if (hasFixedDays && !dayList.length) {
      setError('Choose at least one scheduled day.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await saveHabit(id, { ...details, emoji: details.emoji || defaultEmoji, ends_on: details.ends_on || null }, config, habit?.version ?? 0);
      await onSaved();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not save this habit.');
    } finally {
      setBusy(false);
    }
  }

  return <>
    <form className="surface-card habit-form" onSubmit={(event) => void submit(event)}>
      {habit && <div className="habit-form-heading"><h2>Edit habit</h2><p>Schedule and goal changes apply from today.</p></div>}
      <fieldset disabled={busy}>
        <div className="habit-fields habit-form-fields">
          <label className="field habit-name-field">Habit name
            <input required maxLength={100} value={details.name} onChange={(event) => updateDetails({ name: event.target.value })} placeholder="Read a little every day" />
          </label>
          <div className="field">
            <span>Emoji</span>
            <button type="button" className="habit-form-choice" aria-label="Choose habit emoji" aria-haspopup="dialog" onClick={() => setDialog('emoji')}>
              <span className="habit-emoji-value">{details.emoji || defaultEmoji}</span><ChevronDown size={15} aria-hidden="true" />
            </button>
          </div>
          <DatePicker label="Start date" value={details.starts_on} todayDate={today} disabled={!!habit || busy} onChange={(starts_on) => updateDetails({ starts_on })} />
          <label className="field">Goal type
            <Select value={config.kind} onChange={(event) => patch({ kind: event.target.value as HabitConfig['kind'] })}>
              <option value="boolean">Completed / not completed</option><option value="numeric">Reach a target</option><option value="limit">Stay within a limit</option>
            </Select>
          </label>
          <label className="field">Repeat
            <Select value={config.frequency} onChange={(event) => patch({ frequency: event.target.value as HabitConfig['frequency'], quota: 3 })}>
              <option value="daily">Every day</option><option value="weekdays">Selected weekdays</option><option value="weekly">Weekly target</option><option value="monthly">Monthly target</option>
            </Select>
          </label>
          {config.kind !== 'boolean' && <>
            <label className="field">{config.kind === 'limit' ? 'Maximum' : 'Target'}
              <input type="number" required min="0.01" max="1000000" step="any" value={config.target} onChange={(event) => patch({ target: Number(event.target.value) })} />
            </label>
            <label className="field">Unit
              <input required maxLength={30} placeholder="Pages, minutes, glasses…" value={config.unit} onChange={(event) => patch({ unit: event.target.value })} />
            </label>
          </>}
          {repeating && <label className="field">Schedule
            <Select value={config.scheduleMode} onChange={(event) => patch({ scheduleMode: event.target.value as HabitConfig['scheduleMode'] })}>
              <option value="flexible">Any days until the target is reached</option><option value="fixed">Choose scheduled days</option>
            </Select>
          </label>}
          {repeating && !hasFixedDays && <label className="field">Times per {monthly ? 'month' : 'week'}
            <input type="number" required min="1" max={monthly ? 31 : 7} value={config.quota} onChange={(event) => patch({ quota: Number(event.target.value) })} />
          </label>}
          {hasFixedDays && <div className="field">
            <span>{daysLabel}</span>
            <button type="button" className="habit-form-choice" aria-label={'Choose ' + daysLabel.toLowerCase()} aria-haspopup="dialog" onClick={() => setDialog('days')}>
              {dayList.length} selected<ChevronDown size={15} aria-hidden="true" />
            </button>
          </div>}
        </div>
        <div className="habit-emoji-suggestions" role="group" aria-label="Suggested emojis">
          <span>Suggested emojis</span>
          {suggestHabitEmojis(details.name).map(({ emoji, label }) => (
            <button type="button" className="emoji-option" key={emoji} aria-label={label} aria-pressed={details.emoji === emoji} title={label}
              onClick={() => updateDetails({ emoji })}>{emoji}</button>
          ))}
        </div>
        {error && <p className="habit-error" role="alert">{error}</p>}
        <div className="habit-form-footer">
          <button type="button" className="secondary-button" aria-haspopup="dialog" onClick={() => setDialog('options')}><SlidersHorizontal size={15} />Habit options</button>
          <div className="habit-actions">
            <button type="button" className="secondary-button" onClick={onCancel}>Cancel</button>
            <button className="primary-button" type="submit">{busy ? 'Saving…' : habit ? 'Save changes' : 'Create habit'}</button>
          </div>
        </div>
      </fieldset>
    </form>

    {dialog === 'emoji' && <ModalShell eyebrow="Habit setup" title="Choose an emoji" labelId="habit-emoji-title" className="habit-form-dialog" onClose={closeDialog}>
      <CategoryEmojiPicker label="Habit emoji" value={details.emoji} onChange={(emoji) => updateDetails({ emoji })} />
      <div className="modal-actions"><button type="button" className="primary-button" onClick={closeDialog}>Done</button></div>
    </ModalShell>}
    {dialog === 'options' && <HabitOptionsDialog details={details} config={config} editing={!!habit} today={today} onClose={closeDialog}
      onApply={(values, settings) => { updateDetails(values); setConfig(settings); closeDialog(); }} />}
    {dialog === 'days' && <ModalShell eyebrow="Habit setup" title={daysLabel} labelId="habit-days-title" className="habit-form-dialog" onClose={closeDialog}>
      <div className="habit-scheduled-days">
        {(monthly ? monthDates : weekdays.map((_, index) => index)).map((day) => (
          <button type="button" className={'habit-chip' + (dayList.includes(day) ? ' selected' : '')} key={day} aria-pressed={dayList.includes(day)}
            aria-label={monthly ? String(day) : weekdays[day]} onClick={() => patch({
              [dayListKey]: dayList.includes(day) ? dayList.filter((value) => value !== day) : [...dayList, day],
            })}>{monthly ? day : weekdays[day].slice(0, 3)}</button>
        ))}
      </div>
      {monthly && <p>Dates that do not exist in a month are rest days.</p>}
      <div className="modal-actions"><button type="button" className="primary-button" onClick={closeDialog}>Done</button></div>
    </ModalShell>}
  </>;
}
