import { useEffect, useState } from 'react';
import { supabase } from '../services/supabaseClient';

/*
 * How people are shown to other people: by their username (the profile name). Someone without a username
 * shows as their shortened wallet ("7xKX…9fQ2"); a full wallet address is never shown.
 */
const B58_FULL = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const B58_SHORT = /^(?:Reader\s+)?[1-9A-HJ-NP-Za-km-z]{3,8}\s*(?:…|\.\.\.)\s*[1-9A-HJ-NP-Za-km-z]{3,8}$/;
const B58_SHORT_CAP = /^(?:Reader\s+)?([1-9A-HJ-NP-Za-km-z]{3,8})\s*(?:…|\.\.\.)\s*([1-9A-HJ-NP-Za-km-z]{3,8})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// SempaiHQ's own treasury wallet is shown by name, never as an address
export const TREASURY_WALLET = '71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD';
export const TREASURY_NAME = 'Treasury 01';
export const isTreasury = (w) => String(w || '').trim() === TREASURY_WALLET;

/** "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU" → "7xKX…gAsU" (the treasury → "Treasury 01"). */
export const shortAddress = (w) => {
  const t = String(w || '').trim();
  if (t === TREASURY_WALLET) return TREASURY_NAME;
  return t.length > 12 ? `${t.slice(0, 4)}…${t.slice(-4)}` : t;
};

// An address-like value in its short form, or null when it isn't one.
const asShort = (s) => {
  const t = String(s || '').trim();
  if (B58_FULL.test(t)) return shortAddress(t);
  const m = t.match(B58_SHORT_CAP);
  return m ? `${m[1]}…${m[2]}` : null;
};

/** True for a wallet address, or a shortened one like "7xKX…9fQ2". */
export const looksLikeAddress = (s) => {
  const t = String(s || '').trim();
  return B58_FULL.test(t) || B58_SHORT.test(t);
};

/** Shortens full wallet addresses written inside a sentence ("sent to 7xKXtg…sU" → "sent to 7xKX…gAsU"). */
export function scrubAddresses(text) {
  if (!text) return text;
  return String(text).replace(/(^|[^1-9A-HJ-NP-Za-km-z])([1-9A-HJ-NP-Za-km-z]{32,44})(?![1-9A-HJ-NP-Za-km-z])/g, (m, pre, w) => `${pre}${shortAddress(w)}`);
}

/**
 * The name to show for a user object ({ name, wallet_address }) or a raw name string.
 * No username → the shortened wallet (from the object, or a wallet passed as the fallback) → the fallback text.
 * An address stored as the name ("Reader 7xKX…9fQ2" or a full address) shows shortened.
 */
export function publicName(u, fallback = 'Reader') {
  const obj = u && typeof u === 'object' ? u : null;
  const raw = obj ? obj.name || obj.username || obj.display_name || '' : u || '';
  const n = String(raw).trim();
  if (n && !UUID.test(n)) return asShort(n) || n;
  const w = obj && (obj.wallet_address || obj.walletAddress || obj.wallet || obj.address);
  if (w && B58_FULL.test(String(w).trim())) return shortAddress(w);
  return asShort(fallback) || fallback;
}

const cache = new Map(); // key (wallet or user id) -> { name, image, id } | null (looked up, not a user)

/**
 * Names for many wallet addresses and/or account ids at once.
 * Resolves to { [key]: { id, name, image } } for the keys that belong to an account (others are left out).
 */
export async function namesFor(keys) {
  const list = [...new Set((keys || []).filter(Boolean).map(String))];
  const todo = list.filter((k) => !cache.has(k));
  const ids = todo.filter((k) => UUID.test(k));
  const wallets = todo.filter((k) => !UUID.test(k) && B58_FULL.test(k));
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data } = await supabase.from('users').select('id, name, image, wallet_address').in('id', ids.slice(i, i + 100));
      (data || []).forEach((u) => cache.set(u.id, { id: u.id, name: publicName(u), image: u.image || null }));
    }
    for (let i = 0; i < wallets.length; i += 100) {
      const chunk = wallets.slice(i, i + 100);
      const { data } = await supabase.from('users').select('id, name, image, wallet_address').in('wallet_address', chunk);
      (data || []).forEach((u) => cache.set(u.wallet_address, { id: u.id, name: publicName(u, u.wallet_address), image: u.image || null }));
      // linked wallets (a second wallet on the same account), where readable
      const missing = chunk.filter((w) => !cache.has(w));
      if (missing.length) {
        const { data: links } = await supabase.from('user_wallets').select('address, user_id').in('address', missing);
        const uids = [...new Set((links || []).map((l) => l.user_id))];
        if (uids.length) {
          const { data: us } = await supabase.from('users').select('id, name, image').in('id', uids);
          const byId = Object.fromEntries((us || []).map((u) => [u.id, u]));
          (links || []).forEach((l) => {
            const u = byId[l.user_id];
            if (u) cache.set(l.address, { id: u.id, name: publicName(u, l.address), image: u.image || null });
          });
        }
      }
    }
  } catch {
    // keep what we have; unknown keys stay unknown
  }
  todo.forEach((k) => { if (!cache.has(k)) cache.set(k, null); });
  const out = {};
  list.forEach((k) => { if (cache.get(k)) out[k] = cache.get(k); });
  return out;
}

/** Name for one wallet / account id (the shortened wallet, or the fallback, when it isn't anyone's). */
export async function nameFor(key, fallback = 'Reader') {
  if (!key) return fallback;
  const found = await namesFor([key]);
  return found[key]?.name || (B58_FULL.test(String(key)) ? shortAddress(key) : fallback);
}

/** Whether the signed-in account is a superuser (admin). False until known. */
export function useIsSuperuser() {
  const [is, setIs] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = async () => {
      try {
        const { data: s } = await supabase.auth.getSession();
        const uid = s?.session?.user?.id;
        if (!uid) { if (alive) setIs(false); return; }
        const { data } = await supabase.from('users').select('"isSuperuser"').eq('id', uid).maybeSingle();
        if (alive) setIs(!!data?.isSuperuser);
      } catch {
        if (alive) setIs(false);
      }
    };
    check();
    const { data: sub } = supabase.auth.onAuthStateChange(() => check());
    return () => { alive = false; sub?.subscription?.unsubscribe(); };
  }, []);
  return is;
}
