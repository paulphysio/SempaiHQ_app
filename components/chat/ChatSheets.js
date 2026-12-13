import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Image, Pressable, StyleSheet, Animated, PanResponder, Modal, ScrollView, TextInput,
  ActivityIndicator, useWindowDimensions, Platform, Switch, StatusBar,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather, Ionicons } from '@expo/vector-icons';
import { useChatPalette } from './ui/palette';
import { Sheet, SheetRow, SheetField, SheetButton } from './ui/Sheet';
import { Avatar } from '../feed/FeedKit';
import { nameOf, clock, dayLabel, previewOf, Photo } from './ui/Message';
import { fetchInbox, searchPeople, fetchShared, fetchStarredMessages, DISAPPEAR_OPTIONS } from '../../services/chat';
import { fmtSize } from '../../services/chatMedia';
import { VideoFull, VideoBlock, fmtDuration } from './VoiceKit';

/* ── full-screen photo / video: pinch + double-tap zoom, drag down to close ── */
const dist = (a, b) => Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
function ZoomImage({ uri, width, height, onTap, onSwipeDown }) {
  const scale = useRef(new Animated.Value(1)).current;
  const tx = useRef(new Animated.Value(0)).current;
  const ty = useRef(new Animated.Value(0)).current;
  const st = useRef({ s: 1, x: 0, y: 0, d0: 0, s0: 1, x0: 0, y0: 0, lastTap: 0, moved: false, pinched: false }).current;
  const reset = () => {
    st.s = 1; st.x = 0; st.y = 0;
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true }),
      Animated.spring(tx, { toValue: 0, useNativeDriver: true }),
      Animated.spring(ty, { toValue: 0, useNativeDriver: true }),
    ]).start();
  };
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderGrant: () => { st.x0 = st.x; st.y0 = st.y; st.d0 = 0; st.moved = false; st.pinched = false; },
    onPanResponderMove: (e, g) => {
      const t = e.nativeEvent.touches;
      if (Math.abs(g.dx) > 4 || Math.abs(g.dy) > 4) st.moved = true;
      if (t.length >= 2) {
        st.pinched = true;
        const d = dist(t[0], t[1]);
        if (!st.d0) { st.d0 = d; st.s0 = st.s; }
        st.s = Math.max(1, Math.min(5, (st.s0 * d) / st.d0));
        scale.setValue(st.s);
      } else if (st.s > 1.01) {
        st.x = st.x0 + g.dx / st.s; st.y = st.y0 + g.dy / st.s;
        tx.setValue(st.x); ty.setValue(st.y);
      } else if (!st.pinched) {
        ty.setValue(Math.max(0, g.dy));
      }
    },
    onPanResponderRelease: (_, g) => {
      if (!st.moved) {
        const now = Date.now();
        if (now - st.lastTap < 280) {
          st.lastTap = 0;
          if (st.s > 1.01) reset(); else { st.s = 2.5; Animated.spring(scale, { toValue: 2.5, useNativeDriver: true }).start(); }
          return;
        }
        st.lastTap = now;
        setTimeout(() => { if (st.lastTap === now) onTap?.(); }, 290);
        return;
      }
      st.d0 = 0;
      if (st.s <= 1.02 && !st.pinched && g.dy > 120) { onSwipeDown?.(); return; }
      if (st.s <= 1.02) reset();
    },
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <View style={{ width, height, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }} {...pan.panHandlers}>
      <Animated.Image source={{ uri }} style={{ width, height, transform: [{ translateY: ty }, { scale }, { translateX: tx }] }} resizeMode="contain" />
    </View>
  );
}

export function PhotoViewer({ viewer, onClose, onSave, onForward, onReply }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [chrome, setChrome] = useState(true);
  useEffect(() => { if (viewer) setChrome(true); }, [viewer]);
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const isVideo = viewer?.msg?.mediaType === 'video';
  return (
    <Modal visible={!!viewer} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <StatusBar barStyle="light-content" />
      <View style={{ flex: 1, backgroundColor: '#000', justifyContent: 'center' }}>
        {viewer && isVideo ? <VideoFull key={viewer.uri} uri={viewer.uri} width={width} height={height * 0.8} /> : null}
        {viewer && !isVideo ? <ZoomImage key={viewer.uri} uri={viewer.uri} width={width} height={height} onTap={() => setChrome((c) => !c)} onSwipeDown={onClose} /> : null}
        {chrome && viewer ? (
          <>
            <View style={[v.top, { paddingTop: top + 4 }]}>
              <Pressable onPress={onClose} style={v.btn} hitSlop={8} accessibilityLabel="Close"><Feather name="arrow-left" size={24} color="#fff" /></Pressable>
              <View style={{ flex: 1, minWidth: 0 }}>
                {viewer.title ? <Text style={v.title} numberOfLines={1}>{viewer.title}</Text> : null}
                {viewer.at ? <Text style={v.sub}>{`${dayLabel(viewer.at)}, ${clock(viewer.at)}`}</Text> : null}
              </View>
              {onReply && viewer.msg ? <Pressable onPress={() => onReply(viewer.msg)} style={v.btn} accessibilityLabel="Reply"><Feather name="corner-up-left" size={22} color="#fff" /></Pressable> : null}
              {onForward && viewer.msg ? <Pressable onPress={() => onForward(viewer.msg)} style={v.btn} accessibilityLabel="Forward"><Feather name="share" size={21} color="#fff" /></Pressable> : null}
              {onSave && viewer.msg ? <Pressable onPress={() => onSave(viewer.msg, viewer.uri)} style={v.btn} accessibilityLabel="Save"><Feather name="download" size={22} color="#fff" /></Pressable> : null}
            </View>
            {viewer.caption ? (
              <View style={[v.caption, { paddingBottom: Math.max(insets.bottom, 14) }]}>
                <Text style={{ color: '#fff', fontSize: 15.5, lineHeight: 21 }}>{viewer.caption}</Text>
              </View>
            ) : null}
          </>
        ) : null}
      </View>
    </Modal>
  );
}

/* ── picked photos / videos, before sending ─────────────────────────────── */
export function PhotoPreview({ items, onClose, onSend, onRemove }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const p = useChatPalette();
  const [caption, setCaption] = useState('');
  const [index, setIndex] = useState(0);
  useEffect(() => { if (items?.length) setIndex((i) => Math.min(i, items.length - 1)); else { setCaption(''); setIndex(0); } }, [items]);
  const cur = items?.[index];
  const total = (items || []).reduce((n, x) => n + (x.size || 0), 0);
  return (
    <Modal visible={!!items?.length} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <StatusBar barStyle="light-content" />
      <View style={{ flex: 1, backgroundColor: '#000' }}>
        <View style={[v.top, { paddingTop: (Platform.OS === 'web' ? 0 : insets.top) + 4 }]}>
          <Pressable onPress={onClose} style={v.btn} accessibilityLabel="Cancel"><Feather name="x" size={24} color="#fff" /></Pressable>
          <View style={{ flex: 1 }}>
            <Text style={v.title}>{items?.length > 1 ? `${index + 1} of ${items.length}` : cur?.kind === 'video' ? 'Video' : 'Photo'}</Text>
            <Text style={v.sub}>{`Compressed · ${fmtSize(total)}`}</Text>
          </View>
          {items?.length ? <Pressable onPress={() => onRemove(index)} style={v.btn} accessibilityLabel="Remove"><Feather name="trash-2" size={21} color="#fff" /></Pressable> : null}
        </View>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          {cur && cur.kind === 'video' ? (
            <View style={{ width, height: height * 0.6, alignItems: 'center', justifyContent: 'center' }}>
              {cur.poster ? <Image source={{ uri: cur.poster }} style={StyleSheet.absoluteFill} resizeMode="contain" /> : null}
              <View style={v.videoTag}><Feather name="video" size={15} color="#fff" /><Text style={{ color: '#fff', fontWeight: '700' }}>{`${fmtDuration(cur.duration)} · ${fmtSize(cur.size)}`}</Text></View>
            </View>
          ) : cur ? <Image source={{ uri: cur.uri }} style={{ width, height: height * 0.6 }} resizeMode="contain" /> : null}
        </View>
        {items?.length > 1 ? (
          <ScrollView horizontal contentContainerStyle={{ gap: 6, paddingHorizontal: 12, paddingBottom: 10 }} showsHorizontalScrollIndicator={false}>
            {items.map((x, i) => (
              <Pressable key={x.uri} onPress={() => setIndex(i)} style={[v.strip, { borderColor: i === index ? p.accent : 'transparent' }]}>
                {x.kind === 'video' ? (
                  <View style={{ flex: 1, backgroundColor: '#222', alignItems: 'center', justifyContent: 'center' }}>
                    {x.poster ? <Image source={{ uri: x.poster }} style={StyleSheet.absoluteFill} /> : null}
                    <Ionicons name="play" size={14} color="#fff" />
                  </View>
                ) : <Image source={{ uri: x.uri }} style={{ width: '100%', height: '100%' }} />}
              </Pressable>
            ))}
          </ScrollView>
        ) : null}
        <View style={[v.captionRow, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <TextInput value={caption} onChangeText={setCaption} placeholder="Add a caption…" placeholderTextColor="rgba(255,255,255,0.5)" style={v.captionInput} multiline maxLength={1000} />
          <Pressable onPress={() => { const c = caption; setCaption(''); onSend(c); }} style={[v.send, { backgroundColor: p.accent }]} accessibilityLabel="Send">
            <Ionicons name="send" size={20} color="#fff" style={{ marginLeft: 3 }} />
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

/* ── new poll ───────────────────────────────────────────────────────────── */
export function PollComposer({ visible, onClose, onSend }) {
  const p = useChatPalette();
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState(['', '']);
  const [multi, setMulti] = useState(false);
  useEffect(() => { if (!visible) { setQ(''); setOpts(['', '']); setMulti(false); } }, [visible]);
  const clean = opts.map((o) => o.trim()).filter(Boolean);
  const ok = q.trim() && clean.length >= 2;
  return (
    <Sheet visible={visible} onClose={onClose} title="New poll" scroll>
      <SheetField placeholder="Ask a question" value={q} onChangeText={setQ} maxLength={200} autoFocus />
      <Text style={[v.label, { color: p.accent }]}>Options</Text>
      {opts.map((o, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center' }}>
          <SheetField
            placeholder={`Option ${i + 1}`}
            value={o}
            maxLength={100}
            style={{ flex: 1 }}
            onChangeText={(t) => setOpts((cur) => {
              const next = cur.map((x, j) => (j === i ? t : x));
              if (i === next.length - 1 && t.trim() && next.length < 12) next.push('');
              return next;
            })}
          />
          {opts.length > 2 ? (
            <Pressable onPress={() => setOpts((cur) => cur.filter((_, j) => j !== i))} hitSlop={8} style={{ paddingHorizontal: 10 }} accessibilityLabel="Remove option">
              <Feather name="minus-circle" size={20} color={p.danger} />
            </Pressable>
          ) : null}
        </View>
      ))}
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 10 }}>
        <Text style={{ color: p.text, fontSize: 16 }}>Multiple answers</Text>
        <Switch value={multi} onValueChange={setMulti} trackColor={{ true: p.accent }} thumbColor="#fff" />
      </View>
      <SheetButton label="Create poll" disabled={!ok} onPress={() => onSend({ question: q.trim(), options: clean.slice(0, 12), multi })} />
    </Sheet>
  );
}

/* ── forward ────────────────────────────────────────────────────────────── */
export function ForwardSheet({ visible, me, count, onClose, onSend }) {
  const p = useChatPalette();
  const [rows, setRows] = useState(null);
  const [q, setQ] = useState('');
  const [people, setPeople] = useState([]);
  const [picked, setPicked] = useState({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!visible) { setPicked({}); setQ(''); setBusy(false); return; }
    fetchInbox().then(setRows).catch(() => setRows([]));
  }, [visible]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setPeople([]); return undefined; }
    const h = setTimeout(() => searchPeople(t, me).then(setPeople).catch(() => setPeople([])), 300);
    return () => clearTimeout(h);
  }, [q, me]);
  const toggle = (key, target) => setPicked((cur) => {
    const next = { ...cur };
    if (next[key]) delete next[key]; else if (Object.keys(next).length < 5) next[key] = target;
    return next;
  });
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    const inbox = (rows || []).filter((r) => !term || (r.other_name || '').toLowerCase().includes(term))
      .map((r) => ({ key: r.other_id, title: nameOf({ name: r.other_name }), user: { id: r.other_id, name: r.other_name, image: r.other_image }, target: { type: 'dm', userId: r.other_id } }));
    const seen = new Set(inbox.map((x) => x.key));
    const extra = people.filter((u) => !seen.has(u.id)).map((u) => ({ key: u.id, title: nameOf(u), user: u, target: { type: 'dm', userId: u.id } }));
    const community = !term || 'community'.includes(term) ? [{ key: 'group', title: 'Community', group: true, target: { type: 'group' } }] : [];
    return [...community, ...inbox, ...extra];
  }, [rows, people, q]);
  const n = Object.keys(picked).length;
  return (
    <Sheet visible={visible} onClose={onClose} title={`Forward ${count > 1 ? `${count} messages` : 'message'}`} subtitle="Choose up to 5 chats">
      <SheetField placeholder="Search" value={q} onChangeText={setQ} />
      <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
        {rows === null ? <ActivityIndicator color={p.accent} style={{ margin: 20 }} /> : list.map((x) => (
          <Pressable key={x.key} onPress={() => toggle(x.key, x.target)} style={({ pressed }) => [v.pick, pressed && { backgroundColor: p.rowPress }]} accessibilityRole="checkbox" accessibilityState={{ checked: !!picked[x.key] }}>
            {x.group ? <View style={[v.groupAv, { backgroundColor: p.accent }]}><Feather name="users" size={18} color="#fff" /></View> : <Avatar user={x.user} size={42} />}
            <Text style={{ flex: 1, color: p.text, fontSize: 16, fontWeight: '600' }} numberOfLines={1}>{x.title}</Text>
            <View style={[v.check, { borderColor: picked[x.key] ? p.accent : p.faint, backgroundColor: picked[x.key] ? p.accent : 'transparent' }]}>
              {picked[x.key] ? <Ionicons name="checkmark" size={14} color="#fff" /> : null}
            </View>
          </Pressable>
        ))}
      </ScrollView>
      <SheetButton label={n ? `Send to ${n} chat${n > 1 ? 's' : ''}` : 'Choose a chat'} disabled={!n} loading={busy}
        onPress={async () => { setBusy(true); try { await onSend(Object.values(picked)); } finally { setBusy(false); } }} />
    </Sheet>
  );
}

/* ── message info ───────────────────────────────────────────────────────── */
export function InfoSheet({ msg, onClose }) {
  const p = useChatPalette();
  const row = (icon, label, iso, color) => (
    <View style={v.infoRow}>
      <Ionicons name={icon} size={18} color={color || p.sub} style={{ width: 28 }} />
      <Text style={{ flex: 1, color: p.text, fontSize: 16 }}>{label}</Text>
      <Text style={{ color: p.sub, fontSize: 14.5 }}>{iso ? `${dayLabel(iso)}, ${clock(iso)}` : '—'}</Text>
    </View>
  );
  return (
    <Sheet visible={!!msg} onClose={onClose} title="Message info">
      {msg ? (
        <View style={{ paddingBottom: 6 }}>
          <Text style={{ color: p.sub, fontSize: 14.5, paddingHorizontal: 12, marginBottom: 6 }} numberOfLines={3}>{previewOf(msg)}</Text>
          {row('checkmark', 'Sent', msg.createdAt)}
          {row('checkmark-done', 'Delivered', msg.deliveredAt || msg.readAt)}
          {row('checkmark-done', 'Read', msg.readAt, p.accent)}
          {msg.expiresAt ? row('timer-outline', 'Disappears', msg.expiresAt) : null}
        </View>
      ) : null}
    </Sheet>
  );
}

/* ── starred ────────────────────────────────────────────────────────────── */
export function StarredSheet({ visible, chat, me, people, onClose, onJump }) {
  const p = useChatPalette();
  const [list, setList] = useState(null);
  useEffect(() => {
    if (!visible) { setList(null); return; }
    fetchStarredMessages(chat, me).then(setList).catch(() => setList([]));
  }, [visible, chat, me]);
  return (
    <Sheet visible={visible} onClose={onClose} title="Starred messages" scroll>
      {list === null ? <ActivityIndicator color={p.accent} style={{ margin: 20 }} /> : list.length ? list.map((m) => (
        <Pressable key={m.id} onPress={() => { onClose(); onJump(m); }} style={({ pressed }) => [v.result, { borderBottomColor: p.line }, pressed && { backgroundColor: p.rowPress }]}>
          <Text style={{ color: p.accent, fontSize: 13.5, fontWeight: '700' }}>{`${m.authorId === me ? 'You' : nameOf(people[m.authorId])} · ${dayLabel(m.createdAt)}`}</Text>
          <Text style={{ color: p.text, fontSize: 15.5, marginTop: 2 }} numberOfLines={3}>{previewOf(m)}</Text>
        </Pressable>
      )) : <Text style={{ color: p.sub, textAlign: 'center', margin: 24, fontSize: 15 }}>No starred messages. Long-press a message and tap Star.</Text>}
    </Sheet>
  );
}

/* ── shared media, files, links ─────────────────────────────────────────── */
export function SharedSheet({ visible, chat, me, onClose, onOpenMedia, onJump }) {
  const p = useChatPalette();
  const { width } = useWindowDimensions();
  const cell = Math.floor((Math.min(width, 520) - 28) / 3) - 2;
  const [tab, setTab] = useState('media');
  const [data, setData] = useState({});
  useEffect(() => { if (!visible) { setData({}); setTab('media'); } }, [visible]);
  useEffect(() => {
    if (!visible || data[tab]) return;
    fetchShared(chat, me, tab).then((l) => setData((d) => ({ ...d, [tab]: l }))).catch(() => setData((d) => ({ ...d, [tab]: [] })));
  }, [visible, tab]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = data[tab];
  return (
    <Sheet visible={visible} onClose={onClose} title="Shared">
      <View style={[v.tabs, { backgroundColor: p.field }]}>
        {[['media', 'Media'], ['docs', 'Files'], ['links', 'Links']].map(([k, label]) => (
          <Pressable key={k} onPress={() => setTab(k)} style={[v.tab, tab === k && { backgroundColor: p.sheet }]} accessibilityRole="tab" accessibilityState={{ selected: tab === k }}>
            <Text style={{ color: tab === k ? p.text : p.sub, fontWeight: '600', fontSize: 14 }}>{label}</Text>
          </Pressable>
        ))}
      </View>
      <ScrollView style={{ maxHeight: 440 }}>
        {!list ? <ActivityIndicator color={p.accent} style={{ margin: 20 }} /> : !list.length ? (
          <Text style={{ color: p.sub, textAlign: 'center', margin: 24 }}>Nothing shared yet.</Text>
        ) : tab === 'media' ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 3, paddingHorizontal: 6 }}>
            {list.map((m) => (m.mediaType === 'video'
              ? <VideoBlock key={m.id} msg={m} me={me} box={{ width: cell, height: cell }} onOpen={(uri) => onOpenMedia(m, uri)} />
              : <Photo key={m.id} msg={m} me={me} box={{ width: cell, height: cell }} radius={4} onOpen={(uri) => onOpenMedia(m, uri)} />))}
          </View>
        ) : list.map((m) => (
          <Pressable key={m.id} onPress={() => { onClose(); onJump(m); }} style={({ pressed }) => [v.result, { borderBottomColor: p.line }, pressed && { backgroundColor: p.rowPress }]}>
            <Text style={{ color: p.sub, fontSize: 13 }}>{dayLabel(m.createdAt)}</Text>
            <Text style={{ color: p.text, fontSize: 15.5, marginTop: 2 }} numberOfLines={2}>
              {tab === 'docs' ? `📄 ${m.mediaMeta?.name || 'Document'}  ·  ${fmtSize(m.mediaMeta?.size)}` : m.content}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </Sheet>
  );
}

/* ── auto-delete (disappearing messages) ────────────────────────────────── */
export function DisappearSheet({ visible, value, onClose, onPick }) {
  return (
    <Sheet visible={visible} onClose={onClose} title="Auto-delete messages" subtitle="New messages in this chat disappear for both of you after the time you choose.">
      {DISAPPEAR_OPTIONS.map((o) => (
        <SheetRow key={o.label} label={o.label} checked={(value || null) === o.seconds} onPress={() => onPick(o.seconds)} />
      ))}
    </Sheet>
  );
}

/* ── report ─────────────────────────────────────────────────────────────── */
const REASONS = ['Spam or scam', 'Harassment or hate', 'Sexual content', 'Impersonation', 'Something else'];
export function ReportSheet({ target, onClose, onSend }) {
  const [reason, setReason] = useState(null);
  const [note, setNote] = useState('');
  useEffect(() => { if (!target) { setReason(null); setNote(''); } }, [target]);
  return (
    <Sheet visible={!!target} onClose={onClose} title="Report" subtitle="SempaiHQ admins will review it. They won't be told who reported." scroll>
      {REASONS.map((r) => <SheetRow key={r} label={r} checked={reason === r} onPress={() => setReason(r)} />)}
      <SheetField placeholder="Add details (optional)" value={note} onChangeText={setNote} maxLength={400} />
      <SheetButton label="Send report" danger disabled={!reason} onPress={() => onSend(`${reason}${note.trim() ? ` — ${note.trim()}` : ''}`)} />
    </Sheet>
  );
}

const v = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 6, paddingBottom: 8, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 3 },
  btn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { color: '#fff', fontSize: 16.5, fontWeight: '700' },
  sub: { color: 'rgba(255,255,255,0.7)', fontSize: 13 },
  caption: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 14, backgroundColor: 'rgba(0,0,0,0.55)' },
  videoTag: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(0,0,0,0.6)', paddingHorizontal: 14, paddingVertical: 8, borderRadius: 18 },
  strip: { width: 56, height: 56, borderRadius: 8, overflow: 'hidden', borderWidth: 2 },
  captionRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 10, paddingTop: 8 },
  captionInput: { flex: 1, color: '#fff', fontSize: 16, maxHeight: 110, minHeight: 46, borderRadius: 23, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, backgroundColor: 'rgba(255,255,255,0.12)', ...Platform.select({ web: { outlineStyle: 'none' } }) },
  send: { width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 14, fontWeight: '700', paddingHorizontal: 12, marginTop: 10, marginBottom: 2 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 12, borderRadius: 12 },
  groupAv: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  check: { width: 24, height: 24, borderRadius: 12, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  infoRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11, paddingHorizontal: 12 },
  result: { paddingVertical: 11, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  tabs: { flexDirection: 'row', borderRadius: 10, padding: 3, marginHorizontal: 8, marginBottom: 10 },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 7, borderRadius: 8 },
});
