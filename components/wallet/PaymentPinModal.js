// components/wallet/PaymentPinModal.js
// "Confirm it's you" for every payment from the SempaiHQ wallet (Kaiji, unlocks, tips, sends):
//   · PIN set      → 4-digit keypad (fingerprint key if available, "Forgot PIN?")
//   · no PIN yet   → wallet password once, then create + confirm a PIN, then the payment goes on
//   · 5 wrong PINs → locked: wallet password, then a new PIN
// On success it calls onSubmit(PIN_PASS) — the signing functions accept that instead of the password.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { View, Text, Pressable, Animated, StyleSheet, Vibration } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { FontAwesome5 } from '@expo/vector-icons';
import { GelModal, GelInput, GelButton } from '../gel/GelKit';
import { useTheme } from '../../context/ThemeContext';
import { toast } from '../Toast';
import { PIN_LENGTH, PIN_PASS, pinSupported, pinState, setPin, checkPin, clearPin } from '../../services/paymentPin';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'bio', '0', 'del'];

function Dots({ count, colors, shake }) {
  const x = shake.interpolate({ inputRange: [-1, 1], outputRange: [-10, 10] });
  return (
    <Animated.View style={[st.dots, { transform: [{ translateX: x }] }]} accessibilityLabel={`${count} of ${PIN_LENGTH} digits entered`}>
      {Array.from({ length: PIN_LENGTH }).map((_, i) => (
        <View key={i} style={[st.dot, { borderColor: colors.accent }, i < count && { backgroundColor: colors.accent }]} />
      ))}
    </Animated.View>
  );
}

function Keypad({ onKey, showBio, colors, disabled }) {
  return (
    <View style={st.pad}>
      {KEYS.map((k) => {
        if (k === 'bio' && !showBio) return <View key={k} style={st.key} />;
        const label = k === 'del' ? 'Delete' : k === 'bio' ? 'Use fingerprint' : k;
        return (
          <Pressable
            key={k}
            disabled={disabled}
            onPress={() => onKey(k)}
            style={({ pressed }) => [st.key, { backgroundColor: k.length === 1 ? colors.bgElevated || 'rgba(127,127,127,0.12)' : 'transparent' }, pressed && { opacity: 0.6, transform: [{ scale: 0.95 }] }]}
            accessibilityRole="button"
            accessibilityLabel={label}
          >
            {k === 'del' ? <FontAwesome5 name="backspace" size={20} color={colors.textPrimary} />
              : k === 'bio' ? <FontAwesome5 name="fingerprint" size={22} color={colors.accent} />
              : <Text style={[st.keyText, { color: colors.textPrimary }]}>{k}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

export default function PaymentPinModal({ isVisible, onClose, onSubmit, onUseBiometrics, verifyPassword, walletAddress }) {
  const { colors } = useTheme();
  const [mode, setMode] = useState(null); // 'pin' | 'password' | 'create' | 'confirm'
  const [why, setWhy] = useState(''); // why the password is being asked for
  const [digits, setDigits] = useState('');
  const [firstPin, setFirstPin] = useState('');
  const [password, setPassword] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [bio, setBio] = useState(false);
  const shake = useRef(new Animated.Value(0)).current;

  // what to show when the sheet opens
  useEffect(() => {
    if (!isVisible) return;
    let alive = true;
    setDigits(''); setFirstPin(''); setPassword(''); setMsg(''); setBusy(false);
    (async () => {
      try { setBio(!!onUseBiometrics && (await SecureStore.isAvailableAsync())); } catch { setBio(false); }
      if (!pinSupported) { if (alive) { setMode('password'); setWhy(''); } return; }
      const s = await pinState(walletAddress);
      if (!alive) return;
      if (s.set && !s.locked) { setMode('pin'); setWhy(''); return; }
      setMode('password');
      setWhy(s.locked ? 'locked' : 'setup');
    })();
    return () => { alive = false; };
  }, [isVisible, walletAddress, onUseBiometrics]);

  const buzz = useCallback(() => {
    try { Vibration.vibrate(60); } catch {}
    shake.setValue(0);
    Animated.sequence([
      Animated.timing(shake, { toValue: 1, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -1, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0.6, duration: 50, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 0, duration: 50, useNativeDriver: true }),
    ]).start();
  }, [shake]);

  const done = () => onSubmit(PIN_PASS);

  const onFull = async (pin) => {
    if (mode === 'pin') {
      setBusy(true);
      const r = await checkPin(walletAddress, pin);
      setBusy(false);
      if (r.ok) { done(); return; }
      buzz();
      setDigits('');
      if (r.locked) { setMode('password'); setWhy('locked'); setMsg(''); return; }
      setMsg(`Wrong PIN — ${r.left} ${r.left === 1 ? 'try' : 'tries'} left`);
    } else if (mode === 'create') {
      setFirstPin(pin); setDigits(''); setMsg(''); setMode('confirm');
    } else if (mode === 'confirm') {
      if (pin !== firstPin) { buzz(); setDigits(''); setFirstPin(''); setMode('create'); setMsg("The PINs didn't match — try again."); return; }
      setBusy(true);
      try {
        await setPin(walletAddress, pin);
        toast.success('Payment PIN set');
        done();
      } catch (e) {
        setMsg(e?.message || "Couldn't save the PIN.");
      } finally {
        setBusy(false);
      }
    }
  };

  const onKey = (k) => {
    if (busy) return;
    if (k === 'bio') { onUseBiometrics?.(); return; }
    if (k === 'del') { setDigits((d) => d.slice(0, -1)); return; }
    setDigits((d) => {
      if (d.length >= PIN_LENGTH) return d;
      const next = d + k;
      if (next.length === PIN_LENGTH) setTimeout(() => onFull(next), 80);
      return next;
    });
  };

  const submitPassword = async () => {
    if (!password) return;
    setBusy(true);
    const ok = await verifyPassword(password).catch(() => false);
    setBusy(false);
    if (!ok) { buzz(); setMsg('Wrong password.'); return; }
    setPassword(''); setMsg('');
    if (pinSupported && why) {
      // no PIN yet, locked, or forgotten → make a (new) one now, then pay
      await clearPin(walletAddress);
      setDigits(''); setMode('create');
      return;
    }
    done();
  };

  const forgot = () => { setMode('password'); setWhy('forgot'); setDigits(''); setMsg(''); };

  const title = mode === 'pin' ? 'Enter your payment PIN'
    : mode === 'create' ? 'Create a payment PIN'
    : mode === 'confirm' ? 'Confirm your PIN'
    : "Confirm it's you";
  const subtitle = mode === 'pin' ? 'Confirms this payment.'
    : mode === 'create' ? `Pick ${PIN_LENGTH} digits. You'll use them to confirm payments — Kaiji, unlocks, tips and sends.`
    : mode === 'confirm' ? 'Enter the same PIN again.'
    : why === 'setup' ? 'Enter your wallet password once — then set a 4-digit PIN for faster payments.'
    : why === 'locked' ? 'Too many wrong PINs. Enter your wallet password, then pick a new PIN.'
    : why === 'forgot' ? 'Enter your wallet password, then pick a new PIN.'
    : 'Enter your wallet password to continue.';

  const keypadMode = mode === 'pin' || mode === 'create' || mode === 'confirm';

  return (
    <GelModal
      visible={isVisible && !!mode}
      onClose={onClose}
      dismissable={!busy}
      variant="sheet"
      icon={keypadMode ? 'th' : 'lock'}
      title={title}
      subtitle={subtitle}
      actions={keypadMode ? [{ label: 'Cancel', variant: 'secondary', onPress: onClose }] : [
        { label: 'Cancel', variant: 'secondary', onPress: onClose },
        { label: 'Confirm', icon: 'check', onPress: submitPassword, disabled: !password, loading: busy },
      ]}
    >
      {keypadMode ? (
        <View>
          <Dots count={digits.length} colors={colors} shake={shake} />
          <Text style={[st.msg, { color: colors.bad || '#e5484d' }]} accessibilityLiveRegion="polite">{msg}</Text>
          <Keypad onKey={onKey} showBio={mode === 'pin' && bio} colors={colors} disabled={busy} />
          {mode === 'pin' ? (
            <Pressable onPress={forgot} style={st.link} accessibilityRole="button">
              <Text style={[st.linkText, { color: colors.accent }]}>Forgot PIN? Use your wallet password</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View>
          {bio && !why ? (
            <View style={{ marginTop: 16 }}>
              <GelButton label="Use fingerprint" icon="fingerprint" variant="secondary" onPress={() => onUseBiometrics?.()} />
            </View>
          ) : null}
          <GelInput
            label="Password"
            placeholder="Your wallet password"
            secureTextEntry
            value={password}
            onChangeText={(t) => { setPassword(t); if (msg) setMsg(''); }}
            onSubmitEditing={submitPassword}
            returnKeyType="done"
            autoFocus
            error={msg || undefined}
          />
        </View>
      )}
    </GelModal>
  );
}

const st = StyleSheet.create({
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 18, marginTop: 18 },
  dot: { width: 16, height: 16, borderRadius: 8, borderWidth: 2 },
  msg: { textAlign: 'center', minHeight: 20, marginTop: 10, fontWeight: '700', fontSize: 13 },
  pad: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', marginTop: 6 },
  key: { width: '30%', aspectRatio: 1.9, margin: '1.5%', borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  keyText: { fontSize: 26, fontWeight: '800' },
  link: { alignItems: 'center', paddingVertical: 12 },
  linkText: { fontWeight: '800', fontSize: 13 },
});
