// components/DonationJar.js
// "Support SempaiHQ" donation jar for DAO Governance: anyone can tip the startup in SOL, USDC or SKR.
// The money goes straight to the treasury wallet; the server (reader-actions → money_event, type
// hq_donation) checks on-chain that the treasury received it before it shows in the feed and the jar.
import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, Animated, Easing, StyleSheet } from 'react-native';
import { Connection, PublicKey, Transaction, SystemProgram } from '@solana/web3.js';
import {
  getAssociatedTokenAddressSync,
  createTransferInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
} from '@solana/spl-token';
import Icon from 'react-native-vector-icons/FontAwesome5';
import { supabase } from '../services/supabaseClient';
import { EmbeddedWalletContext } from './ConnectButtonEnhanced';
import { GelModal, GelInput, GelChips } from './gel/GelKit';
import { toast } from './Toast';
import { useReduceMotion } from './MangaUI';
import { logMoneyEvent } from '../services/moneyFeed';
import { namesFor, shortAddress } from '../utils/people';
import {
  TREASURY_PUBLIC_KEY,
  USDC_MINT_ADDRESS,
  SKR_MINT_ADDRESS,
  RPC_URL,
  USDC_DECIMALS,
  SKR_DECIMALS,
} from '../constants';

const connection = new Connection(RPC_URL, 'confirmed');
const TREASURY = new PublicKey(TREASURY_PUBLIC_KEY);

// Orange + electric blue on cream
const ORANGE = '#F36316';
const BLUE = '#2B7FFF';
const CREAM = '#FFF4DE';
const CREAM_DEEP = '#F5E3BE';
const INK = '#1D1A2B';

// The jar is a DAILY goal: it fills toward $500 each day and starts again at midnight West
// Africa Time (UTC+1). Donations are never blocked — going past the goal is celebrated.
const DAILY_GOAL = 500;
const WAT_MS = 3600000;
const todayStartWAT = () => {
  const local = new Date(Date.now() + WAT_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - WAT_MS);
};
const QUICK = { SOL: ['0.05', '0.1', '0.5', '1'], USDC: ['5', '10', '25', '100'], SKR: ['50', '100', '500', '1000'] };
const money = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: n >= 100 ? 0 : 2 })}`;

/* ── the jar ──────────────────────────────────────────────────────────── */
export function Jar({ fill, size = 1, burst = 0 }) {
  const reduce = useReduceMotion();
  const level = useRef(new Animated.Value(0)).current;
  const coins = useRef([0, 1, 2].map(() => new Animated.Value(0))).current;
  const shake = useRef(new Animated.Value(0)).current;
  const W = 66 * size;
  const H = 82 * size;

  useEffect(() => {
    Animated.timing(level, { toValue: Math.max(0.06, Math.min(1, fill)), duration: reduce ? 0 : 1100, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [fill, reduce, level]);

  // coins keep dropping in, one after another
  useEffect(() => {
    if (reduce) return undefined;
    const loops = coins.map((c, i) =>
      Animated.loop(Animated.sequence([
        Animated.delay(i * 700),
        Animated.timing(c, { toValue: 1, duration: 1100, easing: Easing.in(Easing.quad), useNativeDriver: true }),
        Animated.timing(c, { toValue: 0, duration: 0, useNativeDriver: true }),
        Animated.delay(900),
      ])));
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [reduce, coins]);

  // a little wobble when someone just donated
  useEffect(() => {
    if (!burst || reduce) return;
    shake.setValue(0);
    Animated.sequence([
      Animated.timing(shake, { toValue: 1, duration: 90, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -1, duration: 90, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0.6, duration: 90, useNativeDriver: true }),
      Animated.spring(shake, { toValue: 0, useNativeDriver: true, bounciness: 14 }),
    ]).start();
  }, [burst, reduce, shake]);

  const bodyH = H - 16 * size;
  const height = level.interpolate({ inputRange: [0, 1], outputRange: [0, bodyH - 6 * size] });
  const rotate = shake.interpolate({ inputRange: [-1, 1], outputRange: ['-7deg', '7deg'] });

  return (
    <Animated.View style={{ width: W, height: H + 14 * size, alignItems: 'center', transform: [{ rotate }] }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/* falling coins */}
      {coins.map((c, i) => (
        <Animated.View
          key={i}
          style={[j.coin, {
            width: 13 * size, height: 13 * size, borderRadius: 7 * size, left: W / 2 - 6.5 * size + (i - 1) * 12 * size,
            opacity: c.interpolate({ inputRange: [0, 0.1, 0.85, 1], outputRange: [0, 1, 1, 0] }),
            transform: [{ translateY: c.interpolate({ inputRange: [0, 1], outputRange: [-6 * size, H * 0.55] }) }],
          }]}
        >
          <Text style={{ color: '#fff', fontSize: 7.5 * size, fontWeight: '900' }}>$</Text>
        </Animated.View>
      ))}
      {/* lid */}
      <View style={[j.lid, { width: W * 0.62, height: 9 * size, borderRadius: 4 * size, marginTop: 10 * size }]}>
        <View style={[j.slot, { width: W * 0.26, height: 2.5 * size }]} />
      </View>
      {/* glass */}
      <View style={[j.body, { width: W, height: bodyH, borderRadius: 18 * size, borderWidth: 2.5 * size }]}>
        <Animated.View style={[j.fill, { height, borderRadius: 13 * size }]}>
          <View style={[j.fillTop, { height: 6 * size }]} />
        </Animated.View>
        <View style={[j.shine, { width: 6 * size, height: bodyH * 0.5, borderRadius: 3 * size, left: 8 * size, top: 9 * size }]} />
      </View>
    </Animated.View>
  );
}

const j = StyleSheet.create({
  coin: { position: 'absolute', top: 0, zIndex: 3, backgroundColor: ORANGE, borderWidth: 1.5, borderColor: '#FFC27A', alignItems: 'center', justifyContent: 'center' },
  lid: { backgroundColor: BLUE, alignItems: 'center', justifyContent: 'center', zIndex: 2 },
  slot: { backgroundColor: INK, borderRadius: 2 },
  body: { marginTop: -1, borderColor: 'rgba(43,127,255,0.55)', backgroundColor: 'rgba(255,255,255,0.55)', overflow: 'hidden', justifyContent: 'flex-end', padding: 3 },
  fill: { backgroundColor: ORANGE, overflow: 'hidden' },
  fillTop: { backgroundColor: '#FF9A4D' },
  shine: { position: 'absolute', backgroundColor: 'rgba(255,255,255,0.7)' },
});

/* ── card + sheet ─────────────────────────────────────────────────────── */
export default function DonationJar() {
  const walletCtx = useContext(EmbeddedWalletContext);
  const publicKey = walletCtx?.wallet?.publicKey || null;
  const signAndSendTransaction = walletCtx?.signAndSendTransaction;

  const [stats, setStats] = useState({ total: 0, today: 0, donors: 0, recent: [] });
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState('USDC');
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [burst, setBurst] = useState(0);

  const load = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('money_events')
        .select('usd_value, amount, asset, wallet, created_at')
        .eq('event_type', 'hq_donation')
        .order('created_at', { ascending: false })
        .limit(1000);
      const rows = data || [];
      const total = rows.reduce((s, r) => s + (Number(r.usd_value) || 0), 0);
      const since = todayStartWAT().getTime();
      const today = rows.reduce((s, r) => s + (new Date(r.created_at).getTime() >= since ? Number(r.usd_value) || 0 : 0), 0);
      const donors = new Set(rows.map((r) => r.wallet).filter(Boolean)).size;
      const recentRows = rows.slice(0, 4);
      const names = await namesFor(recentRows.map((r) => r.wallet));
      setStats({
        total,
        today,
        donors,
        recent: recentRows.map((r) => ({
          name: names[r.wallet]?.name || (r.wallet ? shortAddress(r.wallet) : 'Someone'),
          what: `${Number(r.amount || 0).toLocaleString(undefined, { maximumFractionDigits: 4 })} ${r.asset || ''}`.trim(),
        })),
      });
    } catch {
      // the jar just stays as it was
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const fill = stats.today / DAILY_GOAL;
  const smashed = stats.today >= DAILY_GOAL;

  const send = async () => {
    const n = parseFloat(amount);
    if (!Number.isFinite(n) || n <= 0) { toast.error('Enter an amount greater than 0.'); return; }
    if (n > 1000000) { toast.error('That amount is too large.'); return; }
    if (!publicKey || !signAndSendTransaction) { toast.info('Sign in with your wallet to donate.'); return; }
    setSending(true);
    try {
      const ix = [];
      if (currency === 'SOL') {
        const lamports = Math.floor(n * 1e9);
        if (lamports <= 0) throw new Error('Amount too small.');
        const bal = await connection.getBalance(publicKey);
        if (bal < lamports + 10000) throw new Error(`Not enough SOL. You have ${(bal / 1e9).toFixed(4)} SOL.`);
        ix.push(SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: TREASURY, lamports }));
      } else {
        const mint = new PublicKey(currency === 'USDC' ? USDC_MINT_ADDRESS : SKR_MINT_ADDRESS);
        const decimals = currency === 'USDC' ? USDC_DECIMALS : SKR_DECIMALS;
        const units = Math.floor(n * 10 ** decimals);
        if (units <= 0) throw new Error('Amount too small.');
        const mine = getAssociatedTokenAddressSync(mint, publicKey);
        const theirs = getAssociatedTokenAddressSync(mint, TREASURY, true);
        const info = await connection.getAccountInfo(mine);
        if (!info) throw new Error(`You don't have any ${currency} yet.`);
        const have = Number(info.data.readBigUInt64LE(64));
        if (have < units) throw new Error(`Not enough ${currency}. You have ${(have / 10 ** decimals).toFixed(2)}.`);
        ix.push(createAssociatedTokenAccountIdempotentInstruction(publicKey, theirs, TREASURY, mint));
        ix.push(createTransferInstruction(mine, theirs, publicKey, units));
      }
      const tx = new Transaction().add(...ix);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      tx.recentBlockhash = blockhash;
      tx.feePayer = publicKey;
      const signature = await signAndSendTransaction(tx);
      const conf = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
      if (conf?.value?.err) throw new Error('The transaction failed on-chain.');

      await logMoneyEvent({
        event_type: 'hq_donation',
        direction: 'out',
        asset: currency,
        amount: n,
        wallet: publicKey.toString(),
        counterparty: TREASURY_PUBLIC_KEY,
        title: `Donation to SempaiHQ ${n} ${currency}`,
        tx_sig: signature,
        meta: { currency },
      });
      setBurst((b) => b + 1);
      setAmount('');
      toast.success('Thank you for backing SempaiHQ! 🧡');
      load();
    } catch (e) {
      toast.error(e?.message || "Couldn't send the donation.");
    } finally {
      setSending(false);
    }
  };

  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        style={({ pressed }) => [s.card, pressed && { transform: [{ scale: 0.985 }] }]}
        accessibilityRole="button"
        accessibilityLabel={`Donation jar: ${money(stats.today)} of today's ${money(DAILY_GOAL)} goal, ${money(stats.total)} raised in total from ${stats.donors} supporters. Tap to donate to SempaiHQ.`}
      >
        <Jar fill={fill} size={0.62} burst={burst} />
        <View style={{ flex: 1, marginLeft: 12 }}>
          <Text style={s.kicker}>DONATION JAR</Text>
          <Text style={s.title} numberOfLines={1}>Back SempaiHQ</Text>
          <Text style={s.sub} numberOfLines={1}>
            <Text style={{ color: ORANGE, fontWeight: '900' }}>{money(stats.today)}</Text>
            {smashed ? ` today 🎉 · goal ${money(DAILY_GOAL)} smashed` : ` of ${money(DAILY_GOAL)} today`}
          </Text>
          <View style={s.bar}><View style={[s.barFill, { width: `${Math.max(3, Math.min(100, fill * 100))}%` }]} /></View>
        </View>
        <View style={s.cta}>
          <Icon name="hand-holding-heart" size={12} color="#fff" />
          <Text style={s.ctaText}>Tip us</Text>
        </View>
      </Pressable>

      <GelModal
        visible={open}
        onClose={() => !sending && setOpen(false)}
        dismissable={!sending}
        variant="sheet"
        icon="hand-holding-heart"
        tone={ORANGE}
        title="Support SempaiHQ"
        subtitle="Tips go straight to the SempaiHQ treasury and help us build for readers and creators. Every donation shows in the Treasury feed."
        actions={[{
          label: amount ? `Donate ${amount} ${currency}` : 'Donate',
          icon: 'heart',
          loading: sending,
          disabled: !amount,
          onPress: send,
        }]}
      >
        <View style={s.hero}>
          <Jar fill={fill} size={1.35} burst={burst} />
          <View style={{ flex: 1, marginLeft: 16 }}>
            <Text style={s.heroTotal}>{money(stats.today)}</Text>
            <Text style={s.heroSub}>{smashed ? `today — ${money(DAILY_GOAL)} goal smashed 🎉` : `raised today of our ${money(DAILY_GOAL)} daily goal`}</Text>
            <View style={[s.bar, { marginTop: 8 }]}><View style={[s.barFill, { width: `${Math.max(3, Math.min(100, fill * 100))}%` }]} /></View>
            <Text style={[s.heroSub, { marginTop: 6 }]}>{money(stats.total)} all-time · {stats.donors} {stats.donors === 1 ? 'supporter' : 'supporters'}</Text>
          </View>
        </View>

        <GelChips options={['USDC', 'SOL', 'SKR']} value={currency} onChange={(c) => { setCurrency(c); setAmount(''); }} disabled={sending} />
        <View style={s.quickRow}>
          {QUICK[currency].map((q) => {
            const on = amount === q;
            return (
              <Pressable key={q} onPress={() => setAmount(q)} disabled={sending} style={[s.quick, on && s.quickOn]} accessibilityRole="button" accessibilityLabel={`${q} ${currency}`}>
                <Text style={[s.quickText, on && { color: '#fff' }]}>{q}</Text>
              </Pressable>
            );
          })}
        </View>
        <GelInput
          placeholder={currency === 'SOL' ? '0.1' : '10'}
          keyboardType="decimal-pad"
          value={amount}
          onChangeText={setAmount}
          editable={!sending}
          hint={`${currency} → SempaiHQ treasury`}
          style={{ marginTop: 10 }}
        />

        {stats.recent.length ? (
          <View style={s.recent}>
            <Text style={s.recentHead}>Recent supporters</Text>
            {stats.recent.map((r, i) => (
              <View key={i} style={s.recentRow}>
                <Icon name="heart" size={10} color={ORANGE} solid />
                <Text style={s.recentName} numberOfLines={1}>{r.name}</Text>
                <Text style={s.recentWhat}>{r.what}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </GelModal>
    </>
  );
}

const s = StyleSheet.create({
  card: {
    flexDirection: 'row', alignItems: 'center', marginHorizontal: 16, marginTop: 4, marginBottom: 8,
    paddingVertical: 8, paddingHorizontal: 12, borderRadius: 18, backgroundColor: CREAM,
    borderWidth: 2, borderColor: ORANGE,
    shadowColor: BLUE, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 0.9, shadowRadius: 0, elevation: 4,
  },
  kicker: { color: BLUE, fontSize: 9.5, fontWeight: '900', letterSpacing: 1.4 },
  title: { color: INK, fontSize: 15, fontWeight: '900', marginTop: 1 },
  sub: { color: '#5b5466', fontSize: 11.5, marginTop: 2 },
  bar: { height: 6, borderRadius: 3, backgroundColor: CREAM_DEEP, marginTop: 6, overflow: 'hidden' },
  barFill: { height: '100%', borderRadius: 3, backgroundColor: ORANGE },
  cta: {
    flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: ORANGE, paddingHorizontal: 12, paddingVertical: 9,
    borderRadius: 14, marginLeft: 10, borderWidth: 2, borderColor: INK,
    shadowColor: BLUE, shadowOffset: { width: 2, height: 2 }, shadowOpacity: 1, shadowRadius: 0, elevation: 3,
  },
  ctaText: { color: '#fff', fontWeight: '900', fontSize: 13 },
  hero: { flexDirection: 'row', alignItems: 'center', backgroundColor: CREAM, borderRadius: 18, padding: 14, marginBottom: 14, borderWidth: 2, borderColor: CREAM_DEEP },
  heroTotal: { color: ORANGE, fontSize: 28, fontWeight: '900' },
  heroSub: { color: '#5b5466', fontSize: 12.5, fontWeight: '600' },
  quickRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  quick: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 12, borderWidth: 2, borderColor: BLUE, backgroundColor: CREAM },
  quickOn: { backgroundColor: BLUE, borderColor: BLUE },
  quickText: { color: BLUE, fontWeight: '900', fontSize: 13 },
  recent: { marginTop: 14, backgroundColor: CREAM, borderRadius: 14, padding: 12 },
  recentHead: { color: INK, fontWeight: '900', fontSize: 12, marginBottom: 6 },
  recentRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 3 },
  recentName: { flex: 1, color: INK, fontSize: 12.5, fontWeight: '700' },
  recentWhat: { color: ORANGE, fontSize: 12, fontWeight: '800' },
});
