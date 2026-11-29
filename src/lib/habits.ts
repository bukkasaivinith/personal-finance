export type HabitConfig = {
  kind: 'boolean' | 'numeric' | 'limit';
  target: number;
  unit: string;
  frequency: 'daily' | 'weekdays' | 'weekly' | 'monthly';
  scheduleMode: 'flexible' | 'fixed';
  days: number[];
  monthDays: number[];
  quota: number;
  targets: Record<string, number>;
  pauses: { from: string; to: string }[];
  workoutMetric: 'none' | 'count' | 'minutes' | 'kilometres';
  workoutKind: string;
};
export type Habit = {
  id: string; name: string; description: string; emoji: string; color: string;
  priority: 'low' | 'normal' | 'high'; starts_on: string; ends_on: string | null;
  archived_on: string | null; archive_periods?: { from: string; to: string }[]; version: number;
};
export type HabitRevision = { habit_id: string; effective_on: string; config: HabitConfig };
export type HabitUpdateData = {
  status: 'done' | 'partial' | 'progress' | 'skipped' | 'pending';
  value: number; partial: number; note: string; mood: number; energy: number; difficulty: number;
};
export type HabitUpdate = { habit_id: string; day: string; data: HabitUpdateData; version: number };
export type HabitFile = { id: string; habit_id: string; day: string; name: string; mime: string };
export type HabitWorkout = { id: string; day: string; kind: string; minutes: number; kilometres: number };
export type HabitData = { habits: Habit[]; revisions: HabitRevision[]; updates: HabitUpdate[]; files: HabitFile[]; workouts: HabitWorkout[] };
export const emptyHabitData: HabitData = { habits: [], revisions: [], updates: [], files: [], workouts: [] };
export const habitDefaultConfig: HabitConfig = {
  kind: 'boolean', target: 1, unit: '', frequency: 'daily', scheduleMode: 'flexible', days: [1, 2, 3, 4, 5], monthDays: [1], quota: 3,
  targets: {}, pauses: [], workoutMetric: 'none', workoutKind: 'any',
};
export const blankHabitUpdate: HabitUpdateData = { status: 'pending', value: 0, partial: 0.5, note: '', mood: 0, energy: 0, difficulty: 0 };
const habitDateFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Kolkata' });
export const habitToday = () => habitDateFormatter.format(new Date());
export const habitDate = (day: string) => new Date(day + 'T12:00:00Z');
export const habitDateKey = (date: Date) => date.toISOString().slice(0, 10);
export function shiftHabitDay(day: string, amount: number) {
  const date = habitDate(day);
  date.setUTCDate(date.getUTCDate() + amount);
  return habitDateKey(date);
}
export function habitDays(from: string, to: string) {
  const result: string[] = [];
  for (let day = from; day <= to; day = shiftHabitDay(day, 1)) result.push(day);
  return result;
}
export function configOn(habit: Habit, day: string, data: HabitData) {
  return data.revisions.filter((revision) => revision.habit_id === habit.id && revision.effective_on <= day)
    .sort((a, b) => b.effective_on.localeCompare(a.effective_on))[0]?.config ?? habitDefaultConfig;
}
function rawHabitDay(habit: Habit, day: string, data: HabitData) {
  const config = configOn(habit, day, data);
  const weekday = habitDate(day).getUTCDay();
  const monthDay = habitDate(day).getUTCDate();
  const entry = data.updates.find((update) => update.habit_id === habit.id && update.day === day);
  const due = day >= habit.starts_on && (!habit.ends_on || day <= habit.ends_on)
    && (!habit.archived_on || day < habit.archived_on || day === habit.archived_on && !!entry)
    && (!!entry || !(habit.archive_periods ?? []).some((pause) => day >= pause.from && day <= pause.to))
    && !config.pauses.some((pause) => day >= pause.from && day <= pause.to)
    && (config.frequency === 'daily' || (config.scheduleMode === 'flexible' && ['weekly','monthly'].includes(config.frequency)) || ((config.frequency === 'weekdays' || config.frequency === 'weekly') && config.days.includes(weekday))
      || (config.frequency === 'monthly' && config.monthDays.includes(monthDay)));
  const target = Number(config.targets[String(weekday)] ?? config.target);
  const workouts = data.workouts.filter((workout) => workout.day === day && (config.workoutKind === 'any' || workout.kind === config.workoutKind));
  const automatic = config.workoutMetric === 'none' ? 0 : workouts.reduce((total, workout) => total
    + (config.workoutMetric === 'count' ? 1 : Number(workout[config.workoutMetric as 'minutes' | 'kilometres'] ?? 0)), 0);
  const value = (entry?.data.value ?? 0) + automatic;
  const recorded = entry?.data;
  let fraction = 0;
  if (recorded?.status !== 'skipped') {
    const partial = recorded?.status === 'partial' ? Math.min(.99, recorded.partial) : 0;
    if (config.kind === 'boolean') {
      // Older daily updates can still contain a saved partial percentage.
      if (recorded?.status === 'partial') fraction = recorded.partial;
      else if (recorded?.status === 'done') fraction = 1;
      else if (recorded?.status !== 'progress') fraction = Number(automatic >= target);
    } else if (config.kind === 'limit') {
      fraction = recorded?.status === 'partial' ? partial : Number(!!recorded && recorded.status !== 'pending' && value <= target);
    } else {
      fraction = Math.min(1, Math.max(partial, value / target));
    }
  }
  const status = entry?.data.status === 'skipped' ? 'Skipped' : fraction >= 1 ? 'Completed'
    : fraction > 0 ? 'Partially done' : entry && entry.data.status !== 'pending' ? 'Not completed' : day < habitToday() ? 'Missed' : 'Pending';
  return { config, entry, due, eligible: due, slots: 1, fraction, status, target, value, automatic };
}
export function habitPeriod(day: string, frequency: HabitConfig['frequency']) {
  const date = habitDate(day);
  const from = frequency === 'weekly' ? shiftHabitDay(day, -((date.getUTCDay()+6)%7)) : day.slice(0,8)+'01';
  const to = frequency === 'weekly' ? shiftHabitDay(from,6) : habitDateKey(new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0,12)));
  return { from, to };
}
export function habitDay(habit: Habit, day: string, data: HabitData) {
  const result = rawHabitDay(habit, day, data), c = result.config;
  if (!result.due || c.scheduleMode !== 'flexible' || !['weekly','monthly'].includes(c.frequency)) return result;
  const {from,to} = habitPeriod(day,c.frequency);
  const eligible = habitDays(from,to).filter(d=>{const r=rawHabitDay(habit,d,data);return r.eligible && r.config.frequency===c.frequency && r.config.scheduleMode==='flexible';});
  const quota = Math.min(c.quota,eligible.length);
  const previous = eligible.filter(d=>d<day).map(d => rawHabitDay(habit,d,data));
  const completed = previous.filter(r=>r.fraction>=1).length;
  const attempts = previous.filter(r=>(!!r.entry && r.entry.data.status !== 'pending') || r.fraction>0).length;
  const logged = !!result.entry && result.entry.data.status !== 'pending' || result.fraction>0;
  const deadline = eligible[eligible.length-1];
  return {...result, due: logged || (completed<quota && (day===habitToday() || day===deadline)),
    slots: day===deadline ? Math.max(1,quota-attempts) : 1};
}
export function habitStreaks(habit: Habit, data: HabitData, until = habitToday()) {
  let full = 0, combined = 0, longest = 0, longestCombined = 0;
  const end = habit.ends_on && habit.ends_on < until ? habit.ends_on : until;
  for (const day of habitDays(habit.starts_on, end)) {
    const result = habitDay(habit, day, data);
    if (!result.due) continue;
    if (day === habitToday() && result.status === 'Pending') continue;
    full = result.fraction >= 1 && result.slots===1 ? full + 1 : 0;
    combined = result.fraction > 0 && result.slots===1 ? combined + 1 : 0;
    longest = Math.max(longest, full);
    longestCombined = Math.max(longestCombined, combined);
  }
  return { full, combined, longest, longestCombined };
}
export function habitDaySummary(data: HabitData, day: string, habitId = '') {
  const results = data.habits.filter((habit) => !habitId || habit.id === habitId)
    .map((habit) => ({ habit, ...habitDay(habit, day, data) })).filter((result) => result.due);
  const completed = results.filter((result) => result.fraction >= 1).length;
  const due = results.reduce((total, result) => total + result.slots, 0);
  const percent = due ? 100 * results.reduce((total, result) => total + result.fraction, 0) / due : 0;
  return { results, completed, percent, due, incomplete: due - completed };
}
