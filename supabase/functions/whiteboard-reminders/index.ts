
import { createClient } from 'npm:@supabase/supabase-js@2.119.0';
import webpush from 'npm:web-push@3.6.7';

type Reminder = { note_id: string; device_id: string; due_at: string; endpoint: string; p256dh: string; auth_secret: string };

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const token = Deno.env.get('WHITEBOARD_CRON_SECRET');
  if (!token || request.headers.get('Authorization') !== 'Bearer ' + token) return new Response(null, { status: 401 });

  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const publicKey = Deno.env.get('WHITEBOARD_VAPID_PUBLIC_KEY');
  const privateKey = Deno.env.get('WHITEBOARD_VAPID_PRIVATE_KEY');
  const contact = Deno.env.get('WHITEBOARD_VAPID_CONTACT');
  if (!url || !key || !publicKey || !privateKey || !contact) return new Response(null, { status: 503 });

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await db.rpc('claim_whiteboard_reminders');
  if (error) return new Response(null, { status: 503 });

  await Promise.allSettled((data as Reminder[]).map(async (entry) => {
    try {
      await webpush.sendNotification({
        endpoint: entry.endpoint, keys: { p256dh: entry.p256dh, auth: entry.auth_secret },
      }, JSON.stringify({ tag: entry.note_id + ':' + entry.due_at }), {
        vapidDetails: { subject: contact, publicKey, privateKey },
        TTL: 900, timeout: 8000,
      });
    } catch (caught) {
      const status = (caught as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await db.from('whiteboard_push_devices').delete().eq('id', entry.device_id);
      return;
    }
    await db.from('whiteboard_push_delivery').update({ finished: true })
      .eq('note_id', entry.note_id).eq('device_id', entry.device_id).eq('due_at', entry.due_at);
  }));

  return Response.json({ processed: data.length });
});
