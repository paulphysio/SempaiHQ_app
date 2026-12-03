/*
 * Wallet connection log — every step of connecting / signing with a wallet app (Phantom, Solflare,
 * Seed Vault) is written here so a failure can be read in the app itself, even in a normal APK where
 * console logs can't be seen. Open it from the wallet sheet → "Wallet connection log"; Copy / Share.
 *
 * Saved on the phone right away (Android may close SempaiHQ while the wallet app is on screen, and
 * that is exactly the moment we need to see). Never stores keys, approval tokens or full signatures —
 * only steps, short addresses, error codes and messages.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform, AppState } from 'react-native';

const KEY = 'walletLog:v1';
const MAX = 300;
let entries = [];
let loaded = false;
let saveTimer = null;
const listeners = new Set();
const openers = new Set();

const SECRETISH = /(auth_?token|signature|secret|private|seed|mnemonic|password)/i;
function clean(value, depth = 0) {
  if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  if (value instanceof Error) return { name: value.name, code: value.code, message: clean(value.message) };
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  if (depth > 3) return '…';
  if (Array.isArray(value)) return value.slice(0, 10).map((v) => clean(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRETISH.test(k) ? (v ? '<hidden>' : v) : clean(v, depth + 1);
    return out;
  }
  return String(value);
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { AsyncStorage.setItem(KEY, JSON.stringify(entries)).catch(() => {}); }, 150);
}

export async function loadWalletLog() {
  if (loaded) return entries;
  loaded = true;
  try {
    const saved = JSON.parse((await AsyncStorage.getItem(KEY)) || '[]');
    if (Array.isArray(saved)) entries = [...saved, ...entries].slice(-MAX);
  } catch {}
  return entries;
}

/** Record one step. `data` is optional and is cleaned of anything secret-looking. */
export function wlog(step, data) {
  const e = { t: Date.now(), app: AppState.currentState, step, ...(data !== undefined ? { data: clean(data) } : {}) };
  entries.push(e);
  if (entries.length > MAX) entries = entries.slice(-MAX);
  console.log('[WalletLog]', step, data !== undefined ? JSON.stringify(e.data) : '');
  persist();
  listeners.forEach((fn) => { try { fn(entries); } catch {} });
}

export const getWalletLog = () => entries;
export function clearWalletLog() {
  entries = [];
  persist();
  listeners.forEach((fn) => { try { fn(entries); } catch {} });
}
export function subscribeWalletLog(fn) { listeners.add(fn); return () => listeners.delete(fn); }

/** Plain text for Copy / Share. */
export function formatWalletLog() {
  const head = `SempaiHQ wallet log · ${Platform.OS} ${Platform.Version} · ${new Date().toISOString()}`;
  const lines = entries.map((e) => {
    const t = new Date(e.t);
    const hh = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}.${String(t.getMilliseconds()).padStart(3, '0')}`;
    return `${t.toISOString().slice(0, 10)} ${hh} [${e.app || '?'}] ${e.step}${e.data !== undefined ? ` ${JSON.stringify(e.data)}` : ''}`;
  });
  return [head, ...lines].join('\n');
}

/** Ask the app to show the log (the viewer registers itself). */
export function openWalletLog() { openers.forEach((fn) => { try { fn(); } catch {} }); }
export function onOpenWalletLog(fn) { openers.add(fn); return () => openers.delete(fn); }

// Note when the app goes to the background / comes back — the wallet switch shows up as this.
let lastState = AppState.currentState;
AppState.addEventListener?.('change', (s) => {
  if (s !== lastState && entries.length && Date.now() - entries[entries.length - 1].t < 5 * 60_000) {
    wlog(`app → ${s}`);
  }
  lastState = s;
});
loadWalletLog();
