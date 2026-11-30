/*
 * 10-Day Rewards: every 10 days the reading pool is shared by points.
 * Live: countdown, the pool, "you'll receive ≈ X SMP" (moves as others read), and the ranked list.
 * Data: get_reward_board() (migrations/20261211_reward_cycles.sql), refreshed every 15 s.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, Image, Pressable, RefreshControl, ActivityIndicator, Linking, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { GelPageHeader } from '../components/gel/GelGate';
import { GelGlass } from '../components/gel/GelKit';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../services/supabaseClient';

const REFRESH_MS = 15_000;
const fmt = (n) => Math.floor(Number(n || 0)).toLocaleString();
const pad = (n) => String(n).padStart(2, '0');

function useCountdown(to) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = Math.max(0, new Date(to || 0).getTime() - now);
  const d = Math.floor(ms / 86400000);
  const h = Math.floor((ms % 86400000) / 3600000);
  const m = Math.floor((ms % 3600000) / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return { ms, d, h, m, s };
}

function Avatar({ uri, name, size, colors }) {
  const [failed, setFailed] = useState(false);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: `rgba(${colors.accentRgb},0.16)`, alignItems: 'center', justifyContent: 'center' }}>
      {uri && !failed ? (
        <Image source={{ uri }} style={{ width: '100%', height: '100%' }} onError={() => setFailed(true)} />
      ) : (
        <Text style={{ color: colors.accent, fontWeight: '900', fontSize: size * 0.42 }}>{String(name || '?').charAt(0).toUpperCase()}</Text>
      )}
    </View>
  );
}

export default function RewardsScreen() {
  const { colors, isDark } = useTheme();
  const { user } = useAuth();
  const navigation = useNavigation();
  const [board, setBoard] = useState(null);
  const [err, setErr] = useState(null);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('get_reward_board');
    if (error) setErr(error.message);
    else { setBoard(data); setErr(null); }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => clearInterval(t);
  }, [load]);

  const cd = useCountdown(board?.started ? board?.ends_at : board?.starts_at);
  // A cycle just ended → fetch the new one
  useEffect(() => { if (board && cd.ms === 0) load(); }, [cd.ms === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const pool = Number(board?.pool_smp || 0);
  const total = Number(board?.total_points || 0);
  const share = (p) => (pool > 0 && total > 0 ? (pool * Number(p)) / total : 0);
  const me = board?.me;
  const myShare = me ? share(me.points) : 0;
  const myTotal = myShare + Number(me?.carry_smp || 0);
  const minPayout = Number(board?.min_payout_smp || 1000);
  const signedIn = !!user && !user.isGuest;

  const s = useMemo(() => styles(colors, isDark), [colors, isDark]);

  if (!board) {
    return (
      <View style={[s.root, { alignItems: 'center', justifyContent: 'center' }]}>
        {err ? <Text style={{ color: colors.textSecondary, padding: 24, textAlign: 'center' }}>{err}</Text> : <ActivityIndicator color={colors.accent} />}
      </View>
    );
  }

  const last = me?.last_payout;
  return (
    <View style={s.root}>
      <GelPageHeader title="10-Day Rewards" subtitle="Read, climb, get paid every 10 days" />
      <ScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} tintColor={colors.accent} />}
      >
        {/* Hero: countdown + your share */}
        <View style={s.heroShadow}>
          <LinearGradient colors={[colors.accentHi, colors.accent, colors.accentDeep]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.hero}>
            <View pointerEvents="none" style={s.disc} />
            <Text style={s.kicker}>{board.started ? `CYCLE ${board.cycle_no + 1} · PAYOUT IN` : 'FIRST POOL OPENS IN'}</Text>
            <View style={s.clockRow}>
              {[[cd.d, 'd'], [cd.h, 'h'], [cd.m, 'm'], [cd.s, 's']].map(([v, u]) => (
                <View key={u} style={s.clockCell}>
                  <Text style={s.clockNum}>{u === 'd' ? v : pad(v)}</Text>
                  <Text style={s.clockUnit}>{u}</Text>
                </View>
              ))}
            </View>
            <Text style={s.pool}>{pool > 0 ? `${fmt(pool)} SMP pool · ${fmt(board.readers)} readers` : 'Pool amount coming soon'}</Text>

            {signedIn ? (
              <View style={s.mineBox}>
                <Text style={s.mineLabel}>You'll receive ≈</Text>
                <Text style={s.mineNum}>{pool > 0 ? `${fmt(myTotal)} SMP` : '—'}</Text>
                <Text style={s.mineMeta}>
                  {Number(me?.points) > 0 ? `#${me.rank} · ${fmt(me.points)} points this cycle` : 'Read a chapter to join this cycle'}
                  {Number(me?.carry_smp) > 0 ? ` · +${fmt(me.carry_smp)} carried over` : ''}
                </Text>
                {pool > 0 && myTotal > 0 && myTotal < minPayout ? (
                  <Text style={s.mineNote}>Under {fmt(minPayout)} SMP rolls over to your next cycle.</Text>
                ) : null}
              </View>
            ) : (
              <Text style={s.mineNote}>Sign in to earn a share.</Text>
            )}
          </LinearGradient>
        </View>

        {last ? (
          <Pressable
            onPress={() => last.tx_sig && Linking.openURL(`https://solscan.io/tx/${last.tx_sig}`).catch(() => {})}
            style={[s.lastChip, { borderColor: last.status === 'paid' ? `${colors.success}66` : colors.border }]}
            accessibilityRole={last.tx_sig ? 'link' : 'text'}
          >
            <FontAwesome5 name={last.status === 'paid' ? 'check-circle' : 'hourglass-half'} size={13} color={last.status === 'paid' ? colors.success : colors.accent} solid />
            <Text style={s.lastText}>
              Cycle {last.cycle_no + 1}: {fmt(last.amount_smp)} SMP {last.status === 'paid' ? 'sent to your wallet' : 'being sent'}
            </Text>
          </Pressable>
        ) : null}

        {/* How it works */}
        <GelGlass radius={24} glow={false} style={{ marginTop: 14 }} innerStyle={{ padding: 16 }}>
          {[
            ['book-open', 'Read chapters and be active to earn points (100 per new chapter).'],
            ['chart-pie', 'Every 10 days the pool is shared by points: your points ÷ everyone\'s × pool.'],
            ['wallet', `Paid straight to your wallet. Under ${fmt(minPayout)} SMP, no wallet, or no SMP in your wallet yet? Your share carries over to the next cycle.`],
          ].map(([icon, text]) => (
            <View key={icon} style={s.howRow}>
              <View style={s.howIcon}><FontAwesome5 name={icon} size={12} color={colors.accent} solid /></View>
              <Text style={s.howText}>{text}</Text>
            </View>
          ))}
        </GelGlass>

        {/* Leaderboard */}
        <Text style={s.section}>This cycle</Text>
        {board.top?.length ? (
          board.top.map((r) => {
            const mine = r.user_id === user?.id;
            return (
              <Pressable
                key={r.user_id}
                onPress={() => navigation.navigate('Profile', { userId: r.user_id })}
                style={({ pressed }) => [s.row, mine && s.rowMine, pressed && { opacity: 0.8 }]}
                accessibilityLabel={`Rank ${r.rank}, ${r.name || 'Reader'}, ${r.points} points`}
              >
                <Text style={[s.rank, r.rank <= 3 && { color: colors.accent }]}>{r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : `#${r.rank}`}</Text>
                <Avatar uri={r.image} name={r.name} size={38} colors={colors} />
                <View style={{ flex: 1, marginLeft: 10 }}>
                  <Text style={s.name} numberOfLines={1}>{r.name || 'Reader'}{mine ? ' (you)' : ''}</Text>
                  <Text style={s.pts}>{fmt(r.points)} pts</Text>
                </View>
                <Text style={s.est}>{pool > 0 ? `≈ ${fmt(share(r.points))}` : ''}</Text>
              </Pressable>
            );
          })
        ) : (
          <Text style={s.empty}>{board.started ? 'Nobody has earned points this cycle yet — be first.' : 'The leaderboard opens with the first cycle.'}</Text>
        )}
        <Text style={s.foot}>Estimates update live as everyone reads. Final shares are set when the cycle ends.</Text>
      </ScrollView>
    </View>
  );
}

const styles = (c, isDark) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  heroShadow: { borderRadius: 28, shadowColor: c.accent, shadowOpacity: 0.4, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  hero: { borderRadius: 28, padding: 20, overflow: 'hidden' },
  disc: { position: 'absolute', top: -80, right: -60, width: 220, height: 220, borderRadius: 110, backgroundColor: 'rgba(255,255,255,0.14)' },
  kicker: { color: 'rgba(255,255,255,0.9)', fontSize: 11, fontWeight: '900', letterSpacing: 2 },
  clockRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
  clockCell: { flex: 1, alignItems: 'center', paddingVertical: 10, borderRadius: 16, backgroundColor: 'rgba(0,0,0,0.18)' },
  clockNum: { color: '#fff', fontSize: 26, fontWeight: '900' },
  clockUnit: { color: 'rgba(255,255,255,0.8)', fontSize: 11, fontWeight: '800' },
  pool: { color: '#fff', fontSize: 13, fontWeight: '700', marginTop: 12, textAlign: 'center' },
  mineBox: { marginTop: 14, padding: 14, borderRadius: 20, backgroundColor: 'rgba(0,0,0,0.2)', alignItems: 'center' },
  mineLabel: { color: 'rgba(255,255,255,0.85)', fontSize: 13, fontWeight: '700' },
  mineNum: { color: '#fff', fontSize: 32, fontWeight: '900', marginTop: 2 },
  mineMeta: { color: 'rgba(255,255,255,0.9)', fontSize: 12, marginTop: 4, textAlign: 'center' },
  mineNote: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 8, textAlign: 'center' },
  lastChip: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, paddingVertical: 10, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, backgroundColor: c.bgCard },
  lastText: { color: c.textPrimary, fontSize: 13, fontWeight: '700', flex: 1 },
  howRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 },
  howIcon: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: `rgba(${c.accentRgb},0.14)` },
  howText: { flex: 1, color: c.textSecondary, fontSize: 13, lineHeight: 18 },
  section: { color: c.textPrimary, fontSize: 18, fontWeight: '900', marginTop: 22, marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 12, marginBottom: 8, borderRadius: 20, backgroundColor: c.bgCard, borderWidth: 1, borderColor: c.border },
  rowMine: { borderColor: c.accent, borderWidth: 1.5, backgroundColor: `rgba(${c.accentRgb},${isDark ? 0.14 : 0.08})` },
  rank: { width: 40, color: c.textMuted, fontWeight: '900', fontSize: 14 },
  name: { color: c.textPrimary, fontWeight: '800', fontSize: 15 },
  pts: { color: c.textMuted, fontSize: 12, marginTop: 2 },
  est: { color: c.accent, fontWeight: '900', fontSize: 14 },
  empty: { color: c.textMuted, textAlign: 'center', paddingVertical: 24 },
  foot: { color: c.textMuted, fontSize: 11, textAlign: 'center', marginTop: 10 },
});
