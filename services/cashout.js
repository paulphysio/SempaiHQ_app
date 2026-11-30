// Cash out USDC through Jupiter Send.
//
// The app puts USDC into a Jupiter Send "magic link" held on-chain by Jupiter's program, tied to a
// 12-character claim code. The person opens Jupiter Mobile, claims the code (Deposit → Receive funds →
// Claim Code) and withdraws to their bank there. Jupiter charges nothing to send or claim; the sender pays
// the Solana network + account costs (shown before sending). Unclaimed links return to the sender
// automatically when they expire, or can be cancelled early (clawback).
//
// The claim code is a bearer secret: whoever has it can claim the USDC. It never leaves this device
// except when the person copies or shares it. Jupiter's API never sees it — only the public key derived
// from it ("inviteSigner").
import { Connection, Keypair, PublicKey, VersionedTransaction } from '@solana/web3.js';
import { getAssociatedTokenAddressSync } from '@solana/spl-token';
import { sha256 } from '@noble/hashes/sha256';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import bs58 from 'bs58';
import { Buffer } from 'buffer';
import { RPC_URL, USDC_MINT_ADDRESS } from '../constants';

// Keyless lite-api first; Jupiter's main host (same API) if lite-api is ever retired or down.
const SEND_APIS = ['https://lite-api.jup.ag/send/v1', 'https://api.jup.ag/send/v1'];
const PRICE_API = 'https://lite-api.jup.ag/price/v3';
const INVITE_PROGRAM = new PublicKey('inv1tEtSwRMtM44tbvJGNiTxMvDfPVnX9StyqXfDfks');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_DECIMALS = 6;
const STORE_KEY = 'cashout_links_v1';
const KEEP = 20;

export const CASHOUT_MIN = 1;
export const CASHOUT_MAX = 1000;
export const JUPITER_MOBILE_URL = 'https://jup.ag/mobile';

const connection = new Connection(RPC_URL, 'confirmed');

// ---- claim codes --------------------------------------------------------------------------------
/** A fresh 12-character base58 claim code (Jupiter's format: 13 random bytes, base58, first 12). */
export function newClaimCode() {
  return bs58.encode(Buffer.from(Crypto.getRandomBytes(13))).slice(0, 12);
}

/** The keypair Jupiter's program expects for a claim code: ed25519 seed = sha256("invite:" + code). */
export function claimKeypair(code) {
  return Keypair.fromSeed(sha256(new TextEncoder().encode(`invite:${code}`)));
}

export function invitePda(code) {
  return PublicKey.findProgramAddressSync([Buffer.from('invite'), claimKeypair(code).publicKey.toBuffer()], INVITE_PROGRAM)[0];
}

// ---- saved links (this device only) ------------------------------------------------------------
export async function loadLinks() {
  try {
    const raw = await SecureStore.getItemAsync(STORE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function saveLinks(list) {
  try {
    await SecureStore.setItemAsync(STORE_KEY, JSON.stringify(list.slice(0, KEEP)));
  } catch (e) {
    console.warn('[cashout] could not save links:', e.message);
  }
}

async function upsertLink(entry) {
  const list = await loadLinks();
  const i = list.findIndex((l) => l.code === entry.code);
  if (i >= 0) list[i] = { ...list[i], ...entry };
  else list.unshift(entry);
  await saveLinks(list);
  return list;
}

export async function forgetLink(code) {
  await saveLinks((await loadLinks()).filter((l) => l.code !== code));
}

// ---- balances, prices --------------------------------------------------------------------------
export async function getBalances(owner) {
  const pk = new PublicKey(owner);
  const [lamports, usdc] = await Promise.all([
    connection.getBalance(pk).catch(() => 0),
    connection
      .getTokenAccountBalance(getAssociatedTokenAddressSync(USDC_MINT_ADDRESS, pk))
      .then((r) => Number(r.value.uiAmount || 0))
      .catch(() => 0),
  ]);
  return { sol: lamports / 1e9, usdc };
}

let solPrice = { at: 0, usd: null };
export async function getSolUsd() {
  if (solPrice.usd && Date.now() - solPrice.at < 60_000) return solPrice.usd;
  try {
    const j = await (await fetch(`${PRICE_API}?ids=${SOL_MINT}`)).json();
    const usd = Number(j?.[SOL_MINT]?.usdPrice);
    if (usd > 0) solPrice = { at: Date.now(), usd };
  } catch { /* keep the last price */ }
  return solPrice.usd;
}

// ---- Jupiter Send ------------------------------------------------------------------------------
const toUnits = (usdc) => BigInt(Math.round(Number(usdc) * 10 ** USDC_DECIMALS)).toString();

async function post(path, body) {
  let last = null;
  for (const base of SEND_APIS) {
    let r;
    try {
      r = await fetch(`${base}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch {
      last = new Error('Could not reach Jupiter. Check your internet connection.');
      continue;
    }
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.tx) return j;
    // a real answer about this request (bad amount, link not found…) — the other host would say the same
    if (r.status >= 400 && r.status < 500 && r.status !== 404 && r.status !== 410 && r.status !== 429) throw new Error(j.error || `Jupiter refused this (${r.status})`);
    if (r.status === 404 && path === 'craft-clawback') throw new Error('This link was already claimed, cancelled or has expired.');
    last = new Error(j.error || `Jupiter is not responding (${r.status})`);
  }
  throw last;
}

/** Plain words for what Solana says when a send can't go through. */
function friendlySendError(e) {
  const m = String(e?.message || e || '');
  if (/no record of a prior credit|insufficient lamports|0x1\b.*lamport/i.test(m)) return new Error('Not enough SOL for the network cost. Add a little SOL and try again.');
  if (/insufficient funds|custom program error: 0x1\b/i.test(m)) return new Error('Not enough USDC in your wallet for this amount.');
  if (/blockhash not found|block height exceeded|expired/i.test(m)) return new Error('That took too long and expired. Nothing was sent — please try again.');
  if (/cancel|declin|reject/i.test(m)) return new Error('Cancelled in your wallet. Nothing was sent.');
  return e instanceof Error ? e : new Error(m || 'Something went wrong. Nothing was sent.');
}

/** Ask Jupiter what sending this amount costs, without creating anything. Returns SOL. */
export async function previewCashout(sender, amount) {
  const j = await post('craft-send', {
    inviteSigner: Keypair.generate().publicKey.toBase58(),
    sender,
    amount: toUnits(amount),
    mint: USDC_MINT_ADDRESS.toBase58(),
  });
  return { feeSol: Number(j.totalFeeLamports || 0) / 1e9 };
}

const expiryMs = (v) => {
  const n = Number(v);
  if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(v);
  return Number.isFinite(d) ? d : Date.now() + 7 * 86400_000;
};

async function sendSigned(base64, onSent) {
  let sig;
  try {
    sig = await connection.sendRawTransaction(Buffer.from(base64, 'base64'), { skipPreflight: false, maxRetries: 3 });
  } catch (e) {
    throw friendlySendError(e);
  }
  if (onSent) await onSent(sig); // remember it now, so a slow confirmation can still be checked later
  const until = Date.now() + 75_000;
  while (Date.now() < until) {
    const { value } = await connection.getSignatureStatuses([sig]);
    const st = value?.[0];
    if (st?.err) throw new Error('The transaction failed on Solana. Nothing was sent.');
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return sig;
    await new Promise((res) => setTimeout(res, 1500));
  }
  throw new Error('Solana is slow to confirm. Check "Your cash-out links" in a minute.');
}

/**
 * Put `amount` USDC into a Jupiter Send link. signTransactionOnly comes from EmbeddedWalletContext
 * (it shows the password / biometric prompt). The claim code is saved on this device before anything
 * is broadcast, so it can never be lost to a crash mid-send.
 */
export async function createCashout({ owner, amount, signTransactionOnly }) {
  const code = newClaimCode();
  const claim = claimKeypair(code);
  const j = await post('craft-send', {
    inviteSigner: claim.publicKey.toBase58(),
    sender: owner,
    amount: toUnits(amount),
    mint: USDC_MINT_ADDRESS.toBase58(),
  });
  const tx = VersionedTransaction.deserialize(Buffer.from(j.tx, 'base64'));
  tx.sign([claim]); // the claim-code key co-signs; the wallet adds the sender signature next
  let signedB64;
  try {
    signedB64 = await signTransactionOnly(tx);
  } catch (e) {
    throw friendlySendError(e);
  }
  if (!signedB64) throw new Error('Cancelled. Nothing was sent.');

  // Some wallet apps rebuild the transaction while signing; sign again with the claim key so it
  // matches exactly what the wallet signed (same result when nothing changed), and make sure the
  // wallet really signed before anything goes out.
  const final = VersionedTransaction.deserialize(Buffer.from(signedB64, 'base64'));
  final.sign([claim]);
  const keys = final.message.staticAccountKeys;
  const ownerAt = keys.findIndex((k) => k.toBase58() === owner);
  if (ownerAt < 0 || ownerAt >= final.message.header.numRequiredSignatures || final.signatures[ownerAt].every((b) => b === 0)) {
    throw new Error('Your wallet did not sign. Nothing was sent.');
  }
  const signed = Buffer.from(final.serialize()).toString('base64');

  const entry = { code, amount: Number(amount), owner, createdAt: Date.now(), expiresAt: expiryMs(j.expiry), sig: null };
  await upsertLink(entry); // the code is saved before anything is broadcast
  let broadcast = false;
  try {
    const sig = await sendSigned(signed, (s) => { broadcast = true; return upsertLink({ code, sig: s }); });
    return { ...entry, sig };
  } catch (e) {
    if (!broadcast) await forgetLink(code); // Solana refused it up front: nothing left the wallet, nothing to track
    throw e;
  }
}

/**
 * waiting  = still claimable
 * gone     = it went out and is now claimed, cancelled or expired (the on-chain invite is closed)
 * notsent  = the send never landed on Solana, so the USDC never left the wallet
 * unknown  = couldn't check right now
 * Accepts a saved link ({ code, sig, createdAt }) or just a code.
 */
export async function linkStatus(link) {
  const { code, sig, createdAt = 0 } = typeof link === 'string' ? { code: link } : link || {};
  try {
    const info = await connection.getAccountInfo(invitePda(code));
    if (info) return 'waiting';
    if (typeof link === 'string') return 'gone';
    if (!sig) return Date.now() - createdAt > 120_000 ? 'notsent' : 'unknown';
    const { value } = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const st = value?.[0];
    if (st && !st.err) return 'gone';
    if (st?.err) return 'notsent';
    return Date.now() - createdAt > 180_000 ? 'notsent' : 'unknown'; // never seen on-chain → it expired unsent
  } catch {
    return 'unknown';
  }
}

/** Cancel an unclaimed link: the USDC goes back to the wallet that made it. */
export async function cancelCashout({ owner, code, signTransactionOnly }) {
  const j = await post('craft-clawback', { invitePDA: invitePda(code).toBase58(), sender: owner });
  const tx = VersionedTransaction.deserialize(Buffer.from(j.tx, 'base64'));
  let signed;
  try {
    signed = await signTransactionOnly(tx);
  } catch (e) {
    throw friendlySendError(e);
  }
  if (!signed) throw new Error('Cancelled. The link is still active.');
  const sig = await sendSigned(signed);
  await upsertLink({ code, cancelledSig: sig });
  return sig;
}
