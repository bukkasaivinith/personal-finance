
import { useEffect, useRef, useState, type FormEvent, type PointerEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Bell, Grip, Maximize2, Pencil, Pin, Plus, StickyNote, Trash2 } from 'lucide-react';
import { loadBoards, loadNotes, addNote, saveBoard, saveNote, deleteTrashedBoard, type Board, type Note, type NoteChanges } from '@/lib/whiteboard-api';
import { viewPaths } from '@/lib/navigation';
import { formatDate, formatTime } from '@/lib/finance';
import { NoteColors, NoteDialog, NoteText, WhiteboardDialog } from './whiteboard-note';
import { indiaClock, orderedTasks, paperColor, priorities, toggleTask } from '@/lib/whiteboard-model';
import { PhoneReminders } from './whiteboard-reminders';
import './whiteboard.css';

function BoardForm({ board, save, close }: { board?: Board; save: (fields: Pick<Board, 'name' | 'style'> & { sections?: string[] }) => Promise<void>; close: () => void }) {
  const [name, setName] = useState(board?.name ?? '');
  const [style, setStyle] = useState<Board['style']>(board?.style ?? 'whiteboard');
  const [section, setSection] = useState('');
  const [sections, setSections] = useState(board?.sections ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try { await save({ name: name.trim(), style, ...(board ? { sections } : {}) }); close(); }
    catch (caught) { setError((caught as Error).message); setBusy(false); }
  }
  return <WhiteboardDialog title={board ? 'Board settings' : 'New board'} close={() => { if (!busy) close(); }}>
    <form onSubmit={(event) => void submit(event)}>
      <fieldset disabled={busy}>
        <label>Board name<input required value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
        <label>Board style<select aria-label="Board style" value={style} onChange={(event) => setStyle(event.target.value as Board['style'])}>
          <option value="whiteboard">Whiteboard</option><option value="softboard">Softboard</option>
        </select></label>
        {board && <section>
          <h3>Sections</h3>
          <ul className="wb-section-list">{sections.map((item) => <li key={item}>{item}
            <button className="text-button" type="button" aria-label={'Remove section ' + item} onClick={() => setSections(sections.filter((existing) => existing !== item))}>Remove</button>
          </li>)}</ul>
          <div className="wb-row">
            <label>New section<input maxLength={40} value={section} onChange={(event) => setSection(event.target.value)} /></label>
            <button className="secondary-button" type="button" disabled={!section.trim() || sections.includes(section.trim()) || sections.length >= 40}
              onClick={() => { setSections([...sections, section.trim()]); setSection(''); }}>Add section</button>
          </div>
        </section>}
        {error && <p role="alert" className="form-error">{error}</p>}
        <footer><button className="primary-button" type="submit" disabled={!name.trim()}>{busy ? 'Saving…' : board ? 'Save board' : 'Create board'}</button></footer>
      </fieldset>
    </form>
  </WhiteboardDialog>;
}

function NewNoteForm({ save, close }: { save: (fields: Pick<Note, 'kind' | 'paper' | 'color'>) => Promise<void>; close: () => void }) {
  const [kind, setKind] = useState<Note['kind']>('note');
  const [paper, setPaper] = useState<Note['paper']>('sticky');
  const [color, setColor] = useState('yellow-1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <WhiteboardDialog title="New paper" close={() => { if (!busy) close(); }}>
    <form onSubmit={async (event) => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      try { await save({ kind, paper, color }); }
      catch (caught) { setError((caught as Error).message); setBusy(false); }
    }}>
      <fieldset disabled={busy}>
        <label>Content<select aria-label="Content" value={kind} onChange={(event) => setKind(event.target.value as Note['kind'])}>
          <option value="note">Note</option><option value="checklist">Checklist</option>
        </select></label>
        <label>Paper<select value={paper} onChange={(event) => setPaper(event.target.value as Note['paper'])}>
          <option value="sticky">Sticky note</option><option value="plain">Plain paper</option>
        </select></label>
        {paper === 'sticky' && <NoteColors value={color} onChange={setColor} />}
        {error && <p role="alert" className="form-error">{error}</p>}
        <footer><button className="primary-button" type="submit">{busy ? 'Creating…' : 'Add paper'}</button></footer>
      </fieldset>
    </form>
  </WhiteboardDialog>;
}

type Layout = Pick<Note, 'x' | 'y' | 'width' | 'height'>;

function Paper({ note, zoom, readOnly, busy, open, update, viewport }: {
  note: Note; zoom: number; readOnly: boolean; busy: boolean; open: () => void;
  update: (fields: NoteChanges) => void; viewport: React.RefObject<HTMLDivElement>;
}) {
  const [preview, setPreview] = useState<Layout>();
  const drag = useRef<{ startX: number; startY: number; left: number; top: number; resize: boolean; layout?: Layout }>();
  const begin = (event: PointerEvent, resize: boolean) => {
    const pane = viewport.current;
    if (busy || event.button !== 0 || !pane) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, startY: event.clientY, top: pane.scrollTop, left: pane.scrollLeft, resize };
  };
  const move = (event: PointerEvent) => {
    const gesture = drag.current;
    const pane = viewport.current;
    if (!gesture || !pane) return;
    const bounds = pane.getBoundingClientRect();
    if (event.clientX > bounds.right - 35) pane.scrollLeft += 18;
    if (event.clientY > bounds.bottom - 35) pane.scrollTop += 18;
    if (event.clientX < bounds.left + 25) pane.scrollLeft -= 18;
    if (event.clientY < bounds.top + 25) pane.scrollTop -= 18;
    const dx = Math.round((event.clientX - gesture.startX + pane.scrollLeft - gesture.left) / zoom);
    const dy = Math.round((event.clientY - gesture.startY + pane.scrollTop - gesture.top) / zoom);
    gesture.layout = gesture.resize
      ? { x: note.x, y: note.y, width: Math.min(1100, Math.max(200, note.width + dx)), height: Math.min(1600, Math.max(150, note.height + dy)) }
      : { x: Math.min(1_000_000, Math.max(0, note.x + dx)), y: Math.min(1_000_000, Math.max(0, note.y + dy)), width: note.width, height: note.height };
    setPreview(gesture.layout);
  };
  const end = (commit: boolean) => {
    const next = drag.current?.layout;
    drag.current = undefined;
    setPreview(undefined);
    if (commit && next) update(next);
  };
  const handle = (resize: boolean) => ({
    onPointerDown: (event: PointerEvent) => begin(event, resize), onPointerMove: move,
    onPointerUp: () => end(true), onPointerCancel: () => end(false), onLostPointerCapture: () => end(false),
    onKeyDown: (event: React.KeyboardEvent) => {
      if (busy || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const dx = event.key === 'ArrowLeft' ? -20 : event.key === 'ArrowRight' ? 20 : 0;
      const dy = event.key === 'ArrowUp' ? -20 : event.key === 'ArrowDown' ? 20 : 0;
      update(resize ? { width: Math.min(1100, Math.max(200, note.width + dx)), height: Math.min(1600, Math.max(150, note.height + dy)) }
        : { x: Math.min(1_000_000, Math.max(0, note.x + dx)), y: Math.min(1_000_000, Math.max(0, note.y + dy)) });
    },
  });
  const { x, y, width, height } = preview ?? note;
  const complete = note.kind === 'checklist' && note.checklist.length > 0 && note.checklist.every((task) => task.done);
  const overdue = note.due_date && !complete && (note.due_date + 'T' + (note.due_time?.slice(0, 5) ?? '23:59')) < indiaClock(new Date());
  const label = note.title || (note.kind === 'checklist' ? 'Checklist' : 'Untitled note');

  return <article className={'wb-paper' + (note.paper === 'plain' ? ' plain' : '')} data-note={note.id}
    onClick={(event) => {
      if (busy || (event.target instanceof Element && event.target.closest('a, button, input, label'))) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
      open();
    }}
    style={{ left: x, top: y, width, height, backgroundColor: note.paper === 'plain' ? '#fffefa' : paperColor(note.color), zIndex: preview ? 4 : note.pinned ? 2 : 1 }}>
    <header>
      {readOnly ? (note.pinned && <Pin size={15} />) : <button className="wb-handle" type="button" aria-label={'Move ' + label} title="Drag to move" {...handle(false)}><Grip size={16} /></button>}
      <button className="wb-paper-title" type="button" onClick={open} disabled={busy}>{label}</button>
      {!readOnly && <button type="button" className="icon-button" disabled={busy} aria-pressed={note.pinned} aria-label={'Pin ' + label}
        onClick={() => update({ pinned: !note.pinned })}><Pin size={15} /></button>}
    </header>
    <div className="wb-paper-content">
      {note.body && <NoteText text={note.body} />}
      {note.kind === 'checklist' && <div className="wb-checklist">{orderedTasks(note.checklist).map((task) =>
        <label key={task.id} className={'wb-task' + (task.done ? ' done' : '') + (task.parent ? ' nested' : '')}>
          <input type="checkbox" checked={task.done} disabled={readOnly || busy} onChange={() => update({ checklist: toggleTask(note.checklist, task.id) })} />
          <span>{task.text || 'Untitled task'}</span>
        </label>,
      )}</div>}
    </div>
    <footer>
      {note.section && <small>{note.section}</small>}
      {note.priority > 0 && <small>{priorities[note.priority]}</small>}
      {note.due_date && <small className={overdue ? 'wb-overdue' : ''}>{overdue ? 'Overdue · ' : 'Due '}{formatDate(note.due_date)}{note.due_time && ' · ' + formatTime(note.due_time)}</small>}
      {note.reminder_at && <Bell size={13} aria-label="Phone reminder scheduled" />}
      {!readOnly && <>
        <button className="icon-button wb-trash" disabled={busy} type="button" aria-label={'Move ' + label + ' to Trash'}
          onClick={() => update({ trashed_at: new Date().toISOString() })}><Trash2 size={14} /></button>
        <button className="wb-handle wb-resize" type="button" aria-label={'Resize ' + label} title="Drag to resize" {...handle(true)}><Maximize2 size={13} /></button>
      </>}
    </footer>
  </article>;
}

export function Whiteboard({ owner, readOnly = false }: { owner: string; readOnly?: boolean }) {
  const [params, setParams] = useSearchParams();
  const selected = params.get('board');
  const [boards, setBoards] = useState<Board[]>();
  const [notes, setNotes] = useState<Note[]>();
  const [revision, setRevision] = useState(0);
  const [form, setForm] = useState<'board' | 'settings' | 'note'>();
  const [opened, setOpened] = useState<Note>();
  const [trash, setTrash] = useState(false);
  const [deletingBoard, setDeletingBoard] = useState<Board>();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [section, setSection] = useState('');
  const [sort, setSort] = useState('newest');
  const [zoom, setZoom] = useState(readOnly ? .85 : 1);
  const [extent, setExtent] = useState({ width: 1900, height: 1200 });
  const [problem, setProblem] = useState('');
  const [undo, setUndo] = useState<(() => Promise<void>)>();
  const [busy, setBusy] = useState(false);
  const viewport = useRef<HTMLDivElement>(null);
  const [boardError, setBoardError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setBoardError('');
    void loadBoards(owner, controller.signal).then((result) => {
      if (!controller.signal.aborted) setBoards(result);
    }).catch((caught: Error) => { if (!controller.signal.aborted) setBoardError(caught.message); });
    return () => controller.abort();
  }, [owner, revision]);
  const activeBoards = (boards ?? []).filter((board) => !board.trashed_at);
  const board = selected ? activeBoards.find((entry) => entry.id === selected) : undefined;
  const boardId = board?.id;
  const [noteError, setNoteError] = useState('');
  useEffect(() => {
    if (!boardId) return;
    const controller = new AbortController();
    setNoteError('');
    void loadNotes(owner, boardId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setNotes(result);
    }).catch((caught: Error) => { if (!controller.signal.aborted) setNoteError(caught.message); });
    return () => controller.abort();
  }, [owner, boardId, revision]);

  function select(id?: string) {
    setNotes(undefined);
    setUndo(undefined);
    setTrash(false);
    setSection('');
    setExtent({ width: 1900, height: 1200 });
    viewport.current?.scrollTo(0, 0);
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (id) next.set('board', id);
      else next.delete('board');
      return next;
    });
  }

  const boardNotes = (notes ?? []).filter((note) => note.board_id === boardId);
  const activeNotes = boardNotes.filter((note) => !note.trashed_at);
  const visible = activeNotes.filter((note) => {
    const query = search.trim().toLowerCase();
    const matches = [note.title, note.body, note.section, ...note.checklist.map((task) => task.text)]
      .some((value) => value.toLowerCase().includes(query));
    const done = note.checklist.length > 0 && note.checklist.every((task) => task.done);
    return matches && (!section || note.section === section) && (
      filter === 'all' || (filter === 'pinned' && note.pinned) || (filter === 'done' && note.kind === 'checklist' && done)
      || (filter === 'open' && note.kind === 'checklist' && !done) || note.kind === filter);
  }).sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || (sort === 'due' ? (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999')
      || (a.due_time ?? '23:59').localeCompare(b.due_time ?? '23:59')
      : sort === 'priority' ? b.priority - a.priority
        : sort === 'oldest' ? a.created_at.localeCompare(b.created_at) : b.created_at.localeCompare(a.created_at)));

  const replaceNote = (saved: Note) => setNotes((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]);
  const replaceBoard = (saved: Board) => setBoards((current) => [...(current ?? []).filter((item) => item.id !== saved.id), saved]
    .sort((a, b) => a.name.localeCompare(b.name)));

  async function mutate(action: () => Promise<void>) {
    setProblem('');
    setBusy(true);
    try { await action(); }
    catch (caught) { setProblem((caught as Error).message); }
    finally { setBusy(false); }
  }

  function update(note: Note, fields: NoteChanges) {
    if (readOnly || busy) return;
    void mutate(async () => {
      const saved = await saveNote(owner, note, fields);
      replaceNote(saved);
      const original = Object.fromEntries(Object.keys(fields).map((key) => [key, note[key as keyof Note]])) as NoteChanges;
      setUndo(() => async () => {
        replaceNote(await saveNote(owner, saved, original));
        setUndo(undefined);
      });
    });
  }

  const width = Math.max(extent.width, ...activeNotes.map((note) => note.x + note.width + 500));
  const height = Math.max(extent.height, ...activeNotes.map((note) => note.y + note.height + 500));
  function grow() {
    const pane = viewport.current;
    if (!pane) return;
    const wider = pane.scrollLeft > 0 && pane.scrollWidth - pane.scrollLeft - pane.clientWidth < 140;
    const taller = pane.scrollTop > 0 && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 140;
    if (wider || taller) setExtent({ width: wider ? width + 1200 : width, height: taller ? height + 900 : height });
  }

  return <section className="wb-page">
    <div className="wb-row wb-toolbar">
      {!readOnly && <Link className="text-button" to={viewPaths['main-dashboard']}>Dashboard</Link>}
      <label className="wb-selector">Board<select aria-label="Board" value={board?.id ?? ''} onChange={(event) => select(event.target.value || undefined)}>
        <option value="">Choose a board</option>{activeBoards.map((entry) => <option value={entry.id} key={entry.id}>{entry.name}</option>)}
      </select></label>
      {!readOnly && <button className="secondary-button" type="button" onClick={() => setForm('board')}><Plus size={16} /> New board</button>}
      {!readOnly && board && <button className="primary-button" type="button" onClick={() => setForm('note')}><Plus size={16} /> Add paper</button>}
      {!readOnly && board && <button className="secondary-button" type="button" aria-label="Board settings" onClick={() => setForm('settings')}><Pencil size={16} /></button>}
      {!readOnly && <button className="secondary-button" type="button" aria-pressed={trash} onClick={() => setTrash(!trash)}><Trash2 size={16} /> Trash</button>}
      {!!undo && <button className="text-button" type="button" disabled={busy} onClick={() => void mutate(undo)}>Undo last action</button>}
      {readOnly && <PhoneReminders owner={owner} />}
    </div>
    {(boardError || noteError || (!deletingBoard && problem)) && <p role="alert" className="form-error">{boardError || noteError || problem} <button className="text-button" onClick={() => { setProblem(''); setRevision((value) => value + 1); }}>Reload board</button></p>}
    {!boards && !boardError && <p role="status">Loading your boards…</p>}
    {trash && !readOnly && <section className="surface-card wb-board-trash">
      <h2>Trash</h2>
      {!boards?.some((entry) => entry.trashed_at) && !boardNotes.some((note) => note.trashed_at) && <p>Trash is empty for this view.</p>}
      {boards?.filter((entry) => entry.trashed_at).map((entry) => <div className="wb-row" key={entry.id}>
        <span>{entry.name} · Board</span><button type="button" className="text-button" disabled={busy} onClick={() => void mutate(async () => {
          replaceBoard(await saveBoard(owner, { name: entry.name, style: entry.style, trashed_at: null }, entry.id));
        })}>Restore board</button><button className="text-button danger" type="button" disabled={busy} onClick={() => {
          setProblem('');
          setDeletingBoard(entry);
        }}>Delete permanently</button>
      </div>)}
      {boardNotes.filter((note) => note.trashed_at).map((note) => <div className="wb-row" key={note.id}>
        <span>{note.title || 'Untitled note'}</span><button type="button" className="text-button" disabled={busy} onClick={() => update(note, { trashed_at: null })}>Restore paper</button>
      </div>)}
    </section>}
    {!board && boards && !trash && <div className="wb-board-library">
      {activeBoards.map((entry) => <button type="button" key={entry.id} className={'wb-board-tile ' + entry.style} onClick={() => select(entry.id)}>
        <StickyNote size={22} /><strong>{entry.name}</strong><small>{entry.style === 'softboard' ? 'Softboard' : 'Whiteboard'}</small>
      </button>)}
      {!activeBoards.length && <p>{readOnly ? 'Create a board on the website to see it here.' : 'Create a whiteboard or softboard to get started.'}</p>}
    </div>}
    {board && !trash && <>
      <div className="wb-row wb-filters">
        <input aria-label="Search notes" placeholder="Search notes and tasks" type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
        <select aria-label="Filter notes" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">All papers</option><option value="note">Notes</option><option value="checklist">Checklists</option>
          <option value="open">Open checklists</option><option value="done">Completed checklists</option><option value="pinned">Pinned</option>
        </select>
        <select aria-label="Filter by section" value={section} onChange={(event) => setSection(event.target.value)}>
          <option value="">All sections</option>{[...new Set([...board.sections, ...activeNotes.map((note) => note.section)].filter(Boolean))].map((item) => <option key={item}>{item}</option>)}
        </select>
        <select aria-label="Sort papers" value={sort} onChange={(event) => setSort(event.target.value)}>
          <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="due">Due date</option><option value="priority">Priority</option>
        </select>
        <select aria-label="Find a paper on the board" value="" disabled={!visible.length} onChange={(event) => {
          const note = visible.find((entry) => entry.id === event.target.value);
          if (note) viewport.current?.scrollTo({ left: Math.max(0, note.x * zoom - 18), top: Math.max(0, note.y * zoom - 18), behavior: 'smooth' });
        }}>
          <option value="">Find a paper…</option>
          {visible.map((note) => <option key={note.id} value={note.id}>{note.pinned ? '★ ' : ''}{note.title || note.body.slice(0, 40) || 'Untitled note'}</option>)}
        </select>
        <div className="wb-zoom" role="group" aria-label="Board zoom">
          <button type="button" aria-label="Zoom out" disabled={zoom <= .25} onClick={() => setZoom(Math.max(.25, zoom - .15))}>−</button>
          <button type="button" aria-label="Reset zoom" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
          <button type="button" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(Math.min(2, zoom + .15))}>+</button>
        </div>
      </div>
      <div ref={viewport} tabIndex={0} role="region" aria-label={board.name + ' board canvas'} className={'wb-viewport ' + board.style} onScroll={grow}>
        {notes && !visible.length && <p className="wb-canvas-empty">{activeNotes.length ? 'No papers match these filters.' : 'This board is empty.'}</p>}
        <div className="wb-extent" style={{ width: width * zoom, height: height * zoom }}>
          <div className="wb-canvas" style={{ width, height, transform: 'scale(' + zoom + ')' }}>
            {visible.map((note) => <Paper key={note.id} note={note} zoom={zoom} viewport={viewport} readOnly={readOnly} busy={busy}
              open={() => setOpened(note)} update={(fields) => update(note, fields)} />)}
          </div>
        </div>
      </div>
      {board.style === 'whiteboard' && <div className="wb-marker-tray" aria-hidden="true"><span /></div>}
      {!readOnly && <button className="text-button danger" type="button" disabled={busy} onClick={() => void mutate(async () => {
        replaceBoard(await saveBoard(owner, { name: board.name, style: board.style, trashed_at: new Date().toISOString() }, board.id));
        select(); setTrash(true);
      })}><Trash2 size={15} /> Move board to Trash</button>}
    </>}
    {!readOnly && (form === 'board' || (form === 'settings' && board)) && <BoardForm board={form === 'settings' ? board : undefined}
      close={() => setForm(undefined)} save={async (fields) => {
        const result = await saveBoard(owner, fields, form === 'settings' ? board?.id : undefined);
        replaceBoard(result);
        if (form === 'board') select(result.id);
      }} />}
    {!readOnly && form === 'note' && board && <NewNoteForm close={() => setForm(undefined)} save={async (fields) => {
      const pane = viewport.current;
      const left = Math.round((pane?.scrollLeft ?? 0) / zoom);
      const top = Math.round((pane?.scrollTop ?? 0) / zoom);
      const stagger = activeNotes.length % 6 * 28;
      const note = await addNote(owner, { ...fields, board_id: board.id, x: Math.min(1_000_000, left + 25 + stagger), y: Math.min(1_000_000, top + 25 + stagger) });
      replaceNote(note);
      setForm(undefined);
      setOpened(note);
    }} />}
    {opened && board && <NoteDialog key={opened.id} owner={owner} note={opened} board={board} readOnly={readOnly}
      close={() => setOpened(undefined)} onSaved={(saved) => { replaceNote(saved); setUndo(undefined); }} />}
    {!readOnly && deletingBoard && <WhiteboardDialog title="Delete board permanently?" close={() => {
      if (!busy) { setProblem(''); setDeletingBoard(undefined); }
    }}>
      <p>This permanently deletes <strong>{deletingBoard.name}</strong> and all its notes, attachments, and reminders. You cannot undo this.</p>
      {problem && <p className="form-error" role="alert">{problem}</p>}
      <footer>
        <button className="secondary-button" type="button" disabled={busy} onClick={() => {
          setProblem('');
          setDeletingBoard(undefined);
        }}>Cancel</button>
        <button className="secondary-button danger" type="button" disabled={busy} onClick={() => void mutate(async () => {
          await deleteTrashedBoard(owner, deletingBoard);
          setBoards((current) => current?.filter((entry) => entry.id !== deletingBoard.id));
          setDeletingBoard(undefined);
        })}>{busy ? 'Deleting…' : 'Delete permanently'}</button>
      </footer>
    </WhiteboardDialog>}
  </section>;
}
