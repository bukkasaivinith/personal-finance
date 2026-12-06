import { createClient } from 'npm:@supabase/supabase-js@2.119.0';

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};
const url = Deno.env.get('SUPABASE_URL')!;
const publicKey = Deno.env.get('SUPABASE_ANON_KEY')!;
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const auth = { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false };
const service = createClient(url, serviceKey, { auth });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const passwordSymbols = "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~";

function respond(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return respond({ error: 'Unsupported request.' }, 405);

  try {
    const authorization = request.headers.get('authorization') ?? '';
    if (!authorization.startsWith('Bearer ')) return respond({ error: 'Sign in again.' }, 401);
    const caller = createClient(url, publicKey, { auth, global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: authError } = await caller.auth.getUser(authorization.slice(7));
    if (authError || !user?.email) return respond({ error: 'Sign in again.' }, 401);

    const body = await request.json().catch(() => null);
    if (body?.action === 'issue' && typeof body.requestId === 'string' && uuid.test(body.requestId)) {
      const { data, error } = await caller.rpc('list_finance_password_reset_requests', { p_request_id: body.requestId });
      if (error?.code === '42501') return respond({ error: 'Administrator access is required.' }, 403);
      if (error) return respond({ error: 'Could not load the reset request.' }, 500);
      const target = data?.[0];
      if (!target || target.user_id === user.id) return respond({ error: 'This reset request is unavailable.' }, 409);

      const random = crypto.getRandomValues(new Uint8Array(24));
      const password = 'A7!' + Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
      const { error: updateError } = await service.auth.admin.updateUserById(target.user_id, {
        password,
        app_metadata: { finance_password_reset_command: { action: 'issue', request_id: target.id } },
      });
      if (updateError) return respond({ error: 'Could not set the temporary password. Refresh the reset requests and try again.' }, 409);
      return respond({ password });
    }

    if (body?.action === 'complete' && typeof body.currentPassword === 'string' && typeof body.newPassword === 'string') {
      const { currentPassword, newPassword } = body;
      if (!currentPassword || currentPassword.length > 128
        || [...newPassword].length < 6 || new TextEncoder().encode(newPassword).length > 72
        || !/[0-9]/.test(newPassword) || ![...newPassword].some((symbol) => passwordSymbols.includes(symbol))
        || currentPassword === newPassword) {
        return respond({ error: 'Choose a different password with at least 6 characters, a number, and a symbol.' }, 400);
      }

      const { data, error } = await caller.rpc('get_finance_temporary_password');
      if (error) return respond({ error: 'Could not verify the password reset.' }, 500);
      const reset = data?.[0];
      if (!reset || reset.expired) return respond({ error: 'Request a new temporary password.' }, 409);

      const verification = createClient(url, publicKey, { auth });
      const verified = await verification.auth.signInWithPassword({ email: user.email, password: currentPassword });
      if (verified.error?.status === 429) return respond({ error: 'Too many attempts. Please try again later.' }, 429);
      if (verified.error || verified.data.user?.id !== user.id) {
        return respond({ error: 'Could not verify the temporary password.' }, 403);
      }
      try {
        const { error: updateError } = await service.auth.admin.updateUserById(user.id, {
          password: newPassword,
          app_metadata: { finance_password_reset_command: { action: 'complete', request_id: reset.request_id } },
        });
        if (updateError?.code === 'weak_password') return respond({ error: 'Choose a stronger new password.' }, 400);
        if (updateError) return respond({ error: 'Could not change the password. Please try again.' }, 409);
        return respond({ updated: true });
      } finally {
        await verification.auth.signOut({ scope: 'local' }).catch(() => {});
      }
    }

    return respond({ error: 'Invalid password reset request.' }, 400);
  } catch {
    return respond({ error: 'Password recovery is unavailable. Please try again.' }, 500);
  }
});
