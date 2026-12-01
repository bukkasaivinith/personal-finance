import { supabase } from '@/lib/supabase';
import { publicApiError } from '@/lib/public-api-error';
import type { Habit, HabitConfig, HabitData, HabitFile, HabitRevision, HabitUpdate, HabitUpdateData, HabitWorkout } from '@/lib/habits';

function fail(error: { message: string; code?: string }): never {
  if (['PGRST205','PGRST202','PGRST106','42P01'].includes(error.code ?? '')) throw new Error('The Habit Tracker database update or API schema setup is pending.');
  throw publicApiError(error, 'Could not save your habits. Please try again.');
}
async function readRows<T>(table: string, fields: string, ownerId?: string): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = supabase.schema('habit_tracker').from(table).select(fields).order(table === 'habit_revisions' ? 'habit_id' : table === 'habit_updates' ? 'habit_id' : 'id');
    if (table === 'habit_revisions') query = query.order('effective_on');
    if (table === 'habit_updates') query = query.order('day');
    if (ownerId) query = query.eq('user_id', ownerId);
    const { data, error } = await query.range(offset, offset + 999);
    if (error) fail(error);
    result.push(...data as T[]);
    if (data.length < 1000) return result;
  }
}
export async function loadHabitData(ownerId: string): Promise<HabitData> {
  const [habits, revisions, updates, files, workouts] = await Promise.all([
    readRows<Habit>('habits', 'id,name,description,emoji,color,priority,starts_on,ends_on,archived_on,archive_periods,version', ownerId),
    readRows<HabitRevision>('habit_revisions', 'habit_id,effective_on,config'),
    readRows<HabitUpdate>('habit_updates', 'habit_id,day,data,version', ownerId),
    readRows<HabitFile>('habit_files', 'id,habit_id,day,name,mime', ownerId),
    supabase.schema('habit_tracker').rpc('habit_workout_activity'),
  ]);
  if (workouts.error) fail(workouts.error);
  return { habits, revisions, updates, files, workouts: (workouts.data ?? []) as HabitWorkout[] };
}
export async function saveHabit(id: string, details: Partial<Habit>, config: HabitConfig, version: number) {
  const { error } = await supabase.schema('habit_tracker').rpc('save_habit', { p_id: id, p_details: details, p_config: config, p_version: version });
  if (error) fail(error);
}
export async function saveHabitUpdate(habitId: string, day: string, data: HabitUpdateData, version: number): Promise<HabitUpdate> {
  const result = await supabase.schema('habit_tracker').rpc('save_habit_update', { p_habit_id: habitId, p_day: day, p_data: data, p_version: version });
  if (result.error) fail(result.error);
  return result.data as HabitUpdate;
}
export async function manageHabit(habit: Habit, action: 'archive' | 'restore' | 'delete') {
  const { error } = await supabase.schema('habit_tracker').rpc('manage_habit', { p_id: habit.id, p_action: action, p_version: habit.version });
  if (error) fail(error);
}
export async function uploadHabitFile(habitId: string, day: string, file: File) {
  if (!['image/png', 'image/jpeg', 'image/webp', 'application/pdf', 'text/plain'].includes(file.type) || file.size > 2097152) throw new Error('Choose an image, PDF or text file under 2 MB.');
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('Could not read this attachment.'));
    reader.readAsDataURL(file);
  });
  const { error } = await supabase.schema('habit_tracker').rpc('save_habit_file', { p_id: crypto.randomUUID(), p_habit_id: habitId, p_day: day, p_name: file.name.slice(0, 150), p_mime: file.type, p_content: content });
  if (error) fail(error);
}
export async function downloadHabitFile(file: HabitFile, ownerId: string) {
  const { data, error } = await supabase.schema('habit_tracker').from('habit_files').select('content').eq('id', file.id).eq('user_id', ownerId).maybeSingle();
  if (error) fail(error);
  if (!data) throw new Error('This attachment is unavailable.');
  const bytes = Uint8Array.from(atob(data.content), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export async function deleteHabitFile(file: HabitFile) {
  const { error } = await supabase.schema('habit_tracker').rpc('delete_habit_file', { p_id: file.id });
  if (error) fail(error);
}
