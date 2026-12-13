import React, { useEffect, useRef, useState } from 'react';
import { View, Text, TextInput, Pressable, StyleSheet, Image, ActivityIndicator, Platform } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue, useAnimatedStyle, withSpring, withTiming, withRepeat, runOnJS, interpolate, Extrapolation, FadeIn, FadeOut, ZoomIn, ZoomOut,
} from 'react-native-reanimated';
import { Audio } from 'expo-av';
import { Feather, Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useChatPalette } from './palette';
import { LinkPreview } from './Message';
import { haptic } from '../../../services/chatNative';
import { stopPlayback, fmtDuration } from '../VoiceKit';
import { toast } from '../../Toast';

/*
 * The composer, Telegram-clean:
 *   [ field ……… 📎 📷 ]  (🎤 / ➤)
 * Voice: hold 🎤 to record · slide left to cancel · slide up to lock (hands-free).
 */
const VOICE_OPTIONS = {
  isMeteringEnabled: true,
  android: { extension: '.m4a', outputFormat: Audio.AndroidOutputFormat.MPEG_4, audioEncoder: Audio.AndroidAudioEncoder.AAC, sampleRate: 22050, numberOfChannels: 1, bitRate: 32000 },
  ios: { extension: '.m4a', outputFormat: Audio.IOSOutputFormat.MPEG4AAC, audioQuality: Audio.IOSAudioQuality.MEDIUM, sampleRate: 22050, numberOfChannels: 1, bitRate: 32000 },
  web: { mimeType: 'audio/webm', bitsPerSecond: 32000 },
};
const toWave = (samples) => {
  if (!samples.length) return '';
  const out = [];
  for (let i = 0; i < 40; i++) {
    const a = Math.floor((i * samples.length) / 40);
    const b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / 40));
    out.push(Math.max(0, Math.min(9, Math.round(((Math.max(...samples.slice(a, b)) + 55) / 55) * 9))));
  }
  return out.join('');
};
const CANCEL_X = -110;
const LOCK_Y = -90;

export default function Composer({
  value, onChangeText, onSend, onAttach, onCamera, onVoice, reply, editing, onCancelReply,
  linkPreview, onCloseLink, preparing, placeholder, inputRef,
}) {
  const p = useChatPalette();
  const hasText = !!value.trim();
  const [rec, setRec] = useState(null); // { ms, level } while recording
  const [locked, setLocked] = useState(false);
  const lockedRef = useRef(false);
  const recording = useRef(null);
  const samples = useRef([]);
  const startedAt = useRef(0);
  const want = useRef(false);
  const dx = useSharedValue(0);
  const dy = useSharedValue(0);
  const pulse = useSharedValue(1);

  useEffect(() => () => { recording.current?.stopAndUnloadAsync().catch(() => {}); }, []);
  useEffect(() => {
    pulse.value = rec ? withRepeat(withTiming(1.18, { duration: 650 }), -1, true) : withTiming(1);
  }, [!!rec]); // eslint-disable-line react-hooks/exhaustive-deps

  const begin = async () => {
    want.current = true;
    samples.current = [];
    try {
      const perm = await Audio.requestPermissionsAsync();
      if (!perm.granted) {
        want.current = false;
        toast.info(perm.canAskAgain === false ? 'Allow the microphone for SempaiHQ in your phone settings.' : 'Allow the microphone to send voice messages.');
        return;
      }
      if (!want.current) return;
      stopPlayback();
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      const { recording: r } = await Audio.Recording.createAsync(VOICE_OPTIONS, (st) => {
        if (typeof st.metering === 'number') samples.current.push(st.metering);
        setRec({ ms: st.durationMillis || 0, level: typeof st.metering === 'number' ? Math.max(0, (st.metering + 55) / 55) : 0 });
      }, 100);
      if (!want.current) { r.stopAndUnloadAsync().catch(() => {}); return; }
      recording.current = r;
      startedAt.current = Date.now();
      setRec({ ms: 0, level: 0 });
      haptic('medium');
    } catch {
      want.current = false;
      toast.error("Couldn't start recording.");
    }
  };

  const finish = async (send) => {
    want.current = false;
    const r = recording.current;
    recording.current = null;
    setRec(null);
    setLocked(false);
    lockedRef.current = false;
    dx.value = withSpring(0);
    dy.value = withSpring(0);
    if (!r) return;
    let uri = null;
    try { await r.stopAndUnloadAsync(); uri = r.getURI(); } catch {}
    try { await Audio.setAudioModeAsync({ allowsRecordingIOS: false }); } catch {}
    const ms = Date.now() - startedAt.current;
    if (!send || !uri) { if (!send) haptic('select'); return; }
    if (ms < 800) { toast.info('Hold to record, let go to send.'); return; }
    haptic('light');
    onVoice?.({ uri, durationMs: ms, wave: toWave(samples.current) });
  };

  const lockNow = () => {
    if (lockedRef.current || !want.current) return;
    lockedRef.current = true;
    setLocked(true);
    haptic('medium');
  };
  const release = (cancelled) => { if (!lockedRef.current) finish(!cancelled); };
  const mic = Gesture.Pan()
    .minDistance(0)
    .shouldCancelWhenOutside(false)
    .enabled(!hasText && !editing && !locked)
    .onBegin(() => { runOnJS(begin)(); })
    .onUpdate((e) => {
      dx.value = Math.min(0, e.translationX);
      dy.value = Math.min(0, e.translationY);
      if (e.translationY < LOCK_Y && e.translationX > CANCEL_X / 2) runOnJS(lockNow)();
    })
    .onFinalize((e) => {
      const cancelled = e.translationX < CANCEL_X;
      if (e.translationY >= LOCK_Y) {
        dx.value = withSpring(0);
        dy.value = withSpring(0);
        runOnJS(release)(cancelled);
      }
    });

  const slideStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: dx.value * 0.6 }],
    opacity: interpolate(dx.value, [CANCEL_X, 0], [0.25, 1], Extrapolation.CLAMP),
  }));
  const micStyle = useAnimatedStyle(() => ({ transform: [{ translateX: dx.value }, { translateY: dy.value }, { scale: pulse.value }] }));
  const dotStyle = useAnimatedStyle(() => ({ transform: [{ scale: pulse.value }] }));
  const lockStyle = useAnimatedStyle(() => ({
    opacity: withTiming(1),
    transform: [{ translateY: interpolate(dy.value, [LOCK_Y, 0], [-12, 0], Extrapolation.CLAMP) }],
  }));

  const showSend = hasText || editing || locked;
  return (
    <View style={[s.wrap, { backgroundColor: p.bar, borderTopColor: p.barLine }]}>
      {reply ? (
        <Animated.View entering={FadeIn.duration(150)} exiting={FadeOut.duration(120)} style={s.replyBar}>
          <Feather name={editing ? 'edit-2' : 'corner-up-left'} size={20} color={p.accent} style={{ width: 30 }} />
          <View style={[s.replyLine, { backgroundColor: p.accent }]} />
          {reply.thumb ? <Image source={{ uri: reply.thumb }} style={s.replyThumb} blurRadius={1} /> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ color: p.accent, fontWeight: '700', fontSize: 14 }} numberOfLines={1}>{reply.title}</Text>
            <Text style={{ color: p.sub, fontSize: 14 }} numberOfLines={1}>{reply.text}</Text>
          </View>
          <Pressable onPress={onCancelReply} hitSlop={12} style={{ padding: 6 }} accessibilityLabel="Cancel">
            <Feather name="x" size={20} color={p.sub} />
          </Pressable>
        </Animated.View>
      ) : null}
      {linkPreview && !reply ? (
        <View style={{ paddingHorizontal: 12, paddingTop: 8 }}>
          <LinkPreview preview={linkPreview} p={p} compact onClose={onCloseLink} />
        </View>
      ) : null}

      <View style={s.row}>
        {rec ? (
          <View style={[s.field, s.recField, { backgroundColor: p.field }]}>
            {locked ? (
              <Pressable onPress={() => finish(false)} hitSlop={10} accessibilityLabel="Delete recording" style={{ paddingHorizontal: 4 }}>
                <Feather name="trash-2" size={20} color={p.danger} />
              </Pressable>
            ) : null}
            <Animated.View style={[s.recDot, dotStyle]} />
            <Text style={{ color: p.text, fontSize: 16, fontVariant: ['tabular-nums'], width: 50 }}>{fmtDuration(rec.ms)}</Text>
            {locked ? (
              <View style={s.levels}>
                {Array.from({ length: 18 }).map((_, i) => (
                  <View key={i} style={{ width: 3, borderRadius: 2, backgroundColor: p.accent, height: 4 + Math.round(rec.level * (6 + ((i * 7) % 11)) * 1.4) }} />
                ))}
              </View>
            ) : (
              <Animated.View style={[{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center' }, slideStyle]}>
                <Feather name="chevron-left" size={18} color={p.sub} />
                <Text style={{ color: p.sub, fontSize: 15 }}>Slide to cancel</Text>
              </Animated.View>
            )}
          </View>
        ) : (
          <View style={[s.field, { backgroundColor: p.field }]}>
            <TextInput
              ref={inputRef}
              value={value}
              onChangeText={onChangeText}
              placeholder={placeholder || 'Message'}
              placeholderTextColor={p.faint}
              multiline
              maxLength={4000}
              style={[s.input, { color: p.text }]}
            />
            {!editing ? (
              <View style={s.icons}>
                <Pressable onPress={onAttach} hitSlop={8} style={s.iconBtn} accessibilityLabel="Attach">
                  {preparing ? <ActivityIndicator size="small" color={p.sub} /> : <Feather name="paperclip" size={21} color={p.sub} style={{ transform: [{ rotate: '45deg' }] }} />}
                </Pressable>
                {!hasText && onCamera ? (
                  <Pressable onPress={onCamera} hitSlop={8} style={s.iconBtn} accessibilityLabel="Camera">
                    <Feather name="camera" size={21} color={p.sub} />
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        )}

        <View style={s.btnSlot}>
          {rec && !locked ? (
            <Animated.View entering={FadeIn} style={[s.lock, { backgroundColor: p.sheet }, lockStyle]} pointerEvents="none">
              <Feather name="lock" size={16} color={p.sub} />
              <Feather name="chevron-up" size={14} color={p.faint} />
            </Animated.View>
          ) : null}
          {showSend ? (
            <Animated.View key="send" entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)}>
              <Pressable
                onPress={locked ? () => finish(true) : onSend}
                style={({ pressed }) => [s.btn, { backgroundColor: p.accent, opacity: pressed ? 0.85 : 1 }]}
                accessibilityRole="button"
                accessibilityLabel={editing ? 'Save edit' : 'Send'}
              >
                {editing ? <Ionicons name="checkmark" size={24} color="#fff" /> : <Ionicons name="send" size={19} color="#fff" style={{ marginLeft: 3 }} />}
              </Pressable>
            </Animated.View>
          ) : (
            <GestureDetector gesture={mic}>
              <Animated.View key="mic" entering={ZoomIn.duration(160)} style={[s.btn, { backgroundColor: rec ? p.accent : 'transparent' }, rec && s.btnBig, micStyle]} accessibilityRole="button" accessibilityLabel="Hold to record a voice message">
                <MaterialCommunityIcons name="microphone" size={rec ? 28 : 25} color={rec ? '#fff' : p.sub} />
              </Animated.View>
            </GestureDetector>
          )}
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { borderTopWidth: StyleSheet.hairlineWidth },
  replyBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, paddingRight: 8, paddingTop: 8 },
  replyLine: { width: 2, alignSelf: 'stretch', borderRadius: 1 },
  replyThumb: { width: 36, height: 36, borderRadius: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 8, paddingVertical: 7, gap: 6 },
  field: { flex: 1, flexDirection: 'row', alignItems: 'flex-end', borderRadius: 22, minHeight: 44, paddingLeft: 14, paddingRight: 4 },
  recField: { alignItems: 'center', gap: 10, paddingRight: 14 },
  input: { flex: 1, fontSize: 16.5, maxHeight: 130, paddingTop: Platform.OS === 'ios' ? 12 : 10, paddingBottom: Platform.OS === 'ios' ? 12 : 10, ...Platform.select({ web: { outlineStyle: 'none' } }) },
  icons: { flexDirection: 'row', alignItems: 'center', height: 44 },
  iconBtn: { width: 38, height: 44, alignItems: 'center', justifyContent: 'center' },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#FF3B30' },
  levels: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 3, justifyContent: 'center' },
  btnSlot: { width: 46, height: 44, alignItems: 'center', justifyContent: 'center' },
  btn: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  btnBig: { width: 64, height: 64, borderRadius: 32 },
  lock: { position: 'absolute', bottom: 78, width: 36, height: 58, borderRadius: 18, alignItems: 'center', justifyContent: 'center', gap: 2, elevation: 4, shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 6 },
});
