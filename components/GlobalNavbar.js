import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { View, Text, Pressable, Image, Animated, Easing, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useNavigation } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome5 } from '@expo/vector-icons';
import { useGoogleAuth } from './GoogleAuthProvider';
import { useAuth } from '../context/AuthContext';
import { supabase } from '../services/supabaseClient';
import { useTheme } from '../context/ThemeContext';
import { getGlobalNavbarStyles } from '../styles/GlobalNavbarStyles';
import { goToTopLevel } from '../utils/navigation';
import { LOGO } from '../theme/tokens';
import GelOrb from './nav/GelOrb';
import { haptics } from '../utils/haptics';

/** Glossy gel pill — same material as the orbs, stretched. */
const GelPill = ({ lit, tint, onPress, disabled, label, children, styles, colors, isDark }) => {
  const press = useRef(new Animated.Value(1)).current;
  const to = (v) => Animated.spring(press, { toValue: v, useNativeDriver: true, speed: 36, bounciness: 10 }).start();
  const fill = lit
    ? [colors.accentHi, colors.accent, colors.accentDeep]
    : isDark
    ? ['rgba(255,255,255,0.10)', colors.bgCardAlt, colors.bgCard]
    : ['#FFFFFF', colors.bgCardAlt, colors.bgElevated];
  return (
    <Pressable
      onPress={(e) => { haptics.tap(); onPress?.(e); }}
      onPressIn={() => to(0.94)}
      onPressOut={() => to(1)}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <Animated.View style={[styles.pill, { shadowColor: lit ? colors.accent : tint || '#000', transform: [{ scale: press }] }]}>
        <LinearGradient colors={fill} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }} style={styles.pillFill}>
          {children}
        </LinearGradient>
        <LinearGradient
          pointerEvents="none"
          colors={[isDark || lit ? 'rgba(255,255,255,0.32)' : 'rgba(255,255,255,0.9)', 'rgba(255,255,255,0)']}
          style={styles.pillGloss}
        />
        <View
          pointerEvents="none"
          style={[styles.pillRim, { borderColor: lit ? 'rgba(255,255,255,0.4)' : tint ? `${tint}66` : colors.borderStrong }]}
        />
      </Animated.View>
    </Pressable>
  );
};

const GlobalNavbar = () => {
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const { signIn } = useGoogleAuth();
  const { isDark, toggleTheme, colors } = useTheme();
  const styles = useMemo(() => getGlobalNavbarStyles(colors, isDark), [colors, isDark]);
  const { user, isAuthenticated } = useAuth();
  const myId = isAuthenticated ? user?.id : null;
  const [me, setMe] = useState(null); // { name, image }
  const [avatarFailed, setAvatarFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setAvatarFailed(false);
    if (!myId) { setMe(null); return undefined; }
    supabase.from('users').select('name, image').eq('id', myId).maybeSingle()
      .then(({ data }) => { if (alive) setMe(data || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [myId]);

  // One entrance, then the bar stays still: the life is in the glow, not motion.
  const enter = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(enter, { toValue: 1, duration: 320, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [enter]);
  const goHome = useCallback(() => goToTopLevel(navigation, 'Home'), [navigation]);
  // Your picture → your profile, in one tap (no wallet address on screen — safer for screenshots).
  const openProfile = () => {
    haptics.tap();
    if (myId) navigation.navigate('Profile', { userId: myId });
  };
  const initial = String(me?.name || user?.name || 'R').charAt(0).toUpperCase();

  const sealColors = ['rgba(0,0,0,0)', colors.accent, colors.gold, 'rgba(0,0,0,0)'];
  const topInset = Platform.OS === 'ios' ? insets.top : 0;

  return (
    <Animated.View
      style={[
        styles.header,
        {
          paddingTop: topInset,
          opacity: enter,
          transform: [{ translateY: enter.interpolate({ inputRange: [0, 1], outputRange: [-14, 0] }) }],
        },
      ]}
    >
      {/* surface: depth gradient + ember glow behind the brand + gold wash right */}
      <LinearGradient colors={[colors.bgElevated, colors.bg]} style={styles.surface} />
      <LinearGradient
        colors={[`rgba(${colors.accentRgb},${isDark ? 0.22 : 0.12})`, 'rgba(0,0,0,0)']}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 0.6, y: 0.5 }}
        style={styles.surface}
      />
      <LinearGradient
        colors={['rgba(0,0,0,0)', `rgba(${colors.goldRgb},${isDark ? 0.08 : 0.06})`]}
        start={{ x: 0.5, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={styles.surface}
      />
      {/* seal line: the bar's lit bottom edge */}
      <LinearGradient
        colors={[`rgba(${colors.accentRgb},0)`, `rgba(${colors.accentRgb},${isDark ? 0.16 : 0.08})`]}
        style={styles.sealGlow}
        pointerEvents="none"
      />
      <LinearGradient colors={sealColors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.sealLine} pointerEvents="none" />

      <View style={styles.row}>
        <Pressable
          onPress={goHome}
          style={styles.brand}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Sempai HQ, go to home"
        >
          <LinearGradient
            colors={[colors.accentHi, colors.gold, colors.accentDeep]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.logoRing}
          >
            <View style={styles.logoInner}>
              <Image source={LOGO} style={styles.logo} />
            </View>
          </LinearGradient>
          <View>
            <Text style={styles.wordmark} numberOfLines={1}>Sempai HQ</Text>
            <Text style={styles.eyebrow}>READ · EARN · OWN</Text>
          </View>
        </Pressable>

        <View style={styles.actions}>
          <GelOrb
            icon="fire-alt"
            size={36}
            tone={colors.accent}
            onPress={() => navigation.navigate('Feed')}
            label="Open Crazy Corner"
            breathe={false}
          />
          <GelOrb
            icon={isDark ? 'sun' : 'moon'}
            size={36}
            tone={isDark ? colors.gold : undefined}
            onPress={toggleTheme}
            label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
            breathe={false}
          />

          {!isAuthenticated ? (
            <GelPill lit onPress={signIn} label="Sign in with Google" styles={styles} colors={colors} isDark={isDark}>
              <FontAwesome5 name="google" size={13} color="#FFFFFF" brand />
              <Text style={[styles.pillText, { color: '#FFFFFF' }]}>Sign in</Text>
            </GelPill>
          ) : (
            <Pressable onPress={openProfile} hitSlop={8} accessibilityRole="button" accessibilityLabel="Open my profile"
              style={({ pressed }) => pressed && { transform: [{ scale: 0.92 }] }}>
              <LinearGradient colors={[colors.accentHi, colors.gold, colors.accentDeep]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                style={{ width: 40, height: 40, borderRadius: 20, padding: 2, shadowColor: colors.accent, shadowOpacity: 0.45, shadowRadius: 8, elevation: 4 }}>
                <View style={{ flex: 1, borderRadius: 18, overflow: 'hidden', backgroundColor: colors.bgCard, alignItems: 'center', justifyContent: 'center' }}>
                  {me?.image && !avatarFailed ? (
                    <Image source={{ uri: me.image }} style={{ width: '100%', height: '100%' }} onError={() => setAvatarFailed(true)} />
                  ) : (
                    <Text style={{ color: colors.accent, fontWeight: '900', fontSize: 16 }}>{initial}</Text>
                  )}
                </View>
              </LinearGradient>
            </Pressable>
          )}
        </View>
      </View>

    </Animated.View>
  );
};

export default React.memo(GlobalNavbar);
