
import { supabase } from '@/lib/supabase';

export const reminderPublicKey = import.meta.env.VITE_WHITEBOARD_VAPID_PUBLIC_KEY as string | undefined;

export async function currentPushSubscription() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return null;
  const worker = await navigator.serviceWorker.getRegistration();
  return worker?.pushManager.getSubscription() ?? null;
}

export async function enableBoardPush(owner: string) {
  if (!reminderPublicKey || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Phone reminders are unavailable on this device.');
  }
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Allow notifications in your phone settings to receive reminders.');
  const worker = await navigator.serviceWorker.getRegistration();
  if (!worker?.active) throw new Error('Reopen the installed app and try enabling reminders again.');
  const subscription = await worker.pushManager.getSubscription()
    ?? await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: reminderPublicKey });
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) throw new Error('This device did not provide notification credentials.');
  const { error } = await supabase.from('whiteboard_push_devices').upsert({
    user_id: owner, endpoint, p256dh: keys.p256dh, auth_secret: keys.auth,
  }, { onConflict: 'endpoint' }).select('id').single();
  if (error) throw new Error('Could not register this device for reminders.');
}

export async function boardPushEnabled(owner: string) {
  const subscription = await currentPushSubscription();
  if (!subscription) return false;
  const { data, error } = await supabase.from('whiteboard_push_devices').select('id')
    .eq('endpoint', subscription.endpoint).eq('user_id', owner).maybeSingle();
  if (error) throw new Error('Could not check notification settings.');
  return !!data;
}

export async function disableBoardPush() {
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  const [unsubscribed, { data, error }] = await Promise.all([
    subscription.unsubscribe(),
    supabase.from('whiteboard_push_devices').delete().eq('endpoint', subscription.endpoint)
      .select('id').abortSignal(AbortSignal.timeout(3500)),
  ]);
  if (!unsubscribed && (error || !data?.length) && await currentPushSubscription()) {
    throw new Error('Could not turn off notifications for this device.');
  }
}
