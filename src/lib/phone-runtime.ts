export const isFinancePhoneApp =
  window.matchMedia('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true;

const deviceKeyName = 'finance-companion-device-v1';

export function financePhoneDeviceKey(): string {
  const existing = window.localStorage.getItem(deviceKeyName);
  if (existing && /^[a-f0-9]{64}$/.test(existing)) return existing;
  const key = Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) =>
    byte.toString(16).padStart(2, '0')).join('');
  window.localStorage.setItem(deviceKeyName, key);
  return key;
}
