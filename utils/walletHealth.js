/*
 * Has this wallet been taken over?
 *
 * A normal Solana wallet account belongs to the System Program — that is what lets it send SOL and
 * pay fees. A well-known scam gets the owner to sign a transaction that "sends you 0.001 SOL" and, in
 * the same transaction, hands the account to the scammer's program (System Program `assign`). After
 * that the wallet can't send SOL or pay fees, and SOL sent to it is controlled by that program.
 *
 *   ok        — normal wallet (or brand-new: no account on-chain yet)
 *   hijacked  — the account now belongs to another program
 *   unknown   — couldn't check (network)
 */
import { Connection, PublicKey } from '@solana/web3.js';
import { RPC_URL } from '../constants';

const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const connection = new Connection(RPC_URL, 'confirmed');
const cache = new Map(); // address → { at, result }

export async function checkWalletAccount(address) {
  if (!address) return { status: 'unknown' };
  const hit = cache.get(address);
  if (hit && Date.now() - hit.at < 60_000) return hit.result;
  let result;
  try {
    const info = await connection.getAccountInfo(new PublicKey(address));
    if (!info) result = { status: 'ok', fresh: true };
    else {
      const owner = info.owner.toBase58();
      result = owner === SYSTEM_PROGRAM ? { status: 'ok' } : { status: 'hijacked', owner };
    }
  } catch {
    return { status: 'unknown' };
  }
  cache.set(address, { at: Date.now(), result });
  return result;
}

/** Owners for many wallets at once (admin payouts). Map address → 'ok' | 'hijacked'. */
export async function checkWalletAccounts(addresses) {
  const out = new Map();
  for (let i = 0; i < addresses.length; i += 100) {
    const chunk = addresses.slice(i, i + 100);
    const infos = await connection.getMultipleAccountsInfo(chunk.map((a) => new PublicKey(a)));
    infos.forEach((info, j) => out.set(chunk[j], info && info.owner.toBase58() !== SYSTEM_PROGRAM ? 'hijacked' : 'ok'));
  }
  return out;
}

export const HIJACKED_MESSAGE = (address) =>
  `This wallet (${address.slice(0, 4)}…${address.slice(-4)}) has been compromised: a transaction it signed handed its ` +
  'account to another program — a common scam that "sends you 0.001 SOL". It can no longer send SOL or pay fees, and ' +
  "anything sent to it may be lost. Please stop using it and create a new wallet with a new recovery phrase.";
