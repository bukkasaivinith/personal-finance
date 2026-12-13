import { publicApiError } from '@/lib/public-api-error';
import { supabase } from '@/lib/supabase';

export type Board = {
  id: string; name: string; style: 'whiteboard' | 'softboard'; sections: string[]; trashed_at: string | null;
};

export type Task = { id: string; text: string; done: boolean; parent: string | null };
export type Note = {
  id: string; board_id: string; title: string; body: string; kind: 'note' | 'checklist';
  paper: 'sticky' | 'plain'; color: string; checklist: Task[];
  priority: number; section: string; pinned: boolean;
  due_date: string | null; due_time: string | null; reminder_at: string | null;
  x: number; y: number; width: number; height: number;
  trashed_at: string | null; created_at: string; version: string;
};

export type BoardFile = { id: string; name: string; mime: string; trashed_at: string | null };

function checked<T>(result: { data: T | null; error: { code?: string; message: string } | null }, fallback: string): NonNullable<T> {
  if (result.error) throw publicApiError(result.error, fallback);
  if (result.data === null) throw new Error(fallback);
  return result.data as NonNullable<T>;
}

export async function loadBoards(owner: string, signal: AbortSignal) {
  return checked(await supabase.from('whiteboards').select('id,name,style,sections,trashed_at')
    .eq('user_id', owner).order('name').abortSignal(signal), 'Could not load your boards.') as Board[];
}

export async function loadNotes(owner: string, board: string, signal: AbortSignal) {
  const notes: Note[] = [];
  for (let offset = 0; ; offset += 200) {
    const page = checked(await supabase.from('whiteboard_notes').select('*').eq('user_id', owner)
      .eq('board_id', board).order('id').range(offset, offset + 199).abortSignal(signal),
    'Could not load the board’s notes.') as Note[];
    notes.push(...page);
    if (page.length < 200) return notes;
  }
}

export async function saveBoard(owner: string, fields: Pick<Board, 'name' | 'style'> & Partial<Board>, id?: string) {
  const table = supabase.from('whiteboards');
  const query = id ? table.update(fields).eq('user_id', owner).eq('id', id)
    : table.insert({ ...fields, user_id: owner });
  return checked(await query.select('id,name,style,sections,trashed_at').single(), 'Could not save the board.') as Board;
}

export async function deleteTrashedBoard(owner: string, board: Board) {
  if (!board.trashed_at) throw new Error('Move the board to Trash before deleting it.');
  const result = await supabase.from('whiteboards').delete().eq('user_id', owner).eq('id', board.id)
    .eq('trashed_at', board.trashed_at).select('id').maybeSingle();
  if (result.error?.code === '42501' && /permission denied for table (?:public\.)?whiteboards\b/i.test(result.error.message)) {
    throw new Error('Permanent deletion needs the Whiteboard Trash database migration. Apply it in Supabase and try again.');
  }
  checked(result, 'Could not delete the board. It may have been restored or deleted elsewhere. Reload Whiteboard and try again.');
}

export async function addNote(owner: string, note: Pick<Note, 'board_id' | 'kind' | 'paper' | 'color' | 'x' | 'y'>) {
  return checked(await supabase.from('whiteboard_notes').insert({ ...note, user_id: owner })
    .select().single(), 'Could not create the note.') as Note;
}

export type NoteChanges = Partial<Omit<Note, 'id' | 'board_id' | 'created_at' | 'version'>>;

export async function saveNote(owner: string, note: Note, changes: NoteChanges) {
  return checked(await supabase.from('whiteboard_notes').update({ ...changes, version: crypto.randomUUID() })
    .eq('user_id', owner).eq('id', note.id).eq('version', note.version).select().single(),
  'Could not save the note. If it was changed on another device, copy your edits and reopen it.') as Note;
}

export async function loadBoardFiles(owner: string, note: string, signal: AbortSignal) {
  return checked(await supabase.from('whiteboard_files').select('id,name,mime,trashed_at')
    .eq('user_id', owner).eq('note_id', note).order('created_at').abortSignal(signal),
  'Could not load attachments.') as BoardFile[];
}

const fileTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'application/pdf',
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav']);

export async function addBoardFile(owner: string, note: string, file: File) {
  if (file.size === 0 || file.size > 6_000_000) throw new Error('Choose a file smaller than 6 MB.');
  const declaredMime = file.type.split(';')[0];
  const mime = fileTypes.has(declaredMime) ? declaredMime : 'application/octet-stream';
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the file.'));
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(file);
  });
  return checked(await supabase.from('whiteboard_files').insert({
    user_id: owner, note_id: note, name: file.name.slice(0, 200), mime, content_base64: content,
  }).select('id,name,mime,trashed_at').single(), 'Could not save the attachment.') as BoardFile;
}

export async function trashBoardFile(owner: string, file: BoardFile, restore = false) {
  return checked(await supabase.from('whiteboard_files').update({ trashed_at: restore ? null : new Date().toISOString() })
    .eq('user_id', owner).eq('id', file.id).select('id,name,mime,trashed_at').single(),
  'Could not update the attachment.') as BoardFile;
}

export async function readBoardFile(owner: string, file: BoardFile) {
  const record = checked<{ mime: string; content_base64: string }>(await supabase.from('whiteboard_files').select('content_base64,mime')
    .eq('user_id', owner).eq('id', file.id).single(), 'Could not open the attachment.');
  const mime = fileTypes.has(record.mime) ? record.mime : 'application/octet-stream';
  const bytes = Uint8Array.from(atob(record.content_base64), (char) => char.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: mime }));
}
