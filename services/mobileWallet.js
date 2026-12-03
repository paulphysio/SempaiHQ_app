/*
 * Solana Mobile Wallet Adapter (MWA): Seeker's built-in wallet (Seed Vault) and any Android wallet
 * that supports it (Phantom, Solflare, Backpack…). The key never leaves the wallet app: we ask it to
 * approve a sign-in, a message or a transaction and it shows its own confirm screen.
 *
 * Startup safety: the MWA library grabs its native module the moment it loads and throws when the
 * module is missing (every APK before the December 2026 build). So it is only ever required inside
 * functions, after isMwaAvailable() said yes — never imported at the top of a file.
 *
 * Web app (app.sempaihq.com): the same flows run through a browser wallet instead — the Phantom,
 * Solflare or Backpack extension, or those apps' own in-app browsers.
 */
import { Platform, NativeModules, TurboModuleRegistry } from 'react-native';
import { PublicKey, Transaction, VersionedTransaction } from '@solana/web3.js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Buffer } from 'buffer';
import bs58 from 'bs58';
import nacl from 'tweetnacl';
import { supabase } from './supabaseClient';
import { readerAction } from './readerActions';
import { checkWalletAccount, HIJACKED_MESSAGE } from '../utils/walletHealth';
import { wlog } from './walletLog';

const NATIVE_NAME = 'SolanaMobileWalletAdapter';
const STORE_KEY = 'mwaWallet'; // { address, authToken, walletName } — the token is not a secret key
// www, not the bare domain: sempaihq.com redirects to www, and www/.well-known/assetlinks.json is what
// vouches for this app (package + signing certificate). Wallets that check the app's identity
// (Phantom hangs on a sign-in message when they don't line up) must see the same address everywhere.
// The sign-in address must also be allowed in Supabase Auth → URL configuration.
// www: the bare sempaihq.com redirects there, and wallets that verify the app (Seed Vault, Solana
// Mobile's test wallet: "verification failed") fetch /.well-known/assetlinks.json WITHOUT following
// redirects. www serves it directly and it names this app's package + signing certificate.
// (Phantom hung with www — irrelevant now: wallet apps are Seeker-only.) Must be allowed in
// Supabase → Authentication → URL Configuration → Redirect URLs (https://www.sempaihq.com/**).
export const SIGN_IN_URL = 'https://www.sempaihq.com';
const IDENTITY = { name: 'SempaiHQ', uri: 'https://www.sempaihq.com', icon: 'favicon.ico' };
const CHAIN = 'solana:mainnet';

/** Does this APK include the native MWA module? (false on web, iOS and older APKs) */
export function isMwaAvailable() {
  if (Platform.OS !== 'android') return false;
  try {
    return !!(TurboModuleRegistry?.get?.(NATIVE_NAME) || NativeModules?.[NATIVE_NAME]);
  } catch {
    return false;
  }
}

/** Solana Mobile phone (Seeker, or the older Saga). */
export function isSeekerDevice() {
  if (Platform.OS !== 'android') return false;
  const c = Platform.constants || {};
  return /seeker|saga|solana ?mobile|solanamobile/i.test(`${c.Model || ''} ${c.Brand || ''} ${c.Manufacturer || ''}`);
}

/** Browser wallet injected into the page (web app only). */
function browserWallet() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const w = window;
  return w.phantom?.solana || w.solflare || w.backpack?.solana || (w.solana?.connect ? w.solana : null) || null;
}
export const isBrowserWalletAvailable = () => !!browserWallet();

/*
 * Can this device use an outside wallet?  Seeker only (Dec 2026 decision).
 * Everyone else uses the SempaiHQ wallet built into the app: Phantom & co on Android were too
 * unreliable over the wallet-app connection (stuck second screens, refused approvals), and much of the
 * reading history is stored by wallet address, so swapping wallet apps around leaves it behind.
 * Development builds (__DEV__) also allow other wallet apps, so the Seeker flows can be tested with
 * Solana Mobile's test wallet ("fakewallet") on an ordinary Android phone.
 */
const ALLOW_TEST_WALLET_APPS = typeof __DEV__ !== 'undefined' && __DEV__;
export const isWalletAppAvailable = () => isMwaAvailable() && (isSeekerDevice() || ALLOW_TEST_WALLET_APPS);

const lib = () => require('@solana-mobile/mobile-wallet-adapter-protocol-web3js');

const toBase58 = (b64) => new PublicKey(Buffer.from(b64, 'base64')).toBase58();

export async function loadMwaWallet() {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return v?.address ? v : null;
  } catch {
    return null;
  }
}
export async function forgetMwaWallet() {
  try { await AsyncStorage.removeItem(STORE_KEY); } catch {}
}
async function saveMwaWallet(v) {
  try { await AsyncStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch {}
}

/** Friendlier words for the wallet's errors. */
function friendly(err) {
  const msg = String(err?.message || err || '');
  const code = err?.code;
  if (code === 'ERROR_WALLET_NOT_FOUND' || /not.?found|no.*wallet|ActivityNotFound/i.test(msg)) {
    return new Error('No Solana wallet app found on this phone. Install Phantom or Solflare, or use Seed Vault on Seeker.');
  }
  if (isClosedByWallet(err)) {
    return new Error("Your wallet app closed without answering. Open it, make sure it's unlocked and up to date, then try again.");
  }
  if (code === 4001 || /declin|reject|cancel|denied/i.test(msg)) return new Error('Cancelled in your wallet');
  if (/session|closed|timed? ?out/i.test(msg)) return new Error('The wallet closed before finishing. Please try again.');
  if (/locked/i.test(msg)) return new Error('Unlock your wallet and try again');
  // Phantom & co: the extension's background worker lost contact ("disconnected port") → -32603.
  if (code === -32603 || /unexpected error|disconnected port|service worker/i.test(msg)) {
    return new Error('Your wallet extension lost connection. Unlock it, reload this page and try again.');
  }
  // Keep the wallet's own code so a report tells us exactly what failed (e.g. Phantom -32603).
  const e = new Error(`${msg || 'Wallet request failed'}${code != null ? ` (wallet code ${code})` : ''}`);
  e.code = code;
  return e;
}

/**
 * Open a wallet session. Re-uses the saved approval when there is one, so returning users only
 * see the wallet's confirm screen, not the "connect" prompt again.
 */
const log = (step, data) => wlog(step, data);
const short = (a) => (a ? `${String(a).slice(0, 4)}…${String(a).slice(-4)}` : null);
const errInfo = (e) => ({ name: e?.name, code: e?.code, message: e?.message, cause: e?.cause?.message, stack: String(e?.stack || '').split('\n').slice(0, 3).join(' | ') });
// The wallet closing the connection on its own (CancellationException) is NOT the person cancelling.
const isClosedByWallet = (e) => /CancellationException|session.*closed|ERROR_SESSION_CLOSED/i.test(String(e?.message || e?.name || e));
const isCancel = (e) => !isClosedByWallet(e) && (e?.code === 4001 || /declin|reject|cancel|denied/i.test(String(e?.message || e)));

/*
 * One wallet visit. `work` gets (wallet, account, info, auth) and does all its signing in the same
 * visit — wallets (Solflare especially) often fail when the app reopens them right after closing.
 *  · fresh: true  → a new approval (connect / sign-in). A saved approval belongs to whichever wallet
 *                   made it; handing Phantom's token to Solflare makes Solflare refuse to connect.
 *  · otherwise    → re-use the saved approval so returning users only see the confirm screen; if the
 *                   wallet refuses it, open a new visit without it (a failed authorize usually ends
 *                   the visit, so retrying inside it doesn't work).
 *  · signInPayload → the wallet's own "Sign in with Solana" screen (MWA 2.0).
 */
// One wallet visit at a time: a second tap while the wallet is open used to start a second
// connection that fought the first (and both failed).
let openVisit = null;
async function session(work, opts = {}) {
  if (openVisit) {
    wlog(`${opts.label || 'wallet'}: ignored — a wallet request is already open`, { since: openVisit.label });
    throw new Error('Your wallet app is already open — finish there first.');
  }
  openVisit = { label: opts.label || 'wallet', at: Date.now() };
  try {
    return await sessionOnce(work, opts);
  } finally {
    openVisit = null;
  }
}

async function sessionOnce(work, { expectAddress, fresh = false, signInPayload, label = 'wallet' } = {}) {
  const available = isMwaAvailable();
  log(`${label}: start`, { mwaAvailable: available, fresh, signInRequest: !!signInPayload, expect: short(expectAddress) });
  if (!available) throw new Error('Wallet connect needs the latest SempaiHQ app');
  let transact;
  try {
    ({ transact } = lib());
  } catch (e) {
    log(`${label}: wallet library failed to load`, errInfo(e));
    throw new Error('Wallet connect isn’t available in this version of the app');
  }
  const saved = fresh ? null : await loadMwaWallet();
  if (saved) log(`${label}: saved approval found`, { wallet: saved.walletName, address: short(saved.address), hasToken: !!saved.authToken });
  let authorized = false;
  let visitNo = 0;
  // approveOnly: just the Connect screen (gets a fresh approval), no work in this visit.
  const visit = (token, payload, { approveOnly = false } = {}) => {
    visitNo += 1;
    const n = visitNo;
    log(`${label}: opening wallet app (visit ${n})`, { savedApproval: !!token, signInRequest: !!payload, approveOnly });
    const t0 = Date.now();
    return transact(async (w) => {
      log(`${label}: wallet app connected (visit ${n})`, { afterMs: Date.now() - t0 });
      let auth;
      if (token) {
        // Re-use the approval silently. MWA 2 wallets take it via authorize(auth_token); Phantom refused
        // that (wallet log, 2 Dec 2026: "-1/authorization request failed"), so also try the older
        // reauthorize — in the same visit, no screen either way.
        log(`${label}: re-using saved approval (authorize)`);
        try {
          auth = await w.authorize({ chain: CHAIN, identity: IDENTITY, auth_token: token });
          log(`${label}: saved approval ✓ accepted (authorize)`);
        } catch (e1) {
          log(`${label}: saved approval refused by authorize`, errInfo(e1));
          if (typeof w.reauthorize === 'function') {
            try {
              auth = await w.reauthorize({ auth_token: token, identity: IDENTITY });
              log(`${label}: saved approval ✓ accepted (reauthorize)`);
            } catch (e2) {
              log(`${label}: saved approval refused by reauthorize too`, errInfo(e2));
            }
          }
          if (!auth) throw Object.assign(new Error('TOKEN_REFUSED'), { code: 'TOKEN_REFUSED' });
        }
      } else {
        log(`${label}: authorize → sent (Connect screen)`, { chain: CHAIN, identity: IDENTITY, signInRequest: payload ? { domain: payload.domain, uri: payload.uri } : null });
        try {
          auth = await w.authorize({ chain: CHAIN, identity: IDENTITY, ...(payload ? { sign_in_payload: payload } : {}) });
        } catch (e) {
          log(`${label}: authorize ✗ refused`, errInfo(e));
          throw e;
        }
      }
      authorized = true;
      const accounts = (auth.accounts || []).map((a) => ({ ...a, b58: toBase58(a.address) }));
      log(`${label}: authorize ✓ approved`, {
        wallet: auth.wallet_uri_base || null,
        accounts: accounts.map((a) => ({ address: short(a.b58), label: a.label || null, chains: a.chains || null })),
        signInResult: !!auth.sign_in_result,
        tookMs: Date.now() - t0,
      });
      const account = (expectAddress && accounts.find((a) => a.b58 === expectAddress)) || accounts[0];
      if (!account) throw new Error('Your wallet did not share an account');
      if (expectAddress && account.b58 !== expectAddress) {
        log(`${label}: wrong account in wallet`, { expected: short(expectAddress), got: short(account.b58) });
        throw new Error(`Switch your wallet to ${expectAddress.slice(0, 4)}…${expectAddress.slice(-4)} and try again`);
      }
      const info = { address: account.b58, authToken: auth.auth_token || token, walletName: auth.wallet_uri_base || account.label || 'Wallet' };
      if (approveOnly) {
        await saveMwaWallet(info);
        log(`${label}: fresh approval saved — closing this visit (visit ${n})`);
        return info;
      }
      // Send the request straight away; save the approval while the wallet shows it.
      log(`${label}: working inside wallet app`, { address: short(account.b58) });
      const saving = saveMwaWallet(info);
      const out = await work(w, account, info, auth);
      await saving;
      log(`${label}: done inside wallet app, closing (visit ${n})`, { tookMs: Date.now() - t0 });
      return out;
    }).then(
      (out) => { log(`${label}: wallet app closed (visit ${n})`, { totalMs: Date.now() - t0 }); return out; },
      (e) => { log(`${label}: wallet visit ${n} ended with error`, { ...errInfo(e), totalMs: Date.now() - t0 }); throw e; },
    );
  };
  try {
    try {
      return await visit(saved?.authToken, signInPayload);
    } catch (e) {
      if (isCancel(e)) throw e;
      if (!authorized && e?.code === 'TOKEN_REFUSED') {
        // Phantom handles ONE screen per visit reliably; a request right after an interactive Connect
        // in the same visit got stuck (wallet log, 2 Dec 2026). So: a Connect-only visit for a fresh
        // approval, then a second visit that re-uses it silently and shows only the request.
        log(`${label}: wallet wants a fresh Connect — Connect first, then the request in its own visit`);
        await visit(null, null, { approveOnly: true });
        const renewed = await loadMwaWallet();
        authorized = false;
        try {
          return await visit(renewed?.authToken, null);
        } catch (e2) {
          if (isCancel(e2) || e2?.code !== 'TOKEN_REFUSED') throw e2;
          // The wallet won't re-use even a brand-new approval: last resort, both in one visit.
          log(`${label}: wallet refused its brand-new approval too — Connect + request in one visit`);
          authorized = false;
          return await visit(null, null);
        }
      }
      // "Sign in with Solana" request refused (some wallet versions don't support it) → plain approval.
      if (!authorized && signInPayload) {
        log(`${label}: retrying with a plain approval`, { hadSignInRequest: true });
        return await visit(null, null);
      }
      throw e;
    }
  } catch (e) {
    log(`${label}: failed`, errInfo(e));
    throw friendly(e);
  }
}

async function connectBrowser(expectAddress) {
  const p = browserWallet();
  if (!p) throw new Error('No Solana wallet found in this browser. Install Phantom or Solflare and reload.');
  try {
    if (!p.publicKey || !p.isConnected) await p.connect();
  } catch (e) {
    throw friendly(e);
  }
  const address = p.publicKey?.toBase58?.() || String(p.publicKey || '');
  if (!address) throw new Error('Your wallet did not share an account');
  if (expectAddress && address !== expectAddress) {
    throw new Error(`Switch your wallet to ${expectAddress.slice(0, 4)}…${expectAddress.slice(-4)} and try again`);
  }
  await saveMwaWallet({ address, kind: 'browser', walletName: p.isPhantom ? 'Phantom' : p.isSolflare ? 'Solflare' : 'Browser wallet' });
  return { p, address };
}

async function browserSignBytes(p, address, message) {
  let out;
  try { out = await p.signMessage(message, 'utf8'); } catch (e) { throw friendly(e); }
  const sig = out instanceof Uint8Array ? out : new Uint8Array(out?.signature || []);
  if (sig.length !== 64 || !nacl.sign.detached.verify(message, sig, bs58.decode(address))) throw new Error('Wallet signature did not check out');
  return sig;
}

/** MWA returns either the 64-byte signature or message+signature; give back just the signature. */
function signatureOf(signed, message) {
  const bytes = signed instanceof Uint8Array ? signed : new Uint8Array(signed || []);
  if (bytes.length === 64) return bytes;
  if (bytes.length === message.length + 64) return bytes.slice(message.length);
  throw new Error('Wallet returned an unexpected signature');
}

async function signBytes(w, account, message) {
  log('sign message → sent to wallet', { bytes: message.length, preview: new TextDecoder().decode(message.slice(0, 60)) });
  let signed;
  try {
    [signed] = await w.signMessages({ addresses: [account.address], payloads: [message] });
  } catch (e) {
    log('sign message ✗ wallet refused', errInfo(e));
    throw e;
  }
  const sig = signatureOf(signed, message);
  const ok = nacl.sign.detached.verify(message, sig, bs58.decode(account.b58));
  log(ok ? 'sign message ✓ signed and checked' : 'sign message ✗ signature did not check out', { returnedBytes: signed?.length });
  if (!ok) throw new Error('Wallet signature did not check out');
  return sig;
}

/** Link the wallet to the signed-in account (the server checks it really is theirs). */
async function linkToAccount(address, signWithWallet) {
  // Right after sign-in the app is still creating the account row — give it a moment.
  await whenActive(); // never talk to the server while the wallet app is still on screen
  for (let i = 0; i < 4; i++) {
    log('link wallet → server (no signature)', { address: short(address), attempt: i + 1 });
    const res = await withNetworkRetry(() => readerAction('wallet_link_external', { address }));
    log('link wallet ← server', { ok: res.ok, status: res.status, error: res.error || null });
    if (res.ok) return res;
    if (res.status === 401 && /not found/i.test(res.error || '')) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    if (res.needsSignature || /needs_signature/.test(res.error || '')) break;
    throw new Error(res.error || 'Could not link your wallet');
  }
  // Accounts that signed in with Google prove the wallet with one signed message.
  const { data } = await supabase.auth.getUser();
  const id = data?.user?.id;
  if (!id) throw new Error('Please sign in first');
  const ts = Date.now();
  const message = new TextEncoder().encode(`SempaiHQ: link wallet ${address} for ${id} at ${ts}`);
  log('link wallet: server wants a signed message — opening wallet again');
  const sig = await signWithWallet(message);
  await whenActive();
  log('link wallet → server (signed)', { address: short(address) });
  const res = await withNetworkRetry(() => readerAction('wallet_link_external', { address, ts, signature: bs58.encode(sig) }));
  log('link wallet ← server', { ok: res.ok, status: res.status, error: res.error || null });
  if (!res.ok) throw new Error(res.error || 'Could not link your wallet');
  return res;
}

/**
 * Sign in (or create an account) with the wallet — no Google needed.
 * One wallet approval: the wallet signs the standard "Sign in with Solana" message, Supabase checks it.
 * Returns { address }.
 */
export async function signInWithMobileWallet() {
  if (Platform.OS === 'web') {
    const statement = 'Sign in to SempaiHQ to read, earn and collect.';
    const options = { url: window.location.origin };
    const fail = (error) => new Error(/disabled|not enabled/i.test(error?.message || '') ? 'Wallet sign-in is being switched on. Please use Google for now.' : error?.message || 'Sign-in failed');
    const p = browserWallet();
    if (!p) throw new Error('No Solana wallet found in this browser. Install Phantom or Solflare and reload.');

    // 1) The wallet's own "Sign in with Solana" request (Phantom, Solflare, Backpack): one prompt
    //    that connects and signs. 2) If the wallet has no such request or it errors, connect + sign a message.
    let address = null;
    if (typeof p.signIn === 'function') {
      try {
        const wallet = {
          signIn: async (input) => {
            const out = await p.signIn(input);
            const o = Array.isArray(out) ? out[0] : out;
            const a = o?.account?.address || o?.address;
            address = typeof a === 'string' ? a : a?.toBase58?.() || null;
            return o;
          },
        };
        const { error } = await supabase.auth.signInWithWeb3({ chain: 'solana', statement, wallet, options });
        if (error) throw fail(error);
      } catch (e) {
        if (e?.code === 4001 || /declin|reject|cancel|denied/i.test(String(e?.message))) throw friendly(e);
        console.warn('[wallet sign-in] signIn failed, trying signMessage:', e?.code, e?.message);
        address = null;
      }
    }
    if (!address) {
      const c = await connectBrowser();
      address = c.address;
      const { error } = await supabase.auth.signInWithWeb3({
        chain: 'solana', statement, options,
        wallet: { publicKey: new PublicKey(address), signMessage: (m) => browserSignBytes(c.p, address, m) },
      });
      if (error) throw fail(error);
    }
    await saveMwaWallet({ address, kind: 'browser', walletName: p.isPhantom ? 'Phantom' : p.isSolflare ? 'Solflare' : 'Browser wallet' });
    await linkToAccount(address, (msg) => signMessageWithMobileWallet(msg, address));
    return { address };
  }
  // Only the wallet work happens inside the wallet session. While the wallet app is on screen,
  // SempaiHQ is in the background and Android may cut its network ("Network request failed"),
  // so the sign-in request goes to Supabase after we are back in the app.
  // ONE wallet screen: the MWA 2.0 sign-in request (sign_in_payload) — the wallet shows "Sign in to
  // www.sempaihq.com" and returns the approval AND the signed "Sign in with Solana" message together.
  // A second request in the same visit (Connect, then Sign) sometimes never came back — with Phantom
  // and even with Solana Mobile's test wallet (wallet log, 2 Dec 2026). Wallets without the sign-in
  // request fall back to Connect + Sign. (Wallet apps are Seeker-only; Phantom no longer matters here.)
  const statement = 'Sign in to SempaiHQ to read, earn and collect.';
  const url = new URL(SIGN_IN_URL);
  const signInPayload = { domain: url.host, uri: url.href, statement, version: '1', issuedAt: new Date().toISOString() };
  log('SIGN IN with wallet app: start');
  const signed = await session(async (w, account, info, auth) => {
    const r = auth?.sign_in_result;
    if (r?.signed_message && r?.signature) {
      const msg = new Uint8Array(Buffer.from(r.signed_message, 'base64'));
      const address = r.address ? toBase58(r.address) : account.b58;
      const sig = signatureOf(new Uint8Array(Buffer.from(r.signature, 'base64')), msg);
      if (nacl.sign.detached.verify(msg, sig, bs58.decode(address))) {
        log('sign-in: signed in one screen (wallet sign-in request) ✓', { address: short(address), message: new TextDecoder().decode(msg).slice(0, 90) });
        return { address, message: new TextDecoder().decode(msg), signature: sig };
      }
      log('sign-in: wallet sign-in result did not check out — asking it to sign the message instead');
    } else {
      log('sign-in: this wallet has no one-screen sign-in — asking it to sign the message');
    }
    const message = siwsMessage(account.b58, statement);
    const signature = await signBytes(w, account, new TextEncoder().encode(message));
    return { address: account.b58, message, signature };
  }, { fresh: true, signInPayload, label: 'sign-in' });
  await whenActive();
  log('sign-in → Supabase', { address: short(signed.address) });
  const { error } = await withNetworkRetry(() =>
    supabase.auth.signInWithWeb3({ chain: 'solana', message: signed.message, signature: signed.signature }),
  );
  log(error ? 'sign-in ✗ Supabase refused' : 'sign-in ✓ Supabase accepted', error ? { message: error.message, status: error.status, code: error.code } : undefined);
  if (error) {
    if (/provider.*(disabled|not enabled)|web3.*disabled/i.test(error.message || '')) {
      throw new Error('Wallet sign-in is being switched on. Please use Google for now.');
    }
    throw new Error(/network request failed/i.test(error.message || '') ? NET_MSG : error.message || 'Sign-in failed');
  }
  const result = { address: signed.address };
  // Signed in either way (the account is fine); the caller warns about a taken-over wallet.
  result.compromised = (await checkWalletAccount(result.address)).status === 'hijacked';
  log('sign-in: wallet safety check', { compromised: result.compromised });
  if (!result.compromised) await linkToAccount(result.address, (msg) => signMessageWithMobileWallet(msg, result.address));
  log('SIGN IN with wallet app: finished ✓', { address: short(result.address) });
  return result;
}

/** The standard "Sign in with Solana" text, exactly as Supabase builds it for signMessage wallets. */
function siwsMessage(address, statement) {
  const url = new URL(SIGN_IN_URL);
  return [
    `${url.host} wants you to sign in with your Solana account:`,
    address,
    '',
    statement,
    '',
    'Version: 1',
    `URI: ${url.href}`,
    `Issued At: ${new Date().toISOString()}`,
  ].join('\n');
}

const NET_MSG = 'Lost connection while switching back from your wallet. Please try again.';

/** Resolves once SempaiHQ is back in the foreground (or after a few seconds anyway). */
function whenActive(maxMs = 8000) {
  const { AppState } = require('react-native');
  if (Platform.OS === 'web' || AppState.currentState === 'active') {
    return new Promise((r) => setTimeout(r, 300)); // let the network settle after the switch
  }
  const t0 = Date.now();
  log('waiting for SempaiHQ to come back on screen', { state: AppState.currentState });
  return new Promise((resolve) => {
    const done = (why) => { clearTimeout(t); sub?.remove?.(); log('back on screen', { why, waitedMs: Date.now() - t0 }); setTimeout(resolve, 500); };
    const t = setTimeout(() => done('timeout'), maxMs);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') done('active'); });
  });
}

/** Run a network call; if it fails only because the connection blinked, try twice more. */
async function withNetworkRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const out = await fn();
      const msg = out?.error?.message || (out?.ok === false ? out?.error : '') || '';
      if (!/network request failed|failed to fetch|timeout/i.test(String(msg))) return out;
      last = out;
      log('network blinked, retrying', { attempt: i + 1, message: String(msg) });
    } catch (e) {
      if (!/network request failed|failed to fetch|timeout/i.test(String(e?.message))) throw e;
      last = e;
      log('network blinked, retrying', { attempt: i + 1, message: e?.message });
    }
    await new Promise((r) => setTimeout(r, 1200 * (i + 1)));
  }
  if (last instanceof Error) throw new Error(NET_MSG);
  return last;
}

/** Use the wallet for an account that is already signed in (e.g. with Google). Returns { address }. */
export async function connectMobileWallet() {
  if (Platform.OS === 'web') {
    const { address } = await connectBrowser();
    await linkToAccount(address, (msg) => signMessageWithMobileWallet(msg, address));
    return { address };
  }
  // One wallet screen: just "Connect". Phantom is slow/unreliable at showing a sign request right after
  // Connect (wallet log, 2 Dec 2026: 59 s once, never the next time), so the server links the wallet
  // without a signature when no other account uses it. Only taking a wallet OFF another account asks
  // for a signature (a second, separate wallet visit) — see linkToAccount.
  log('CONNECT wallet app to signed-in account: start');
  const { data } = await supabase.auth.getSession(); // local — no network while the wallet is open
  const id = data?.session?.user?.id;
  log('connect: account on this phone', { signedIn: !!id, account: short(id) });
  if (!id) throw new Error('Please sign in first');
  const before = await loadMwaWallet(); // put back if this account can't use the new wallet
  const { address } = await session(async (w, account) => ({ address: account.b58 }), { fresh: true, label: 'connect' });
  await whenActive();
  // Never make a taken-over wallet the account's wallet (rewards and payments would go to it).
  const health = await checkWalletAccount(address);
  log('connect: wallet safety check', { address: short(address), status: health.status, owner: health.owner || null });
  if (health.status === 'hijacked') {
    if (before?.address && before.address !== address) await saveMwaWallet(before);
    else await forgetMwaWallet();
    log('refused: wallet account belongs to another program');
    throw new Error(HIJACKED_MESSAGE(address));
  }
  log('connect: link wallet → server', { address: short(address) });
  let res;
  try {
    // linkToAccount: links without a signature when it can; if the wallet is on another account it
    // asks the wallet to sign (one more wallet screen) and sends that.
    res = await linkToAccount(address, (msg) => signMessageWithMobileWallet(msg, address));
    res = { ok: true, ...(res || {}) };
  } catch (e) {
    res = { ok: false, error: e?.message || String(e) };
  }
  log(res.ok ? 'connect: server linked the wallet ✓' : 'connect: server refused ✗', { ok: res.ok, error: res.error || null, switchedFrom: res.switchedFrom ? short(res.switchedFrom) : null });
  if (!res.ok) {
    // Not linked → this phone must not keep using it as the account's wallet.
    if (before?.address && before.address !== address) await saveMwaWallet(before);
    else await forgetMwaWallet();
    const e = res.error || '';
    if (/belongs to another account/i.test(e)) {
      throw new Error(
        `This wallet (${address.slice(0, 4)}…${address.slice(-4)}) is already linked to another SempaiHQ account — ` +
        'probably the one made when you signed in with this wallet. To use it, sign out and choose ' +
        '"Continue with Solana wallet", or connect a different wallet here.',
      );
    }
    throw new Error(/network request failed/i.test(e) ? NET_MSG : e || 'Could not link your wallet');
  }
  log('CONNECT wallet app: finished ✓', { address: short(address) });
  return { address };
}

/** Sign raw bytes. Returns the 64-byte signature. */
export async function signMessageWithMobileWallet(message, expectAddress) {
  const bytes = message instanceof Uint8Array ? message : new TextEncoder().encode(String(message));
  if (Platform.OS === 'web') {
    const { p, address } = await connectBrowser(expectAddress);
    return browserSignBytes(p, address, bytes);
  }
  const sig = await session((w, account) => signBytes(w, account, bytes), { expectAddress, label: 'sign message' });
  await whenActive(); // callers send this to the server next
  return sig;
}

/** Ask the wallet to sign (not send) one transaction. Returns the signed transaction. */
export async function signTransactionWithMobileWallet(transaction, expectAddress) {
  if (Platform.OS === 'web') {
    const { p } = await connectBrowser(expectAddress);
    try { return await p.signTransaction(transaction); } catch (e) { throw friendly(e); }
  }
  const signedTx = await session(async (w) => {
    log('sign transaction → sent to wallet', { kind: transaction instanceof VersionedTransaction ? 'versioned' : 'legacy' });
    let signed;
    try {
      [signed] = await w.signTransactions({ transactions: [transaction] });
    } catch (e) {
      log('sign transaction ✗ wallet refused', errInfo(e));
      throw e;
    }
    if (!(signed instanceof Transaction || signed instanceof VersionedTransaction)) throw new Error('Wallet returned an unexpected transaction');
    log('sign transaction ✓ signed');
    return signed;
  }, { expectAddress, label: 'sign transaction' });
  await whenActive(); // the caller broadcasts it next — wait until we're back on screen
  return signedTx;
}

