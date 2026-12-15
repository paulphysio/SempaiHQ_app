// services/paymentPin.js
// 4-digit payment PIN (Opay-style) for the SempaiHQ wallet: confirms payments — Kaiji, unlocks, tips,
// sends — instead of typing the long wallet password each time. Kept on this phone only (secure
// storage), per wallet, salted and hashed. 5 wrong tries lock it until the wallet password is entered.
// The wallet password (and the 12 recovery words) stay the way to recover — the PIN never replaces them.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';

export const PIN_LENGTH = 4;
export const MAX_TRIES = 5;
// The browser version can't keep a PIN between visits, so it keeps using the password.
export const pinSupported = Platform.OS !== 'web';

// Handed to the wallet's signing functions after a correct PIN (or a password checked here):
// a private object, so nothing outside this flow can produce it.
export const PIN_PASS = Object.freeze({ verifiedBy: 'payment-pin' });

const keyFor = (wallet) => `payPin_${String(wallet || '').replace(/[^A-Za-z0-9]/g, '')}`;
const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const hashOf = (salt, pin) => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, `sempaihq-pin:${salt}:${pin}`);

async function read(wallet) {
  if (!pinSupported || !wallet) return null;
  try {
    const s = await SecureStore.getItemAsync(keyFor(wallet));
    return s ? JSON.parse(s) : null;
  } catch {
    return null;
  }
}
const write = (wallet, v) => SecureStore.setItemAsync(keyFor(wallet), JSON.stringify(v));

/** { set, locked, left } for this wallet on this phone. */
export async function pinState(wallet) {
  const p = await read(wallet);
  if (!p?.hash) return { set: false, locked: false, left: MAX_TRIES };
  const left = Math.max(0, MAX_TRIES - (p.fails || 0));
  return { set: true, locked: left === 0, left };
}

export async function setPin(wallet, pin) {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(String(pin))) throw new Error(`The PIN must be ${PIN_LENGTH} digits.`);
  const salt = toHex(Crypto.getRandomBytes(16));
  await write(wallet, { v: 1, salt, hash: await hashOf(salt, pin), fails: 0 });
}

/** { ok, left, locked } — every wrong PIN counts; a right one resets the count. */
export async function checkPin(wallet, pin) {
  const p = await read(wallet);
  if (!p?.hash) return { ok: false, left: 0, locked: true };
  if ((p.fails || 0) >= MAX_TRIES) return { ok: false, left: 0, locked: true };
  const ok = (await hashOf(p.salt, pin)) === p.hash;
  const fails = ok ? 0 : (p.fails || 0) + 1;
  await write(wallet, { ...p, fails });
  const left = Math.max(0, MAX_TRIES - fails);
  return { ok, left, locked: left === 0 };
}

export async function clearPin(wallet) {
  if (!pinSupported || !wallet) return;
  try { await SecureStore.deleteItemAsync(keyFor(wallet)); } catch {}
}
