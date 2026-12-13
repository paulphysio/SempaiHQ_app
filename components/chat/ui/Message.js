import React, { useEffect, useMemo, useRef, useState, memo } from 'react';
import { View, Text, Image, Pressable, StyleSheet, ActivityIndicator, Platform, Linking } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  useSharedValue, useAnimatedStyle, withSpring, withTiming, withSequence, withDelay, runOnJS, interpolate, Extrapolation,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { Feather, Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useChatPalette } from './palette';
import { Avatar } from '../../feed/FeedKit';
import { resolveMedia, signedUrl, fmtSize } from '../../../services/chatMedia';
import { haptic } from '../../../services/chatNative';
import { VoicePlayer, VideoBlock } from '../VoiceKit';
import { toast } from '../../Toast';

/*
 * One message, Telegram-clean:
 *   flat bubble with a tail on the last of a run, time + ticks tucked into the
 *   last line, reactions inside the bubble, swipe right to reply (native
 *   thread), tap / long-press / double-tap handled by the screen.
 */
export const nameOf = (u) => {
  const n = (u?.name || '').trim();
  if (!n) return 'Reader';
  return n.length > 30 && !/\s/.test(n) ? `${n.slice(0, 4)}…${n.slice(-4)}` : n;
};
export const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const dayLabel = (iso) => {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'Today';
  if (same(d, y)) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
};
export const listTime = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 86400 && d.getDate() === new Date().getDate()) return clock(iso);
  if (s < 7 * 86400) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
};
export const presenceLabel = (iso) => {
  if (!iso) return '';
  const d = new Date(iso);
  const ago = Date.now() - d.getTime();
  if (ago < 3 * 60 * 1000) return 'online';
  if (ago < 60 * 60 * 1000) return `last seen ${Math.max(1, Math.round(ago / 60000))} min ago`;
  const label = dayLabel(iso);
  if (label === 'Today') return `last seen today at ${clock(iso)}`;
  if (label === 'Yesterday') return `last seen yesterday at ${clock(iso)}`;
  return `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}`;
};
export const KIND_LABEL = { image: 'Photo', gif: 'GIF', video: 'Video', voice: 'Voice message', file: 'Document', poll: 'Poll' };
export const KIND_ICON = { image: 'camera', gif: 'film', video: 'video', voice: 'mic', file: 'file', poll: 'bar-chart-2' };
export const previewOf = (m) => {
  if (!m) return '';
  if (m.deletedAt) return 'This message was deleted';
  if (m.poll) return `📊 ${m.poll.question || m.content || 'Poll'}`;
  if (m.mediaType === 'file' && !m.content) return `📄 ${m.mediaMeta?.name || 'Document'}`;
  const emoji = { image: '📷', gif: '🎞️', video: '🎥', voice: '🎤', file: '📄' }[m.mediaType || (m.media ? 'image' : '')];
  if (emoji) return `${emoji} ${m.content || KIND_LABEL[m.mediaType || 'image']}`;
  return m.content || 'Message';
};

/* ── small pieces ───────────────────────────────────────────────────────── */
export function DayPill({ label }) {
  const p = useChatPalette();
  return (
    <View style={m.centerRow}>
      <View style={[m.pill, { backgroundColor: p.pill }]}><Text style={[m.pillText, { color: p.pillText }]}>{label}</Text></View>
    </View>
  );
}
export function UnreadDivider({ count }) {
  const p = useChatPalette();
  return (
    <View style={[m.unread, { backgroundColor: p.dark ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.7)' }]}>
      <Text style={{ color: p.accent, fontWeight: '700', fontSize: 13 }}>{count === 1 ? '1 unread message' : `${count} unread messages`}</Text>
    </View>
  );
}

export function Ticks({ status, color, readColor, size = 15 }) {
  if (status === 'sending' || status === 'queued') return <Feather name="clock" size={size - 4} color={color} style={{ marginLeft: 3 }} />;
  if (status === 'failed') return <Feather name="alert-circle" size={size - 3} color="#FF6B6B" style={{ marginLeft: 3 }} />;
  if (status === 'read') return <Ionicons name="checkmark-done" size={size} color={readColor} style={{ marginLeft: 2 }} />;
  if (status === 'delivered') return <Ionicons name="checkmark-done" size={size} color={color} style={{ marginLeft: 2 }} />;
  if (status === 'sent') return <Ionicons name="checkmark" size={size} color={color} style={{ marginLeft: 2 }} />;
  return null;
}

function Tail({ mine, color }) {
  return (
    <View pointerEvents="none" style={[m.tail, mine ? { right: -7 } : { left: -7, transform: [{ scaleX: -1 }] }]}>
      <Svg width={10} height={17} viewBox="0 0 10 17">
        <Path d="M0 0 C0 9 2.5 14 10 17 L0 17 Z" fill={color} />
      </Svg>
    </View>
  );
}

// emoji-only (no \p{} escapes: keep the regex Hermes-safe)
const EMOJI_ONLY = /^(?:[\u2600-\u27BF]|[\uD83C-\uDBFF][\uDC00-\uDFFF]|[\uFE0F\u200D\u20E3]|\s)+$/;
const isBigEmoji = (t) => {
  const v = (t || '').trim();
  if (!v || v.length > 16 || !EMOJI_ONLY.test(v)) return false;
  return Array.from(v.replace(/[\uFE0F\u200D\s]/g, '')).length <= 3;
};
const TOKEN = /(https?:\/\/[^\s<>"')]+|@[\w.\-]{2,32})/gi;
function RichText({ text, color, linkColor, children }) {
  const parts = useMemo(() => String(text || '').split(TOKEN), [text]);
  const big = isBigEmoji(text); // 1–3 emojis alone: show them big
  return (
    <Text style={[m.text, { color }, big && { fontSize: 38, lineHeight: 46 }]}>
      {parts.map((part, i) => {
        if (!part) return null;
        if (/^https?:\/\//i.test(part)) {
          const url = part.replace(/[.,!?;:]+$/, '');
          return (
            <Text key={i}>
              <Text style={{ color: linkColor, textDecorationLine: 'underline' }} onPress={() => Linking.openURL(url).catch(() => {})}>{url}</Text>
              {part.slice(url.length)}
            </Text>
          );
        }
        if (part.startsWith('@')) return <Text key={i} style={{ color: linkColor, fontWeight: '600' }}>{part}</Text>;
        return <Text key={i}>{part}</Text>;
      })}
      {children}
    </Text>
  );
}

/* ── photo / GIF ────────────────────────────────────────────────────────── */
const MEDIA_W = 260;
export const mediaBox = (meta) => {
  if (!meta?.w || !meta?.h) return { width: MEDIA_W, height: MEDIA_W };
  const r = Math.max(0.6, Math.min(1.8, meta.w / meta.h));
  return { width: MEDIA_W, height: Math.round(MEDIA_W / r) };
};

export function Photo({ msg, me, box, radius = 14, onOpen, onLongPress, uploading, progress }) {
  const [res, setRes] = useState(msg.localUri ? { uri: msg.localUri, local: true } : null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    if (msg.localUri) { setRes({ uri: msg.localUri, local: true }); return undefined; }
    setFailed(false);
    resolveMedia(msg, me, { auto: true }).then((r) => alive && setRes(r)).catch(() => alive && setFailed(true));
    return () => { alive = false; };
  }, [msg.id, msg.localUri, msg.mediaPath, msg.mediaGoneAt, msg.media]); // eslint-disable-line react-hooks/exhaustive-deps
  const retry = () => { setFailed(false); resolveMedia(msg, me, { auto: true }).then(setRes).catch(() => setFailed(true)); };
  const size = box || mediaBox(msg.mediaMeta);
  const gone = res?.gone;
  return (
    <Pressable
      onPress={() => (res?.uri ? onOpen?.(res.uri) : failed ? retry() : null)}
      onLongPress={onLongPress}
      delayLongPress={260}
      style={[m.media, size, { borderRadius: radius }]}
      accessibilityRole="imagebutton"
      accessibilityLabel={gone ? 'Photo no longer available' : 'Photo'}
    >
      {msg.mediaThumb && (!res?.uri || gone) ? <Image source={{ uri: msg.mediaThumb }} style={StyleSheet.absoluteFill} blurRadius={Platform.OS === 'web' ? 0 : 8} /> : null}
      {res?.uri ? <Image source={{ uri: res.uri }} style={StyleSheet.absoluteFill} resizeMode="cover" onError={() => setFailed(true)} /> : null}
      {gone || failed || !res?.uri || uploading ? (
        <View style={m.mediaCenter}>
          {gone ? (
            <View style={m.mediaChip}><Feather name="image" size={13} color="#fff" /><Text style={m.mediaChipText}>No longer available</Text></View>
          ) : failed ? (
            <View style={m.mediaRound}><Feather name="rotate-cw" size={20} color="#fff" /></View>
          ) : (
            <View style={m.mediaRound}>
              <ActivityIndicator color="#fff" />
              {uploading && progress > 0 && progress < 1 ? <Text style={[m.mediaChipText, { position: 'absolute', bottom: -18 }]}>{`${Math.round(progress * 100)}%`}</Text> : null}
            </View>
          )}
        </View>
      ) : null}
      {msg.mediaType === 'gif' && res?.uri ? <View style={m.gif}><Text style={m.gifText}>GIF</Text></View> : null}
    </Pressable>
  );
}

function FileCard({ msg, mine, p }) {
  const [busy, setBusy] = useState(false);
  const meta = msg.mediaMeta || {};
  const gone = !!msg.mediaGoneAt || (!msg.mediaPath && !msg.temp);
  const open = async () => {
    if (gone) { toast.info('This file has expired — ask them to send it again.'); return; }
    if (!msg.mediaPath) return;
    setBusy(true);
    try { await Linking.openURL(await signedUrl(msg.mediaPath, true)); } catch { toast.error("Couldn't open the file."); }
    setBusy(false);
  };
  const ext = (meta.name || '').split('.').pop()?.toUpperCase().slice(0, 4) || 'FILE';
  return (
    <Pressable onPress={open} style={m.file} accessibilityRole="button" accessibilityLabel={`Document ${meta.name || ''}`}>
      <View style={[m.fileIcon, { backgroundColor: mine ? 'rgba(255,255,255,0.22)' : p.accent }]}>
        {busy || (msg.temp && msg.status === 'sending') ? <ActivityIndicator color="#fff" /> : gone ? <Feather name="slash" size={18} color="#fff" /> : <Text style={m.fileExt}>{ext}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: mine ? p.mineText : p.theirsText, fontWeight: '600', fontSize: 15 }} numberOfLines={2}>{meta.name || 'Document'}</Text>
        <Text style={{ color: mine ? p.mineMeta : p.theirsMeta, fontSize: 13, marginTop: 2 }}>{gone ? 'Expired' : fmtSize(meta.size) || 'Tap to open'}</Text>
      </View>
    </Pressable>
  );
}

function Poll({ poll, votes, me, mine, p, onVote }) {
  const options = poll?.options || [];
  const chosen = new Set(votes?.[me] || []);
  const counts = options.map(() => 0);
  const voters = Object.values(votes || {});
  voters.forEach((l) => (l || []).forEach((i) => { if (counts[i] !== undefined) counts[i] += 1; }));
  const total = voters.length;
  const voted = chosen.size > 0;
  const fg = mine ? p.mineText : p.theirsText;
  const sub = mine ? p.mineMeta : p.theirsMeta;
  const bar = mine ? '#FFFFFF' : p.accent;
  return (
    <View style={{ width: 250, paddingTop: 2 }}>
      <Text style={{ color: fg, fontWeight: '700', fontSize: 16, lineHeight: 21 }}>{poll.question}</Text>
      <Text style={{ color: sub, fontSize: 13, marginTop: 2, marginBottom: 10 }}>{poll.multi ? 'Poll · choose one or more' : 'Poll · choose one'}</Text>
      {options.map((o, i) => {
        const pct = total ? Math.round((counts[i] / total) * 100) : 0;
        const on = chosen.has(i);
        return (
          <Pressable key={i} onPress={() => onVote?.(i)} disabled={!onVote} style={{ marginBottom: 12 }} accessibilityRole={poll.multi ? 'checkbox' : 'radio'} accessibilityState={{ checked: on }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              {voted ? (
                <Text style={{ color: fg, fontWeight: '700', fontSize: 14, width: 42 }}>{`${pct}%`}</Text>
              ) : (
                <View style={[m.pollDot, { borderColor: sub, borderRadius: poll.multi ? 5 : 10 }]} />
              )}
              <Text style={{ flex: 1, color: fg, fontSize: 15 }}>{o}</Text>
              {on ? <Ionicons name="checkmark-circle" size={18} color={bar} /> : null}
            </View>
            {voted ? (
              <View style={[m.pollTrack, { marginLeft: 42 }]}>
                <View style={{ width: `${Math.max(pct, 2)}%`, height: 4, borderRadius: 2, backgroundColor: bar, opacity: on ? 1 : 0.55 }} />
              </View>
            ) : null}
          </Pressable>
        );
      })}
      <Text style={{ color: sub, fontSize: 13, textAlign: 'center', marginBottom: 4 }}>{total === 1 ? '1 vote' : `${total} votes`}</Text>
    </View>
  );
}

export function LinkPreview({ preview, mine, p, compact, onClose }) {
  if (!preview) return null;
  const bar = mine ? '#FFFFFF' : p.accent;
  return (
    <Pressable
      onPress={() => !onClose && Linking.openURL(preview.url).catch(() => {})}
      style={[m.link, { borderLeftColor: bar, backgroundColor: mine ? p.mineQuote : p.theirsQuote }, compact && { marginTop: 0, marginBottom: 0 }]}
      accessibilityRole="link"
    >
      <View style={{ flex: 1, minWidth: 0 }}>
        {preview.site ? <Text style={{ color: bar, fontWeight: '700', fontSize: 13 }} numberOfLines={1}>{preview.site}</Text> : null}
        <Text style={{ color: mine ? p.mineText : p.theirsText, fontWeight: '600', fontSize: 14 }} numberOfLines={2}>{preview.title}</Text>
        {preview.description && !compact ? <Text style={{ color: mine ? p.mineMeta : p.theirsMeta, fontSize: 13, marginTop: 1 }} numberOfLines={3}>{preview.description}</Text> : null}
      </View>
      {preview.thumb ? <Image source={{ uri: preview.thumb }} style={m.linkThumb} /> : null}
      {onClose ? <Pressable onPress={onClose} hitSlop={10} style={{ paddingLeft: 8 }} accessibilityLabel="Remove link preview"><Feather name="x" size={16} color={p.sub} /></Pressable> : null}
    </Pressable>
  );
}

/* ── the message row ────────────────────────────────────────────────────── */
const SWIPE_AT = 56;
function MessageRow({
  msg, me, mine, first, last, group, author, parent, status, selecting, selected, highlight, starred,
  reactions, votes, progress, onTap, onLongPress, onDoubleTap, onReply, onOpenMedia, onPressAuthor, onPressParent, onReact, onVote, bubbleRef,
}) {
  const p = useChatPalette();
  const deleted = !!msg.deletedAt;
  const tx = useSharedValue(0);
  const flash = useSharedValue(0);
  const lastTap = useRef(0);
  const replyRef = useRef(onReply);
  replyRef.current = onReply;

  useEffect(() => {
    if (!highlight) return;
    flash.value = withSequence(withTiming(1, { duration: 180 }), withDelay(700, withTiming(0, { duration: 900 })));
  }, [highlight]); // eslint-disable-line react-hooks/exhaustive-deps

  const fireReply = () => replyRef.current?.();
  const buzz = () => haptic('light');
  const canSwipe = !selecting && !msg.temp && !deleted && !!onReply;
  const swipe = useMemo(() => Gesture.Pan()
    .enabled(canSwipe)
    .activeOffsetX(14)
    .failOffsetX(-14)
    .failOffsetY([-12, 12])
    .onUpdate((e) => {
      const was = tx.value;
      const next = Math.max(0, Math.min(e.translationX * 0.75, 86));
      tx.value = next;
      if (was < SWIPE_AT && next >= SWIPE_AT) runOnJS(buzz)();
    })
    .onEnd(() => {
      if (tx.value >= SWIPE_AT) runOnJS(fireReply)();
      tx.value = withSpring(0, { damping: 18, stiffness: 220 });
    }), [canSwipe]); // eslint-disable-line react-hooks/exhaustive-deps

  const moveStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }] }));
  const iconStyle = useAnimatedStyle(() => ({
    opacity: interpolate(tx.value, [10, SWIPE_AT], [0, 1], Extrapolation.CLAMP),
    transform: [{ scale: interpolate(tx.value, [10, SWIPE_AT, 86], [0.4, 1, 1.12], Extrapolation.CLAMP) }],
  }));
  const flashStyle = useAnimatedStyle(() => ({ opacity: flash.value }));

  const tap = () => {
    if (selecting || msg.status === 'failed') { onTap?.(); return; }
    const now = Date.now();
    if (now - lastTap.current < 280) { lastTap.current = 0; onDoubleTap?.(); } else lastTap.current = now;
  };

  const kind = deleted ? null : msg.poll ? 'poll' : msg.mediaType || (msg.media ? 'image' : null);
  const visual = kind === 'image' || kind === 'gif' || kind === 'video';
  const bare = visual && !msg.content && !parent && !msg.forwarded && !(group && first && !mine) && !reactions?.length;
  const bg = mine ? p.mine : p.theirs;
  const fg = mine ? p.mineText : p.theirsText;
  const metaColor = bare ? '#FFFFFF' : mine ? p.mineMeta : p.theirsMeta;
  const linkColor = mine ? '#FFFFFF' : p.accent;
  const r = 18;
  const corners = mine
    ? { borderTopRightRadius: first ? r : 6, borderBottomRightRadius: last ? 4 : 6 }
    : { borderTopLeftRadius: first ? r : 6, borderBottomLeftRadius: last ? 4 : 6 };

  const metaBits = (
    <>
      {starred ? <Ionicons name="star" size={11} color={metaColor} style={{ marginRight: 3 }} /> : null}
      {msg.expiresAt ? <Feather name="clock" size={10} color={metaColor} style={{ marginRight: 3 }} /> : null}
      {msg.editedAt && !deleted ? <Text style={[m.metaText, { color: metaColor }]}>edited </Text> : null}
      <Text style={[m.metaText, { color: metaColor }]}>{status === 'failed' ? 'Not sent' : clock(msg.createdAt)}</Text>
      {mine && !deleted ? <Ticks status={status} color={metaColor} readColor={bare ? '#8FE9FF' : p.read} /> : null}
    </>
  );
  // invisible copy of the meta that reserves room at the end of the last line (Telegram trick)
  const spacer = `  ${starred ? '   ' : ''}${msg.expiresAt ? '   ' : ''}${msg.editedAt ? 'edited ' : ''}${clock(msg.createdAt)}${mine ? '    ' : ''}`;

  let body;
  if (deleted) {
    body = (
      <View style={m.pad}>
        <Text style={[m.text, { color: mine ? p.mineMeta : p.theirsMeta, fontStyle: 'italic' }]}>
          <Feather name="slash" size={14} />{` ${mine ? 'You deleted this message' : 'This message was deleted'}`}
          <Text style={[m.metaText, { color: 'transparent' }]}>{spacer}</Text>
        </Text>
        <View style={m.meta}>{metaBits}</View>
      </View>
    );
  } else {
    const head = (
      <>
        {group && first && !mine ? (
          <Pressable onPress={onPressAuthor} disabled={selecting} hitSlop={4}>
            <Text style={[m.author, { color: p.accent }]} numberOfLines={1}>{nameOf(author)}</Text>
          </Pressable>
        ) : null}
        {msg.forwarded ? (
          <Text style={[m.fwd, { color: mine ? p.mineMeta : p.accent }]} numberOfLines={1}>Forwarded message</Text>
        ) : null}
        {parent ? (
          <Pressable onPress={onPressParent} disabled={selecting} style={[m.quote, { backgroundColor: mine ? p.mineQuote : p.theirsQuote, borderLeftColor: mine ? '#FFFFFF' : p.accent }]}>
            {parent.thumb ? <Image source={{ uri: parent.thumb }} style={m.quoteThumb} blurRadius={1} /> : null}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text style={[m.quoteName, { color: mine ? '#FFFFFF' : p.accent }]} numberOfLines={1}>{parent.name}</Text>
              <Text style={[m.quoteText, { color: mine ? p.mineMeta : p.theirsMeta }]} numberOfLines={1}>{parent.text}</Text>
            </View>
          </Pressable>
        ) : null}
      </>
    );
    const reactRow = reactions?.length ? (
      <View style={m.reactRow}>
        {reactions.map((rx) => (
          <Pressable
            key={rx.emoji}
            onPress={() => onReact?.(rx.emoji)}
            disabled={selecting}
            style={[m.react, { backgroundColor: rx.mine ? (mine ? 'rgba(255,255,255,0.95)' : p.accent) : mine ? 'rgba(255,255,255,0.2)' : p.theirsQuote }]}
            accessibilityLabel={`${rx.emoji} ${rx.count}`}
          >
            <Text style={{ fontSize: 14 }}>{rx.emoji}</Text>
            {rx.count > 1 ? <Text style={{ fontSize: 13, fontWeight: '700', marginLeft: 3, color: rx.mine ? (mine ? p.mine : '#fff') : fg }}>{rx.count}</Text> : null}
          </Pressable>
        ))}
        <View style={[m.meta, { position: 'relative', marginLeft: 'auto', right: 0, bottom: 0, paddingLeft: 6 }]}>{metaBits}</View>
      </View>
    ) : null;

    if (bare) {
      body = (
        <View>
          {kind === 'video'
            ? <VideoBlock msg={msg} me={me} uploading={status === 'sending' && !!msg.localUri} progress={progress} onOpen={(uri) => (selecting ? onTap?.() : onOpenMedia?.(msg, uri))} onLongPress={onLongPress} />
            : <Photo msg={msg} me={me} radius={16} uploading={status === 'sending' && !!msg.localUri} progress={progress} onOpen={(uri) => (selecting ? onTap?.() : onOpenMedia?.(msg, uri))} onLongPress={onLongPress} />}
          <View style={[m.meta, m.metaOver]}>{metaBits}</View>
        </View>
      );
    } else {
      const textBlock = msg.content ? (
        <RichText text={msg.content} color={fg} linkColor={linkColor}>
          {!reactRow ? <Text style={[m.metaText, { color: 'transparent' }]}>{spacer}</Text> : null}
        </RichText>
      ) : null;
      body = (
        <View>
          {visual ? (
            <View style={{ padding: 3, paddingBottom: msg.content ? 2 : 3 }}>
              <View style={m.pad3}>{head}</View>
              {kind === 'video'
                ? <VideoBlock msg={msg} me={me} box={mediaBox(msg.mediaMeta)} uploading={status === 'sending' && !!msg.localUri} progress={progress} onOpen={(uri) => (selecting ? onTap?.() : onOpenMedia?.(msg, uri))} onLongPress={onLongPress} />
                : <Photo msg={msg} me={me} radius={13} uploading={status === 'sending' && !!msg.localUri} progress={progress} onOpen={(uri) => (selecting ? onTap?.() : onOpenMedia?.(msg, uri))} onLongPress={onLongPress} />}
              {msg.content ? <View style={[m.pad, { paddingTop: 5, paddingHorizontal: 7, maxWidth: MEDIA_W }]}>{textBlock}</View> : null}
              {reactRow ? <View style={{ paddingHorizontal: 7, paddingBottom: 4 }}>{reactRow}</View> : null}
            </View>
          ) : (
            <View style={m.pad}>
              {head}
              {kind === 'poll' ? <View style={{ paddingBottom: 10 }}><Poll poll={msg.poll} votes={votes} me={me} mine={mine} p={p} onVote={selecting || msg.temp ? undefined : onVote} /></View> : null}
              {kind === 'voice' ? <View style={{ paddingTop: 2, paddingBottom: 14 }}><VoicePlayer msg={msg} me={me} mine={mine} /></View> : null}
              {kind === 'file' ? <View style={{ paddingBottom: msg.content ? 4 : 14 }}><FileCard msg={msg} mine={mine} p={p} /></View> : null}
              {kind === 'poll' ? null : textBlock}
              {msg.linkPreview ? <LinkPreview preview={msg.linkPreview} mine={mine} p={p} /> : null}
              {reactRow}
            </View>
          )}
          {!reactRow ? <View style={[m.meta, visual && !msg.content ? m.metaOver : null]}>{metaBits}</View> : null}
        </View>
      );
    }
  }

  return (
    <Pressable onPress={selecting ? onTap : undefined} disabled={!selecting} style={{ position: 'relative' }}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: `rgba(${p.accentRgb},0.18)` }, flashStyle]} />
      {selected ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: p.select }]} /> : null}
      <GestureDetector gesture={swipe}>
        <View style={[m.row, { justifyContent: mine ? 'flex-end' : 'flex-start', marginTop: first ? 6 : 1.5, marginBottom: last ? 2 : 0 }]}>
          {selecting ? (
            <View style={[m.check, { borderColor: selected ? p.accent : p.dark ? 'rgba(255,255,255,0.5)' : 'rgba(0,0,0,0.3)', backgroundColor: selected ? p.accent : 'transparent' }]}>
              {selected ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}
            </View>
          ) : null}
          <Animated.View pointerEvents="none" style={[m.swipeIcon, iconStyle]}>
            <View style={[m.swipeDot, { backgroundColor: p.pill }]}><MaterialCommunityIcons name="reply" size={18} color="#fff" /></View>
          </Animated.View>
          {selecting && mine ? <View style={{ flex: 1 }} /> : null}
          {group && !mine ? (
            <View style={{ width: 36, alignSelf: 'flex-end', marginRight: 2 }}>
              {last ? <Avatar user={author} size={34} onPress={selecting ? undefined : onPressAuthor} /> : null}
            </View>
          ) : null}
          <Animated.View style={[{ maxWidth: '80%' }, moveStyle]}>
            <Pressable
              ref={bubbleRef}
              onPress={tap}
              onLongPress={onLongPress}
              delayLongPress={260}
              accessibilityHint="Swipe right to reply. Long press for options."
            >
              <View style={[m.bubble, corners, { backgroundColor: bg }, bare && { backgroundColor: 'transparent' }, status === 'failed' && { opacity: 0.7 }]}>
                {body}
              </View>
              {last && !bare ? <Tail mine={mine} color={bg} /> : null}
            </Pressable>
          </Animated.View>
        </View>
      </GestureDetector>
    </Pressable>
  );
}
export const Message = memo(MessageRow);

const m = StyleSheet.create({
  centerRow: { alignItems: 'center', marginVertical: 8 },
  pill: { paddingHorizontal: 11, paddingVertical: 4, borderRadius: 12 },
  pillText: { fontSize: 13, fontWeight: '600' },
  unread: { alignItems: 'center', paddingVertical: 6, marginVertical: 8 },
  row: { flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 10 },
  bubble: { borderRadius: 18, minWidth: 72, overflow: 'hidden' },
  tail: { position: 'absolute', bottom: 0 },
  pad: { paddingHorizontal: 10, paddingTop: 6, paddingBottom: 6 },
  pad3: { paddingHorizontal: 7 },
  text: { fontSize: 16, lineHeight: 21.5 },
  author: { fontSize: 14, fontWeight: '700', marginBottom: 2 },
  fwd: { fontSize: 13.5, fontWeight: '600', marginBottom: 3 },
  quote: { flexDirection: 'row', alignItems: 'center', gap: 8, borderLeftWidth: 3, borderRadius: 6, paddingVertical: 4, paddingHorizontal: 8, marginTop: 2, marginBottom: 5 },
  quoteThumb: { width: 34, height: 34, borderRadius: 4 },
  quoteName: { fontSize: 13.5, fontWeight: '700' },
  quoteText: { fontSize: 14, marginTop: 1 },
  meta: { position: 'absolute', right: 9, bottom: 5, flexDirection: 'row', alignItems: 'center' },
  metaOver: { right: 8, bottom: 8, backgroundColor: 'rgba(0,0,0,0.42)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10 },
  metaText: { fontSize: 11.5 },
  reactRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 5, marginTop: 6 },
  react: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, height: 27, borderRadius: 14 },
  media: { overflow: 'hidden', backgroundColor: 'rgba(0,0,0,0.15)', alignItems: 'center', justifyContent: 'center' },
  mediaCenter: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  mediaRound: { width: 48, height: 48, borderRadius: 24, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center' },
  mediaChip: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 14 },
  mediaChipText: { color: '#fff', fontSize: 12.5, fontWeight: '600' },
  gif: { position: 'absolute', left: 8, top: 8, backgroundColor: 'rgba(0,0,0,0.45)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  gifText: { color: '#fff', fontSize: 11, fontWeight: '800' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 11, minWidth: 220, paddingTop: 2 },
  fileIcon: { width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  fileExt: { color: '#fff', fontSize: 11, fontWeight: '800' },
  pollDot: { width: 20, height: 20, borderWidth: 2, marginRight: 22 },
  pollTrack: { marginTop: 5 },
  link: { flexDirection: 'row', alignItems: 'center', borderLeftWidth: 3, borderRadius: 6, paddingVertical: 5, paddingHorizontal: 8, marginTop: 6, marginBottom: 14, gap: 8 },
  linkThumb: { width: 48, height: 48, borderRadius: 6 },
  check: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: 'center', justifyContent: 'center', marginRight: 8, alignSelf: 'center' },
  swipeIcon: { position: 'absolute', left: 8, top: 0, bottom: 0, justifyContent: 'center' },
  swipeDot: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
});
