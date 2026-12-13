import React, { useEffect, useRef, useState } from 'react';
import { Modal, View, Text, Pressable, StyleSheet, Animated, Easing, useWindowDimensions, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useChatPalette } from './palette';

/*
 * Long-press menu, anchored to the message: a quick-reaction strip and the
 * action list spring out next to the bubble; everything else dims.
 *   anchor = { x, y, width, height } of the bubble on screen
 *   items  = [{ key, icon, label, danger, onPress }]
 */
const MENU_W = 230;
const ROW_H = 46;
const REACT_H = 52;

export default function ContextMenu({ anchor, mine, items, reactions, myReaction, onReact, onMoreReactions, onClose }) {
  const p = useChatPalette();
  const { width: W, height: H } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [shown, setShown] = useState(null);
  const t = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (anchor) {
      setShown(anchor);
      t.setValue(0);
      Animated.spring(t, { toValue: 1, useNativeDriver: true, damping: 16, stiffness: 260, mass: 0.7 }).start();
    } else if (shown) {
      Animated.timing(t, { toValue: 0, duration: 130, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => setShown(null));
    }
  }, [anchor]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!shown) return null;
  const a = shown;
  const top = insets.top + 8;
  const bottom = H - insets.bottom - 8;
  const menuH = items.length * ROW_H + 12;
  const withReact = !!reactions?.length;

  // reactions above the bubble when there is room, else below
  let reactY = a.y - REACT_H - 8;
  let menuY = a.y + a.height + 8;
  if (reactY < top) reactY = Math.min(a.y + a.height + 8, bottom - REACT_H - menuH - 8);
  if (reactY > a.y) menuY = reactY + REACT_H + 8;
  if (menuY + menuH > bottom) {
    // not enough room below: put the menu above (and reactions above that)
    menuY = Math.max(top + (withReact ? REACT_H + 8 : 0), a.y - menuH - 8);
    if (withReact) reactY = menuY - REACT_H - 8;
  }
  menuY = Math.max(top, Math.min(menuY, bottom - menuH));
  const side = mine ? { right: Math.max(8, W - (a.x + a.width)) } : { left: Math.max(8, a.x) };
  const reactW = Math.min(W - 16, 44 * (reactions?.length || 0) + 56);
  const reactSide = mine ? { right: Math.max(8, Math.min(W - reactW - 8, W - (a.x + a.width))) } : { left: Math.max(8, Math.min(W - reactW - 8, a.x)) };
  const pop = (from) => ({
    opacity: t,
    transform: [
      { scale: t.interpolate({ inputRange: [0, 1], outputRange: [0.85, 1] }) },
      { translateY: t.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) },
    ],
  });

  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.35)', opacity: t }]}>
        <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close menu" />
      </Animated.View>

      {withReact ? (
        <Animated.View style={[s.react, { top: reactY, width: reactW, backgroundColor: p.sheet }, reactSide, pop(8)]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ alignItems: 'center', paddingHorizontal: 4 }}>
            {reactions.map((e) => (
              <Pressable
                key={e}
                onPress={() => onReact(e)}
                style={({ pressed }) => [s.emoji, myReaction === e && { backgroundColor: `rgba(${p.accentRgb},0.2)` }, pressed && { transform: [{ scale: 1.25 }] }]}
                accessibilityLabel={`React ${e}`}
              >
                <Text style={{ fontSize: 27 }}>{e}</Text>
              </Pressable>
            ))}
            <Pressable onPress={onMoreReactions} style={[s.emoji, { backgroundColor: p.field }]} accessibilityLabel="More reactions">
              <Feather name="plus" size={20} color={p.sub} />
            </Pressable>
          </ScrollView>
        </Animated.View>
      ) : null}

      <Animated.View style={[s.menu, { top: menuY, backgroundColor: p.sheet }, side, pop(-8)]}>
        {items.map((it, i) => (
          <Pressable
            key={it.key}
            onPress={it.onPress}
            style={({ pressed }) => [s.item, pressed && { backgroundColor: p.rowPress }, i < items.length - 1 && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: p.line }]}
            accessibilityRole="button"
          >
            <Text style={[s.label, { color: it.danger ? p.danger : p.text }]}>{it.label}</Text>
            <Feather name={it.icon} size={19} color={it.danger ? p.danger : p.sub} />
          </Pressable>
        ))}
      </Animated.View>
    </Modal>
  );
}

const s = StyleSheet.create({
  react: { position: 'absolute', height: REACT_H, borderRadius: REACT_H / 2, justifyContent: 'center', elevation: 12, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } },
  emoji: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', marginHorizontal: 1 },
  menu: { position: 'absolute', width: MENU_W, borderRadius: 14, paddingVertical: 6, elevation: 12, shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 14, shadowOffset: { width: 0, height: 4 }, overflow: 'hidden' },
  item: { height: ROW_H, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16 },
  label: { fontSize: 16 },
});
