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
async function session(work, { expectAddress } = {}) {
  if (!isMwaAvailable()) throw new Error('Wallet connect needs the latest SempaiHQ app');
  const { transact } = lib();
  const saved = await loadMwaWallet();
  try {
    return await transact(async (w) => {
      let auth;
      try {
        auth = await w.authorize({ chain: CHAIN, identity: IDENTITY, auth_token: saved?.authToken || undefined });
      } catch (e) {
        if (!saved?.authToken) throw e;
        auth = await w.authorize({ chain: CHAIN, identity: IDENTITY }); // saved approval expired
      }
      const accounts = (auth.accounts || []).map((a) => ({ ...a, b58: toBase58(a.address) }));
      const account = (expectAddress && accounts.find((a) => a.b58 === expectAddress)) || accounts[0];
      if (!account) throw new Error('Your wallet did not share an account');
      if (expectAddress && account.b58 !== expectAddress) {
        throw new Error(`Switch your wallet to ${expectAddress.slice(0, 4)}…${expectAddress.slice(-4)} and try again`);
      }
      const info = { address: account.b58, authToken: auth.auth_token, walletName: auth.wallet_uri_base || account.label || 'Wallet' };
      await saveMwaWallet(info);
      return work(w, account, info);
    });
  } catch (e) {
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
  for (let i = 0; i < 4; i++) {
    const res = await readerAction('wallet_link_external', { address });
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
  const res = await readerAction('wallet_link_external', { address, ts, signature: bs58.encode(sig) });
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
  const result = await session(async (w, account) => {
    const wallet = {
      publicKey: new PublicKey(account.b58),
      signMessage: (message) => signBytes(w, account, message),
    };
    const { error } = await supabase.auth.signInWithWeb3({
      chain: 'solana',
      statement: 'Sign in to SempaiHQ to read, earn and collect.',
      wallet,
      options: { url: SIGN_IN_URL },
    });
    if (error) {
      if (/provider.*(disabled|not enabled)|web3.*disabled/i.test(error.message || '')) {
        throw new Error('Wallet sign-in is being switched on. Please use Google for now.');
      }
      throw new Error(error.message || 'Sign-in failed');
    }
    return { address: account.b58 };
  });
  await linkToAccount(result.address, (msg) => signMessageWithMobileWallet(msg, result.address));
  return result;
}

/** Use the wallet for an account that is already signed in (e.g. with Google). Returns { address }. */
export async function connectMobileWallet() {
  if (Platform.OS === 'web') {
    const { address } = await connectBrowser();
    await linkToAccount(address, (msg) => signMessageWithMobileWallet(msg, address));
    return { address };
  }
  const { address } = await session(async (w, account) => ({ address: account.b58 }));
  await linkToAccount(address, (msg) => signMessageWithMobileWallet(msg, address));
  return { address };
}

/** Sign raw bytes. Returns the 64-byte signature. */
export async function signMessageWithMobileWallet(message, expectAddress) {
  const bytes = message instanceof Uint8Array ? message : new TextEncoder().encode(String(message));
  if (Platform.OS === 'web') {
    const { p, address } = await connectBrowser(expectAddress);
    return browserSignBytes(p, address, bytes);
  }
  return session((w, account) => signBytes(w, account, bytes), { expectAddress });
}

/** Ask the wallet to sign (not send) one transaction. Returns the signed transaction. */
export async function signTransactionWithMobileWallet(transaction, expectAddress) {
  if (Platform.OS === 'web') {
    const { p } = await connectBrowser(expectAddress);
    try { return await p.signTransaction(transaction); } catch (e) { throw friendly(e); }
  }
  return session(async (w) => {
    const [signed] = await w.signTransactions({ transactions: [transaction] });
    if (!(signed instanceof Transaction || signed instanceof VersionedTransaction)) throw new Error('Wallet returned an unexpected transaction');
    return signed;
  }, { expectAddress });
}

