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

const NATIVE_NAME = 'SolanaMobileWalletAdapter';
const STORE_KEY = 'mwaWallet'; // { address, authToken, walletName } — the token is not a secret key
export const SIGN_IN_URL = 'https://sempaihq.com'; // must be in Supabase Auth → URL configuration
const IDENTITY = { name: 'SempaiHQ', uri: 'https://sempaihq.com', icon: 'favicon.ico' };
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

/** Can this device use an outside wallet? (Seeker / Android wallet app, or a browser wallet on the web) */
export const isWalletAppAvailable = () => isMwaAvailable() || isBrowserWalletAvailable();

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
const log = (...a) => console.log('[MWA]', ...a);
const isCancel = (e) => e?.code === 4001 || /declin|reject|cancel|denied/i.test(String(e?.message || e));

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
async function session(work, { expectAddress, fresh = false, signInPayload } = {}) {
  if (!isMwaAvailable()) throw new Error('Wallet connect needs the latest SempaiHQ app');
  const { transact } = lib();
  const saved = fresh ? null : await loadMwaWallet();
  let authorized = false;
  const visit = (token) => transact(async (w) => {
    log('authorize', { savedApproval: !!token, signIn: !!signInPayload, expect: expectAddress || null });
    const auth = await w.authorize({
      chain: CHAIN,
      identity: IDENTITY,
      ...(token ? { auth_token: token } : {}),
      ...(signInPayload ? { sign_in_payload: signInPayload } : {}),
    });
    authorized = true;
    const accounts = (auth.accounts || []).map((a) => ({ ...a, b58: toBase58(a.address) }));
    log('authorized', { wallet: auth.wallet_uri_base || null, accounts: accounts.length, signInResult: !!auth.sign_in_result });
    const account = (expectAddress && accounts.find((a) => a.b58 === expectAddress)) || accounts[0];
    if (!account) throw new Error('Your wallet did not share an account');
    if (expectAddress && account.b58 !== expectAddress) {
      throw new Error(`Switch your wallet to ${expectAddress.slice(0, 4)}…${expectAddress.slice(-4)} and try again`);
    }
    const info = { address: account.b58, authToken: auth.auth_token, walletName: auth.wallet_uri_base || account.label || 'Wallet' };
    await saveMwaWallet(info);
    return work(w, account, info, auth);
  });
  try {
    try {
      return await visit(saved?.authToken);
    } catch (e) {
      if (!saved?.authToken || authorized || isCancel(e)) throw e;
      log('saved approval refused, asking again:', e?.code, e?.message);
      return await visit(null);
    }
  } catch (e) {
    log('failed:', e?.code, e?.message);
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
  const [signed] = await w.signMessages({ addresses: [account.address], payloads: [message] });
  const sig = signatureOf(signed, message);
  if (!nacl.sign.detached.verify(message, sig, bs58.decode(account.b58))) throw new Error('Wallet signature did not check out');
  return sig;
}

/** Link the wallet to the signed-in account (the server checks it really is theirs). */
async function linkToAccount(address, signWithWallet) {
  // Right after sign-in the app is still creating the account row — give it a moment.
  await whenActive(); // never talk to the server while the wallet app is still on screen
  for (let i = 0; i < 4; i++) {
    const res = await withNetworkRetry(() => readerAction('wallet_link_external', { address }));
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
  const sig = await signWithWallet(message);
  await whenActive();
  const res = await withNetworkRetry(() => readerAction('wallet_link_external', { address, ts, signature: bs58.encode(sig) }));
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
  const statement = 'Sign in to SempaiHQ to read, earn and collect.';
  const url = new URL(SIGN_IN_URL);
  const signInPayload = { domain: url.host, uri: url.href, statement, version: '1', issuedAt: new Date().toISOString() };
  const signed = await session(async (w, account, info, auth) => {
    // 1) The wallet's own sign-in screen (Phantom, Solflare, Seed Vault…): it builds and signs the
    //    standard message itself. 2) Wallets without it: sign the same message as plain text.
    const r = auth?.sign_in_result;
    if (r?.signed_message && r?.signature) {
      const msg = new Uint8Array(Buffer.from(r.signed_message, 'base64'));
      const address = r.address ? toBase58(r.address) : account.b58;
      const sig = signatureOf(new Uint8Array(Buffer.from(r.signature, 'base64')), msg);
      if (nacl.sign.detached.verify(msg, sig, bs58.decode(address))) {
        log('signed in with the wallet sign-in screen');
        return { address, message: new TextDecoder().decode(msg), signature: sig };
      }
      log('wallet sign-in result did not verify; signing the message instead');
    }
    const message = siwsMessage(account.b58, statement);
    const signature = await signBytes(w, account, new TextEncoder().encode(message));
    return { address: account.b58, message, signature };
  }, { fresh: true, signInPayload });
  await whenActive();
  const { error } = await withNetworkRetry(() =>
    supabase.auth.signInWithWeb3({ chain: 'solana', message: signed.message, signature: signed.signature }),
  );
  if (error) {
    if (/provider.*(disabled|not enabled)|web3.*disabled/i.test(error.message || '')) {
      throw new Error('Wallet sign-in is being switched on. Please use Google for now.');
    }
    throw new Error(/network request failed/i.test(error.message || '') ? NET_MSG : error.message || 'Sign-in failed');
  }
  const result = { address: signed.address };
  await linkToAccount(result.address, (msg) => signMessageWithMobileWallet(msg, result.address));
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
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); sub?.remove?.(); setTimeout(resolve, 500); };
    const t = setTimeout(done, maxMs);
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') done(); });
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
    } catch (e) {
      if (!/network request failed|failed to fetch|timeout/i.test(String(e?.message))) throw e;
      last = e;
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
  // One wallet visit: approve + sign the link message together, then talk to the server once
  // we're back in SempaiHQ. (Two visits in a row is what made Solflare's Connect do nothing.)
  const { data } = await supabase.auth.getSession(); // local — no network while the wallet is open
  const id = data?.session?.user?.id;
  if (!id) throw new Error('Please sign in first');
  const ts = Date.now();
  const { address, sig } = await session(async (w, account) => {
    const message = new TextEncoder().encode(`SempaiHQ: link wallet ${account.b58} for ${id} at ${ts}`);
    return { address: account.b58, sig: await signBytes(w, account, message) };
  }, { fresh: true });
  await whenActive();
  const res = await withNetworkRetry(() => readerAction('wallet_link_external', { address, ts, signature: bs58.encode(sig) }));
  log('link result:', res.ok ? 'ok' : res.error);
  if (!res.ok) throw new Error(/network request failed/i.test(res.error || '') ? NET_MSG : res.error || 'Could not link your wallet');
  return { address };
}

/** Sign raw bytes. Returns the 64-byte signature. */
export async function signMessageWithMobileWallet(message, expectAddress) {
  const bytes = message instanceof Uint8Array ? message : new TextEncoder().encode(String(message));
  if (Platform.OS === 'web') {
    const { p, address } = await connectBrowser(expectAddress);
    return browserSignBytes(p, address, bytes);
  }
  const sig = await session((w, account) => signBytes(w, account, bytes), { expectAddress });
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
    const [signed] = await w.signTransactions({ transactions: [transaction] });
    if (!(signed instanceof Transaction || signed instanceof VersionedTransaction)) throw new Error('Wallet returned an unexpected transaction');
    return signed;
  }, { expectAddress });
  await whenActive(); // the caller broadcasts it next — wait until we're back on screen
  return signedTx;
}

