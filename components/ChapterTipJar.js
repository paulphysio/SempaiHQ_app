// components/ChapterTipJar.js
// Tip jar at the end of a chapter — only for writers on the page_tip_writers list (others get tips on
// their profile only). Each chapter's jar fills to $100; once full it stops taking tips.
// Tips go straight to the writer's wallet; the server (reader-actions → money_event, type chapter_tip)
// checks on-chain that the writer received them before they count toward the jar.
import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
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
import { publicName } from '../utils/people';
import { Jar } from './DonationJar';
import { USDC_MINT_ADDRESS, SKR_MINT_ADDRESS, RPC_URL, USDC_DECIMALS, SKR_DECIMALS, TREASURY_PUBLIC_KEY } from '../constants';

const connection = new Connection(RPC_URL, 'confirmed');
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const CAP = 100; // dollars per chapter
// Page tips keep 20% for SempaiHQ (profile tips stay 100% the creator's)
const PLATFORM_PCT = 20;
const TREASURY = new PublicKey(TREASURY_PUBLIC_KEY);
const authorPart = (n) => Math.floor((n * (100 - PLATFORM_PCT)) / 100);

const ORANGE = '#F36316';
const BLUE = '#2B7FFF';
const CREAM = '#FFF4DE';
const CREAM_DEEP = '#F5E3BE';
const INK = '#1D1A2B';

const LINE = 'This poor author needs some coffee and donuts. Who’s paying for real?';
const USD_STEPS = [1, 2, 5, 10, 20, 50, 100];
const usd = (n) => `$${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: n >= 10 ? 0 : 2 })}`;

async function usdPriceOf(mint) {
  try {
    const j = await (await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`)).json();
    const p = Number(j?.[mint]?.usdPrice ?? j?.data?.[mint]?.price);
    return p > 0 ? p : null;
  } catch {
    return null;
  }
}

// "This poor author…" typed out, with a bobbing coffee and donut
function Hungry({ full }) {
  const reduce = useReduceMotion();
  const [shown, setShown] = useState(reduce ? LINE.length : 0);
  const bob = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduce || full) { setShown(LINE.length); return undefined; }
    setShown(0);
    const t = setInterval(() => setShown((n) => (n >= LINE.length ? n : n + 1)), 32);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(bob, { toValue: 1, duration: 650, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(bob, { toValue: 0, duration: 650, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => { clearInterval(t); loop.stop(); };
  }, [reduce, full, bob]);
  const up = bob.interpolate({ inputRange: [0, 1], outputRange: [0, -5] });
  const down = bob.interpolate({ inputRange: [0, 1], outputRange: [-5, 0] });
  return (
    <View style={s.hungry}>
      <Animated.Text style={[s.food, { transform: [{ translateY: up }] }]}>☕</Animated.Text>
      <Text style={s.line} accessibilityLabel={full ? 'Fully funded — the author is eating good tonight.' : LINE}>
        {full ? 'Fully funded — the author is eating good tonight! 🎉' : LINE.slice(0, shown)}
      </Text>
      <Animated.Text style={[s.food, { transform: [{ translateY: down }] }]}>🍩</Animated.Text>
    </View>
  );
}

/**
 * props: writerId (users.id), chapterKey (unique per chapter, e.g. "novel:<id>:<chapter>"), chapterLabel
 */
export default function ChapterTipJar({ writerId, chapterKey, chapterLabel }) {
  const walletCtx = useContext(EmbeddedWalletContext);
  const publicKey = walletCtx?.wallet?.publicKey || null;
  const signAndSendTransaction = walletCtx?.signAndSendTransaction;

  const [writer, setWriter] = useState(null); // null = not on the list (render nothing)
  const [raised, setRaised] = useState(0);
  const [tippers, setTippers] = useState(0);
  const [open, setOpen] = useState(false);
  const [currency, setCurrency] = useState('USDC');
  const [dollars, setDollars] = useState('');
  const [sending, setSending] = useState(false);
  const [burst, setBurst] = useState(0);

  const loadRaised = useCallback(async () => {
    if (!chapterKey) return;
    const { data } = await supabase
      .from('money_events')
      .select('usd_value, wallet')
      .eq('event_type', 'chapter_tip')
      .eq('meta->>chapter', chapterKey)
      .limit(500);
    const rows = data || [];
    setRaised(rows.reduce((t, r) => t + (Number(r.usd_value) || 0), 0));
    setTippers(new Set(rows.map((r) => r.wallet).filter(Boolean)).size);
  }, [chapterKey]);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!writerId || !chapterKey) return;
      try {
        const { data: on } = await supabase.from('page_tip_writers').select('user_id').eq('user_id', writerId).maybeSingle();
        if (!on || !alive) return;
        const { data: u } = await supabase.from('users').select('id, name, wallet_address').eq('id', writerId).maybeSingle();
        if (!alive || !u?.wallet_address) return;
        setWriter(u);
        loadRaised();
      } catch {
        // no jar
      }
    })();
    return () => { alive = false; };
  }, [writerId, chapterKey, loadRaised]);

  if (!writer) return null;
  const isMe = publicKey && publicKey.toString() === writer.wallet_address;
  const left = Math.max(0, CAP - raised);
  const full = left < 0.5;
  const pct = Math.min(100, Math.round((raised / CAP) * 100));
  const name = publicName(writer, 'the author');

  const send = async () => {
    const want = parseFloat(dollars);
    if (!Number.isFinite(want) || want < 1) { toast.error('Tips start at $1.'); return; }
    if (want > left + 0.01) { toast.error(`This chapter only needs ${usd(left)} more.`); return; }
    if (!publicKey || !signAndSendTransaction) { toast.info('Sign in with your wallet to tip.'); return; }
    setSending(true);
    try {
      const to = new PublicKey(writer.wallet_address);
      const ix = [];
      let amount;
      if (currency === 'SOL') {
        const price = await usdPriceOf(SOL_MINT);
        if (!price) throw new Error("Couldn't get the SOL price — try USDC.");
        const lamports = Math.floor((want / price) * 1e9);
        const bal = await connection.getBalance(publicKey);
        if (bal < lamports + 10000) throw new Error(`Not enough SOL. You have ${(bal / 1e9).toFixed(4)} SOL.`);
        const toAuthor = authorPart(lamports);
        ix.push(SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: to, lamports: toAuthor }));
        ix.push(SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: TREASURY, lamports: lamports - toAuthor }));
        amount = lamports / 1e9;
      } else {
        const mint = new PublicKey(currency === 'USDC' ? USDC_MINT_ADDRESS : SKR_MINT_ADDRESS);
        const decimals = currency === 'USDC' ? USDC_DECIMALS : SKR_DECIMALS;
        const price = currency === 'USDC' ? 1 : await usdPriceOf(mint.toString());
        if (!price) throw new Error(`Couldn't get the ${currency} price — try USDC.`);
        const units = Math.floor((want / price) * 10 ** decimals);
        const mine = getAssociatedTokenAddressSync(mint, publicKey);
        const theirs = getAssociatedTokenAddressSync(mint, to, true);
        const info = await connection.getAccountInfo(mine);
        if (!info) throw new Error(`You don't have any ${currency} yet.`);
        const have = Number(info.data.readBigUInt64LE(64));
        if (have < units) throw new Error(`Not enough ${currency}. You have ${(have / 10 ** decimals).toFixed(2)}.`);
        const hq = getAssociatedTokenAddressSync(mint, TREASURY, true);
        const toAuthor = authorPart(units);
        ix.push(createAssociatedTokenAccountIdempotentInstruction(publicKey, theirs, to, mint));
        ix.push(createAssociatedTokenAccountIdempotentInstruction(publicKey, hq, TREASURY, mint));
        ix.push(createTransferInstruction(mine, theirs, publicKey, toAuthor));
        ix.push(createTransferInstruction(mine, hq, publicKey, units - toAuthor));
        amount = units / 10 ** decimals;
      }
      const tx = new Transaction().add(...ix);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      tx.recentBlockhash = blockhash;
      tx.feePayer = publicKey;
      const signature = await signAndSendTransaction(tx);
      const conf = await connection.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, 'confirmed');
      if (conf?.value?.err) throw new Error('The transaction failed on-chain.');

      await logMoneyEvent({
        event_type: 'chapter_tip',
        direction: 'out',
        asset: currency,
        amount,
        wallet: publicKey.toString(),
        counterparty: writer.wallet_address,
        title: `Tip for ${chapterLabel || 'a chapter'}`,
        tx_sig: signature,
        meta: { chapter: chapterKey, creator_id: writer.id, usd: want, platform_pct: PLATFORM_PCT },
      });
      setBurst((b) => b + 1);
      setDollars('');
      toast.success(`Coffee's on you! ${name} says thanks ☕🍩`);
      setTimeout(loadRaised, 1500);
    } catch (e) {
      toast.error(e?.message || "Couldn't send the tip.");
    } finally {
      setSending(false);
    }
  };

  const steps = USD_STEPS.filter((n) => n <= Math.floor(left));

  return (
    <>
      <View style={s.card}>
        <Hungry full={full} />
        <View style={s.row}>
          <Jar fill={raised / CAP} size={0.58} burst={burst} />
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={s.kicker}>CHAPTER TIP JAR</Text>
            <Text style={s.amount}>
              <Text style={{ color: ORANGE }}>{usd(raised)}</Text>
              <Text style={s.of}>{` of ${usd(CAP)}`}</Text>
            </Text>
            <View style={s.meter}>
              <View style={[s.meterFill, { width: `${Math.max(2, pct)}%` }]} />
              <Text style={s.meterPct}>{pct}%</Text>
            </View>
            <Text style={s.small}>{tippers} {tippers === 1 ? 'reader' : 'readers'} chipped in</Text>
          </View>
        </View>
        {!isMe && !full ? (
          <Pressable
            onPress={() => setOpen(true)}
            style={({ pressed }) => [s.cta, pressed && { transform: [{ translateY: 2 }], shadowOffset: { width: 1, height: 1 } }]}
            accessibilityRole="button"
            accessibilityLabel={`Tip ${name} for this chapter`}
          >
            <Icon name="mug-hot" size={13} color="#fff" />
            <Text style={s.ctaText}>{`Buy ${name} a coffee`}</Text>
          </Pressable>
        ) : null}
      </View>

      <GelModal
        visible={open}
        onClose={() => !sending && setOpen(false)}
        dismissable={!sending}
        variant="sheet"
        icon="mug-hot"
        tone={ORANGE}
        title={`Tip ${name}`}
        subtitle={`${100 - PLATFORM_PCT}% goes straight to ${name}, ${PLATFORM_PCT}% keeps SempaiHQ running. This chapter's jar takes up to ${usd(CAP)} — ${usd(left)} to go.`}
        actions={[{
          label: dollars ? `Tip $${dollars} in ${currency}` : 'Tip',
          icon: 'heart',
          loading: sending,
          disabled: !dollars,
          onPress: send,
        }]}
      >
        <GelChips options={['USDC', 'SOL', 'SKR']} value={currency} onChange={setCurrency} disabled={sending} />
        <View style={s.quickRow}>
          {steps.map((q) => {
            const on = dollars === String(q);
            return (
              <Pressable key={q} onPress={() => setDollars(String(q))} disabled={sending} style={[s.quick, on && s.quickOn]} accessibilityRole="button" accessibilityLabel={`${q} dollars`}>
                <Text style={[s.quickText, on && { color: '#fff' }]}>${q}</Text>
              </Pressable>
            );
          })}
        </View>
        <GelInput
          placeholder="Amount in $ (1 – 100)"
          keyboardType="decimal-pad"
          value={dollars}
          onChangeText={(t) => setDollars(t.replace(/[^0-9.]/g, ''))}
          editable={!sending}
          hint={currency === 'USDC' ? `$${dollars || 0} in USDC → ${name}` : `Paid in ${currency} at today's price → ${name}`}
          style={{ marginTop: 10 }}
        />
      </GelModal>
    </>
  );
}

const s = StyleSheet.create({
  card: {
    marginTop: 18, padding: 14, borderRadius: 20, backgroundColor: CREAM, borderWidth: 2, borderColor: ORANGE,
    shadowColor: BLUE, shadowOffset: { width: 4, height: 4 }, shadowOpacity: 1, shadowRadius: 0, elevation: 5,
  },
  hungry: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, minHeight: 40 },
  food: { fontSize: 20 },
  line: { flex: 1, color: INK, fontSize: 13.5, fontWeight: '800', fontStyle: 'italic', marginHorizontal: 8, textAlign: 'center' },
  row: { flexDirection: 'row', alignItems: 'center' },
  kicker: { color: BLUE, fontSize: 9.5, fontWeight: '900', letterSpacing: 1.4 },
  amount: { fontSize: 22, fontWeight: '900', marginTop: 1 },
  of: { color: '#5b5466', fontSize: 14, fontWeight: '700' },
  meter: { height: 16, borderRadius: 8, backgroundColor: CREAM_DEEP, marginTop: 6, overflow: 'hidden', justifyContent: 'center', borderWidth: 1.5, borderColor: INK },
  meterFill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: ORANGE },
  meterPct: { alignSelf: 'center', color: INK, fontSize: 10, fontWeight: '900' },
  small: { color: '#5b5466', fontSize: 11.5, marginTop: 5 },
  cta: {
    marginTop: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: ORANGE,
    paddingVertical: 12, borderRadius: 14, borderWidth: 2, borderColor: INK,
    shadowColor: BLUE, shadowOffset: { width: 3, height: 3 }, shadowOpacity: 1, shadowRadius: 0, elevation: 4,
  },
  ctaText: { color: '#fff', fontWeight: '900', fontSize: 14.5 },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  quick: { minWidth: 56, alignItems: 'center', paddingVertical: 9, paddingHorizontal: 10, borderRadius: 12, borderWidth: 2, borderColor: BLUE, backgroundColor: CREAM },
  quickOn: { backgroundColor: BLUE, borderColor: BLUE },
  quickText: { color: BLUE, fontWeight: '900', fontSize: 13 },
});
