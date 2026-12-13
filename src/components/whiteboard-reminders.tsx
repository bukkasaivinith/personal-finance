
import { useEffect, useState } from 'react';
import { Bell } from 'lucide-react';
import { boardPushEnabled, disableBoardPush, enableBoardPush, reminderPublicKey } from '@/lib/whiteboard-push';

export function PhoneReminders({ owner }: { owner: string }) {
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    let active = true;
    if (reminderPublicKey) void boardPushEnabled(owner).then((value) => { if (active) setEnabled(value); })
      .catch((caught: Error) => { if (active) setMessage(caught.message); });
    return () => { active = false; };
  }, [owner]);
  return <>
    <button className="secondary-button" type="button" disabled={busy} aria-pressed={enabled} onClick={async () => {
      setBusy(true);
      setMessage('');
      try {
        if (!reminderPublicKey) throw new Error('Phone reminders still need to be configured for this website.');
        if (enabled) await disableBoardPush(); else await enableBoardPush(owner);
        setEnabled(!enabled);
      } catch (caught) { setMessage((caught as Error).message); }
      finally { setBusy(false); }
    }}><Bell size={16} /> {enabled ? 'Turn off reminders' : 'Enable phone reminders'}</button>
    {message && <span role="status">{message}</span>}
  </>;
}
