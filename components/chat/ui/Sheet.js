import React, { useEffect, useRef, useState } from 'react';
import { Modal, View, Text, Pressable, StyleSheet, Animated, Easing, ScrollView, TextInput, Platform, KeyboardAvoidingView, ActivityIndicator } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useChatPalette } from './palette';

/*
 * Clean bottom sheet + rows used by every chat menu (replaces the gel modals).
 */
export function Sheet({ visible, onClose, title, subtitle, children, scroll = false, maxHeight = 0.82 }) {
  const p = useChatPalette();
  const insets = useSafeAreaInsets();
  const [mounted, setMounted] = useState(visible);
  const t = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (visible) {
      setMounted(true);
      Animated.timing(t, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
    } else if (mounted) {
      Animated.timing(t, { toValue: 0, duration: 180, easing: Easing.in(Easing.quad), useNativeDriver: true }).start(() => setMounted(false));
    }
  }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!mounted) return null;
  const Body = scroll ? ScrollView : View;
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: p.scrim, opacity: t }]}>
          <Pressable style={{ flex: 1 }} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        <Animated.View
          style={[
            s.sheet,
            { backgroundColor: p.sheet, paddingBottom: Math.max(insets.bottom, 12), maxHeight: `${Math.round(maxHeight * 100)}%` },
            { transform: [{ translateY: t.interpolate({ inputRange: [0, 1], outputRange: [500, 0] }) }] },
          ]}
        >
          <View style={[s.handle, { backgroundColor: p.line }]} />
          {title ? <Text style={[s.title, { color: p.text }]} numberOfLines={2}>{title}</Text> : null}
          {subtitle ? <Text style={[s.subtitle, { color: p.sub }]}>{subtitle}</Text> : null}
          <Body {...(scroll ? { keyboardShouldPersistTaps: 'handled', showsVerticalScrollIndicator: false } : {})}>{children}</Body>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export function SheetRow({ icon, label, detail, onPress, danger, disabled, right, checked }) {
  const p = useChatPalette();
  const color = danger ? p.danger : p.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || !onPress}
      style={({ pressed }) => [s.row, pressed && { backgroundColor: p.rowPress }, disabled && { opacity: 0.45 }]}
      accessibilityRole="button"
      accessibilityState={checked !== undefined ? { checked } : undefined}
    >
      {icon ? <Feather name={icon} size={20} color={danger ? p.danger : p.sub} style={{ width: 28 }} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[s.rowLabel, { color }]} numberOfLines={2}>{label}</Text>
        {detail ? <Text style={[s.rowDetail, { color: p.sub }]} numberOfLines={2}>{detail}</Text> : null}
      </View>
      {checked !== undefined ? (
        <View style={[s.radio, { borderColor: checked ? p.accent : p.faint }]}>{checked ? <View style={[s.radioDot, { backgroundColor: p.accent }]} /> : null}</View>
      ) : right || null}
    </Pressable>
  );
}

export function SheetField({ value, onChangeText, placeholder, maxLength, autoFocus, multiline, style }) {
  const p = useChatPalette();
  return (
    <TextInput
      value={value}
      onChangeText={onChangeText}
      placeholder={placeholder}
      placeholderTextColor={p.faint}
      maxLength={maxLength}
      autoFocus={autoFocus}
      multiline={multiline}
      style={[s.field, { backgroundColor: p.field, color: p.text }, style]}
    />
  );
}

export function SheetButton({ label, onPress, disabled, loading, danger }) {
  const p = useChatPalette();
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [s.button, { backgroundColor: danger ? p.danger : p.accent, opacity: disabled ? 0.45 : pressed ? 0.85 : 1 }]}
      accessibilityRole="button"
    >
      {loading ? <ActivityIndicator color="#fff" /> : <Text style={s.buttonText}>{label}</Text>}
    </Pressable>
  );
}

const s = StyleSheet.create({
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 18, borderTopRightRadius: 18, paddingHorizontal: 8, paddingTop: 8 },
  handle: { alignSelf: 'center', width: 38, height: 4, borderRadius: 2, marginBottom: 10 },
  title: { fontSize: 17, fontWeight: '700', paddingHorizontal: 12, marginBottom: 2 },
  subtitle: { fontSize: 13.5, lineHeight: 19, paddingHorizontal: 12, marginBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 13, borderRadius: 12 },
  rowLabel: { fontSize: 16 },
  rowDetail: { fontSize: 13, marginTop: 1 },
  radio: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 11, height: 11, borderRadius: 6 },
  field: { borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16, marginHorizontal: 8, marginVertical: 6, ...Platform.select({ web: { outlineStyle: 'none' } }) },
  button: { height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginHorizontal: 8, marginTop: 10 },
  buttonText: { color: '#fff', fontSize: 16, fontWeight: '700' },
});
