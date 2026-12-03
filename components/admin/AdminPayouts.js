/*
 * Admin → Payouts: the 10-day reward pool.
 *  · set the pool (SMP per cycle)
 *  · each closed cycle's payouts come in batches of 8; "Sign & send" builds the transfers here, the
 *    signed-in co-founder approves them in their own wallet (in-app or Seeker / wallet app), and the
 *    server checks every transfer on-chain before marking readers paid (reader-actions).
 * SMP comes from the signing co-founder's wallet — no server keypair.
 */
import React, { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { View, Text, ActivityIndicator, StyleSheet, Linking } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { Connection, PublicKey, Transaction } from '@solana/web3.js';
import { RPC_URL } from '../../constants';
import {
  getAssociatedTokenAddressSync,
  createTransferCheckedInstruction,
} from '@solana/spl-token';
import { useTheme } from '../../context/ThemeContext';
import { EmbeddedWalletContext } from '../ConnectButtonEnhanced';
import { GelGlass, GelButton, GelInput } from '../gel/GelKit';
import { readerAction } from '../../services/readerActions';
import { checkWalletAccounts } from '../../utils/walletHealth';
import { toast } from '../Toast';
import { gelAlert } from '../gel/GelAlert';

const SMP_DECIMALS = 6;
const connection = new Connection(RPC_URL, 'confirmed');
const fmt = (n) => Math.floor(Number(n || 0)).toLocaleString();
const dateOf = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');

export default function AdminPayouts() {
  const { colors } = useTheme();
  const wallet = useContext(EmbeddedWalletContext);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [poolInput, setPoolInput] = useState('');
  const [savingPool, setSavingPool] = useState(false);
  const [busy, setBusy] = useState(null); // "cycle:batch"
  const s = useMemo(() => styles(colors), [colors]);

  const load = useCallback(async () => {
    const res = await readerAction('rewards_admin');
    if (res.ok) {
      setData(res);
      setErr(null);
      setPoolInput((v) => v || (res.pool_smp ? String(res.pool_smp) : ''));
    } else setErr(res.error || 'Could not load payouts');
  }, []);
  useEffect(() => { load(); }, [load]);

  const savePool = async () => {
    setSavingPool(true);
    const res = await readerAction('rewards_set_pool', { pool: Number(String(poolInput).replace(/[^0-9.]/g, '')) });
    setSavingPool(false);
    if (res.ok) { toast.success(`Pool set: ${fmt(res.pool_smp)} SMP per 10 days`); load(); } else toast.error(res.error);
  };

  const sendBatch = async (b) => {
    const payer = wallet?.wallet?.publicKey;
    if (!payer) return toast.error('Connect the wallet that holds the reward SMP first');
    const key = `${b.cycle_no}:${b.batch_no}`;
    const mint = new PublicKey(data.mint);

    // Only readers who already have an SMP token account are paid now (no account rent from the pool);
    // the others carry their share into their next cycle.
    setBusy(key);
    let ready = [];
    let noAccount = [];
    let hijacked = [];
    try {
      const withAta = b.recipients.map((r) => {
        try { return { r, ata: getAssociatedTokenAddressSync(mint, new PublicKey(r.wallet), true) }; } catch { return { r, ata: null }; }
      });
      const infos = await connection.getMultipleAccountsInfo(withAta.filter((x) => x.ata).map((x) => x.ata));
      // Wallets taken over by the "0.001 SOL + assign" scam: don't send — hold their share
      // (carry over) until they link a new wallet.
      const health = await checkWalletAccounts(withAta.filter((x) => x.ata).map((x) => x.r.wallet));
      let i = 0;
      for (const x of withAta) {
        const info = x.ata ? infos[i++] : null;
        if (x.ata && health.get(x.r.wallet) === 'hijacked') hijacked.push({ ...x.r, ata: x.ata });
        else (info ? ready : noAccount).push({ ...x.r, ata: x.ata });
      }
      noAccount = [...noAccount, ...hijacked];
    } catch (e) {
      setBusy(null);
      return toast.error(`Couldn't check token accounts: ${e?.message || e}`);
    }
    setBusy(null);

    const readyTotal = ready.reduce((a, r) => a + Number(r.amount_smp), 0);
    const ok = await new Promise((resolve) => gelAlert(
      `Send batch ${b.batch_no + 1}?`,
      (ready.length
        ? `${ready.length} readers · ${fmt(readyTotal)} SMP from your wallet (${payer.toString().slice(0, 4)}…${payer.toString().slice(-4)}). Your wallet will ask you to approve.`
        : 'Nobody in this batch can be paid yet.')
        + (noAccount.length - hijacked.length ? `\n\n${noAccount.length - hijacked.length} reader${noAccount.length - hijacked.length === 1 ? ' has' : 's have'} no SMP token account yet — their share carries over to the next cycle.` : '')
        + (hijacked.length ? `\n\n⚠️ ${hijacked.length} reader wallet${hijacked.length === 1 ? ' was' : 's were'} taken over by a scam (${hijacked.map((r) => `${r.wallet.slice(0, 4)}…${r.wallet.slice(-4)}`).join(', ')}) — not paid; their share is held for the next cycle.` : ''),
      [{ text: 'Cancel', style: 'cancel', onPress: () => resolve(false) }, { text: ready.length ? 'Sign & send' : 'Carry over', onPress: () => resolve(true) }],
    ));
    if (!ok) return;
    setBusy(key);
    try {
      if (noAccount.length) {
        const res = await readerAction('rewards_carry_over', { cycle_no: b.cycle_no, batch_no: b.batch_no, ids: noAccount.map((r) => r.id) });
        if (!res.ok) throw new Error(res.error || 'Could not carry over');
        if (!ready.length) {
          toast.success(`${res.carried} reader${res.carried === 1 ? '' : 's'} carried to the next cycle`);
          return load();
        }
      }
      const fromAta = getAssociatedTokenAddressSync(mint, payer);
      const tx = new Transaction();
      for (const r of ready) {
        // round up by a hair so float rounding never leaves a reader 1 unit short
        const units = BigInt(Math.ceil(Number(r.amount_smp) * 10 ** SMP_DECIMALS));
        tx.add(createTransferCheckedInstruction(fromAta, mint, r.ata, payer, units, SMP_DECIMALS));
      }
      tx.feePayer = payer;
      const signature = await wallet.signAndSendTransaction(tx);
      if (!signature || typeof signature !== 'string') throw new Error('The wallet did not return a transaction');
      let res = await readerAction('rewards_batch_confirm', { cycle_no: b.cycle_no, batch_no: b.batch_no, signature });
      if (!res.ok && /not found yet/i.test(res.error || '')) {
        await new Promise((r) => setTimeout(r, 4000));
        res = await readerAction('rewards_batch_confirm', { cycle_no: b.cycle_no, batch_no: b.batch_no, signature });
      }
      if (!res.ok) throw new Error(`Sent (${signature.slice(0, 8)}…) but not confirmed: ${res.error}`);
      toast.success(`Batch ${b.batch_no + 1} paid: ${res.paid} readers · ${fmt(res.total_smp)} SMP`);
      load();
    } catch (e) {
      toast.error(e?.message || 'Batch failed');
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

  const cur = data.current;
  return (
    <View>
      <GelGlass radius={24} glow={false} innerStyle={{ padding: 16 }} style={{ marginBottom: 14 }}>
        <Text style={s.h}>Reward pool</Text>
        <Text style={s.sub}>
          SMP shared every 10 days by reading points.{cur ? ` Current cycle ${cur.cycle_no + 1} ends ${dateOf(cur.ends_at)} · ${fmt(cur.readers)} readers · ${fmt(cur.total_points)} pts.` : ''}
        </Text>
        <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-end', marginTop: 10 }}>
          <View style={{ flex: 1 }}>
            <GelInput label="SMP per cycle" value={poolInput} onChangeText={setPoolInput} keyboardType="numeric" placeholder="e.g. 2857143" />
          </View>
          <GelButton small label="Save" icon="check" loading={savingPool} onPress={savePool} />
        </View>
        {!data.pool_smp ? <Text style={[s.sub, { color: colors.danger, marginTop: 8 }]}>No pool set — cycles can't close until it is.</Text> : null}
      </GelGlass>

      <Text style={s.section}>Waiting to send</Text>
      {data.batches.length ? (
        data.batches.map((b) => {
          const key = `${b.cycle_no}:${b.batch_no}`;
          return (
            <GelGlass key={key} radius={22} glow={false} innerStyle={{ padding: 14 }} style={{ marginBottom: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <View style={{ flex: 1 }}>
                  <Text style={s.h}>Cycle {b.cycle_no + 1} · Batch {b.batch_no + 1}</Text>
                  <Text style={s.sub}>{b.recipients.length} readers · {fmt(b.total_smp)} SMP</Text>
                </View>
                <GelButton small label="Sign & send" icon="paper-plane" loading={busy === key} disabled={!!busy && busy !== key} onPress={() => sendBatch(b)} />
              </View>
              {b.recipients.map((r) => (
                <View key={r.id} style={s.rec}>
                  <Text style={s.recName} numberOfLines={1}>{r.name}</Text>
                  <Text style={s.recAmt}>{fmt(r.amount_smp)} SMP</Text>
                </View>
              ))}
            </GelGlass>
          );
        })
      ) : (
        <Text style={s.empty}>Nothing to send. Batches appear here when a cycle ends.</Text>
      )}

      <Text style={s.section}>Recent cycles</Text>
      {data.cycles.length ? data.cycles.map((c) => (
        <View key={c.cycle_no} style={s.cycleRow}>
          <FontAwesome5 name={c.status === 'paid' ? 'check-circle' : 'hourglass-half'} size={14} color={c.status === 'paid' ? colors.success : colors.accent} solid />
          <Text style={s.cycleText}>
            Cycle {c.cycle_no + 1} · {dateOf(c.starts_at)}–{dateOf(c.ends_at)} · {fmt(c.pool_smp)} SMP · {fmt(c.readers)} readers
          </Text>
          <Text style={[s.cycleText, { color: c.status === 'paid' ? colors.success : colors.accent, flex: 0 }]}>{c.status === 'paid' ? 'Paid' : 'Sending'}</Text>
        </View>
      )) : <Text style={s.empty}>The first cycle closes 11 Dec.</Text>}
      <Text style={[s.sub, { textAlign: 'center', marginTop: 12 }]} onPress={() => Linking.openURL('https://solscan.io').catch(() => {})}>
        Each batch is checked on-chain before readers are marked paid.
      </Text>
    </View>
  );
}

const styles = (c) => StyleSheet.create({
  h: { color: c.textPrimary, fontSize: 16, fontWeight: '900' },
  sub: { color: c.textSecondary, fontSize: 12, marginTop: 3, lineHeight: 17 },
  section: { color: c.textPrimary, fontSize: 17, fontWeight: '900', marginTop: 6, marginBottom: 8 },
  rec: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, marginTop: 6 },
  recName: { color: c.textSecondary, fontSize: 13, flex: 1, marginRight: 8 },
  recAmt: { color: c.textPrimary, fontSize: 13, fontWeight: '800' },
  cycleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 16, backgroundColor: c.bgCard, borderWidth: 1, borderColor: c.border, marginBottom: 8 },
  cycleText: { color: c.textPrimary, fontSize: 12, flex: 1 },
  empty: { color: c.textMuted, textAlign: 'center', paddingVertical: 16 },
});
