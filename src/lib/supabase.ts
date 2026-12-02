import { createClient } from '@supabase/supabase-js';
import { isFinancePhoneApp } from '@/lib/phone-runtime';

// A finance session survives refreshes in this browser tab but not closing the tab
// or browser. This is deliberately more private than the Supabase default
// localStorage session and avoids storing the session on shared devices.
const storage = isFinancePhoneApp ? window.localStorage : window.sessionStorage;
const authStorage = {
  getItem: (key: string) => storage.getItem(key),
  setItem: (key: string, value: string) => storage.setItem(key, value),
  removeItem: (key: string) => storage.removeItem(key),
};

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const authStorageKey = 'sb-' + new URL(supabaseUrl).hostname.split('.')[0] + '-auth-token' + (isFinancePhoneApp ? '-phone' : '');

export const supabase = createClient(supabaseUrl, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
  auth: {
    storage: authStorage,
    storageKey: authStorageKey,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export function isFinanceTabSession(accessToken: string | null): boolean {
  const stored = authStorage.getItem(authStorageKey);
  if (!stored) return accessToken === null;
  try {
    return JSON.parse(stored)?.access_token === accessToken;
  } catch {
    return false;
  }
}

export function clearFinanceTabSession(): void {
  for (const suffix of ['', '-user', '-code-verifier']) authStorage.removeItem(authStorageKey + suffix);
}
