import React, { useEffect, useRef, useState } from 'react';
import { Animated, View, Text, Pressable, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5, Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getPassStatus, HQ_PASS_USD, HQ_PASS_DAYS } from '../services/hqPass';
import { BOTTOM_NAV_CLEARANCE } from './GlobalBottomNav';

/*
 * A small card that slides up from the bottom of Home to promote the HQ Access Pass,
 * with a live countdown to the weekend Kaiji tournaments (Fri–Sun, West Africa Time).
 * Low hassle: at most once a day, only for signed-in readers without a pass,
 * a few seconds after Home opens, and one tap on ✕ puts it away.
 */
const SEEN_KEY = 'promo:hqPassDay';
const WAT_H = 1; // tournaments run on West Africa Time (UTC+1)

// { open, ms }: open during Fri–Sun WAT; otherwise ms until Friday 00:00 WAT.
export function tourneyClock(now = Date.now()) {
  const local = new Date(now + WAT_H * 3600000);
  const day = local.getUTCDay(); // 0 Sun … 5 Fri, 6 Sat
  if (day === 5 || day === 6 || day === 0) {
    const toMon = ((1 - day + 7) % 7) || 7; // ends Monday 00:00 WAT
    const end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + toMon) - WAT_H * 3600000;
    return { open: true, ms: end - now };
  }
  const toFri = (5 - day + 7) % 7;
  const start = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + toFri) - WAT_H * 3600000;
  return { open: false, ms: start - now };
}

const pad = (n) => String(n).padStart(2, '0');
function parts(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}
const today = () => new Date().toISOString().slice(0, 10);

export default function PassPromo({ enabled, onOpen }) {
  const [show, setShow] = useState(false);
  const [clock, setClock] = useState(() => tourneyClock());
  const slide = useRef(new Animated.Value(0)).current;

  // decide once per Home visit whether to show it
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      try {
        if ((await AsyncStorage.getItem(SEEN_KEY)) === today()) return;
        const pass = await getPassStatus().catch(() => null);
        if (!alive || !pass || pass.active) return;
        await AsyncStorage.setItem(SEEN_KEY, today());
        if (!alive) return;
        setShow(true);
        Animated.spring(slide, { toValue: 1, useNativeDriver: true, friction: 7, tension: 60 }).start();
      } catch {}
    }, 4000);
    return () => { alive = false; clearTimeout(t); };
  }, [enabled, slide]);

  // tick the countdown while it's on screen
  useEffect(() => {
    if (!show) return undefined;
    const i = setInterval(() => setClock(tourneyClock()), 1000);
    return () => clearInterval(i);
  }, [show]);

  if (!show) return null;

  const close = (then) => {
    Animated.timing(slide, { toValue: 0, duration: 180, useNativeDriver: true }).start(() => {
      setShow(false);
      then?.();
    });
  };
  const p = parts(clock.ms);
  const units = p.d > 0 ? [[p.d, 'd'], [p.h, 'h'], [p.m, 'm'], [p.s, 's']] : [[p.h, 'h'], [p.m, 'm'], [p.s, 's']];

  return (
    <Animated.View
      pointerEvents="box-none"
      style={[st.wrap, {
        opacity: slide,
        transform: [{ translateY: slide.interpolate({ inputRange: [0, 1], outputRange: [140, 0] }) }],
      }]}
    >
      <LinearGradient colors={['#2B1550', '#5B21B6', '#C026D3']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={st.card}>
        <Pressable onPress={() => close()} hitSlop={10} style={st.x} accessibilityRole="button" accessibilityLabel="Close">
          <Ionicons name="close" size={16} color="rgba(255,255,255,0.85)" />
        </Pressable>
        <View style={st.row}>
          <View style={st.badge}>
            <FontAwesome5 name="ticket-alt" size={18} color="#FDE68A" />
          </View>
          <View style={{ flex: 1, paddingRight: 18 }}>
            <Text style={st.title}>{clock.open ? 'Kaiji tournaments are live ⚔️' : 'Kaiji tournaments this weekend ⚔️'}</Text>
            <Text style={st.sub}>
              Get the HQ Access Card — ${HQ_PASS_USD} for {HQ_PASS_DAYS} days. Enter tournaments + borrow Bazaar books.
            </Text>
          </View>
        </View>
        <View style={st.row2}>
          <View style={{ flex: 1 }}>
            <Text style={st.cdLabel}>{clock.open ? 'Ends in' : 'Starts in'}</Text>
            <View style={st.cd}>
              {units.map(([v, u]) => (
                <View key={u} style={st.cell}>
                  <Text style={st.num}>{pad(v)}</Text>
                  <Text style={st.unit}>{u}</Text>
                </View>
              ))}
            </View>
          </View>
          <Pressable onPress={() => close(onOpen)} style={st.cta} accessibilityRole="button" accessibilityLabel="Get the HQ Access Card">
            <Text style={st.ctaText}>Get it</Text>
          </Pressable>
        </View>
      </LinearGradient>
    </Animated.View>
  );
}

const st = StyleSheet.create({
  wrap: { position: 'absolute', left: 12, right: 12, bottom: BOTTOM_NAV_CLEARANCE + 4 },
  card: { borderRadius: 20, padding: 14, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 10 },
  x: { position: 'absolute', top: 8, right: 8, width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.2)', zIndex: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontWeight: '800', fontSize: 15 },
  sub: { color: 'rgba(255,255,255,0.86)', fontSize: 12.5, lineHeight: 17, marginTop: 2 },
  row2: { flexDirection: 'row', alignItems: 'flex-end', marginTop: 12, gap: 12 },
  cdLabel: { color: 'rgba(255,255,255,0.75)', fontSize: 11, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 4 },
  cd: { flexDirection: 'row', gap: 6 },
  cell: { flexDirection: 'row', alignItems: 'baseline', backgroundColor: 'rgba(0,0,0,0.22)', borderRadius: 8, paddingHorizontal: 7, paddingVertical: 4 },
  num: { color: '#fff', fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
  unit: { color: 'rgba(255,255,255,0.7)', fontSize: 11, fontWeight: '700', marginLeft: 1 },
  cta: { backgroundColor: '#FDE68A', height: 38, paddingHorizontal: 18, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  ctaText: { color: '#3B0764', fontWeight: '900', fontSize: 14 },
});
