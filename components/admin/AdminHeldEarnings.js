/*
 * Admin → Held: writers' shares that went to the SempaiHQ treasury because the writer had no account for
 * that coin yet (new writer, or moved to a new wallet) and the reader didn't open one (unlock-chapter
 * records them in writer_held_earnings).
 *
 * "Pay" sends the writer's total for that coin from the wallet connected to this admin account (the
 * treasury, or whichever wallet holds the coins), opening the writer's account if needed — the admin
 * approves it in their wallet. The server checks on-chain that the writer's CURRENT wallet received the
 * full amount before marking it paid (reader-actions → held_earnings_confirm).
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { View, Text, ActivityIndicator, Image, StyleSheet } from 'react-native';
import { Connection, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
} from '@solana/spl-token';
import { RPC_URL } from '../../constants';
import { useTheme } from '../../context/ThemeContext';
import { EmbeddedWalletContext } from '../ConnectButtonEnhanced';
import { GelGlass, GelButton } from '../gel/GelKit';
import { readerAction } from '../../services/readerActions';
import { toast } from '../Toast';
import { gelAlert } from '../gel/GelAlert';

const connection = new Connection(RPC_URL, 'confirmed');
const SOL_MIN_BALANCE = 890880; // a wallet with no SOL can't receive less than this
const human = (raw, decimals) => {
  const n = Number(BigInt(raw)) / 10 ** decimals;
  return n.toLocaleString(undefined, { maximumFractionDigits: decimals > 6 ? 6 : 2 });
};
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '—');

/** The admin wallet's balance of this coin, in base units (BigInt). */
async function balanceOf(owner, g) {
  if (g.currency === 'SOL') return BigInt(await connection.getBalance(owner));
  const { value } = await connection.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(g.mint) });
  return value.reduce((a, x) => a + BigInt(x.account.data.parsed.info.tokenAmount.amount), 0n);
}

export default function AdminHeldEarnings() {
  const { colors } = useTheme();
  const wallet = useContext(EmbeddedWalletContext);
  const payer = wallet?.wallet?.publicKey || null;
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(null);
  const [have, setHave] = useState({}); // currency → admin balance (base units)
  const s = useMemo(() => styles(colors), [colors]);

  const load = useCallback(async () => {
    const res = await readerAction('held_earnings_admin');
    if (res.ok) { setData(res); setErr(null); } else setErr(res.error || 'Could not load held earnings');
  }, []);
  useEffect(() => { load(); }, [load]);

  // what the connected admin wallet holds of each coin owed
  useEffect(() => {
    if (!payer || !data?.groups?.length) return;
    const coins = [...new Map(data.groups.map((g) => [g.currency, g])).values()];
    Promise.all(coins.map(async (g) => [g.currency, await balanceOf(payer, g).catch(() => null)]))
      .then((pairs) => setHave(Object.fromEntries(pairs)));
  }, [payer, data]);

  const pay = async (g) => {
    if (!payer) return toast.error('Connect the wallet that holds the treasury coins first');
    if (!g.wallet) return toast.error('This writer has no wallet yet');
    const amount = BigInt(g.amount_raw);
    const ok = await new Promise((resolve) => gelAlert(
      `Pay ${g.name}?`,
      `${human(g.amount_raw, g.decimals)} ${g.currency} (${g.count} reader payment${g.count === 1 ? '' : 's'}) to ${short(g.wallet)}, from your wallet ${short(payer.toString())}.`
        + (g.currency !== 'SOL' ? ' If the writer has no account for this coin, your wallet opens it (~0.002 SOL).' : ''),
      [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: 'Pay', onPress: () => resolve(true) }],
    ));
    if (!ok) return;
    setBusy(g.key);
    try {
      const to = new PublicKey(g.wallet);
      const tx = new Transaction();
      if (g.currency === 'SOL') {
        const theirs = await connection.getBalance(to);
        if (BigInt(theirs) + amount < BigInt(SOL_MIN_BALANCE)) {
          throw new Error(`Too small to send yet: a wallet with no SOL can't receive under 0.00089 SOL (owed ${human(g.amount_raw, 9)} SOL). Wait until more builds up.`);
        }
        tx.add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: to, lamports: amount }));
      } else {
        const mint = new PublicKey(g.mint);
        const mintInfo = await connection.getAccountInfo(mint);
        const programId = mintInfo.owner; // classic token or Token-2022
        const fromAta = getAssociatedTokenAddressSync(mint, payer, true, programId);
        const toAta = getAssociatedTokenAddressSync(mint, to, true, programId);
        tx.add(createAssociatedTokenAccountIdempotentInstruction(payer, toAta, to, mint, programId));
        tx.add(createTransferCheckedInstruction(fromAta, mint, toAta, payer, amount, g.decimals, [], programId));
      }
      tx.feePayer = payer;
      const signature = await wallet.signAndSendTransaction(tx);
      if (!signature || typeof signature !== 'string') throw new Error('The wallet did not return a transaction');
      let res = await readerAction('held_earnings_confirm', { author_id: g.author_id, currency: g.currency, signature });
      if (!res.ok && /not found yet/i.test(res.error || '')) {
        await new Promise((r) => setTimeout(r, 4000));
        res = await readerAction('held_earnings_confirm', { author_id: g.author_id, currency: g.currency, signature });
      }
      if (!res.ok) throw new Error(`Sent (${signature.slice(0, 8)}…) but not confirmed: ${res.error}`);
      toast.success(`Paid ${g.name}: ${human(res.amount_raw, g.decimals)} ${g.currency}`);
      load();
    } catch (e) {
      toast.error(e?.message || 'Payment failed');
    } finally {
      setBusy(null);
    }
  };

  if (!data) {
    return (
      <View style={{ paddingVertical: 40, alignItems: 'center' }}>
        {err ? <Text style={{ color: colors.textSecondary, textAlign: 'center' }}>{err}</Text> : <ActivityIndicator color={colors.accent} />}
      </View>
    );
  }

  return (
    <View>
      <GelGlass radius={24} glow={false} innerStyle={{ padding: 16 }} style={{ marginBottom: 14 }}>
        <Text style={s.h}>Writers' held earnings</Text>
        <Text style={s.sub}>
          When a writer had no account for a coin (new writer, or a new wallet) and the reader didn't open one, the
          writer's 70% went to the treasury. Pay it out here from the wallet that holds the treasury coins.
        </Text>
        <Text style={[s.sub, { marginTop: 6 }]}>Paying from: {payer ? short(payer.toString()) : 'no wallet connected'}</Text>
      </GelGlass>

      {data.groups.length ? data.groups.map((g) => {
        const owned = have[g.currency];
        const short_ = owned != null && owned < BigInt(g.amount_raw);
        return (
          <GelGlass key={g.key} radius={22} glow={false} innerStyle={{ padding: 14 }} style={{ marginBottom: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {g.image ? <Image source={{ uri: g.image }} style={s.avatar} /> : <View style={[s.avatar, { backgroundColor: colors.accentSoft }]} />}
              <View style={{ flex: 1 }}>
                <Text style={s.h} numberOfLines={1}>{g.name}</Text>
                <Text style={s.sub}>
                  {human(g.amount_raw, g.decimals)} {g.currency} · {g.count} payment{g.count === 1 ? '' : 's'} · since {new Date(g.since).toLocaleDateString()}
                </Text>
                <Text style={s.sub}>To {g.wallet ? short(g.wallet) : 'no wallet yet'}</Text>
                {short_ ? <Text style={[s.sub, { color: colors.danger }]}>Your wallet has only {human(owned.toString(), g.decimals)} {g.currency}</Text> : null}
              </View>
              <GelButton small label="Pay" icon="paper-plane" loading={busy === g.key} disabled={!g.wallet || (!!busy && busy !== g.key)} onPress={() => pay(g)} />
            </View>
          </GelGlass>
        );
      }) : (
        <Text style={[s.sub, { textAlign: 'center', paddingVertical: 24 }]}>Nothing held — every writer has been paid directly.</Text>
      )}
    </View>
  );
}

const styles = (c) => StyleSheet.create({
  h: { color: c.textPrimary, fontSize: 15, fontWeight: '800' },
  sub: { color: c.textSecondary, fontSize: 12.5, marginTop: 2, lineHeight: 18 },
  avatar: { width: 40, height: 40, borderRadius: 20 },
});
