// screens/DAOGovernanceScreen.js
// Live money-activity feed (DexScreener-style) backed by the public money_events table.
import { GelPageHeader } from '../components/gel/GelGate';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  RefreshControl,
  Linking,
  ScrollView,
  Animated,
  Image,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useNavigation, useRoute } from '@react-navigation/native';
import Icon from 'react-native-vector-icons/FontAwesome5';
import { supabase } from '../services/supabaseClient';
import { useTheme } from '../context/ThemeContext';
import { namesFor, looksLikeAddress, scrubAddresses, shortAddress, isTreasury, TREASURY_NAME, useIsSuperuser } from '../utils/people';
import DonationJar from '../components/DonationJar';

const PAGE_SIZE = 40;
const SOLSCAN = 'https://solscan.io/tx/';

// Tabs. "All" is every money movement; points have their own tab so they never drown out payments.
// The category of a row is set by the database (money_event_category in
// migrations/20261216_money_feed_everything.sql); categoryOf() mirrors it for rows saved before that.
const CATEGORIES = [
  { key: 'all',      label: 'All',       icon: 'stream',       color: '#F36316', hint: 'Every payment, payout and swap' },
  { key: 'reading',  label: 'Reading',   icon: 'book-open',    color: '#4da3ff', hint: 'Chapter & manga unlocks, subscriptions, HQ Pass' },
  { key: 'creators', label: 'Creators',  icon: 'feather-alt',  color: '#ff6b9d', hint: 'Badges, writer subscriptions, tips, Pioneers' },
  { key: 'bazaar',   label: 'Bazaar',    icon: 'store',        color: '#F59E0B', hint: 'Book sales, lends and refunds' },
  { key: 'kaiji',    label: 'Kaiji',     icon: 'dice',         color: '#a78bfa', hint: 'Wagers, winnings, refunds and fees' },
  { key: 'wallet',   label: 'Wallet',    icon: 'wallet',       color: '#22d3ee', hint: 'Sends, swaps, cash-outs, wallet upgrades' },
  { key: 'treasury', label: 'Treasury',  icon: 'landmark',     color: '#44ff88', hint: 'Donations, withdrawals, reward payouts and pool decisions' },
  { key: 'points',   label: 'Points',    icon: 'star',         color: '#FFC857', hint: 'Reading, comment and referral points' },
];
const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.key, c]));

const TYPE_META = {
  // reading
  chapter_unlock:        { icon: 'book-open',       label: 'Chapter unlock' },
  manga_unlock:          { icon: 'book-reader',     label: 'Manga unlock' },
  manga_subscription:    { icon: 'star',            label: 'Manga subscription' },
  ad_unlock:             { icon: 'tv',              label: 'Ad unlock' },
  hq_pass:               { icon: 'ticket-alt',      label: 'HQ Pass' },
  // creators
  badge_purchase:        { icon: 'award',           label: 'Badge' },
  writer_subscription:   { icon: 'heart',           label: 'Writer subscription' },
  creator_tip:           { icon: 'gift',            label: 'Tip' },
  chapter_tip:           { icon: 'mug-hot',         label: 'Chapter tip' },
  pioneer_badge:         { icon: 'flag',            label: 'Pioneer' },
  seeker_badge:          { icon: 'binoculars',      label: 'Seeker' },
  held_earnings_paid:    { icon: 'hand-holding-usd', label: 'Held earnings paid' },
  // bazaar
  bazaar_purchase:       { icon: 'shopping-bag',    label: 'Purchase' },
  bazaar_lend:           { icon: 'hand-holding',    label: 'Lend' },
  bazaar_refund_request: { icon: 'question-circle', label: 'Refund request' },
  bazaar_refund:         { icon: 'undo',            label: 'Refund approved' },
  bazaar_refund_declined:{ icon: 'ban',             label: 'Refund declined' },
  // kaiji
  kaiji_deposit:         { icon: 'coins',           label: 'Wager' },
  kaiji_payout:          { icon: 'trophy',          label: 'Winnings' },
  kaiji_fee:             { icon: 'percent',         label: 'Fee' },
  kaiji_refund:          { icon: 'undo',            label: 'Refund' },
  kaiji_deposit_refund:  { icon: 'undo',            label: 'Deposit refund' },
  kaiji_sol_swap:        { icon: 'exchange-alt',    label: 'Fee → SOL' },
  // wallet
  token_send:            { icon: 'paper-plane',     label: 'Send' },
  jupiter_swap:          { icon: 'exchange-alt',    label: 'Swap' },
  cashout_link:          { icon: 'money-bill-wave', label: 'Cash-out link' },
  cashout_cancel:        { icon: 'undo',            label: 'Cash-out cancelled' },
  wallet_move:           { icon: 'shield-alt',      label: 'Wallet upgrade' },
  dapp_tx:               { icon: 'globe',           label: 'dApp' },
  transfer:              { icon: 'paper-plane',     label: 'Transfer' },
  // treasury
  hq_donation:           { icon: 'hand-holding-heart', label: 'Donation' },
  withdrawal:            { icon: 'money-bill-wave', label: 'Withdrawal' },
  reward_payout:         { icon: 'gift',            label: 'Reading reward' },
  lending_reward:        { icon: 'medal',           label: 'Lending reward' },
  reward_pool_set:       { icon: 'sliders-h',       label: 'Pool decision' },
  reward_carry_over:     { icon: 'forward',         label: 'Carried over' },
  reward_batch_paid:     { icon: 'layer-group',     label: 'Reward batch' },
};

function categoryOf(t = '') {
  if (t.startsWith('points_')) return 'points';
  if (['chapter_unlock', 'manga_unlock', 'manga_subscription', 'ad_unlock', 'hq_pass'].includes(t)) return 'reading';
  if (['badge_purchase', 'writer_subscription', 'creator_tip', 'chapter_tip', 'pioneer_badge', 'seeker_badge', 'held_earnings_paid'].includes(t)) return 'creators';
  if (t.startsWith('bazaar_')) return 'bazaar';
  if (t.startsWith('kaiji_')) return 'kaiji';
  if (['token_send', 'jupiter_swap', 'cashout_link', 'cashout_cancel', 'wallet_move', 'dapp_tx', 'transfer'].includes(t)) return 'wallet';
  if (['hq_donation', 'withdrawal', 'reward_payout', 'reward_pool_set', 'reward_carry_over', 'reward_batch_paid', 'lending_reward', 'weekly_reward', 'kaito_reward', 'airdrop'].includes(t)) return 'treasury';
  return 'other';
}
const catOf = (e) => e.category || categoryOf(e.event_type);
const inTab = (e, tab) => (tab === 'all' ? catOf(e) !== 'points' : catOf(e) === tab);

function typeMeta(e) {
  const cat = CAT[catOf(e)] || { color: '#9ca3af' };
  if (catOf(e) === 'points') return { icon: e.event_type === 'points_referral' ? 'user-friends' : 'star', label: 'Points', color: cat.color };
  const m = TYPE_META[e.event_type] || { icon: 'money-bill', label: 'Transaction' };
  return { ...m, color: cat.color };
}

function timeAgo(iso) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isKey = (v) => typeof v === 'string' && (looksLikeAddress(v) || UUID_RE.test(v));

function formatAmount(amount, asset) {
  if (amount == null) return asset === 'BADGE' ? 'Badge' : '';
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  if (asset === 'FREE') return 'Free';
  const decimals = ['SOL'].includes(asset) ? 4 : n >= 1000 ? 0 : n >= 1 ? 2 : 4;
  return `${n.toLocaleString(undefined, { maximumFractionDigits: decimals })} ${asset || ''}`.trim();
}

const DAOGovernanceScreen = () => {
  const { isDark, colors } = useTheme();
  const styles = useMemo(() => getDAOStyles(colors), [isDark]);
  const navigation = useNavigation();
  const route = useRoute();
  const startTab = CAT[route.params?.category] ? route.params.category : 'all';
  const [tab, setTab] = useState(startTab);
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(true);
  const [totals, setTotals] = useState(null);
  const livePulse = useRef(new Animated.Value(0.4)).current;
  const channelRef = useRef(null);
  const tabRef = useRef(tab);
  const serverCategories = useRef(true); // false until the category column exists (older database)

  // A notification can open this screen on a tab
  useEffect(() => {
    const c = route.params?.category;
    if (c && CAT[c] && c !== tabRef.current) setTab(c);
  }, [route.params?.category]);

  const fetchPage = useCallback(async (which, offset = 0) => {
    const build = (useCategory) => {
      let q = supabase.from('money_events').select('*').order('created_at', { ascending: false });
      if (useCategory) q = which === 'all' ? q.neq('category', 'points') : q.eq('category', which);
      return q.range(offset, offset + PAGE_SIZE - 1);
    };
    let { data, error } = await build(serverCategories.current);
    if (error && serverCategories.current) {
      // The migration that adds `category` hasn't run yet: filter on the phone instead.
      serverCategories.current = false;
      ({ data, error } = await build(false));
    }
    if (error) throw error;
    const rows = data || [];
    return { rows: serverCategories.current ? rows : rows.filter((e) => inTab(e, which)), full: rows.length === PAGE_SIZE };
  }, []);

  const fetchTotals = useCallback(async (which) => {
    try {
      const { data, error } = await supabase.rpc('money_feed_totals', { p_category: which });
      if (!error && data) setTotals(data);
      else setTotals(null);
    } catch {
      setTotals(null);
    }
  }, []);

  const load = useCallback(async (which) => {
    try {
      const { rows, full } = await fetchPage(which, 0);
      if (tabRef.current !== which) return; // the person switched tabs meanwhile
      setEvents(rows);
      setHasMore(full);
    } catch (e) {
      console.error('[DAO feed] fetch failed:', e.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
    fetchTotals(which);
  }, [fetchPage, fetchTotals]);

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore || loading) return;
    setLoadingMore(true);
    const which = tabRef.current;
    try {
      const { rows, full } = await fetchPage(which, events.length);
      if (tabRef.current !== which) return;
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => e.id));
        return [...prev, ...rows.filter((e) => !seen.has(e.id))];
      });
      setHasMore(full);
    } catch (e) {
      console.warn('[DAO feed] more failed:', e.message);
    } finally {
      setLoadingMore(false);
    }
  }, [loadingMore, hasMore, loading, fetchPage, events.length]);

  useEffect(() => {
    tabRef.current = tab;
    setLoading(true);
    setEvents([]);
    setHasMore(true);
    load(tab);
  }, [tab, load]);

  useEffect(() => {
    // Live updates: a new row appears instantly when it belongs to the open tab.
    // Unique topic per mount — reusing a name returns the already-subscribed
    // channel and .on() after subscribe() throws.
    const topic = `money_events_feed_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    channelRef.current = supabase
      .channel(topic)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'money_events' }, (payload) => {
        const row = payload.new;
        if (!row || !inTab(row, tabRef.current)) return;
        setEvents((prev) => (prev.some((e) => e.id === row.id) ? prev : [row, ...prev]));
        setTotals((t) => (t ? {
          ...t,
          count: Number(t.count || 0) + 1,
          last_24h: Number(t.last_24h || 0) + 1,
          volume_usd: Number(t.volume_usd || 0) + (catOf(row) !== 'points' ? Number(row.usd_value) || 0 : 0),
          points: Number(t.points || 0) + (catOf(row) === 'points' && row.direction === 'in' ? Number(row.amount) || 0 : 0),
        } : t));
      })
      .subscribe();

    // Pulse the LIVE dot.
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(livePulse, { toValue: 1, duration: 900, useNativeDriver: true }),
        Animated.timing(livePulse, { toValue: 0.35, duration: 900, useNativeDriver: true }),
      ])
    );
    loop.start();

    return () => {
      loop.stop();
      if (channelRef.current) supabase.removeChannel(channelRef.current);
    };
  }, [livePulse]);

  // Who did what is shown by username, never by wallet address.
  const [names, setNames] = useState({});
  useEffect(() => {
    const keys = events.flatMap((e) => [e.wallet, e.counterparty, e.user_id, e.recipient_user_id]).filter((k) => isKey(k) && !(k in names));
    if (!keys.length) return undefined;
    let alive = true;
    namesFor(keys).then((found) => {
      if (!alive) return;
      setNames((cur) => {
        const next = { ...cur };
        keys.forEach((k) => { next[k] = found[k]?.name || null; });
        return next;
      });
    });
    return () => { alive = false; };
  }, [events]); // eslint-disable-line react-hooks/exhaustive-deps

  // Transactions open on Solscan for admins only; everyone else can read and scroll the feed.
  const isAdmin = useIsSuperuser();
  const openTx = (sig) => {
    if (isAdmin && sig) Linking.openURL(SOLSCAN + sig).catch(() => {});
  };

  const active = CAT[tab];
  const isPoints = tab === 'points';
  // Totals from the server (all-time for this tab); counted from what's loaded if it isn't there yet.
  const shownUsd = events.reduce((a, e) => a + (catOf(e) !== 'points' ? Number(e.usd_value) || 0 : 0), 0);
  const shownPts = events.reduce((a, e) => a + (catOf(e) === 'points' && e.direction === 'in' ? Number(e.amount) || 0 : 0), 0);
  const stat1 = totals ? Number(totals.count || 0) : events.length;
  const stat2 = isPoints
    ? Math.round(totals ? Number(totals.points || 0) : shownPts).toLocaleString()
    : `$${(totals ? Number(totals.volume_usd || 0) : shownUsd).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  const stat3 = totals ? Number(totals.last_24h || 0) : events.filter((e) => Date.now() - new Date(e.created_at).getTime() < 86400000).length;

  const renderEvent = ({ item }) => {
    const meta = typeMeta(item);
    const isOut = item.direction === 'out';
    const amountText = formatAmount(item.amount, item.asset);
    const who = (isTreasury(item.wallet) && TREASURY_NAME) || (item.wallet && names[item.wallet]) || (item.user_id && names[item.user_id]) || (item.wallet && looksLikeAddress(item.wallet) ? shortAddress(item.wallet) : item.user_id ? 'Reader' : '');
    const cp = item.counterparty && item.counterparty !== item.wallet ? item.counterparty : null;
    // a counterparty that isn't anyone's account shows as its shortened address
    const to = cp
      ? isKey(cp)
        ? (isTreasury(cp) && TREASURY_NAME) || names[cp] || (item.recipient_user_id && names[item.recipient_user_id]) || (looksLikeAddress(cp) ? shortAddress(cp) : '')
        : cp
      : '';
    // nobody opens treasury transactions on Solscan — admins included
    const canOpen = isAdmin && !!item.tx_sig && !isTreasury(item.wallet) && !isTreasury(item.counterparty);
    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={canOpen ? 0.7 : 1}
        disabled={!canOpen}
        onPress={() => openTx(item.tx_sig)}
      >
        <View style={[styles.iconWrap, { backgroundColor: meta.color + '22', borderColor: meta.color + '55' }]}>
          <Icon name={meta.icon} size={13} color={meta.color} />
        </View>
        <View style={styles.rowMain}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle} numberOfLines={1}>{scrubAddresses(item.title) || meta.label}</Text>
            {amountText ? (
              <Text style={[styles.rowAmount, { color: catOf(item) === 'points' ? meta.color : isOut ? '#ff6b6b' : '#44ff88' }]}>
                {amountText === 'Free' || amountText === 'Badge' ? amountText : `${isOut ? '−' : '+'}${amountText}`}
              </Text>
            ) : null}
          </View>
          {item.detail ? <Text style={styles.rowDetail} numberOfLines={1}>{scrubAddresses(item.detail)}</Text> : null}
          <View style={styles.rowBottom}>
            <View style={[styles.typePill, { borderColor: meta.color + '66', backgroundColor: meta.color + '18' }]}>
              <Text style={[styles.typePillText, { color: meta.color }]}>{tab === 'all' ? `${CAT[catOf(item)]?.label || 'Other'} · ${meta.label}` : meta.label}</Text>
            </View>
            <Text style={styles.rowMeta} numberOfLines={1}>
              {who ? who : ''}{who && to ? ' → ' : ''}{to}
            </Text>
            <Text style={styles.rowTime}>{timeAgo(item.created_at)}</Text>
          </View>
          {item.usd_value != null && Number(item.usd_value) > 0 && catOf(item) !== 'points' && item.asset !== 'USDC' && (
            <Text style={styles.rowUsd}>≈ ${Number(item.usd_value).toFixed(2)}</Text>
          )}
        </View>
        {canOpen ? <Icon name="external-link-alt" size={10} color={colors.textMuted} style={{ marginLeft: 8 }} /> : null}
      </TouchableOpacity>
    );
  };

  return (
    <View style={styles.container}>
      {/* Backdrop: the Erechtheion caryatids, washed into the theme so text stays readable */}
      <Image source={require('../assets/images/dao-bg.jpg')} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityIgnoresInvertColors />
      <LinearGradient
        pointerEvents="none"
        colors={isDark
          ? ['rgba(10,12,20,0.55)', 'rgba(10,12,20,0.82)', colors.bg]
          : ['rgba(255,250,240,0.55)', 'rgba(255,250,240,0.85)', colors.bg]}
        locations={[0, 0.45, 1]}
        style={StyleSheet.absoluteFill}
      />
      {/* Header */}
      <GelPageHeader
        title="DAO Governance"
        subtitle="Every payment, payout, swap and reward — in the open"
        right={
          <View style={styles.liveBadge}>
            <Animated.View style={[styles.liveDot, { opacity: livePulse }]} />
            <Text style={styles.liveText}>LIVE</Text>
          </View>
        }
      />

      {/* Donation jar: anyone can tip SempaiHQ */}
      <DonationJar />

      {/* Category tabs */}
      <View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.filterRow}>
          {CATEGORIES.map((c) => {
            const on = tab === c.key;
            return (
              <TouchableOpacity
                key={c.key}
                style={[styles.chip, on && { backgroundColor: c.color + '22', borderColor: c.color }]}
                onPress={() => setTab(c.key)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
              >
                <Icon name={c.icon} size={11} color={on ? c.color : colors.textMuted} />
                <Text style={[styles.chipText, on && { color: c.color }]}>{c.label}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>
      <Text style={styles.tabHint}>{active?.hint}</Text>

      {/* Stats strip — for the open tab */}
      <View style={styles.statsRow}>
        <View style={styles.statBox}>
          <Text style={styles.statValue}>{stat1.toLocaleString()}</Text>
          <Text style={styles.statLabel}>{totals ? 'All-time' : 'Loaded'}</Text>
        </View>
        <View style={styles.statBox}>
          <Text style={[styles.statValue, { color: active?.color }]}>{stat2}</Text>
          <Text style={styles.statLabel}>{isPoints ? 'Points given' : 'Volume (USD)'}</Text>
        </View>
        <View style={styles.statBox}>
          <Text style={styles.statValue}>{stat3.toLocaleString()}</Text>
          <Text style={styles.statLabel}>Last 24h</Text>
        </View>
      </View>

      {/* Feed */}
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator size="large" color={colors.accent} />
          <Text style={styles.loadingText}>Loading {active?.label?.toLowerCase()} activity…</Text>
        </View>
      ) : (
        <FlatList
          data={events}
          keyExtractor={(e) => String(e.id)}
          renderItem={renderEvent}
          contentContainerStyle={styles.list}
          onEndReached={loadMore}
          onEndReachedThreshold={0.4}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(tabRef.current); }}
              tintColor={colors.accent}
            />
          }
          ListFooterComponent={loadingMore ? <ActivityIndicator style={{ marginVertical: 16 }} color={colors.accent} /> : null}
          ListEmptyComponent={
            <View style={styles.center}>
              <Icon name={active?.icon || 'satellite-dish'} size={28} color="#444" />
              <Text style={styles.emptyText}>Nothing here yet.{'\n'}{active?.hint} will appear here live.</Text>
            </View>
          }
        />
      )}

      <TouchableOpacity style={styles.backButton} onPress={() => navigation.navigate('Home')}>
        <Icon name="arrow-left" size={12} color="#fff" />
        <Text style={styles.backButtonText}>Home</Text>
      </TouchableOpacity>
    </View>
  );
};

export const getDAOStyles = (c) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingTop: 18,
    paddingBottom: 10,
  },
  headerLeft: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  headerTitle: { color: c.textPrimary, fontSize: 20, },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(68,255,136,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(68,255,136,0.35)',
    borderRadius: 20,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: c.success || '#22C55E' },
  liveText: { color: c.success || '#22C55E', fontSize: 10, fontWeight: '800', letterSpacing: 1 },
  statsRow: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: 16,
    marginBottom: 12,
  },
  statBox: {
    flex: 1,
    backgroundColor: c.bgCard,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: 18,
    paddingVertical: 10,
    alignItems: 'center',
  },
  statValue: { color: c.textPrimary, fontSize: 15, },
  statLabel: { color: c.textMuted, fontSize: 10, marginTop: 3, textTransform: 'uppercase', letterSpacing: 0.5 },
  filterRow: {
    flexDirection: 'row',
    gap: 8,
    paddingHorizontal: 16,
    marginBottom: 6,
  },
  tabHint: { color: c.textMuted, fontSize: 11, paddingHorizontal: 18, marginBottom: 10 },
  typePill: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 6, paddingVertical: 1, marginRight: 8 },
  typePillText: { fontSize: 10, fontWeight: '700' },
  rowDetail: { color: c.textSecondary || c.textMuted, fontSize: 11, marginTop: 2 },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: c.bgElevated,
    borderWidth: 1,
    borderColor: c.bgElevated,
  },
  chipActive: { backgroundColor: 'rgba(243, 99, 22,0.15)', borderColor: c.accent },
  chipText: { color: c.textMuted, fontSize: 12 },
  chipTextActive: { color: c.accent },
  list: { paddingHorizontal: 16, paddingBottom: 110 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.bg,
    borderWidth: 1,
    borderColor: c.bgCard,
    borderRadius: 12,
    padding: 12,
    marginBottom: 8,
  },
  iconWrap: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  rowMain: { flex: 1 },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  rowTitle: { color: c.textPrimary, fontSize: 13, flex: 1, marginRight: 8 },
  rowAmount: { fontSize: 13, },
  rowBottom: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 },
  rowMeta: { color: c.textMuted, fontSize: 11, flex: 1, marginRight: 8 },
  rowTime: { color: c.textMuted, fontSize: 10 },
  rowUsd: { color: '#4da3ff', fontSize: 11, marginTop: 3 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 40 },
  loadingText: { color: c.textMuted, marginTop: 12, fontSize: 13 },
  emptyText: { color: c.textMuted, marginTop: 14, fontSize: 13, textAlign: 'center', lineHeight: 20 },
  backButton: {
    position: 'absolute',
    bottom: 40,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: 'rgba(243, 99, 22,0.9)',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 24,
  },
  backButtonText: { color: '#fff', fontSize: 13, },
});

export default DAOGovernanceScreen;
