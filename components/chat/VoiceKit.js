import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, PanResponder, Animated, ActivityIndicator, Image, Platform } from 'react-native';
import { Audio, Video, ResizeMode } from 'expo-av';
import * as Network from 'expo-network';
import { FontAwesome5 } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { resolveMedia, fmtSize } from '../../services/chatMedia';
import { haptic } from '../../services/chatNative';
import { toast } from '../Toast';

/*
 * Voice messages and videos in chat (expo-av, already in the APK).
 *   Recording: AAC mono 32 kbps (~240 KB a minute) with a live waveform.
 *   Hold the mic to record, slide left to cancel, let go to send.
 *   Playback: one at a time, 1× / 1.5× / 2×.
 *   Videos download by themselves on Wi-Fi; on mobile data you tap to download.
 */
export const fmtDuration = (ms) => {
  const s = Math.max(0, Math.round((ms || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

const VOICE_OPTIONS = {
  isMeteringEnabled: true,
  android: {
    extension: '.m4a',
    outputFormat: Audio.AndroidOutputFormat.MPEG_4,
    audioEncoder: Audio.AndroidAudioEncoder.AAC,
    sampleRate: 22050,
    numberOfChannels: 1,
    bitRate: 32000,
  },
  ios: {
    extension: '.m4a',
    outputFormat: Audio.IOSOutputFormat.MPEG4AAC,
    audioQuality: Audio.IOSAudioQuality.MEDIUM,
    sampleRate: 22050,
    numberOfChannels: 1,
    bitRate: 32000,
  },
  web: { mimeType: 'audio/webm', bitsPerSecond: 32000 },
};
const BARS = 40;
/** metering samples (dB) → 40 bars as a digit string "0".."9" (stored with the message) */
const toWave = (samples) => {
  if (!samples.length) return '';
  const out = [];
  for (let i = 0; i < BARS; i++) {
    const a = Math.floor((i * samples.length) / BARS);
    const b = Math.max(a + 1, Math.floor(((i + 1) * samples.length) / BARS));
    const slice = samples.slice(a, b);
    const db = Math.max(...slice);
    out.push(Math.max(0, Math.min(9, Math.round(((db + 55) / 55) * 9))));
  }
  return out.join('');
};

/* ── the mic button: hold to record ─────────────────────────────────────── */
export function MicButton({ onRecorded, onState, disabled }) {
  const { colors } = useTheme();
  const rec = useRef(null);
  const samples = useRef([]);
  const started = useRef(0);
  const cancel = useRef(false);
  const live = useRef(false);
  const scale = useRef(new Animated.Value(1)).current;
  const cb = useRef({ onRecorded, onState });
  cb.current = { onRecorded, onState };

  const stop = async (send) => {
    const r = rec.current;
    rec.current = null;
    live.current = false;
    Animated.spring(scale, { toValue: 1, useNativeDriver: true }).start();
    cb.current.onState?.(null);
    if (!r) return;
    let uri = null;
    try { await r.stopAndUnloadAsync(); uri = r.getURI(); } catch {}
    try { await Audio.setAudioModeAsync({ allowsRecordingIOS: false }); } catch {}
    const ms = Date.now() - started.current;
    if (!send || !uri) return;
    if (ms < 900) { toast.info('Hold the mic to record, let go to send.'); return; }
    haptic('light');
    cb.current.onRecorded?.({ uri, durationMs: ms, wave: toWave(samples.current) });
  };

  const start = async () => {
    if (live.current || disabled) return;
    live.current = true;
    cancel.current = false;
    samples.current = [];
    try {
      const p = await Audio.requestPermissionsAsync();
      if (!p.granted) {
        live.current = false;
        toast.info(p.canAskAgain === false ? 'Allow the microphone for SempaiHQ in your phone settings to send voice messages.' : 'Allow the microphone to send voice messages.');
        return;
      }
      if (!live.current) return; // let go while the permission box was up
      await Audio.setAudioModeAsync({ allowsRecordingIOS: true, playsInSilentModeIOS: true });
      stopPlayback();
      const { recording } = await Audio.Recording.createAsync(VOICE_OPTIONS, (s) => {
        if (typeof s.metering === 'number') samples.current.push(s.metering);
        cb.current.onState?.({ ms: s.durationMillis || 0, level: typeof s.metering === 'number' ? Math.max(0, (s.metering + 55) / 55) : 0, cancel: cancel.current });
      }, 100);
      if (!live.current) { try { await recording.stopAndUnloadAsync(); } catch {} return; }
      rec.current = recording;
      started.current = Date.now();
      haptic('medium');
      Animated.spring(scale, { toValue: 1.35, useNativeDriver: true }).start();
      cb.current.onState?.({ ms: 0, level: 0, cancel: false });
    } catch {
      live.current = false;
      toast.error("Couldn't start recording.");
    }
  };

  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { start(); },
    onPanResponderMove: (_, g) => {
      const c = g.dx < -90;
      if (c !== cancel.current) { cancel.current = c; if (c) haptic('select'); }
    },
    onPanResponderRelease: () => {
      if (!rec.current) { live.current = false; return; }
      stop(!cancel.current);
    },
    onPanResponderTerminate: () => { live.current = false; stop(false); },
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { if (rec.current) rec.current.stopAndUnloadAsync().catch(() => {}); }, []);

  return (
    <Animated.View {...pan.panHandlers} style={[mk.mic, { backgroundColor: colors.accent, transform: [{ scale }] }]} accessibilityRole="button" accessibilityLabel="Hold to record a voice message">
      <FontAwesome5 name="microphone" size={16} color="#fff" />
    </Animated.View>
  );
}

/** Shown in place of the text box while recording. */
export function RecordingBar({ state }) {
  const { colors } = useTheme();
  const blink = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(blink, { toValue: 0.2, duration: 500, useNativeDriver: true }),
      Animated.timing(blink, { toValue: 1, duration: 500, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [blink]);
  return (
    <View style={mk.recBar}>
      <Animated.View style={[mk.recDot, { opacity: blink }]} />
      <Text style={{ color: colors.textPrimary, fontWeight: '800', fontVariant: ['tabular-nums'], width: 46 }}>{fmtDuration(state.ms)}</Text>
      <View style={[mk.level, { backgroundColor: `rgba(${colors.accentRgb},0.15)` }]}>
        <View style={{ width: `${Math.round(Math.min(1, state.level) * 100)}%`, height: '100%', backgroundColor: colors.accent, borderRadius: 3 }} />
      </View>
      <Text style={{ color: state.cancel ? '#E5484D' : colors.textMuted, fontWeight: '700', fontSize: 13 }}>
        {state.cancel ? 'Let go to cancel' : '‹ Slide to cancel'}
      </Text>
    </View>
  );
}

/* ── playing voice messages (one at a time) ─────────────────────────────── */
let current = null; // { sound, owner }
export function stopPlayback() {
  const c = current;
  current = null;
  if (c) { c.owner?.(); c.sound.unloadAsync().catch(() => {}); }
}

export function VoicePlayer({ msg, me, mine }) {
  const { colors, isDark } = useTheme();
  const [res, setRes] = useState(msg.localUri ? { uri: msg.localUri } : null);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [loading, setLoading] = useState(false);
  const [rate, setRate] = useState(1);
  const sound = useRef(null);
  const meta = msg.mediaMeta || {};
  const total = meta.duration || 0;

  useEffect(() => {
    let alive = true;
    if (msg.localUri) { setRes({ uri: msg.localUri }); return undefined; }
    resolveMedia(msg, me, { auto: true }).then((r) => alive && setRes(r)).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [msg.id, msg.localUri]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (current?.sound === sound.current) stopPlayback(); else sound.current?.unloadAsync().catch(() => {}); }, []);

  const toggle = async () => {
    if (res?.gone) { toast.info('This voice message has expired.'); return; }
    if (failed) { setFailed(false); resolveMedia(msg, me, { auto: true }).then(setRes).catch(() => setFailed(true)); return; }
    if (!res?.uri) return;
    try {
      if (sound.current && playing) { await sound.current.pauseAsync(); setPlaying(false); return; }
      if (sound.current) { await sound.current.playAsync(); setPlaying(true); return; }
      stopPlayback();
      setLoading(true);
      await Audio.setAudioModeAsync({ allowsRecordingIOS: false, playsInSilentModeIOS: true, staysActiveInBackground: false });
      const { sound: s } = await Audio.Sound.createAsync({ uri: res.uri }, { shouldPlay: true, rate, shouldCorrectPitch: true, progressUpdateIntervalMillis: 120 }, (st) => {
        if (!st.isLoaded) return;
        setPos(st.positionMillis || 0);
        if (st.didJustFinish) {
          setPlaying(false);
          setPos(0);
          s.setPositionAsync(0).catch(() => {});
          s.pauseAsync().catch(() => {});
        }
      });
      sound.current = s;
      current = { sound: s, owner: () => { setPlaying(false); sound.current = null; setPos(0); } };
      setPlaying(true);
    } catch {
      toast.error("Couldn't play it.");
    }
    setLoading(false);
  };

  const cycleRate = async () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1;
    setRate(next);
    try { await sound.current?.setRateAsync(next, true); } catch {}
  };

  const wave = (meta.wave || '').split('').map((d) => Number(d) || 0);
  const bars = wave.length ? wave : Array.from({ length: BARS }, (_, i) => 2 + ((i * 7) % 5));
  const done = total ? pos / total : 0;
  const fg = mine ? '#fff' : colors.accent;
  const dim = mine ? 'rgba(255,255,255,0.4)' : isDark ? 'rgba(255,255,255,0.22)' : `rgba(${colors.accentRgb},0.25)`;
  return (
    <View style={mk.voice}>
      <Pressable onPress={toggle} style={[mk.play, { backgroundColor: mine ? 'rgba(255,255,255,0.22)' : `rgba(${colors.accentRgb},0.14)` }]} accessibilityRole="button" accessibilityLabel={playing ? 'Pause' : 'Play voice message'}>
        {loading || (!res && !failed) ? <ActivityIndicator size="small" color={fg} /> : <FontAwesome5 name={res?.gone ? 'ban' : failed ? 'redo' : playing ? 'pause' : 'play'} size={14} color={fg} style={!playing && !failed && !res?.gone ? { marginLeft: 2 } : null} />}
      </Pressable>
      <View style={{ flex: 1 }}>
        <View style={mk.wave}>
          {bars.map((b, i) => (
            <View key={i} style={{ width: 3, height: 4 + b * 2.4, borderRadius: 2, backgroundColor: i / bars.length <= done ? fg : dim }} />
          ))}
        </View>
        <Text style={{ color: mine ? 'rgba(255,255,255,0.8)' : colors.textMuted, fontSize: 11, marginTop: 3 }}>
          {res?.gone ? 'Expired' : fmtDuration(playing || pos ? pos : total)}
        </Text>
      </View>
      <Pressable onPress={cycleRate} style={[mk.rate, { backgroundColor: mine ? 'rgba(255,255,255,0.22)' : `rgba(${colors.accentRgb},0.12)` }]} accessibilityLabel={`Speed ${rate}×`}>
        <Text style={{ color: fg, fontSize: 11, fontWeight: '900' }}>{`${rate}×`}</Text>
      </Pressable>
    </View>
  );
}

/* ── video in a bubble ──────────────────────────────────────────────────── */
let onWifi = null;
async function wifiNow() {
  if (Platform.OS === 'web') return true;
  try {
    const s = await Network.getNetworkStateAsync();
    onWifi = s?.type === Network.NetworkStateType.WIFI || s?.type === Network.NetworkStateType.ETHERNET;
  } catch { onWifi = false; }
  return onWifi;
}

export function VideoBlock({ msg, me, onOpen, onLongPress, box, uploading, progress }) {
  const [res, setRes] = useState(msg.localUri ? { uri: msg.localUri, local: true } : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const meta = msg.mediaMeta || {};
  const W = 240;
  const ratio = meta.w && meta.h ? Math.max(0.56, Math.min(1.9, meta.w / meta.h)) : 16 / 9;
  const size = box || { width: W, height: Math.round(W / ratio) };

  useEffect(() => {
    let alive = true;
    if (msg.localUri) { setRes({ uri: msg.localUri, local: true }); return undefined; }
    (async () => {
      try {
        const r = await resolveMedia(msg, me, { auto: false });
        if (!alive) return;
        if (r?.remote && (await wifiNow())) {
          setBusy(true);
          const d = await resolveMedia(msg, me, { auto: true });
          if (alive) setRes(d);
        } else setRes(r);
      } catch {
        if (alive) setFailed(true);
      }
      if (alive) setBusy(false);
    })();
    return () => { alive = false; };
  }, [msg.id, msg.localUri]); // eslint-disable-line react-hooks/exhaustive-deps

  const press = async () => {
    if (res?.uri) { onOpen?.(res.uri); return; }
    if (res?.gone) { toast.info('This video is no longer available.'); return; }
    setBusy(true);
    setFailed(false);
    try { const d = await resolveMedia(msg, me, { auto: true }); setRes(d); } catch { setFailed(true); }
    setBusy(false);
  };

  return (
    <Pressable onPress={press} onLongPress={onLongPress} delayLongPress={280} style={[mk.video, size]} accessibilityRole="button" accessibilityLabel="Video">
      {msg.mediaThumb ? <Image source={{ uri: msg.mediaThumb }} style={StyleSheet.absoluteFill} blurRadius={res?.uri ? 1 : 6} resizeMode="cover" /> : null}
      <View style={mk.videoCenter}>
        {busy || uploading ? (
          <View style={mk.videoBtn}>
            <ActivityIndicator color="#fff" />
            {uploading && progress > 0 && progress < 1 ? <Text style={mk.videoText}>{`${Math.round(progress * 100)}%`}</Text> : null}
          </View>
        ) : res?.gone ? (
          <View style={mk.videoPill}><FontAwesome5 name="video-slash" size={12} color="#fff" /><Text style={mk.videoText}>No longer available</Text></View>
        ) : res?.uri ? (
          <View style={mk.videoBtn}><FontAwesome5 name="play" size={18} color="#fff" style={{ marginLeft: 3 }} /></View>
        ) : (
          <View style={mk.videoPill}><FontAwesome5 name={failed ? 'redo' : 'download'} size={12} color="#fff" /><Text style={mk.videoText}>{failed ? 'Retry' : fmtSize(meta.size) || 'Download'}</Text></View>
        )}
      </View>
      <View style={mk.videoInfo}>
        <FontAwesome5 name="video" size={10} color="#fff" />
        {meta.duration ? <Text style={mk.videoText}>{fmtDuration(meta.duration)}</Text> : null}
      </View>
    </Pressable>
  );
}

/** Full-screen player (used by the photo viewer). */
export function VideoFull({ uri, width, height }) {
  return (
    <Video
      source={{ uri }}
      style={{ width, height }}
      resizeMode={ResizeMode.CONTAIN}
      useNativeControls
      shouldPlay
      onError={() => toast.error("Couldn't play the video.")}
    />
  );
}

const mk = StyleSheet.create({
  mic: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  recBar: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, marginBottom: 6, paddingHorizontal: 10 },
  recDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: '#E5484D' },
  level: { flex: 1, height: 6, borderRadius: 3, overflow: 'hidden' },
  voice: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 230, paddingVertical: 2 },
  play: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 2, height: 28 },
  rate: { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 10 },
  video: { borderRadius: 16, overflow: 'hidden', backgroundColor: '#111', alignItems: 'center', justifyContent: 'center' },
  videoCenter: { alignItems: 'center', justifyContent: 'center' },
  videoBtn: { width: 54, height: 54, borderRadius: 27, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center' },
  videoPill: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 12, paddingVertical: 7, borderRadius: 16 },
  videoText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  videoInfo: { position: 'absolute', left: 8, bottom: 8, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 8 },
});
