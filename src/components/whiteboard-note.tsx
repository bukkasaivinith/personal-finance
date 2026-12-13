
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useBeforeUnload, useBlocker } from 'react-router';
import { ArrowDownToLine, Bold, Heading1, Heading2, Italic, Link2, Mic, Plus, Trash2, Underline, Undo2, X } from 'lucide-react';
import {
  addBoardFile, loadBoardFiles, readBoardFile, saveNote, trashBoardFile,
  type Board, type BoardFile, type Note, type NoteChanges,
} from '@/lib/whiteboard-api';
import { colors, indiaClock, orderedTasks, priorities, toggleTask } from '@/lib/whiteboard-model';

export function NoteColors({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <div className="wb-colors" role="group" aria-label="Paper color">
    {Object.entries(colors).flatMap(([name, shades]) => shades.map((shade, i) => (
      <button key={name + i} type="button" aria-label={name + ' shade ' + (i + 1)} title={name + ' shade ' + (i + 1)}
        aria-pressed={value === name + '-' + (i + 1)} style={{ background: shade }} onClick={() => onChange(name + '-' + (i + 1))} />
    )))}
  </div>;
}

function formatted(line: string) {
  const parts = line.split(/(\*\*[^*\n]+\*\*|_[^_\n]+_|__[^_\n]+__|https?:\/\/[^\s<>"']+)/g);
  return parts.map((part, index) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) return <b key={index}>{part.slice(2, -2)}</b>;
    if (part.startsWith('__') && part.endsWith('__') && part.length > 4) return <u key={index}>{part.slice(2, -2)}</u>;
    if (part.startsWith('_') && part.endsWith('_') && part.length > 2) return <i key={index}>{part.slice(1, -1)}</i>;
    if (/^https?:\/\/[^\s]+$/.test(part)) return <a key={index} href={part} target="_blank" rel="noopener noreferrer" onClick={(event) => event.stopPropagation()}>{part}</a>;
    return part;
  });
}

export function NoteText({ text }: { text: string }) {
  return <div className="wb-note-text">{text.split('\n').map((line, i) => {
    if (line.startsWith('## ')) return <h4 key={i}>{formatted(line.slice(3))}</h4>;
    if (line.startsWith('# ')) return <h3 key={i}>{formatted(line.slice(2))}</h3>;
    return <div key={i}>{line ? formatted(line) : '\u00a0'}</div>;
  })}</div>;
}

export function WhiteboardDialog({ children, title, close }: { children: ReactNode; title: string; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="wb-dialog" aria-label={title} onCancel={(event) => {
    event.preventDefault();
    close();
  }}>
    <header><h2>{title}</h2><button type="button" className="icon-button" onClick={close} aria-label="Close"><X size={18} /></button></header>
    {children}
  </dialog>;
}

function NoteAttachments({ owner, note, readOnly }: { owner: string; note: string; readOnly: boolean }) {
  const [files, setFiles] = useState<BoardFile[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState<{ file: BoardFile; url: string }>();
  const recorder = useRef<MediaRecorder>();
  const alive = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    void loadBoardFiles(owner, note, controller.signal).then((result) => {
      if (!controller.signal.aborted) setFiles(result);
    }).catch((caught: Error) => {
      if (!controller.signal.aborted) setError(caught.message);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => {
      alive.current = false;
      controller.abort();
      recorder.current?.stream.getTracks().forEach((track) => track.stop());
    };
  }, [owner, note]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function run<T>(action: () => Promise<T>, apply: (result: T) => void) {
    setBusy(true);
    setError('');
    try { const result = await action(); if (alive.current) apply(result); }
    catch (caught) { if (alive.current) setError((caught as Error).message); }
    finally { if (alive.current) setBusy(false); }
  }
  const append = (file: BoardFile) => setFiles((current) => [...current, file]);
  const replace = (file: BoardFile) => setFiles((current) => current.map((entry) => entry.id === file.id ? file : entry));

  async function voice() {
    if (recorder.current) {
      if (recorder.current.state === 'recording') recorder.current.stop();
      return;
    }
    let stream: MediaStream | undefined;
    try {
      setError('');
      setBusy(true);
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) { stream.getTracks().forEach((track) => track.stop()); return; }
      const capture = new MediaRecorder(stream);
      recorder.current = capture;
      const chunks: Blob[] = [];
      const timeout = window.setTimeout(() => { if (capture.state === 'recording') capture.stop(); }, 60_000);
      capture.ondataavailable = (event) => chunks.push(event.data);
      capture.onstop = () => {
        window.clearTimeout(timeout);
        capture.stream.getTracks().forEach((track) => track.stop());
        recorder.current = undefined;
        if (!alive.current) return;
        setRecording(false);
        const mime = capture.mimeType.split(';')[0];
        void run(() => addBoardFile(owner, note, new File(chunks, 'Voice note.' + (mime.split('/')[1] || 'webm'), { type: mime })), append);
      };
      capture.start();
      setRecording(true);
    } catch {
      stream?.getTracks().forEach((track) => track.stop());
      if (alive.current) { setBusy(false); setError('Could not start recording. Check your microphone permission.'); }
    }
  }

  return <section className="wb-files">
    <h3>Attachments</h3>
    {loading && <p role="status">Loading attachments…</p>}
    {files.filter((file) => !file.trashed_at || !readOnly).map((file) => <div key={file.id} className="wb-file">
      <button className="text-button" type="button" disabled={busy || !!file.trashed_at} onClick={() => void run(
        () => readBoardFile(owner, file), (url) => setPreview({ file, url }),
      )}>{file.name}</button>
      {!readOnly && <button type="button" className="text-button" disabled={busy} onClick={() => void run(
        () => trashBoardFile(owner, file, !!file.trashed_at), replace,
      )}>{file.trashed_at ? 'Restore' : <Trash2 size={15} />}<span className="sr-only">{file.trashed_at ? ' attachment' : 'Remove attachment'}</span></button>}
    </div>)}
    {preview && <div className="wb-file-preview">
      {preview.file.mime.startsWith('image/') && <img src={preview.url} alt={preview.file.name} />}
      {preview.file.mime.startsWith('audio/') && <audio controls src={preview.url} />}
      <a className="text-button" download={preview.file.name} href={preview.url}><ArrowDownToLine size={16} /> Download {preview.file.name}</a>
      <button className="text-button" type="button" onClick={() => setPreview(undefined)}>Close preview</button>
    </div>}
    {!readOnly && <div className="wb-row">
      <input type="file" ref={input} hidden onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) void run(() => addBoardFile(owner, note, file), append);
        event.currentTarget.value = '';
      }} />
      <button className="secondary-button" type="button" disabled={busy} onClick={() => input.current?.click()}>Attach file</button>
      <button className="secondary-button" type="button" disabled={busy && !recording} onClick={() => void voice()}><Mic size={16} /> {recording ? 'Stop recording' : 'Record voice note'}</button>
    </div>}
    {error && <p role="alert" className="form-error">{error}</p>}
  </section>;
}

export function NoteDialog({ owner, note, board, readOnly, close, onSaved }: {
  owner: string; note: Note; board: Board; readOnly: boolean; close: () => void; onSaved: (note: Note) => void;
}) {
  const [draft, setDraft] = useState(note);
  const base = useRef(note);
  const draftRef = useRef(note);
  const history = useRef<Note[]>([]);
  const inFlight = useRef<Promise<boolean>>();
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const editor = useRef<HTMLTextAreaElement>(null);
  const dirty = draftRef.current !== base.current;
  const blocker = useBlocker(dirty && !readOnly);
  useBeforeUnload((event) => {
    if (draftRef.current !== base.current && !readOnly) { event.preventDefault(); event.returnValue = ''; }
  });
  useEffect(() => {
    if (blocker.state === 'blocked') blocker.reset();
  }, [blocker]);

  function change(fields: NoteChanges) {
    history.current = [...history.current.slice(-59), draftRef.current];
    draftRef.current = { ...draftRef.current, ...fields };
    setDraft(draftRef.current);
    setStatus('Unsaved changes');
    setError('');
  }

  function undo() {
    const previous = history.current.pop();
    if (!previous) return;
    draftRef.current = previous;
    setDraft(previous);
    setError('');
  }

  async function flush(): Promise<boolean> {
    if (readOnly) return true;
    if (inFlight.current && !await inFlight.current) return false;
    if (inFlight.current) return flush();
    if (draftRef.current === base.current) return true;
    const snapshot = draftRef.current;
    const fields: NoteChanges = {
      title: snapshot.title, body: snapshot.body, checklist: snapshot.checklist,
      paper: snapshot.paper, color: snapshot.color, priority: snapshot.priority, section: snapshot.section,
      pinned: snapshot.pinned, due_date: snapshot.due_date, due_time: snapshot.due_time, reminder_at: snapshot.reminder_at,
    };
    setStatus('Saving…');
    const write = async () => {
      try {
        const saved = await saveNote(owner, base.current, fields);
        base.current = saved;
        if (draftRef.current === snapshot) {
          draftRef.current = saved;
          setDraft(saved);
          setStatus('Saved');
        }
        onSaved(saved);
        return true;
      } catch (caught) {
        setError((caught as Error).message);
        setStatus('Unsaved changes');
        return false;
      }
    };
    inFlight.current = write();
    try { return await inFlight.current; }
    finally { inFlight.current = undefined; }
  }

  useEffect(() => {
    if (!dirty || readOnly || error) return;
    const timer = window.setTimeout(() => void flush(), 700);
    return () => window.clearTimeout(timer);
    // The timer tracks edits and retries use the current draft reference.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, dirty, error, readOnly]);

  async function finish() {
    while (draftRef.current !== base.current && !readOnly) {
      if (!await flush()) return;
    }
    close();
  }

  const tasks = orderedTasks(draft.checklist);
  function format(prefix: string, suffix = '') {
    const input = editor.current;
    if (!input) return;
    const start = suffix ? input.selectionStart : draft.body.lastIndexOf('\n', input.selectionStart - 1) + 1;
    const end = suffix ? input.selectionEnd : start;
    change({ body: draft.body.slice(0, start) + prefix + draft.body.slice(start, end) + suffix + draft.body.slice(end) });
    requestAnimationFrame(() => { input.focus(); input.setSelectionRange(start + prefix.length, end + prefix.length); });
  }
  const addTask = (parent: string | null) => change({
    checklist: [...draft.checklist, { id: crypto.randomUUID(), parent, done: false, text: '' }],
  });

  function reminder(value: string) {
    change({ reminder_at: value ? new Date(value + '+05:30').toISOString() : null });
  }

  return <WhiteboardDialog title={readOnly ? note.title || 'Note' : 'Edit note'} close={() => void finish()}>
    {readOnly ? <NoteText text={draft.body} /> : <>
      <label>Title (optional)<input maxLength={150} value={draft.title} onChange={(event) => change({ title: event.target.value })} /></label>
      <div className="wb-row wb-format" role="group" aria-label="Text formatting">
        <button type="button" className="icon-button" title="Bold" aria-label="Bold" onClick={() => format('**', '**')}><Bold size={16} /></button>
        <button type="button" className="icon-button" title="Italic" aria-label="Italic" onClick={() => format('_', '_')}><Italic size={16} /></button>
        <button type="button" className="icon-button" title="Underline" aria-label="Underline" onClick={() => format('__', '__')}><Underline size={16} /></button>
        <button type="button" className="icon-button" title="Heading 1" aria-label="Heading 1" onClick={() => format('# ')}><Heading1 size={16} /></button>
        <button type="button" className="icon-button" title="Heading 2" aria-label="Heading 2" onClick={() => format('## ')}><Heading2 size={16} /></button>
        <button type="button" className="icon-button" title="Insert link" aria-label="Insert link" onClick={() => format('https://', ' ')}><Link2 size={16} /></button>
        <button type="button" className="icon-button" title="Undo edit" aria-label="Undo edit" disabled={!history.current.length} onClick={undo}><Undo2 size={16} /></button>
      </div>
      <label>Note<textarea ref={editor} maxLength={30000} rows={5} value={draft.body} onChange={(event) => change({ body: event.target.value })} /></label>
      {draft.body && <details><summary>Formatted preview</summary><NoteText text={draft.body} /></details>}
    </>}
    {draft.kind === 'checklist' && <section className="wb-checklist" aria-label="Checklist">
      {tasks.map((task) => <div className={'wb-task' + (task.done ? ' done' : '') + (task.parent ? ' nested' : '')} key={task.id}>
        <input type="checkbox" checked={task.done} aria-label={task.text ? 'Complete ' + task.text : 'Complete task'} disabled={readOnly}
          onChange={() => change({ checklist: toggleTask(draft.checklist, task.id) })} />
        {readOnly ? <span>{task.text}</span> : <>
          <input aria-label={task.parent ? 'Subtask' : 'Task'} maxLength={500} value={task.text} onChange={(event) => {
            const text = event.target.value;
            change({ checklist: draft.checklist.map((item) => item.id === task.id ? { ...item, text } : item) });
          }} />
          {!task.parent && <button className="text-button" type="button" disabled={tasks.length >= 60} onClick={() => addTask(task.id)}>Subtask</button>}
          <button className="icon-button" type="button" aria-label="Remove task" onClick={() => change({
            checklist: draft.checklist.filter((item) => item.id !== task.id && item.parent !== task.id),
          })}><X size={15} /></button>
        </>}
      </div>)}
      {!readOnly && <button className="text-button" type="button" disabled={tasks.length >= 60} onClick={() => addTask(null)}><Plus size={15} /> Add task</button>}
    </section>}
    {!readOnly && <div className="wb-field-grid">
      <label>Section<select value={draft.section} onChange={(event) => change({ section: event.target.value })}>
        <option value="">No section</option>{[...new Set([...board.sections, draft.section].filter(Boolean))].map((section) => <option key={section}>{section}</option>)}</select></label>
      <label>Priority<select value={draft.priority} onChange={(event) => change({ priority: Number(event.target.value) })}>
        {priorities.map((item, i) => <option value={i} key={item}>{item}</option>)}</select></label>
      <label>Due date<input type="date" value={draft.due_date ?? ''} onChange={(event) => change({ due_date: event.target.value || null })} /></label>
      <label>Due time (India)<input type="time" value={draft.due_time?.slice(0, 5) ?? ''} onChange={(event) => change({ due_time: event.target.value || null })} /></label>
      <label>Phone reminder (India)<input type="datetime-local" min={indiaClock(new Date())} value={draft.reminder_at ? indiaClock(new Date(draft.reminder_at)) : ''} onChange={(event) => reminder(event.target.value)} /></label>
      <label>Paper<select value={draft.paper} onChange={(event) => change({ paper: event.target.value as Note['paper'] })}>
        <option value="sticky">Sticky note</option><option value="plain">Plain paper</option></select></label>
      <label className="wb-check"><input type="checkbox" checked={draft.pinned} onChange={(event) => change({ pinned: event.target.checked })} /> Pin to front</label>
      {draft.paper === 'sticky' && <NoteColors value={draft.color} onChange={(color) => change({ color })} />}
    </div>}
    <NoteAttachments owner={owner} note={note.id} readOnly={readOnly} />
    {!readOnly && <footer>
      <span role="status">{status}</span>
      {error && <p className="form-error" role="alert">{error}</p>}
      {error && <button className="secondary-button" type="button" onClick={() => { setError(''); void flush(); }}>Retry save</button>}
      {error && <button className="text-button" type="button" onClick={close}>Close without saving changes</button>}
      <button className="primary-button" type="button" onClick={() => void finish()}>Done</button>
    </footer>}
  </WhiteboardDialog>;
}
