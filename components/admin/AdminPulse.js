/*
 * Admin "Pulse": who is online right now, how many readers joined today / this month, how many were
 * active this month — plus your own profile card, in the profile page's style.
 * Numbers come from reader-actions → admin_stats (admins only). Refreshes every 30 s while open.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Pressable, ActivityIndicator, Animated, Easing, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { getProfilePalette } from '../../styles/ProfileStyles';
import { MangaPanel, SlashBanner, CountUp, useReduceMotion } from '../MangaUI';
import { readerAction } from '../../services/readerActions';

const REFRESH_MS = 30_000;
const ORANGE = ['#FF8A3D', '#F36316', '#C9480A'];

const fmt = (n) => Number(n || 0).toLocaleString();
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const ago = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const joined = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

function Avatar({ uri, name, size, ring, palette }) {
  const [failed, setFailed] = useState(false);
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, borderWidth: ring ? 3 : 0, borderColor: '#fff', overflow: 'hidden', backgroundColor: palette.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
      {uri && !failed ? (
        <Image source={{ uri }} style={{ width: '100%', height: '100%' }} onError={() => setFailed(true)} />
      ) : (
        <Text style={{ color: ring ? '#fff' : palette.accent, fontWeight: '900', fontSize: size * 0.4 }}>{String(name || '?').charAt(0).toUpperCase()}</Text>
      )}
    </View>
  );
}

function LiveDot({ color = '#3DDC97', reduceMotion }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (reduceMotion) return undefined;
    const l = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    l.start();
    return () => l.stop();
  }, [reduceMotion, v]);
  return (
    <View style={{ width: 12, height: 12, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={{ position: 'absolute', width: 12, height: 12, borderRadius: 6, backgroundColor: color, opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 2.4] }) }] }} />
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

/** New sign-ups per day — one series, one hue, tap a bar for its number. */
function SignupBars({ perDay, palette }) {
  const [picked, setPicked] = useState(null);
  const max = Math.max(1, ...perDay.map((d) => d.n));
  const total = perDay.reduce((a, d) => a + d.n, 0);
  const sel = picked != null ? perDay[picked] : null;
  const label = (day) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return (
    <View>
      <Text style={{ color: palette.textSecondary, fontSize: 13, marginBottom: 10 }}>
        {sel ? `${label(sel.day)}: ${fmt(sel.n)} new reader${sel.n === 1 ? '' : 's'}` : `${fmt(total)} new readers in the last 30 days · tap a day`}
      </Text>
      <View style={{ height: 110, flexDirection: 'row', alignItems: 'flex-end' }} accessibilityLabel={`New readers per day, last 30 days, ${total} in total`}>
        {perDay.map((d, i) => (
          <Pressable key={d.day} onPress={() => setPicked(picked === i ? null : i)} style={{ flex: 1, height: '100%', justifyContent: 'flex-end', paddingHorizontal: 1 }} hitSlop={{ top: 10, bottom: 10 }} accessibilityLabel={`${label(d.day)}: ${d.n}`}>
            <View style={{ height: Math.max(2, (d.n / max) * 100), borderTopLeftRadius: 4, borderTopRightRadius: 4, backgroundColor: picked == null || picked === i ? palette.accent : palette.accentSoft }} />
          </Pressable>
        ))}
      </View>
      <View style={{ height: 1, backgroundColor: palette.border }} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 6 }}>
        <Text style={{ color: palette.textMuted, fontSize: 11 }}>{label(perDay[0].day)}</Text>
        <Text style={{ color: palette.textMuted, fontSize: 11 }}>Today · most {fmt(max)}</Text>
      </View>
    </View>
  );
}

function PersonRow({ u, sub, palette, onPress }) {
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [s.row, { borderColor: palette.border, backgroundColor: pressed ? palette.accentSoft : 'transparent' }]} accessibilityRole="button" accessibilityLabel={`Open ${u.name || 'reader'}'s profile`}>
      <Avatar uri={u.image} name={u.name} size={40} palette={palette} />
      <View style={{ flex: 1, marginLeft: 12 }}>
        <Text style={{ color: palette.textPrimary, fontWeight: '800', fontSize: 15 }} numberOfLines={1}>{u.name || 'Reader'}</Text>
        <Text style={{ color: palette.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
          {[u.isWriter && 'Writer', u.isArtist && 'Artist', u.wallet_address ? short(u.wallet_address) : 'No wallet'].filter(Boolean).join(' · ')}
        </Text>
      </View>
      <Text style={{ color: palette.textSecondary, fontSize: 12 }}>{sub}</Text>
    </Pressable>
  );
}

export default function AdminPulse() {
  const { isDark } = useTheme();
  const palette = useMemo(() => getProfilePalette(isDark), [isDark]);
  const reduceMotion = useReduceMotion();
  const navigation = useNavigation();
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [list, setList] = useState('online'); // 'online' | 'new'
  const [, tick] = useState(0);

  const load = useCallback(async () => {
    const res = await readerAction('admin_stats');
    if (res.ok) { setData(res); setErr(null); } else setErr(res.error || 'Could not load the numbers');
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, REFRESH_MS);
    const t2 = setInterval(() => tick((n) => n + 1), 10_000); // keeps "updated … ago" honest
    return () => { clearInterval(t); clearInterval(t2); };
  }, [load]);

  if (!data) {
    return (
      <View style={{ paddingVertical: 40, alignItems: 'center' }}>
        {err ? <Text style={{ color: palette.textSecondary, textAlign: 'center' }}>{err}</Text> : <ActivityIndicator color={palette.accent} />}
      </View>
    );
  }

  const c = data.counts || {};
  const me = data.me || {};
  const people = list === 'online' ? data.onlineUsers : data.newest;
  const open = (u) => navigation.navigate('Profile', { userId: u.id });
  const tiles = [
    { key: 'total', icon: 'users', label: 'Total readers', value: c.total },
    { key: 'today', icon: 'user-plus', label: 'New today', value: c.newToday },
    { key: 'month', icon: 'calendar-alt', label: 'New this month', value: c.newThisMonth },
    { key: 'mau', icon: 'fire', label: 'Monthly active', value: c.monthly, hint: 'opened the app in 30 days' },
    { key: 'dau', icon: 'sun', label: 'Active today', value: c.active24h, hint: 'last 24 hours' },
    { key: 'wallet', icon: 'wallet', label: 'With a wallet', value: c.withWallet },
  ];

  return (
    <View>
      {/* Your card — orange, like the profile hero */}
      <View style={s.heroShadow}>
        <LinearGradient colors={ORANGE} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={s.hero}>
          <View pointerEvents="none" style={s.heroDisc} />
          <View pointerEvents="none" style={s.heroDisc2} />
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Avatar uri={me.image} name={me.name} size={72} ring palette={palette} />
            <View style={{ flex: 1, marginLeft: 14 }}>
              <Text style={s.heroName} numberOfLines={1}>{me.name || 'Admin'}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6, gap: 6 }}>
                <View style={s.heroChip}><FontAwesome5 name="crown" size={10} color="#fff" /><Text style={s.heroChipText}>ADMIN</Text></View>
                {me.isWriter ? <View style={s.heroChip}><Text style={s.heroChipText}>WRITER</Text></View> : null}
                {me.isArtist ? <View style={s.heroChip}><Text style={s.heroChipText}>ARTIST</Text></View> : null}
              </View>
              <Text style={s.heroMeta} numberOfLines={1}>{me.wallet_address ? short(me.wallet_address) : 'No wallet'} · joined {joined(me.created_at)}</Text>
            </View>
          </View>

          <View style={s.onlineBox}>
            <LiveDot reduceMotion={reduceMotion} />
            <View style={{ marginLeft: 10, flex: 1 }}>
              <CountUp value={c.online} format={fmt} style={s.onlineNum} reduceMotion={reduceMotion} />
              <Text style={s.onlineLabel}>online now</Text>
            </View>
            <Text style={s.updated}>updated {ago(data.at)}</Text>
          </View>
        </LinearGradient>
      </View>

      {/* The numbers */}
      <View style={s.grid}>
        {tiles.map((t) => (
          <View key={t.key} style={[s.tile, { backgroundColor: palette.bgElevated, borderColor: palette.border }]}>
            <View style={[s.tileTop, { backgroundColor: palette.accent }]} />
            <View style={[s.tileIcon, { backgroundColor: palette.accentSoft }]}>
              <FontAwesome5 name={t.icon} size={14} color={palette.accent} />
            </View>
            <CountUp value={t.value} format={fmt} style={[s.tileValue, { color: palette.textPrimary }]} reduceMotion={reduceMotion} />
            <Text style={[s.tileLabel, { color: palette.textSecondary }]}>{t.label}</Text>
            {t.hint ? <Text style={[s.tileHint, { color: palette.textMuted }]}>{t.hint}</Text> : null}
          </View>
        ))}
      </View>

      <MangaPanel>
        <View style={{ padding: 16 }}>
          <SlashBanner title="NEW READERS" subtitle="last 30 days" palette={palette} />
          {data.perDay?.length ? <SignupBars perDay={data.perDay} palette={palette} /> : null}
        </View>
      </MangaPanel>

      <MangaPanel>
        <View style={{ padding: 16 }}>
          <View style={s.seg}>
            {[['online', `Online now (${fmt(c.online)})`], ['new', 'Newest']].map(([k, l]) => (
              <Pressable key={k} onPress={() => setList(k)} style={[s.segBtn, list === k && { backgroundColor: palette.accent }]} accessibilityRole="tab" accessibilityState={{ selected: list === k }}>
                <Text style={{ color: list === k ? palette.textOnAccent : palette.textSecondary, fontWeight: '800', fontSize: 13 }}>{l}</Text>
              </Pressable>
            ))}
          </View>
          {people?.length ? (
            people.map((u) => (
              <PersonRow key={u.id} u={u} palette={palette} onPress={() => open(u)} sub={list === 'online' ? ago(u.last_seen_at) : joined(u.created_at)} />
            ))
          ) : (
            <Text style={{ color: palette.textMuted, textAlign: 'center', paddingVertical: 18 }}>
              {list === 'online' ? 'Nobody else is online right now.' : 'No readers yet.'}
            </Text>
          )}
          <Text style={{ color: palette.textMuted, fontSize: 11, marginTop: 10, textAlign: 'center' }}>
            Online = signed-in readers with the app open in the last 5 minutes. Guests aren't counted.
          </Text>
        </View>
      </MangaPanel>
    </View>
  );
}

const s = StyleSheet.create({
  heroShadow: { borderRadius: 28, marginBottom: 16, shadowColor: '#F36316', shadowOpacity: 0.35, shadowRadius: 18, shadowOffset: { width: 0, height: 8 }, elevation: 8 },
  hero: { borderRadius: 28, padding: 18, overflow: 'hidden' },
  heroDisc: { position: 'absolute', top: -70, right: -60, width: 200, height: 200, borderRadius: 100, backgroundColor: 'rgba(255,255,255,0.14)' },
  heroDisc2: { position: 'absolute', bottom: -90, left: -40, width: 180, height: 180, borderRadius: 90, backgroundColor: 'rgba(255,200,87,0.18)' },
  heroName: { color: '#fff', fontSize: 22, fontWeight: '900' },
  heroChip: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(0,0,0,0.18)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  heroChipText: { color: '#fff', fontSize: 10, fontWeight: '900', letterSpacing: 1.5 },
  heroMeta: { color: 'rgba(255,255,255,0.85)', fontSize: 12, marginTop: 8 },
  onlineBox: { flexDirection: 'row', alignItems: 'center', marginTop: 18, backgroundColor: 'rgba(0,0,0,0.2)', borderRadius: 20, paddingHorizontal: 16, paddingVertical: 12 },
  onlineNum: { color: '#fff', fontSize: 34, fontWeight: '900', lineHeight: 38 },
  onlineLabel: { color: 'rgba(255,255,255,0.9)', fontSize: 13, fontWeight: '700' },
  updated: { color: 'rgba(255,255,255,0.75)', fontSize: 11 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -5, marginBottom: 12 },
  tile: { flexBasis: '40%', flexGrow: 1, margin: 5, // 2 per row on any width (47% + margins overflowed under ~333px)
    borderWidth: 1, borderRadius: 22, padding: 14, overflow: 'hidden' },
  tileTop: { position: 'absolute', top: 0, left: 0, right: 0, height: 4 },
  tileIcon: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  tileValue: { fontSize: 26, fontWeight: '900', marginTop: 10 },
  tileLabel: { fontSize: 13, fontWeight: '700', marginTop: 2 },
  tileHint: { fontSize: 11, marginTop: 2 },
  seg: { flexDirection: 'row', backgroundColor: 'rgba(127,127,127,0.12)', borderRadius: 999, padding: 4, marginBottom: 10 },
  segBtn: { flex: 1, alignItems: 'center', paddingVertical: 9, borderRadius: 999 },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: 12 },
});
