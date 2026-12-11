import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock3, X } from 'lucide-react';
import { currentTimeKey, formatTime } from '@/lib/finance';
import './time-picker.css';

function parts(value: string) {
  const [hour, minute] = value.split(':').map(Number);
  return { hour: String(hour % 12 || 12).padStart(2, '0'),
    minute: String(minute || 0).padStart(2, '0'), period: hour >= 12 ? 'PM' : 'AM' };
}

export function TimePicker({ label, value, onChange, disabled = false, clearable = true }: {
  label: string; value: string; onChange: (value: string) => void; disabled?: boolean; clearable?: boolean;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => parts(value || currentTimeKey()));
  const [section, setSection] = useState<'hour' | 'minute'>('hour');
  const [position, setPosition] = useState({ top: 16, left: 16, width: 304, maxHeight: 480 });
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const valid = /^\d{1,2}$/.test(draft.hour) && Number(draft.hour) >= 1 && Number(draft.hour) <= 12
    && /^\d{1,2}$/.test(draft.minute) && Number(draft.minute) <= 59;

  function close(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }

  function show() {
    if (disabled) return;
    setDraft(parts(value || currentTimeKey()));
    setSection('hour');
    setOpen(true);
  }

  function apply() {
    if (!valid) return;
    const hour = Number(draft.hour) % 12 + (draft.period === 'PM' ? 12 : 0);
    const next = `${String(hour).padStart(2, '0')}:${draft.minute.padStart(2, '0')}`;
    // Opening an existing time and pressing Done must not discard its seconds.
    onChange(next === value.slice(0, 5) ? value : next);
    close();
  }

  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation(); setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
      if (event.key === 'Tab' && panel.current) {
        const buttons = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'));
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
      }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', keyboard, true);
    panel.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', keyboard, true);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const bounds = trigger.current?.getBoundingClientRect();
      if (!bounds) return;
      const viewport = window.visualViewport;
      const x = viewport?.offsetLeft ?? 0, y = viewport?.offsetTop ?? 0;
      const vw = viewport?.width ?? window.innerWidth, vh = viewport?.height ?? window.innerHeight;
      const width = Math.min(304, vw - 24);
      const height = Math.min(panel.current?.scrollHeight || 420, vh - 24);
      const below = y + vh - bounds.bottom;
      const above = bounds.top - y;
      const top = below < height + 8 && above > below ? bounds.top - height - 8 : bounds.bottom + 8;
      setPosition({ width, maxHeight: vh - 24,
        left: Math.max(x + 12, Math.min(bounds.left, x + vw - width - 12)),
        top: Math.max(y + 12, Math.min(top, y + vh - height - 12)) });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    window.visualViewport?.addEventListener('resize', place);
    window.visualViewport?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      window.visualViewport?.removeEventListener('resize', place);
      window.visualViewport?.removeEventListener('scroll', place);
    };
  }, [open, section]);

  const choices = section === 'hour' ? Array.from({ length: 12 }, (_, index) => index + 1)
    : Array.from({ length: 12 }, (_, index) => index * 5);

  return <div className="time-picker" ref={root}>
    <span className="time-picker-label" id={`${id}-label`}>{label}</span>
    <button ref={trigger} type="button" className="time-picker-trigger" aria-labelledby={`${id}-label`}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? `${id}-panel` : undefined}
      disabled={disabled} onClick={() => open ? close() : show()}>
      <span>{value ? formatTime(value) : 'Choose a time'}</span><Clock3 size={17} aria-hidden="true" />
    </button>
    {open ? createPortal(<div ref={panel} id={`${id}-panel`} role="dialog" aria-modal="true" aria-label={`${label} picker`}
      className="time-picker-panel" style={position} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
        event.preventDefault(); event.stopPropagation(); apply();
      } }}>
      <div className="time-picker-heading"><div><Clock3 size={18} aria-hidden="true" /><h3>Choose time</h3></div>
        <button type="button" className="time-picker-close" aria-label="Close time picker" onClick={() => close()}><X size={17} /></button></div>
      <div className="time-picker-display">
        <label>Hour<input aria-label="Hour" type="text" inputMode="numeric" maxLength={2} value={draft.hour}
          onFocus={(event) => { event.target.select(); setSection('hour'); }}
          onChange={(event) => { if (/^\d{0,2}$/.test(event.target.value)) setDraft({ ...draft, hour: event.target.value }); }} /></label>
        <span aria-hidden="true">:</span>
        <label>Minute<input aria-label="Minute" type="text" inputMode="numeric" maxLength={2} value={draft.minute}
          onFocus={(event) => { event.target.select(); setSection('minute'); }}
          onChange={(event) => { if (/^\d{0,2}$/.test(event.target.value)) setDraft({ ...draft, minute: event.target.value }); }} /></label>
        <div className="time-picker-period" role="group" aria-label="AM or PM">{['AM', 'PM'].map((period) =>
          <button type="button" key={period} aria-pressed={draft.period === period} onClick={() => setDraft({ ...draft, period })}>{period}</button>)}</div>
      </div>
      <div className="time-picker-tabs" role="group" aria-label="Time selection">
        <button type="button" aria-pressed={section === 'hour'} onClick={() => setSection('hour')}>Hours</button>
        <button type="button" aria-pressed={section === 'minute'} onClick={() => setSection('minute')}>Minutes</button>
      </div>
      <div className="time-picker-options" role="group" aria-label={section === 'hour' ? 'Choose hour' : 'Choose minute'}>
        {choices.map((choice) => <button type="button" key={choice} aria-label={`${section === 'hour' ? 'Hour' : 'Minute'} ${String(choice).padStart(2, '0')}`}
          aria-pressed={Number(draft[section]) === choice && draft[section] !== ''}
          onClick={() => { setDraft({ ...draft, [section]: String(choice).padStart(2, '0') }); if (section === 'hour') setSection('minute'); }}>
          {String(choice).padStart(2, '0')}
        </button>)}
      </div>
      {!valid ? <p className="time-picker-hint" role="status">Use hours 1–12 and minutes 00–59.</p>
        : <p className="time-picker-hint">Type minutes for an exact time.</p>}
      <div className="time-picker-footer">
        {clearable ? <button type="button" className="text-button" onClick={() => { onChange(''); close(); }}>Clear</button> : <span />}
        <button type="button" className="text-button" onClick={() => setDraft(parts(currentTimeKey()))}>Now</button>
        <button type="button" className="primary-button" disabled={!valid} onClick={apply}>Done</button>
      </div>
    </div>, document.body) : null}
  </div>;
}
