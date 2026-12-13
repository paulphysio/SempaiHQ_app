import React, { useEffect } from 'react';
import { View, Text, Pressable, StyleSheet, TextInput, Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { useSharedValue, useAnimatedStyle, withRepeat, withTiming, withDelay, FadeIn } from 'react-native-reanimated';
import { Feather } from '@expo/vector-icons';
import { useChatPalette } from './palette';

function Dot({ delay, color }) {
  const v = useSharedValue(0.3);
  useEffect(() => { v.value = withDelay(delay, withRepeat(withTiming(1, { duration: 420 }), -1, true)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const st = useAnimatedStyle(() => ({ opacity: v.value, transform: [{ translateY: (1 - v.value) * 1.5 }] }));
  return <Animated.View style={[{ width: 4, height: 4, borderRadius: 2, backgroundColor: color, marginLeft: 2 }, st]} />;
}
export function TypingDots({ color }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: 3, marginTop: 2 }}>
      <Dot delay={0} color={color} /><Dot delay={140} color={color} /><Dot delay={280} color={color} />
    </View>
  );
}

export function IconBtn({ icon, onPress, label, color, size = 22 }) {
  const p = useChatPalette();
  return (
    <Pressable onPress={onPress} hitSlop={6} style={({ pressed }) => [s.icon, pressed && { backgroundColor: p.rowPress }]} accessibilityRole="button" accessibilityLabel={label}>
      <Feather name={icon} size={size} color={color || p.text} />
    </Pressable>
  );
}

/*
 * mode: 'normal' | 'select' | 'search'
 */
export default function ChatHeader({
  mode = 'normal', onBack, avatar, title, subtitle, typing, subtitleAccent, onPressTitle, actions,
  count, selectActions, query, onQuery, onCloseSearch, extra,
}) {
  const p = useChatPalette();
  const insets = useSafeAreaInsets();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  return (
    <View style={[s.bar, { paddingTop: top, backgroundColor: p.bar, borderBottomColor: p.barLine }]}>
      {mode === 'select' ? (
        <Animated.View entering={FadeIn.duration(140)} style={s.row}>
          <IconBtn icon="x" onPress={onBack} label="Cancel selection" />
          <Text style={[s.count, { color: p.text }]}>{count}</Text>
          <View style={s.actions}>{selectActions}</View>
        </Animated.View>
      ) : mode === 'search' ? (
        <Animated.View entering={FadeIn.duration(140)} style={s.row}>
          <IconBtn icon="arrow-left" onPress={onCloseSearch} label="Close search" />
          <TextInput
            autoFocus
            value={query}
            onChangeText={onQuery}
            placeholder="Search"
            placeholderTextColor={p.faint}
            style={[s.search, { color: p.text }]}
            returnKeyType="search"
          />
          {query ? <IconBtn icon="x" onPress={() => onQuery('')} label="Clear" color={p.sub} size={20} /> : null}
        </Animated.View>
      ) : (
        <View style={s.row}>
          <IconBtn icon="arrow-left" onPress={onBack} label="Back" />
          <Pressable style={s.titleWrap} onPress={onPressTitle} disabled={!onPressTitle} accessibilityRole={onPressTitle ? 'button' : undefined}>
            {avatar}
            <View style={{ flex: 1, minWidth: 0, marginLeft: avatar ? 10 : 4 }}>
              <Text style={[s.title, { color: p.text }]} numberOfLines={1}>{title}</Text>
              {subtitle ? (
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <Text style={[s.sub, { color: typing || subtitleAccent ? p.accent : p.sub }]} numberOfLines={1}>{subtitle}</Text>
                  {typing ? <TypingDots color={p.accent} /> : null}
                </View>
              ) : null}
            </View>
          </Pressable>
          <View style={s.actions}>{actions}</View>
        </View>
      )}
      {extra}
    </View>
  );
}

const s = StyleSheet.create({
  bar: { borderBottomWidth: StyleSheet.hairlineWidth, zIndex: 5, elevation: 2 },
  row: { height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 },
  icon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  titleWrap: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0, paddingVertical: 4 },
  title: { fontSize: 17, fontWeight: '700' },
  sub: { fontSize: 13.5, marginTop: 1 },
  count: { flex: 1, fontSize: 19, fontWeight: '700', marginLeft: 8 },
  actions: { flexDirection: 'row', alignItems: 'center' },
  search: { flex: 1, fontSize: 17, paddingHorizontal: 6, ...Platform.select({ web: { outlineStyle: 'none' } }) },
});
