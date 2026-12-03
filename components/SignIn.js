import React, { useEffect, useState, useCallback, useRef } from 'react';
import { View, Text, Pressable, Linking, ActivityIndicator, FlatList, Animated, StyleSheet, Platform } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { useGoogleAuth } from './GoogleAuthProvider';
import { useSystemUi } from '../context/SystemUiContext';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../services/supabaseClient';
import GoogleSignInButton from './GoogleSignInButton';
import { useTheme } from '../context/ThemeContext';
import { toast } from './Toast';
import GelOrb from './nav/GelOrb';
import { BrandBackdrop, BrandMark, SCREEN_W } from './brand/Brand';
import { radius, space } from '../theme/tokens';
import { haptics } from '../utils/haptics';
import { FontAwesome5 } from '@expo/vector-icons';
import { isWalletAppAvailable, isSeekerDevice, signInWithMobileWallet } from '../services/mobileWallet';
import { HIJACKED_MESSAGE } from '../utils/walletHealth';
import { wlog, openWalletLog } from '../services/walletLog';
import { gelAlert } from './gel/GelAlert';

// Checked once: can this device use an outside wallet (Seeker / Android wallet app / browser wallet),
// and is this a Seeker?
const WALLET_APP = isWalletAppAvailable();
const SEEKER = WALLET_APP && isSeekerDevice();

/*
 * First-timer screen (shown after the intro to anyone not signed in).
 * Brand mark → three swipeable "what you get" slides → Google / guest.
 */
const SLIDES = [
  {
    icon: 'book-open',
    title: 'Stories that pay you back',
    body: 'Read novels and manga from independent creators — and earn SMP for every chapter you finish.',
  },
  {
    icon: 'gem',
    title: 'Own what you love',
    body: 'Unlock chapters, collect creator badges and support writers directly on Solana.',
  },
  {
    icon: 'cloud-download-alt',
    title: 'Read anywhere',
    body: 'Save novels offline and pick up exactly where you left off, on any device.',
  },
];

const CARD_W = SCREEN_W - space.lg * 2;

const SignIn = ({ onSkip }) => {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { loading: googleLoading, session } = useGoogleAuth();
  const { signIn: appSignIn, skipSignIn, user, isAuthenticated } = useAuth();
  const { setIsSystemUiVisible } = useSystemUi();
  const [slide, setSlide] = useState(0);
  const [skipping, setSkipping] = useState(false);
  const [walletBusy, setWalletBusy] = useState(false);
  const enter = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(enter, { toValue: 1, useNativeDriver: true, speed: 10, bounciness: 6 }).start();
  }, [enter]);

  useEffect(() => {
    if (session?.user && !user) appSignIn(session.user);
  }, [session, user, appSignIn]);

  useEffect(() => {
    setIsSystemUiVisible(false);
    return () => setIsSystemUiVisible(true);
  }, [setIsSystemUiVisible]);

  // Straight into the app. (The welcome token claim is closed — Dec 2026 — so no claim pop-up.)
  const handleSuccessfulSignIn = useCallback(() => {
    try { navigation.replace('Home'); } catch (_) { /* the stack switches to the app by itself */ }
  }, [navigation]);

  useEffect(() => {
    if (isAuthenticated && user) handleSuccessfulSignIn();
  }, [isAuthenticated, user, handleSuccessfulSignIn]);

  const handleSkip = async () => {
    haptics.tap();
    setSkipping(true);
    try {
      await skipSignIn();
      onSkip?.();
    } catch (error) {
      console.error('Error skipping sign in:', error);
      toast.error('Could not continue as a guest. Please try again.');
      setSkipping(false);
    }
  };

  // Seeker / Phantom / Solflare: one approval in the wallet signs you in — no Google needed.
  const handleWallet = async () => {
    haptics.tap();
    setWalletBusy(true);
    try {
      wlog('UI: "Continue with Solana wallet" tapped');
      const { address, compromised } = await signInWithMobileWallet();
      if (compromised) gelAlert('This wallet is compromised', HIJACKED_MESSAGE(address));
    } catch (e) {
      wlog('UI: wallet sign-in failed ✗', { message: e?.message, code: e?.code });
      gelAlert('Wallet sign-in failed', e?.message || 'Wallet sign-in failed', [
        { text: 'OK', style: 'cancel' },
        { text: 'View log', onPress: openWalletLog },
      ]);
    } finally {
      setWalletBusy(false);
    }
  };

  const busy = googleLoading || skipping || walletBusy || isAuthenticated;
  const walletButton = WALLET_APP ? (
    <Pressable
      onPress={handleWallet}
      disabled={busy}
      style={({ pressed }) => [
        styles.wallet,
        SEEKER ? { backgroundColor: colors.accent, borderColor: colors.accent } : { borderColor: colors.accent },
        pressed && { opacity: 0.8, transform: [{ scale: 0.98 }] },
        busy && !walletBusy && { opacity: 0.5 },
      ]}
      accessibilityRole="button"
      accessibilityLabel={SEEKER ? 'Continue with Seeker wallet' : 'Continue with a Solana wallet'}
    >
      {walletBusy ? (
        <ActivityIndicator color={SEEKER ? '#fff' : colors.accent} size="small" />
      ) : (
        <>
          <FontAwesome5 name="wallet" size={17} color={SEEKER ? '#fff' : colors.accent} />
          <Text style={[styles.walletText, { color: SEEKER ? '#fff' : colors.accent }]}>
            {SEEKER ? 'Continue with Seeker wallet' : 'Continue with a Solana wallet'}
          </Text>
        </>
      )}
    </Pressable>
  ) : null;
  const rise = (from) => ({
    opacity: enter,
    transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [from, 0] }) }],
  });

  return (
    <BrandBackdrop>
      <View style={[styles.root, { paddingTop: insets.top + space.xl, paddingBottom: insets.bottom + space.lg }]}>
        <Animated.View style={[styles.top, rise(-12)]}>
          <BrandMark size={96} />
        </Animated.View>

        {/* what you get */}
        <Animated.View style={rise(18)}>
          <FlatList
            data={SLIDES}
            keyExtractor={(s) => s.title}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => setSlide(Math.round(e.nativeEvent.contentOffset.x / SCREEN_W))}
            renderItem={({ item }) => (
              <View style={{ width: SCREEN_W, paddingHorizontal: space.lg }}>
                <View style={[styles.card, { width: CARD_W, backgroundColor: colors.bgCard, borderColor: colors.borderStrong }]}>
                  <LinearGradient
                    colors={[`rgba(${colors.accentRgb},${isDark ? 0.18 : 0.10})`, 'rgba(0,0,0,0)']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={StyleSheet.absoluteFill}
                  />
                  <View pointerEvents="none">
                    <GelOrb icon={item.icon} size={52} lit breathe={false} />
                  </View>
                  <Text style={[styles.cardTitle, { color: colors.textPrimary }]}>{item.title}</Text>
                  <Text style={[styles.cardBody, { color: colors.textSecondary }]}>{item.body}</Text>
                </View>
              </View>
            )}
          />
          <View style={styles.dots} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {SLIDES.map((s, i) => (
              <View
                key={s.title}
                style={[styles.dot, { backgroundColor: colors.borderStrong }, i === slide && { width: 18, backgroundColor: colors.accent }]}
              />
            ))}
          </View>
        </Animated.View>

        {/* actions */}
        <Animated.View style={[styles.actions, rise(24)]}>
          {isAuthenticated ? (
            <View style={styles.signingIn}>
              <ActivityIndicator color={colors.accent} />
              <Text style={[styles.signingText, { color: colors.textSecondary }]}>Signing you in…</Text>
            </View>
          ) : (
            <>
              {/* Wallet sign-in: Seeker only (and development builds, to test with Solana Mobile's test wallet). Everyone else signs in with Google and uses the SempaiHQ wallet. */}
              {WALLET_APP && walletButton}
              <GoogleSignInButton />
              <Pressable
                onPress={handleSkip}
                disabled={busy}
                style={({ pressed }) => [styles.guest, { borderColor: colors.borderStrong }, pressed && { opacity: 0.7 }, busy && { opacity: 0.5 }]}
                accessibilityRole="button"
                accessibilityLabel="Explore as a guest"
              >
                {skipping ? (
                  <ActivityIndicator color={colors.textPrimary} size="small" />
                ) : (
                  <Text style={[styles.guestText, { color: colors.textPrimary }]}>Explore as a guest</Text>
                )}
              </Pressable>
            </>
          )}
          <Text style={[styles.terms, { color: colors.textMuted }]}>
            By continuing you agree to our{' '}
            <Text style={{ color: colors.accent, fontWeight: '700' }} onPress={() => Linking.openURL('https://www.sempaihq.com/terms')}>
              Terms
            </Text>{' '}
            and{' '}
            <Text style={{ color: colors.accent, fontWeight: '700' }} onPress={() => Linking.openURL('https://www.sempaihq.com/privacy-policy')}>
              Privacy Policy
            </Text>
            .
          </Text>
        </Animated.View>
      </View>

    </BrandBackdrop>
  );
};

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'space-between' },
  top: { alignItems: 'center' },
  card: {
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: space.xl,
    overflow: 'hidden',
    minHeight: 200,
  },
  cardTitle: { fontFamily: 'Yoruka', fontSize: 24, lineHeight: 29, marginTop: space.md },
  cardBody: { fontSize: 15, lineHeight: 22, marginTop: 8 },
  dots: { flexDirection: 'row', justifyContent: 'center', gap: 6, marginTop: space.md },
  dot: { width: 6, height: 6, borderRadius: 3 },
  actions: { paddingHorizontal: space.lg, gap: space.md },
  wallet: { height: 52, borderRadius: 26, borderWidth: 1.5, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  walletText: { fontSize: 16, fontWeight: '800' },
  guest: { height: 52, borderRadius: 26, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  guestText: { fontSize: 16, fontWeight: '700' },
  signingIn: { height: 116, alignItems: 'center', justifyContent: 'center', gap: 10 },
  signingText: { fontSize: 15, fontWeight: '600' },
  terms: { fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 4 },
});

export default SignIn;
