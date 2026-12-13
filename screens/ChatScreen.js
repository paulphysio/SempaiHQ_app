import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, FlatList, Pressable, ActivityIndicator, Platform, RefreshControl, StyleSheet, ScrollView, Keyboard, AppState, Image, Linking, TextInput, Switch,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import ReanimatedSwipeable from 'react-native-gesture-handler/ReanimatedSwipeable';
import Animated, { FadeIn, FadeOut, ZoomIn, ZoomOut } from 'react-native-reanimated';
import Svg, { Defs, Pattern, Circle, Rect } from 'react-native-svg';
import KeyboardAvoidingView from '../components/KeyboardSafe';
import { setActiveChat } from '../services/activeChat';
import { useNavigation, useRoute, useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather, MaterialCommunityIcons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import * as Network from 'expo-network';
import * as Clipboard from 'expo-clipboard';
import { supabase } from '../services/supabaseClient';
import {
  myId, fetchPeople, searchPeople, fetchInbox, fetchCommunityPreview, fetchMessages, fetchUntil, fetchOne, sendMessage,
  editMessage, deleteForEveryone, hideForMe, fetchHidden, markRead, markDelivered, searchGifs, watchChat, PAGE,
  fetchReactions, setReaction, watchReactions, QUICK_REACTIONS, MORE_REACTIONS, fetchVotes, vote, watchVotes,
  fetchStars, setStars, fetchPin, setPin, amChatAdmin, fetchPrefs, setPref, isMuted, fetchBlocks, setBlock, reportMessage,
  fetchDisappear, setDisappear, DISAPPEAR_OPTIONS, lastSeen, searchMessages, chatKeyOf, pairKey,
  loadDraft, saveDraft, loadOutbox, saveOutbox,
} from '../services/chat';
import {
  preparePhoto, prepareVideo, prepareVoice, prepareFile, uploadChatFile, keepLocal, stashForOutbox, dropStash, localCopyOf, signedUrl,
  firstUrl, linkPreview, NATIVE, onMediaDownloaded, chatStorageUsed, fmtSize,
} from '../services/chatMedia';
import { canSaveToGallery, saveToGallery, autoSaveReceived, getAutoSave, setAutoSave, haptic, canCompressVideo } from '../services/chatNative';
import { Avatar } from '../components/feed/FeedKit';
import { useChatPalette } from '../components/chat/ui/palette';
import { Sheet, SheetRow, SheetField } from '../components/chat/ui/Sheet';
import { Message, DayPill, UnreadDivider, Ticks, nameOf, dayLabel, listTime, clock, presenceLabel, previewOf, KIND_LABEL, KIND_ICON } from '../components/chat/ui/Message';
import ContextMenu from '../components/chat/ui/ContextMenu';
import ChatHeader, { IconBtn } from '../components/chat/ui/ChatHeader';
import Composer from '../components/chat/ui/Composer';
import {
  PhotoViewer, PhotoPreview, PollComposer, ForwardSheet, InfoSheet, StarredSheet, SharedSheet, DisappearSheet, ReportSheet,
} from '../components/chat/ChatSheets';
import { toast } from '../components/Toast';

/*
 * Chat — Telegram-clean. The Community room (everyone) and private chats.
 * Data lives in services/chat.js + services/chatMedia.js; this file is the UI.
 */
const POLL_MS = 6000;
const FOREVER = '2099-12-31T00:00:00Z';
const byTime = (a, b) => new Date(a.createdAt) - new Date(b.createdAt);
// photos / videos someone sent me go to the gallery too (new APK; can be switched off)
onMediaDownloaded(autoSaveReceived);

export default function ChatScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const p = useChatPalette();
  const [me, setMe] = useState(undefined);
  const [open, setOpen] = useState(null);

  useEffect(() => {
    let alive = true;
    const load = () => myId().then((id) => { if (!alive) return; setMe(id); if (id) markDelivered(); });
    load();
    const { data: sub } = supabase.auth.onAuthStateChange(() => load());
    return () => { alive = false; sub?.subscription?.unsubscribe(); };
  }, []);

  useEffect(() => {
    const q = route.params || {};
    if (q.userId) {
      fetchPeople([q.userId]).then((m) => setOpen({ type: 'dm', userId: q.userId, user: m[q.userId] || { id: q.userId } }));
    } else if (q.chatId && q.chatId !== 'group') {
      supabase.from('users').select('id, name, image').eq('wallet_address', q.chatId).maybeSingle()
        .then(({ data }) => data && setOpen({ type: 'dm', userId: data.id, user: data }));
    } else if (q.chatId === 'group') {
      setOpen({ type: 'group' });
    }
  }, [route.params?.userId, route.params?.chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  const fromLink = !!(route.params?.userId || route.params?.chatId);
  let body;
  if (me === undefined) {
    body = <View style={[st.fill, st.center, { backgroundColor: p.wall }]}><ActivityIndicator color={p.accent} /></View>;
  } else if (!me) {
    body = (
      <View style={[st.fill, { backgroundColor: p.bar }]}>
        <ChatHeader title="Chats" onBack={() => navigation.goBack()} />
        <View style={[st.fill, st.center, { padding: 32 }]}>
          <View style={[st.bigIcon, { backgroundColor: `rgba(${p.accentRgb},0.12)` }]}><Feather name="message-circle" size={38} color={p.accent} /></View>
          <Text style={[st.emptyTitle, { color: p.text }]}>Sign in to chat</Text>
          <Text style={[st.emptySub, { color: p.sub }]}>Talk with readers and creators in Community, or message anyone privately.</Text>
        </View>
      </View>
    );
  } else if (open) {
    body = <Conversation key={open.type === 'group' ? 'group' : open.userId} chat={open} me={me} onBack={() => (fromLink ? navigation.goBack() : setOpen(null))} />;
  } else {
    body = <ChatList me={me} onOpen={setOpen} onBack={() => navigation.goBack()} />;
  }
  return <GestureHandlerRootView style={[st.fill, Platform.OS === 'web' && StyleSheet.absoluteFillObject]}>{body}</GestureHandlerRootView>;
}

function Wallpaper() {
  const p = useChatPalette();
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: p.wall }]}>
      <Svg width="100%" height="100%">
        <Defs>
          <Pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse">
            <Circle cx="3" cy="3" r="1.3" fill={p.wallDot} />
            <Circle cx="14" cy="14" r="1" fill={p.wallDot} />
          </Pattern>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#dots)" />
      </Svg>
    </View>
  );
}

const MUTE_OPTIONS = [
  { label: 'For 1 hour', ms: 3600 * 1000 },
  { label: 'For 8 hours', ms: 8 * 3600 * 1000 },
  { label: 'For 1 week', ms: 7 * 86400 * 1000 },
  { label: 'Forever', ms: null },
];
const muteUntil = (o) => (o.ms ? new Date(Date.now() + o.ms).toISOString() : FOREVER);

/* ═══ chat list ═══════════════════════════════════════════════════════════ */
function ChatList({ me, onOpen, onBack }) {
  const p = useChatPalette();
  const insets = useSafeAreaInsets();
  const [rows, setRows] = useState(null);
  const [community, setCommunity] = useState(null);
  const [groupPref, setGroupPref] = useState(null);
  const [q, setQ] = useState('');
  const [people, setPeople] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(false);
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [rowMenu, setRowMenu] = useState(null);
  const [muteFor, setMuteFor] = useState(null);
  const [settings, setSettings] = useState(false);
  const [autoSave, setAutoSaveState] = useState(true);
  const [used, setUsed] = useState(null);
  const swipeRefs = useRef({});

  useEffect(() => {
    if (!settings) return;
    getAutoSave().then(setAutoSaveState);
    chatStorageUsed().then(setUsed).catch(() => setUsed(0));
  }, [settings]);

  const load = useCallback(async () => {
    try {
      const [inbox, last, prefs] = await Promise.all([fetchInbox(), fetchCommunityPreview(), fetchPrefs(me).catch(() => ({}))]);
      setRows(inbox);
      setCommunity(last);
      setGroupPref(prefs.group || null);
      setError(false);
      markDelivered();
    } catch {
      setError(true);
      setRows((r) => r || []);
    } finally {
      setRefreshing(false);
    }
  }, [me]);

  useFocusEffect(useCallback(() => {
    load();
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [load]));

  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setPeople([]); return undefined; }
    const t = setTimeout(() => searchPeople(term, me).then(setPeople).catch(() => setPeople([])), 300);
    return () => clearTimeout(t);
  }, [q, me]);

  const changePref = async (key, patch, done) => {
    setRowMenu(null);
    setMuteFor(null);
    Object.values(swipeRefs.current).forEach((r) => r?.close?.());
    // instant feedback, then confirm with the server
    setRows((cur) => (cur || []).map((r) => (pairKey(me, r.other_id) === key ? { ...r, ...patch } : r)));
    if (key === 'group') setGroupPref((g) => ({ ...(g || {}), ...patch }));
    try { await setPref(me, key, patch); haptic('light'); if (done) toast.success(done); load(); } catch { toast.error("Couldn't change that — try again."); load(); }
  };

  const term = q.trim().toLowerCase();
  const all = (rows || []).filter((r) => !term || (r.other_name || '').toLowerCase().includes(term));
  const archived = all.filter((r) => r.archived);
  const shown = archivedOpen ? archived : all.filter((r) => !r.archived);
  const totalUnread = (rows || []).reduce((n, r) => n + (r.archived || isMuted(r) ? 0 : r.unread || 0), 0);

  const previewLine = (r) => {
    if (r.last_deleted) return { icon: 'slash', text: 'This message was deleted' };
    const kind = r.last_type || (r.last_media ? 'image' : null);
    const label = kind ? KIND_LABEL[kind] : '';
    return { icon: kind ? KIND_ICON[kind] : null, text: r.last_content || label || '' };
  };

  const renderRow = (r) => {
    const key = pairKey(me, r.other_id);
    const muted = isMuted(r);
    const line = previewLine(r);
    const user = { id: r.other_id, name: r.other_name, image: r.other_image };
    const actions = () => (
      <View style={{ flexDirection: 'row' }}>
        <SwipeAction color="#8E8E93" icon={r.pinned_at ? 'pin-off' : 'pin'} label={r.pinned_at ? 'Unpin' : 'Pin'} onPress={() => changePref(key, { pinned_at: r.pinned_at ? null : new Date().toISOString() })} />
        <SwipeAction color="#F5A524" icon={muted ? 'bell' : 'bell-off'} label={muted ? 'Unmute' : 'Mute'} onPress={() => (muted ? changePref(key, { muted_until: null }) : changePref(key, { muted_until: FOREVER }))} />
        <SwipeAction color={p.accent} icon={r.archived ? 'archive-arrow-up' : 'archive-arrow-down'} label={r.archived ? 'Unarchive' : 'Archive'} onPress={() => changePref(key, { archived: !r.archived }, r.archived ? null : 'Archived')} />
      </View>
    );
    return (
      <ReanimatedSwipeable
        key={r.other_id}
        ref={(x) => { swipeRefs.current[r.other_id] = x; }}
        friction={1.6}
        rightThreshold={40}
        overshootRight={false}
        renderRightActions={actions}
      >
        <ListRow
          avatar={<Avatar user={user} size={54} />}
          title={nameOf({ name: r.other_name })}
          time={listTime(r.last_at)}
          ticks={r.last_from_me && !r.last_deleted ? r.last_status : null}
          icon={line.icon}
          preview={line.text}
          unread={r.unread}
          muted={muted}
          pinned={!!r.pinned_at}
          onPress={() => onOpen({ type: 'dm', userId: r.other_id, user })}
          onLongPress={() => { haptic('select'); setRowMenu({ key, title: nameOf({ name: r.other_name }), pref: r }); }}
        />
      </ReanimatedSwipeable>
    );
  };

  const communityLine = community
    ? community.deleted_at ? 'This message was deleted' : community.content || (community.media_type ? KIND_LABEL[community.media_type] : community.media_url ? 'Photo' : '')
    : 'Say hi to everyone on SempaiHQ';

  return (
    <View style={[st.fill, { backgroundColor: p.row }]}>
      <ChatHeader
        title={archivedOpen ? 'Archived chats' : 'Chats'}
        subtitle={archivedOpen ? null : totalUnread ? `${totalUnread} unread` : null}
        subtitleAccent
        onBack={archivedOpen ? () => setArchivedOpen(false) : onBack}
        actions={!archivedOpen ? <IconBtn icon="settings" onPress={() => setSettings(true)} label="Chat settings" /> : null}
      />
      <FlatList
        data={shown}
        keyExtractor={(r) => r.other_id}
        renderItem={({ item }) => renderRow(item)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingBottom: insets.bottom + 30 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={p.accent} colors={[p.accent]} />}
        ListHeaderComponent={
          <View>
            {!archivedOpen ? (
              <View style={[st.searchBox, { backgroundColor: p.field }]}>
                <Feather name="search" size={17} color={p.faint} />
                <TextInput value={q} onChangeText={setQ} placeholder="Search" placeholderTextColor={p.faint} autoCapitalize="none" style={[st.searchInput, { color: p.text }]} />
                {q ? <Pressable onPress={() => setQ('')} hitSlop={8}><Feather name="x-circle" size={17} color={p.faint} /></Pressable> : null}
              </View>
            ) : null}
            {people.length && !archivedOpen ? (
              <View>
                <Text style={[st.section, { color: p.sub, backgroundColor: p.field }]}>People</Text>
                {people.map((u) => (
                  <ListRow key={u.id} avatar={<Avatar user={u} size={54} />} title={nameOf(u)} preview="Tap to start a conversation" onPress={() => onOpen({ type: 'dm', userId: u.id, user: u })} />
                ))}
                {shown.length ? <Text style={[st.section, { color: p.sub, backgroundColor: p.field }]}>Chats</Text> : null}
              </View>
            ) : null}
            {!term && !archivedOpen ? (
              <>
                {archived.length ? (
                  <ListRow
                    avatar={<View style={[st.roundIcon, { backgroundColor: p.dark ? '#3A3B4A' : '#B4B9C2' }]}><MaterialCommunityIcons name="archive" size={24} color="#fff" /></View>}
                    title="Archived chats"
                    preview={archived.map((r) => nameOf({ name: r.other_name })).slice(0, 4).join(', ')}
                    unread={archived.reduce((n, r) => n + (r.unread || 0), 0)}
                    muted
                    onPress={() => setArchivedOpen(true)}
                  />
                ) : null}
                <ListRow
                  avatar={<View style={[st.roundIcon, { backgroundColor: p.accent }]}><Feather name="users" size={24} color="#fff" /></View>}
                  title="Community"
                  time={community ? listTime(community.created_at) : ''}
                  preview={communityLine}
                  muted={isMuted(groupPref)}
                  onPress={() => onOpen({ type: 'group' })}
                  onLongPress={() => { haptic('select'); setRowMenu({ key: 'group', title: 'Community', pref: groupPref || {}, group: true }); }}
                />
              </>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          rows === null ? <ActivityIndicator style={{ marginTop: 30 }} color={p.accent} /> : (
            <View style={[st.center, { padding: 36 }]}>
              <Text style={[st.emptySub, { color: p.sub }]}>
                {error ? "Couldn't load your chats. Pull down to try again." : archivedOpen ? 'No archived chats.' : term ? 'No chats found.' : 'No private chats yet. Search for someone to start one.'}
              </Text>
            </View>
          )
        }
      />

      <Sheet visible={!!rowMenu} onClose={() => setRowMenu(null)} title={rowMenu?.title}>
        {rowMenu ? (
          <>
            {!rowMenu.group ? (
              <SheetRow icon="bookmark" label={rowMenu.pref.pinned_at ? 'Unpin' : 'Pin to top'} onPress={() => changePref(rowMenu.key, { pinned_at: rowMenu.pref.pinned_at ? null : new Date().toISOString() })} />
            ) : null}
            {isMuted(rowMenu.pref)
              ? <SheetRow icon="bell" label="Unmute" onPress={() => changePref(rowMenu.key, { muted_until: null }, 'Unmuted')} />
              : <SheetRow icon="bell-off" label="Mute…" onPress={() => { setMuteFor(rowMenu); setRowMenu(null); }} />}
            {!rowMenu.group ? (
              <SheetRow icon="archive" label={rowMenu.pref.archived ? 'Unarchive' : 'Archive'} onPress={() => changePref(rowMenu.key, { archived: !rowMenu.pref.archived }, rowMenu.pref.archived ? 'Back in your chats' : 'Archived')} />
            ) : null}
          </>
        ) : null}
      </Sheet>
      <Sheet visible={!!muteFor} onClose={() => setMuteFor(null)} title="Mute notifications">
        {MUTE_OPTIONS.map((o) => <SheetRow key={o.label} icon="bell-off" label={o.label} onPress={() => changePref(muteFor.key, { muted_until: muteUntil(o) }, 'Muted')} />)}
      </Sheet>
      <Sheet visible={settings} onClose={() => setSettings(false)} title="Chat settings">
        {canSaveToGallery() ? (
          <SheetRow icon="download" label="Save to gallery" detail="Photos and videos you receive" onPress={async () => { const n = !autoSave; setAutoSaveState(n); await setAutoSave(n); }}
            right={<Switch value={autoSave} onValueChange={async (n) => { setAutoSaveState(n); await setAutoSave(n); }} trackColor={{ true: p.accent }} thumbColor="#fff" />} />
        ) : NATIVE ? <SheetRow icon="download" label="Save to gallery" detail="Comes with the next app update" disabled /> : null}
        {NATIVE ? <SheetRow icon="hard-drive" label="Chat media on this phone" detail={used === null ? 'Calculating…' : fmtSize(used) || 'Nothing yet'} /> : null}
        <Text style={{ color: p.sub, fontSize: 13.5, lineHeight: 19, paddingHorizontal: 12, paddingVertical: 10 }}>
          Photos, videos and voice messages are compressed before sending and kept on your phone. In private chats the server copy is deleted once it reaches the other phone; in Community after 14 days.
        </Text>
      </Sheet>
    </View>
  );
}

function SwipeAction({ color, icon, label, onPress }) {
  return (
    <Pressable onPress={onPress} style={[st.swipeAct, { backgroundColor: color }]} accessibilityRole="button" accessibilityLabel={label}>
      <MaterialCommunityIcons name={icon} size={24} color="#fff" />
      <Text style={st.swipeActText}>{label}</Text>
    </Pressable>
  );
}

function ListRow({ avatar, title, time, ticks, icon, preview, unread, muted, pinned, onPress, onLongPress }) {
  const p = useChatPalette();
  return (
    <Pressable onPress={onPress} onLongPress={onLongPress} delayLongPress={300} style={({ pressed }) => [st.listRow, { backgroundColor: pressed ? p.rowPress : p.row }]} accessibilityRole="button"
      accessibilityLabel={`${title}${unread ? `, ${unread} unread` : ''}`}>
      {avatar}
      <View style={[st.listBody, { borderBottomColor: p.line }]}>
        <View style={st.listTop}>
          <Text style={[st.listTitle, { color: p.text }]} numberOfLines={1}>{title}</Text>
          {muted ? <Feather name="volume-x" size={13} color={p.faint} style={{ marginLeft: 4 }} /> : null}
          <View style={{ flex: 1 }} />
          {ticks ? <Ticks status={ticks} color={p.accent} readColor={p.accent} size={16} /> : null}
          {time ? <Text style={[st.listTime, { color: unread && !muted ? p.accent : p.faint }]}>{time}</Text> : null}
        </View>
        <View style={st.listBottom}>
          {icon ? <Feather name={icon} size={14} color={p.sub} style={{ marginRight: 4 }} /> : null}
          <Text style={[st.listPreview, { color: p.sub }]} numberOfLines={2}>{preview}</Text>
          {unread ? (
            <View style={[st.badge, { backgroundColor: muted ? (p.dark ? '#4A4B5A' : '#B4B9C2') : p.accent }]}><Text style={st.badgeText}>{unread > 999 ? '999+' : unread}</Text></View>
          ) : pinned ? <MaterialCommunityIcons name="pin" size={17} color={p.faint} style={{ transform: [{ rotate: '45deg' }] }} /> : null}
        </View>
      </View>
    </Pressable>
  );
}

/* ═══ one conversation ════════════════════════════════════════════════════ */
function Conversation({ chat, me, onBack }) {
  const navigation = useNavigation();
  const p = useChatPalette();
  const insets = useSafeAreaInsets();
  const isGroup = chat.type === 'group';
  const chatKey = chatKeyOf(chat, me);
  const [kbOpen, setKbOpen] = useState(false);
  useEffect(() => {
    setActiveChat(isGroup ? 'group' : chat.userId);
    return () => setActiveChat(null);
  }, [isGroup, chat.userId]);
  useEffect(() => {
    const a = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow', () => setKbOpen(true));
    const b = Keyboard.addListener(Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide', () => setKbOpen(false));
    return () => { a.remove(); b.remove(); };
  }, []);

  const [msgs, setMsgs] = useState([]);
  const [people, setPeople] = useState(chat.user ? { [chat.user.id]: chat.user } : {});
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [ended, setEnded] = useState(false);
  const [text, setText] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [editing, setEditing] = useState(null);
  const [sel, setSel] = useState([]);
  const [menuFor, setMenuFor] = useState(null); // { msg, anchor }
  const [reactions, setReactions] = useState({});
  const [votes, setVotes] = useState({});
  const [moreEmoji, setMoreEmoji] = useState(null);
  const loadedFor = useRef(new Set());
  const [hidden, setHidden] = useState(new Set());
  const [stars, setStarsState] = useState(new Set());
  const [pinId, setPinId] = useState(null);
  const [pinMsg, setPinMsg] = useState(null);
  const [blocks, setBlocks] = useState(new Set());
  const [pref, setPrefState] = useState(null);
  const [disappear, setDisappearState] = useState(null);
  const [admin, setAdmin] = useState(false);
  const [seenAt, setSeenAt] = useState(null);
  const [unreadAnchor, setUnreadAnchor] = useState(null);
  const [attach, setAttach] = useState(false);
  const [gifOpen, setGifOpen] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [photos, setPhotos] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [viewer, setViewer] = useState(null);
  const [forward, setForward] = useState(null);
  const [info, setInfo] = useState(null);
  const [menu, setMenu] = useState(false);
  const [deleteAsk, setDeleteAsk] = useState(null);
  const [muteOpen, setMuteOpen] = useState(false);
  const [starredOpen, setStarredOpen] = useState(false);
  const [sharedOpen, setSharedOpen] = useState(false);
  const [disappearOpen, setDisappearOpen] = useState(false);
  const [reportTarget, setReportTarget] = useState(null);
  const [searchOn, setSearchOn] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState(null);
  const [typing, setTyping] = useState(null);
  const [progress, setProgress] = useState({});
  const [showDown, setShowDown] = useState(false);
  const [newCount, setNewCount] = useState(0);
  const [flash, setFlash] = useState(null);
  const [linkPrev, setLinkPrev] = useState(null);
  const [linkOff, setLinkOff] = useState(null);
  const [mentionQ, setMentionQ] = useState(null);
  const [mentionHits, setMentionHits] = useState([]);
  const mentionMap = useRef({});
  const watch = useRef(null);
  const typingTimer = useRef(null);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  const bubbleRefs = useRef({});
  const awayRef = useRef(false);
  const itemsRef = useRef([]);
  const pendingJump = useRef(null);
  const outbox = useRef([]);
  const sendingNow = useRef(new Set());
  const textRef = useRef('');
  textRef.current = text;

  const learnPeople = useCallback(async (list) => {
    const ids = [...new Set(list.map((m) => m.authorId))].filter((id) => id && !people[id]);
    if (!ids.length) return;
    const found = await fetchPeople(ids);
    setPeople((cur) => ({ ...cur, ...found }));
  }, [people]);

  const merge = useCallback((incoming) => {
    if (!incoming?.length) return;
    setMsgs((cur) => {
      const byId = new Map(cur.filter((m) => !m.temp).map((m) => [m.id, m]));
      incoming.forEach((m) => byId.set(m.id, { ...byId.get(m.id), ...m }));
      const temps = cur.filter((m) => m.temp && !(m.status === 'sending' && !m.localUri && !m.poll && !m.media && incoming.some((n) => n.authorId === m.authorId && n.content === m.content && !n.mediaPath && !n.poll)));
      return [...byId.values(), ...temps].sort(byTime);
    });
  }, []);

  /* ── outbox ─────────────────────────────────────────────────────────── */
  const persistOutbox = () => saveOutbox(chatKey, outbox.current);
  const setTemp = (tempId, patch) => setMsgs((cur) => cur.map((m) => (m.id === tempId ? { ...m, ...patch } : m)));
  const tempFrom = (item, status) => ({
    id: item.tempId, temp: true, kind: chat.type, authorId: me, recipientId: isGroup ? null : chat.userId,
    content: item.payload.content || '', media: item.payload.media || null, mediaType: item.payload.mediaType || null,
    mediaThumb: item.payload.mediaThumb || null, mediaMeta: item.payload.mediaMeta || null, localUri: item.file?.uri || null,
    linkPreview: item.payload.linkPreview || null, poll: item.payload.poll || null, forwarded: !!item.payload.forwarded,
    parentId: item.payload.parentId || null, createdAt: item.createdAt, status,
  });

  const deliver = useCallback(async (item) => {
    if (sendingNow.current.has(item.tempId)) return;
    sendingNow.current.add(item.tempId);
    setTemp(item.tempId, { status: 'sending' });
    try {
      let mediaPath = null;
      if (item.file) mediaPath = await uploadChatFile(me, item.file, (x) => setProgress((cur) => ({ ...cur, [item.tempId]: x })));
      const saved = await sendMessage(chat, { ...item.payload, mediaPath });
      let localUri = null;
      if (item.file && item.file.kind !== 'file') localUri = await keepLocal(saved, item.file.uri);
      if (item.file) dropStash(item.file.uri);
      outbox.current = outbox.current.filter((x) => x.tempId !== item.tempId);
      persistOutbox();
      setMsgs((cur) => cur.filter((m) => m.id !== item.tempId && m.id !== saved.id).concat({ ...saved, localUri }).sort(byTime));
    } catch (e) {
      setTemp(item.tempId, { status: 'failed' });
      if (/can't message/i.test(e?.message || '')) toast.error(e.message);
    } finally {
      sendingNow.current.delete(item.tempId);
      setProgress((cur) => { const n = { ...cur }; delete n[item.tempId]; return n; });
    }
  }, [chat, me]); // eslint-disable-line react-hooks/exhaustive-deps

  const queue = useCallback((payload, file = null) => {
    const item = { tempId: `temp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, createdAt: new Date().toISOString(), payload, file };
    outbox.current = [...outbox.current, item];
    persistOutbox();
    setMsgs((cur) => [...cur, tempFrom(item, 'sending')]);
    setUnreadAnchor(null);
    requestAnimationFrame(() => listRef.current?.scrollToOffset?.({ offset: 0, animated: true }));
    deliver(item);
  }, [deliver]); // eslint-disable-line react-hooks/exhaustive-deps

  const retryAll = useCallback(async () => {
    const waiting = outbox.current.filter((x) => !sendingNow.current.has(x.tempId));
    if (!waiting.length) return;
    try {
      const net = await Network.getNetworkStateAsync();
      if (net && net.isConnected === false) { waiting.forEach((x) => setTemp(x.tempId, { status: 'queued' })); return; }
    } catch {}
    for (const x of waiting) await deliver(x);
  }, [deliver]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── load + live ────────────────────────────────────────────────────── */
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [first, hid, st0, pin0, bl, prefs, dis, adm, draft, saved] = await Promise.all([
          fetchMessages(chat, { me }),
          fetchHidden(chat, me).catch(() => new Set()),
          fetchStars(chat, me).catch(() => new Set()),
          fetchPin(chat, me).catch(() => null),
          fetchBlocks(me).catch(() => new Set()),
          fetchPrefs(me).catch(() => ({})),
          fetchDisappear(chat, me).catch(() => null),
          isGroup ? amChatAdmin().catch(() => false) : Promise.resolve(false),
          loadDraft(chatKey),
          loadOutbox(chatKey),
        ]);
        if (!alive) return;
        const unread = !isGroup ? first.filter((m) => m.authorId !== me && !m.readAt && !m.deletedAt) : [];
        if (unread.length) setUnreadAnchor({ id: unread[0].id, count: unread.length });
        outbox.current = saved || [];
        setMsgs([...first, ...outbox.current.map((x) => tempFrom(x, 'queued'))].sort(byTime));
        setEnded(first.length < PAGE);
        setHidden(hid); setStarsState(st0); setPinId(pin0); setBlocks(bl); setPrefState(prefs[chatKey] || null);
        setDisappearState(dis); setAdmin(adm);
        if (draft) setText(draft);
        learnPeople(first);
        if (!isGroup) markRead(chat.userId);
        if (outbox.current.length) setTimeout(retryAll, 400);
      } catch {
        toast.error("Couldn't load messages.");
      } finally {
        if (alive) setLoading(false);
      }
    })();
    watch.current = watchChat(chat, me, {
      onInsert: (m) => {
        merge([m]);
        learnPeople([m]);
        if (m.authorId !== me) {
          if (!isGroup) markRead(chat.userId);
          if (awayRef.current) setNewCount((n) => n + 1);
          setTyping(null);
        }
      },
      onUpdate: (m) => merge([m]),
      onDelete: (id) => setMsgs((cur) => cur.filter((m) => m.id !== id)),
      onTyping: (uid) => {
        if (!uid || uid === me) return;
        setTyping(uid);
        clearTimeout(typingTimer.current);
        typingTimer.current = setTimeout(() => setTyping(null), 3500);
      },
      onPin: (id) => setPinId(id),
    });
    const poll = setInterval(async () => {
      try {
        const latest = await fetchMessages(chat, { me });
        if (!alive) return;
        merge(latest);
        if (!isGroup && latest.some((m) => m.authorId !== me && !m.readAt)) markRead(chat.userId);
      } catch {}
    }, POLL_MS);
    const retry = setInterval(() => { if (outbox.current.length) retryAll(); }, 12000);
    const app = AppState.addEventListener('change', (s) => { if (s === 'active' && outbox.current.length) retryAll(); });
    const stopReactions = watchReactions(chat, ({ messageId, userId, emoji }) => {
      setReactions((cur) => {
        const next = { ...(cur[messageId] || {}) };
        if (emoji) next[userId] = emoji; else delete next[userId];
        return { ...cur, [messageId]: next };
      });
    });
    const stopVotes = watchVotes(chat, ({ messageId, userId, options }) => {
      setVotes((cur) => {
        const next = { ...(cur[messageId] || {}) };
        if (options && options.length) next[userId] = options; else delete next[userId];
        return { ...cur, [messageId]: next };
      });
    });
    return () => {
      alive = false;
      clearInterval(poll); clearInterval(retry); app.remove(); clearTimeout(typingTimer.current);
      watch.current?.stop(); stopReactions(); stopVotes();
    };
  }, [chat.type, chat.userId, me]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (isGroup) return undefined;
    let alive = true;
    const load = () => lastSeen(chat.userId).then((t) => alive && setSeenAt(t)).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { alive = false; clearInterval(t); };
  }, [isGroup, chat.userId]);

  useEffect(() => {
    if (!pinId) { setPinMsg(null); return; }
    const here = msgs.find((m) => String(m.id) === String(pinId));
    if (here) { setPinMsg(here); return; }
    fetchOne(chat, me, pinId).then(setPinMsg).catch(() => setPinMsg(null));
  }, [pinId, msgs.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const fresh = msgs.filter((m) => !m.temp && !loadedFor.current.has(String(m.id)));
    if (!fresh.length) return;
    fresh.forEach((m) => loadedFor.current.add(String(m.id)));
    fetchReactions(chat, fresh.map((m) => String(m.id))).then((found) => setReactions((cur) => ({ ...cur, ...found }))).catch(() => {});
    const polls = fresh.filter((m) => m.poll).map((m) => String(m.id));
    if (polls.length) fetchVotes(chat, polls).then((found) => setVotes((cur) => ({ ...cur, ...found }))).catch(() => {});
  }, [msgs]); // eslint-disable-line react-hooks/exhaustive-deps

  // draft, link preview, @mentions
  useEffect(() => {
    if (editing) return undefined;
    const t = setTimeout(() => saveDraft(chatKey, text), 400);
    return () => clearTimeout(t);
  }, [text, editing, chatKey]);
  useEffect(() => {
    const url = firstUrl(text);
    if (!url || url === linkOff || !NATIVE || editing) { setLinkPrev(null); return undefined; }
    if (linkPrev?.url === url) return undefined;
    const t = setTimeout(() => linkPreview(url).then((x) => { if (firstUrl(textRef.current) === url) setLinkPrev(x); }).catch(() => {}), 700);
    return () => clearTimeout(t);
  }, [text, linkOff, editing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!isGroup) return undefined;
    const m = /(?:^|\s)@([\w.\-]{0,32})$/.exec(text);
    if (!m) { setMentionQ(null); setMentionHits([]); return undefined; }
    const term = m[1].toLowerCase();
    setMentionQ(m[1]);
    const local = Object.values(people).filter((u) => u.id !== me && nameOf(u).toLowerCase().replace(/\s+/g, '_').includes(term)).slice(0, 6);
    setMentionHits(local);
    if (term.length < 2) return undefined;
    const t = setTimeout(() => searchPeople(term, me).then((found) => {
      const ids = new Set(local.map((u) => u.id));
      setMentionHits([...local, ...found.filter((u) => !ids.has(u.id))].slice(0, 6));
    }).catch(() => {}), 300);
    return () => clearTimeout(t);
  }, [text, isGroup]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickMention = (u) => {
    const token = nameOf(u).replace(/\s+/g, '_');
    mentionMap.current[`@${token}`] = u.id;
    setText((cur) => cur.replace(/@([\w.\-]{0,32})$/, `@${token} `));
    setPeople((cur) => ({ ...cur, [u.id]: cur[u.id] || u }));
    setMentionQ(null);
    setMentionHits([]);
  };

  /* ── reactions + votes ──────────────────────────────────────────────── */
  const react = useCallback(async (m, emoji) => {
    if (!m || m.temp || !me || m.deletedAt) return;
    const id = String(m.id);
    const before = reactions[id]?.[me] || null;
    const next = before === emoji ? null : emoji;
    setReactions((cur) => { const row = { ...(cur[id] || {}) }; if (next) row[me] = next; else delete row[me]; return { ...cur, [id]: row }; });
    haptic('light');
    try { await setReaction(chat, id, next, me); } catch {
      setReactions((cur) => { const row = { ...(cur[id] || {}) }; if (before) row[me] = before; else delete row[me]; return { ...cur, [id]: row }; });
      toast.error("Couldn't react — try again.");
    }
  }, [reactions, me, chat]);

  const castVote = async (m, i) => {
    if (m.temp) return;
    const id = String(m.id);
    const mine = votes[id]?.[me] || [];
    const next = m.poll.multi ? (mine.includes(i) ? mine.filter((x) => x !== i) : [...mine, i].sort()) : mine.includes(i) ? [] : [i];
    setVotes((cur) => { const row = { ...(cur[id] || {}) }; if (next.length) row[me] = next; else delete row[me]; return { ...cur, [id]: row }; });
    haptic('select');
    try { await vote(chat, id, me, next); } catch { toast.error("Couldn't vote — try again."); }
  };

  const summary = (m) => {
    const row = reactions[String(m.id)];
    if (!row) return null;
    const counts = {};
    Object.entries(row).forEach(([uid, e]) => { counts[e] = counts[e] || { emoji: e, count: 0, mine: false }; counts[e].count += 1; if (uid === me) counts[e].mine = true; });
    const list = Object.values(counts).sort((a, b) => b.count - a.count);
    return list.length ? list : null;
  };

  const loadOlder = async () => {
    if (older || ended || !msgs.length) return;
    setOlder(true);
    try {
      const more = await fetchMessages(chat, { me, before: msgs.find((m) => !m.temp)?.createdAt });
      merge(more); learnPeople(more); setEnded(more.length < PAGE);
    } catch {}
    setOlder(false);
  };

  const visible = useMemo(() => msgs.filter((m) => !hidden.has(String(m.id)) && !(isGroup && blocks.has(m.authorId))), [msgs, hidden, blocks, isGroup]);
  const byId = useMemo(() => Object.fromEntries(msgs.map((m) => [String(m.id), m])), [msgs]);
  const parentOf = (m) => {
    if (!m.parentId) return null;
    const x = byId[String(m.parentId)];
    if (!x) return { name: 'Reply', text: 'Tap to see the original message' };
    return { name: x.authorId === me ? 'You' : nameOf(people[x.authorId]), text: previewOf(x), thumb: x.deletedAt ? null : x.mediaThumb };
  };

  const items = useMemo(() => {
    const out = [];
    for (let i = visible.length - 1; i >= 0; i--) {
      const m = visible[i];
      const prev = visible[i - 1];
      const next = visible[i + 1];
      const newDay = !prev || dayLabel(prev.createdAt) !== dayLabel(m.createdAt);
      const first = newDay || prev.authorId !== m.authorId || new Date(m.createdAt) - new Date(prev.createdAt) > 5 * 60 * 1000;
      const last = !next || next.authorId !== m.authorId || dayLabel(next.createdAt) !== dayLabel(m.createdAt) || new Date(next.createdAt) - new Date(m.createdAt) > 5 * 60 * 1000;
      out.push({ type: 'msg', key: String(m.id), m, first, last });
      if (unreadAnchor && String(unreadAnchor.id) === String(m.id)) out.push({ type: 'unread', key: 'unread', count: unreadAnchor.count });
      if (newDay) out.push({ type: 'day', key: `day-${m.createdAt}`, label: dayLabel(m.createdAt) });
    }
    return out;
  }, [visible, unreadAnchor]);
  itemsRef.current = items;

  /* ── jumping to a message ───────────────────────────────────────────── */
  const scrollToId = (id) => {
    const idx = itemsRef.current.findIndex((it) => it.type === 'msg' && it.key === String(id));
    if (idx < 0) return false;
    listRef.current?.scrollToIndex({ index: idx, viewPosition: 0.5, animated: true });
    setFlash({ id: String(id), n: Date.now() });
    return true;
  };
  const jumpTo = async (m) => {
    if (!m) return;
    if (hidden.has(String(m.id))) { toast.info('You deleted that message.'); return; }
    if (scrollToId(m.id)) return;
    try {
      const target = m.createdAt ? m : await fetchOne(chat, me, m.id);
      if (!target) { toast.info("That message isn't available any more."); return; }
      const more = await fetchUntil(chat, me, target.createdAt);
      pendingJump.current = String(target.id);
      merge(more); learnPeople(more);
    } catch { toast.error("Couldn't find that message."); }
  };
  useEffect(() => {
    if (!pendingJump.current) return undefined;
    const id = pendingJump.current;
    const t = setTimeout(() => { if (scrollToId(id)) pendingJump.current = null; }, 120);
    return () => clearTimeout(t);
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── sending ────────────────────────────────────────────────────────── */
  const send = async () => {
    const body = text.trim();
    if (!body) return;
    if (editing) {
      const id = editing.id;
      setEditing(null); setText('');
      merge([{ ...editing, content: body, editedAt: new Date().toISOString() }]);
      try { await editMessage(chat, id, body); } catch { toast.error("Couldn't save the edit."); }
      return;
    }
    const mentions = isGroup ? [...new Set(Object.entries(mentionMap.current).filter(([tok]) => body.includes(tok)).map(([, id]) => id))] : [];
    const url = firstUrl(body);
    queue({ content: body, parentId: replyTo?.id || null, linkPreview: linkPrev && url === linkPrev.url ? linkPrev : null, mentions });
    setText(''); saveDraft(chatKey, ''); setReplyTo(null); setLinkPrev(null); setLinkOff(null);
    mentionMap.current = {};
  };

  const prepareAssets = async (assets) => {
    setPreparing(true);
    const out = [];
    let lastError = null;
    for (const a of assets.slice(0, 10)) {
      try {
        const isVideo = a.type === 'video' || /^video\//.test(a.mimeType || '');
        out.push(isVideo ? await prepareVideo(a) : await preparePhoto(a));
      } catch (e) { lastError = e; }
    }
    setPreparing(false);
    if (lastError) toast.error(lastError.message || "Couldn't open one of them.");
    if (out.length) setPhotos(out);
  };
  const pickPhotos = async () => {
    setAttach(false);
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') { toast.info('Allow photo access to send pictures and videos.'); return; }
      }
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ImagePicker.MediaTypeOptions.All, allowsMultipleSelection: true, selectionLimit: 10, quality: 1 });
      if (r.canceled || !r.assets?.length) return;
      if (r.assets.some((a) => a.type === 'video') && canCompressVideo()) toast.info('Compressing video…');
      await prepareAssets(r.assets);
    } catch (e) { setPreparing(false); toast.error(e?.message || "Couldn't open your photos."); }
  };
  const takeCamera = async () => {
    setAttach(false);
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') { toast.info('Allow the camera to take photos and videos.'); return; }
      const r = await ImagePicker.launchCameraAsync({ mediaTypes: ImagePicker.MediaTypeOptions.All, quality: 1, videoMaxDuration: 180 });
      if (r.canceled || !r.assets?.length) return;
      await prepareAssets(r.assets);
    } catch (e) { setPreparing(false); toast.error(e?.message || "Couldn't open the camera."); }
  };
  const sendPhotos = async (caption) => {
    const list = photos || [];
    setPhotos(null);
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      const uri = await stashForOutbox(x.uri, x.ext);
      queue({
        content: i === 0 ? (caption || '').trim() : '',
        parentId: i === 0 ? replyTo?.id || null : null,
        mediaType: x.kind,
        mediaThumb: x.thumb,
        mediaMeta: { w: x.width, h: x.height, size: x.size, ext: x.ext, ...(x.kind === 'video' ? { duration: x.duration } : {}) },
      }, { ...x, uri });
    }
    setReplyTo(null);
  };
  const pickFile = async () => {
    setAttach(false);
    try {
      const r = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
      if (r.canceled || !r.assets?.[0]) return;
      const f = await prepareFile(r.assets[0]);
      const uri = await stashForOutbox(f.uri, f.ext);
      queue({ content: '', parentId: replyTo?.id || null, mediaType: 'file', mediaMeta: { name: f.name, size: f.size, mime: f.mime, ext: f.ext } }, { ...f, uri });
      setReplyTo(null);
    } catch (e) { toast.error(e?.message || "Couldn't attach that file."); }
  };
  const sendVoice = async ({ uri, durationMs, wave }) => {
    try {
      const x = await prepareVoice(uri, durationMs, wave);
      const kept = await stashForOutbox(x.uri, x.ext);
      queue({ content: '', parentId: replyTo?.id || null, mediaType: 'voice', mediaMeta: { duration: x.duration, wave: x.wave, size: x.size, ext: x.ext } }, { ...x, uri: kept });
      setReplyTo(null);
    } catch { toast.error("Couldn't send the voice message."); }
  };

  /* ── selection + actions ────────────────────────────────────────────── */
  const selected = sel.map((id) => byId[id]).filter(Boolean).sort(byTime);
  const selecting = sel.length > 0;
  const toggleSel = (m) => setSel((cur) => (cur.includes(String(m.id)) ? cur.filter((x) => x !== String(m.id)) : [...cur, String(m.id)]));
  const clearSel = () => setSel([]);

  const copyMsgs = async (list) => {
    const clean = list.filter((m) => !m.deletedAt);
    const out = clean.length === 1
      ? clean[0].content || previewOf(clean[0])
      : clean.map((m) => `[${clock(m.createdAt)}, ${dayLabel(m.createdAt)}] ${m.authorId === me ? 'You' : nameOf(people[m.authorId])}: ${m.content || previewOf(m)}`).join('\n');
    try { await Clipboard.setStringAsync(out); haptic('success'); toast.success(clean.length > 1 ? `${clean.length} messages copied` : 'Copied'); } catch {}
    clearSel();
  };
  const starMsgs = async (list) => {
    const ok = list.filter((m) => !m.temp && !m.deletedAt);
    if (!ok.length) return;
    const allOn = ok.every((m) => stars.has(String(m.id)));
    const ids = ok.map((m) => String(m.id));
    setStarsState((cur) => { const n = new Set(cur); ids.forEach((id) => (allOn ? n.delete(id) : n.add(id))); return n; });
    clearSel();
    try { await setStars(chat, me, ids, !allOn); haptic('light'); } catch { toast.error("Couldn't star — try again."); }
  };
  const doDelete = async (forEveryone) => {
    const list = deleteAsk || [];
    setDeleteAsk(null);
    clearSel();
    const temps = list.filter((m) => m.temp);
    if (temps.length) {
      const ids = new Set(temps.map((m) => m.id));
      outbox.current.filter((x) => ids.has(x.tempId)).forEach((x) => x.file && dropStash(x.file.uri));
      outbox.current = outbox.current.filter((x) => !ids.has(x.tempId));
      persistOutbox();
      setMsgs((cur) => cur.filter((m) => !ids.has(m.id)));
    }
    const real = list.filter((m) => !m.temp);
    if (!real.length) return;
    haptic('medium');
    if (forEveryone) {
      const now = new Date().toISOString();
      merge(real.map((m) => ({ ...m, deletedAt: now, content: '', media: null, mediaThumb: null, poll: null, linkPreview: null })));
      for (const m of real) { try { await deleteForEveryone(chat, m.id); } catch { toast.error("Couldn't delete one of them."); merge([m]); } }
    } else {
      const ids = real.map((m) => String(m.id));
      setHidden((cur) => new Set([...cur, ...ids]));
      try { await hideForMe(chat, me, ids); } catch {
        toast.error("Couldn't delete — try again.");
        setHidden((cur) => { const n = new Set(cur); ids.forEach((i) => n.delete(i)); return n; });
      }
    }
  };
  const doForward = async (targets) => {
    const list = (forward || []).filter((m) => !m.deletedAt && !m.temp).sort(byTime);
    let sent = 0;
    let skipped = 0;
    for (const target of targets) {
      for (const m of list) {
        try {
          const payload = {
            content: m.content || '', forwarded: true, linkPreview: m.linkPreview || null,
            poll: m.poll ? { question: m.poll.question, options: m.poll.options, multi: !!m.poll.multi } : null,
            media: m.media || null, mediaType: m.mediaType || null, mediaThumb: m.mediaThumb || null, mediaMeta: m.mediaMeta || null,
          };
          if (m.mediaPath || m.mediaGoneAt || (m.mediaThumb && !m.media)) {
            const uri = await localCopyOf(m, me);
            if (!uri) { skipped += 1; continue; }
            const ext = m.mediaMeta?.ext || (m.mediaPath || '').split('.').pop() || 'jpg';
            const mime = m.mediaType === 'file' ? m.mediaMeta?.mime || 'application/octet-stream'
              : m.mediaType === 'gif' ? 'image/gif' : m.mediaType === 'video' ? 'video/mp4' : m.mediaType === 'voice' ? 'audio/mp4' : 'image/jpeg';
            payload.mediaPath = await uploadChatFile(me, { uri, ext, mime, size: m.mediaMeta?.size || 0 });
          }
          const saved = await sendMessage(target, payload);
          if (target.type === chat.type && (target.type === 'group' || target.userId === chat.userId)) merge([saved]);
          sent += 1;
        } catch { skipped += 1; }
      }
    }
    setForward(null);
    clearSel();
    if (sent) { haptic('success'); toast.success(skipped ? `Forwarded — ${skipped} couldn't be sent` : 'Forwarded'); } else toast.error("Couldn't forward — the media may have expired.");
  };
  const canPin = !isGroup || admin;
  const pin = async (m) => {
    const next = m && String(pinId) === String(m.id) ? null : m?.id || null;
    const before = pinId;
    setPinId(next);
    try { await setPin(chat, me, next); haptic('light'); } catch { setPinId(before); toast.error("Couldn't pin — try again."); }
  };
  const sendReport = async (reason) => {
    const t = reportTarget;
    setReportTarget(null);
    try { await reportMessage(chat, me, t?.msg || null, reason); toast.success('Reported. Thank you.'); } catch { toast.error("Couldn't send the report."); }
  };
  const other = !isGroup ? people[chat.userId] || chat.user : null;
  const blocked = !isGroup && blocks.has(chat.userId);
  const toggleBlock = async () => {
    setMenu(false);
    const on = !blocks.has(chat.userId);
    try {
      await setBlock(me, chat.userId, on);
      setBlocks((cur) => { const n = new Set(cur); if (on) n.add(chat.userId); else n.delete(chat.userId); return n; });
      toast.success(on ? `${nameOf(other)} is blocked` : 'Unblocked');
    } catch { toast.error("Couldn't change that — try again."); }
  };
  const changeMute = async (o) => {
    setMuteOpen(false);
    setMenu(false);
    const muted_until = o ? muteUntil(o) : null;
    setPrefState((x) => ({ ...(x || {}), muted_until }));
    try { await setPref(me, chatKey, { muted_until }); toast.success(o ? 'Muted' : 'Unmuted'); } catch { toast.error("Couldn't change that — try again."); }
  };
  const changeDisappear = async (seconds) => {
    setDisappearOpen(false);
    const before = disappear;
    setDisappearState(seconds);
    try { await setDisappear(chat, me, seconds); } catch { setDisappearState(before); toast.error("Couldn't change that — try again."); }
  };
  const saveMedia = async (m, uri) => {
    try {
      if (canSaveToGallery() && /^file:/.test(uri || '')) {
        if (await saveToGallery(uri)) { haptic('success'); toast.success('Saved to your gallery'); } else toast.info('Allow SempaiHQ to save to your gallery in your phone settings.');
        return;
      }
      if (m.mediaPath && !m.mediaGoneAt) {
        const url = await signedUrl(m.mediaPath, true);
        if (Platform.OS === 'web') window.open(url, '_blank'); else await Linking.openURL(url);
        return;
      }
      if (Platform.OS === 'web' && /^https?:/.test(uri || '')) { window.open(uri, '_blank'); return; }
      toast.info('It is kept in SempaiHQ on this phone. Saving to your gallery comes with the next app update.');
    } catch { toast.error("Couldn't save it."); }
  };

  /* ── long-press menu ────────────────────────────────────────────────── */
  const openMenu = (m) => {
    Keyboard.dismiss();
    haptic('select');
    const ref = bubbleRefs.current[String(m.id)];
    const show = (anchor) => setMenuFor({ msg: m, anchor });
    if (ref?.measureInWindow) ref.measureInWindow((x, y, w, h) => show({ x, y, width: w, height: h }));
    else show({ x: 20, y: 200, width: 200, height: 60 });
  };
  const closeMenu = () => setMenuFor(null);
  const menuItems = (m) => {
    if (!m) return [];
    const go = (fn) => () => { closeMenu(); fn(); };
    if (m.temp) {
      const x = outbox.current.find((o) => o.tempId === m.id);
      return [
        ...(m.status === 'failed' && x ? [{ key: 'retry', icon: 'rotate-cw', label: 'Try again', onPress: go(() => deliver(x)) }] : []),
        { key: 'del', icon: 'trash-2', label: 'Delete', danger: true, onPress: go(() => setDeleteAsk([m])) },
      ];
    }
    if (m.deletedAt) {
      return [
        { key: 'sel', icon: 'check-circle', label: 'Select', onPress: go(() => setSel([String(m.id)])) },
        { key: 'del', icon: 'trash-2', label: 'Delete for me', danger: true, onPress: go(() => setDeleteAsk([m])) },
      ];
    }
    const mine = m.authorId === me;
    const starredNow = stars.has(String(m.id));
    return [
      ...(!blocked ? [{ key: 'reply', icon: 'corner-up-left', label: 'Reply', onPress: go(() => { setReplyTo(m); setEditing(null); inputRef.current?.focus?.(); }) }] : []),
      ...(m.content ? [{ key: 'copy', icon: 'copy', label: 'Copy', onPress: go(() => copyMsgs([m])) }] : []),
      ...(mine && m.content && !m.poll ? [{ key: 'edit', icon: 'edit-2', label: 'Edit', onPress: go(() => { setEditing(m); setReplyTo(null); setText(m.content); inputRef.current?.focus?.(); }) }] : []),
      ...(canPin ? [{ key: 'pin', icon: 'bookmark', label: String(pinId) === String(m.id) ? 'Unpin' : 'Pin', onPress: go(() => pin(m)) }] : []),
      { key: 'fwd', icon: 'share', label: 'Forward', onPress: go(() => setForward([m])) },
      { key: 'star', icon: 'star', label: starredNow ? 'Unstar' : 'Star', onPress: go(() => starMsgs([m])) },
      ...(!isGroup && mine ? [{ key: 'info', icon: 'info', label: 'Info', onPress: go(() => setInfo(m)) }] : []),
      ...(isGroup && !mine ? [{ key: 'dm', icon: 'message-circle', label: 'Message privately', onPress: go(() => navigation.push('Chat', { userId: m.authorId })) }] : []),
      ...(!mine ? [{ key: 'report', icon: 'flag', label: 'Report', onPress: go(() => setReportTarget({ msg: m })) }] : []),
      { key: 'sel', icon: 'check-circle', label: 'Select', onPress: go(() => setSel([String(m.id)])) },
      { key: 'del', icon: 'trash-2', label: 'Delete', danger: true, onPress: go(() => setDeleteAsk([m])) },
    ];
  };

  /* ── search ─────────────────────────────────────────────────────────── */
  useEffect(() => {
    if (!searchOn) { setResults(null); return undefined; }
    const term = query.trim();
    if (term.length < 2) { setResults(null); return undefined; }
    const t = setTimeout(() => searchMessages(chat, me, term).then((r) => setResults(r.filter((m) => !hidden.has(String(m.id))))).catch(() => setResults([])), 350);
    return () => clearTimeout(t);
  }, [query, searchOn]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── header text ────────────────────────────────────────────────────── */
  const title = isGroup ? 'Community' : nameOf(other);
  const presence = !blocked ? presenceLabel(seenAt) : '';
  const subtitle = typing ? (isGroup ? `${nameOf(people[typing])} is typing` : 'typing') : isGroup ? 'everyone on SempaiHQ' : presence || 'private chat';
  const openProfile = (uid) => uid && navigation.navigate('Profile', { userId: uid });
  const statusOf = (m) => m.status || (isGroup ? 'sent' : m.readAt ? 'read' : m.deliveredAt ? 'delivered' : 'sent');
  const muted = isMuted(pref);
  const disappearLabel = disappear ? DISAPPEAR_OPTIONS.find((o) => o.seconds === disappear)?.label : null;
  const anyDeleted = selected.some((m) => m.deletedAt);
  const replyBar = editing
    ? { title: 'Edit message', text: previewOf(editing), thumb: editing.mediaThumb }
    : replyTo ? { title: `Reply to ${replyTo.authorId === me ? 'yourself' : nameOf(people[replyTo.authorId])}`, text: previewOf(replyTo), thumb: replyTo.deletedAt ? null : replyTo.mediaThumb } : null;

  const pinnedBar = pinMsg && !searchOn && !selecting ? (
    <Pressable onPress={() => jumpTo(pinMsg)} style={[st.pinBar, { borderTopColor: p.barLine }]} accessibilityRole="button" accessibilityLabel="Pinned message">
      <View style={[st.pinLine, { backgroundColor: p.accent }]} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: p.accent, fontSize: 13.5, fontWeight: '700' }}>Pinned message</Text>
        <Text style={{ color: p.text, fontSize: 14.5 }} numberOfLines={1}>{previewOf(pinMsg)}</Text>
      </View>
      {canPin ? <IconBtn icon="x" onPress={() => pin(null)} label="Unpin" color={p.sub} size={18} /> : null}
    </Pressable>
  ) : null;

  return (
    <KeyboardAvoidingView style={st.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ChatHeader
        mode={selecting ? 'select' : searchOn ? 'search' : 'normal'}
        onBack={selecting ? clearSel : onBack}
        title={title}
        subtitle={subtitle}
        typing={!!typing}
        subtitleAccent={subtitle === 'online'}
        onPressTitle={!isGroup ? () => openProfile(chat.userId) : undefined}
        avatar={isGroup
          ? <View style={[st.headAv, { backgroundColor: p.accent }]}><Feather name="users" size={19} color="#fff" /></View>
          : <Avatar user={other} size={40} />}
        actions={<><IconBtn icon="search" onPress={() => setSearchOn(true)} label="Search" /><IconBtn icon="more-vertical" onPress={() => setMenu(true)} label="More" /></>}
        count={sel.length}
        selectActions={(
          <>
            {selected.length === 1 && !anyDeleted && !selected[0].temp && !blocked ? <IconBtn icon="corner-up-left" onPress={() => { setReplyTo(selected[0]); clearSel(); }} label="Reply" /> : null}
            {!anyDeleted ? <IconBtn icon="copy" onPress={() => copyMsgs(selected)} label="Copy" /> : null}
            {!anyDeleted && selected.every((m) => !m.temp) ? <IconBtn icon="star" onPress={() => starMsgs(selected)} label="Star" /> : null}
            {!anyDeleted && selected.every((m) => !m.temp) ? <IconBtn icon="share" onPress={() => setForward(selected)} label="Forward" /> : null}
            <IconBtn icon="trash-2" onPress={() => setDeleteAsk(selected)} label="Delete" />
          </>
        )}
        query={query}
        onQuery={setQuery}
        onCloseSearch={() => { setSearchOn(false); setQuery(''); }}
        extra={pinnedBar}
      />

      <View style={st.fill}>
        <Wallpaper />
        {loading ? (
          <View style={[st.fill, st.center]}><ActivityIndicator color={p.accent} /></View>
        ) : (
          <FlatList
            ref={listRef}
            inverted
            data={items}
            keyExtractor={(it) => it.key}
            extraData={[sel, stars, flash, progress, votes, reactions, people]}
            renderItem={({ item }) => {
              if (item.type === 'day') return <DayPill label={item.label} />;
              if (item.type === 'unread') return <UnreadDivider count={item.count} />;
              const mm = item.m;
              return (
                <Message
                  msg={mm}
                  me={me}
                  mine={mm.authorId === me}
                  first={item.first}
                  last={item.last}
                  group={isGroup}
                  author={people[mm.authorId]}
                  parent={parentOf(mm)}
                  status={statusOf(mm)}
                  progress={progress[mm.id]}
                  selecting={selecting}
                  selected={sel.includes(String(mm.id))}
                  starred={stars.has(String(mm.id))}
                  highlight={flash && flash.id === String(mm.id) ? flash.n : 0}
                  reactions={summary(mm)}
                  votes={votes[String(mm.id)]}
                  bubbleRef={(r) => { bubbleRefs.current[String(mm.id)] = r; }}
                  onTap={() => {
                    if (selecting) { haptic('select'); toggleSel(mm); return; }
                    if (mm.status === 'failed') { const x = outbox.current.find((o) => o.tempId === mm.id); if (x) deliver(x); }
                  }}
                  onLongPress={() => { if (selecting) { haptic('select'); toggleSel(mm); } else openMenu(mm); }}
                  onDoubleTap={() => react(mm, '❤️')}
                  onReply={blocked ? undefined : () => { setReplyTo(mm); setEditing(null); inputRef.current?.focus?.(); }}
                  onOpenMedia={(x, uri) => setViewer({ uri, msg: x, title: x.authorId === me ? 'You' : nameOf(people[x.authorId]), at: x.createdAt, caption: x.content })}
                  onPressAuthor={() => openProfile(mm.authorId)}
                  onPressParent={() => jumpTo(byId[String(mm.parentId)] || { id: mm.parentId })}
                  onReact={(e) => react(mm, e)}
                  onVote={(i) => castVote(mm, i)}
                />
              );
            }}
            onEndReached={loadOlder}
            onEndReachedThreshold={0.4}
            onScroll={(e) => {
              const away = e.nativeEvent.contentOffset.y > 400;
              if (away !== awayRef.current) { awayRef.current = away; setShowDown(away); if (!away) setNewCount(0); }
            }}
            scrollEventThrottle={64}
            onScrollToIndexFailed={({ index, averageItemLength }) => {
              listRef.current?.scrollToOffset({ offset: Math.max(0, index * (averageItemLength || 80)), animated: false });
              setTimeout(() => { try { listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true }); } catch {} }, 150);
            }}
            ListFooterComponent={
              older ? <ActivityIndicator style={{ margin: 16 }} color={p.accent} />
                : disappearLabel ? (
                  <Pressable onPress={() => setDisappearOpen(true)} style={st.centerRow}>
                    <View style={[st.notePill, { backgroundColor: p.pill }]}>
                      <Feather name="clock" size={12} color={p.pillText} />
                      <Text style={{ color: p.pillText, fontSize: 13 }}>{`Messages auto-delete after ${disappearLabel}`}</Text>
                    </View>
                  </Pressable>
                ) : <View style={{ height: 10 }} />
            }
            ListEmptyComponent={
              <View style={[st.center, { flex: 1, padding: 30, transform: [{ scaleY: -1 }] }]}>
                <View style={[st.emptyCard, { backgroundColor: p.pill }]}>
                  <Text style={{ fontSize: 44 }}>👋</Text>
                  <Text style={{ color: p.pillText, fontSize: 16, fontWeight: '700', marginTop: 8 }}>No messages here yet</Text>
                  <Text style={{ color: p.pillText, fontSize: 14, opacity: 0.85, textAlign: 'center', marginTop: 4 }}>
                    {isGroup ? 'Say something to everyone on SempaiHQ.' : `Send ${nameOf(other)} a message or a voice note.`}
                  </Text>
                </View>
              </View>
            }
            contentContainerStyle={{ paddingTop: 6, paddingBottom: 6, flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            removeClippedSubviews={Platform.OS === 'android'}
            windowSize={11}
            initialNumToRender={18}
            maxToRenderPerBatch={12}
          />
        )}

        {showDown ? (
          <Animated.View entering={ZoomIn.duration(160)} exiting={ZoomOut.duration(120)} style={st.downWrap}>
            <Pressable onPress={() => { listRef.current?.scrollToOffset({ offset: 0, animated: true }); setNewCount(0); }} style={[st.down, { backgroundColor: p.bar }]} accessibilityLabel="Scroll to newest">
              <Feather name="chevron-down" size={24} color={p.sub} />
            </Pressable>
            {newCount ? <View style={[st.downBadge, { backgroundColor: p.accent }]}><Text style={st.badgeText}>{newCount}</Text></View> : null}
          </Animated.View>
        ) : null}

        {searchOn && results ? (
          <Animated.View entering={FadeIn.duration(120)} style={[StyleSheet.absoluteFill, { backgroundColor: p.row }]}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={[st.section, { color: p.sub, backgroundColor: p.field }]}>{results.length ? `${results.length} result${results.length === 1 ? '' : 's'}` : 'No results'}</Text>
              {results.map((m) => (
                <Pressable key={m.id} onPress={() => { setSearchOn(false); setQuery(''); Keyboard.dismiss(); jumpTo(m); }} style={({ pressed }) => [st.searchRow, { borderBottomColor: p.line }, pressed && { backgroundColor: p.rowPress }]}>
                  <Avatar user={m.authorId === me ? { name: 'You' } : people[m.authorId]} size={40} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <View style={{ flexDirection: 'row' }}>
                      <Text style={{ flex: 1, color: p.text, fontWeight: '600', fontSize: 15 }} numberOfLines={1}>{m.authorId === me ? 'You' : nameOf(people[m.authorId])}</Text>
                      <Text style={{ color: p.faint, fontSize: 13 }}>{listTime(m.createdAt)}</Text>
                    </View>
                    <Text style={{ color: p.sub, fontSize: 14.5, marginTop: 2 }} numberOfLines={2}>{m.content}</Text>
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </Animated.View>
        ) : null}

        {mentionQ !== null && mentionHits.length && !searchOn ? (
          <Animated.View entering={FadeIn.duration(120)} exiting={FadeOut.duration(100)} style={[st.mentions, { backgroundColor: p.bar, borderTopColor: p.barLine }]}>
            {mentionHits.map((u) => (
              <Pressable key={u.id} onPress={() => pickMention(u)} style={({ pressed }) => [st.mentionRow, pressed && { backgroundColor: p.rowPress }]}>
                <Avatar user={u} size={32} />
                <Text style={{ color: p.text, fontWeight: '600', fontSize: 15.5 }} numberOfLines={1}>{nameOf(u)}</Text>
              </Pressable>
            ))}
          </Animated.View>
        ) : null}
      </View>

      {blocked ? (
        <View style={[st.blockedBar, { backgroundColor: p.bar, borderTopColor: p.barLine, paddingBottom: Math.max(insets.bottom, 12) }]}>
          <Pressable onPress={toggleBlock} hitSlop={8}><Text style={{ color: p.accent, fontSize: 16, fontWeight: '600' }}>Unblock</Text></Pressable>
        </View>
      ) : (
        <View style={{ backgroundColor: p.bar, paddingBottom: kbOpen ? 0 : insets.bottom }}>
          <Composer
            value={text}
            onChangeText={(t) => { setText(t); if (t) watch.current?.typing?.(); }}
            onSend={send}
            onAttach={() => { Keyboard.dismiss(); setAttach(true); }}
            onCamera={NATIVE ? takeCamera : undefined}
            onVoice={sendVoice}
            reply={replyBar}
            editing={!!editing}
            onCancelReply={() => { setReplyTo(null); if (editing) { setEditing(null); setText(''); } }}
            linkPreview={linkPrev && !editing ? linkPrev : null}
            onCloseLink={() => { setLinkOff(linkPrev?.url); setLinkPrev(null); }}
            preparing={preparing}
            placeholder={isGroup ? 'Message everyone' : 'Message'}
            inputRef={inputRef}
          />
        </View>
      )}

      <ContextMenu
        anchor={menuFor?.anchor || null}
        mine={menuFor?.msg?.authorId === me}
        items={menuItems(menuFor?.msg)}
        reactions={menuFor?.msg && !menuFor.msg.temp && !menuFor.msg.deletedAt ? QUICK_REACTIONS : null}
        myReaction={menuFor?.msg ? reactions[String(menuFor.msg.id)]?.[me] : null}
        onReact={(e) => { const m = menuFor?.msg; closeMenu(); react(m, e); }}
        onMoreReactions={() => { const m = menuFor?.msg; closeMenu(); setMoreEmoji(m); }}
        onClose={closeMenu}
      />

      <Sheet visible={!!moreEmoji} onClose={() => setMoreEmoji(null)} title="Reactions">
        <View style={st.emojiGrid}>
          {[...QUICK_REACTIONS, ...MORE_REACTIONS].map((e) => (
            <Pressable key={e} onPress={() => { const m = moreEmoji; setMoreEmoji(null); react(m, e); }} style={({ pressed }) => [st.emojiBtn, pressed && { transform: [{ scale: 1.2 }] }]} accessibilityLabel={`React ${e}`}>
              <Text style={{ fontSize: 30 }}>{e}</Text>
            </Pressable>
          ))}
        </View>
      </Sheet>

      <Sheet visible={!!deleteAsk} onClose={() => setDeleteAsk(null)} title={deleteAsk?.length > 1 ? `Delete ${deleteAsk.length} messages?` : 'Delete message?'}>
        {deleteAsk ? (
          <>
            {(deleteAsk.every((m) => m.authorId === me) || (isGroup && admin)) && deleteAsk.some((m) => !m.temp) && !deleteAsk.some((m) => m.deletedAt) ? (
              <SheetRow icon="trash-2" danger label={isGroup ? 'Delete for everyone' : `Delete for me and ${nameOf(other)}`} onPress={() => doDelete(true)} />
            ) : null}
            <SheetRow icon="trash" label="Delete for me" onPress={() => doDelete(false)} />
          </>
        ) : null}
      </Sheet>

      <Sheet visible={menu} onClose={() => setMenu(false)}>
        <View style={st.menuHead}>
          {isGroup ? <View style={[st.roundIcon, { backgroundColor: p.accent, width: 64, height: 64, borderRadius: 32 }]}><Feather name="users" size={28} color="#fff" /></View> : <Avatar user={other} size={64} />}
          <Text style={{ color: p.text, fontSize: 19, fontWeight: '700', marginTop: 8 }} numberOfLines={1}>{title}</Text>
          <Text style={{ color: p.sub, fontSize: 14 }}>{isGroup ? 'Community' : presence || 'private chat'}</Text>
        </View>
        {!isGroup ? <SheetRow icon="user" label="View profile" onPress={() => { setMenu(false); openProfile(chat.userId); }} /> : null}
        <SheetRow icon="search" label="Search" onPress={() => { setMenu(false); setSearchOn(true); }} />
        <SheetRow icon="image" label="Shared media, files and links" onPress={() => { setMenu(false); setSharedOpen(true); }} />
        <SheetRow icon="star" label="Starred messages" onPress={() => { setMenu(false); setStarredOpen(true); }} />
        {muted
          ? <SheetRow icon="bell" label="Unmute" onPress={() => changeMute(null)} />
          : <SheetRow icon="bell-off" label="Mute…" onPress={() => { setMenu(false); setMuteOpen(true); }} />}
        {!isGroup ? <SheetRow icon="clock" label="Auto-delete messages" detail={disappearLabel || 'Off'} onPress={() => { setMenu(false); setDisappearOpen(true); }} /> : null}
        {!isGroup ? <SheetRow icon="slash" danger label={blocked ? 'Unblock' : 'Block user'} onPress={toggleBlock} /> : null}
        {!isGroup ? <SheetRow icon="flag" danger label="Report" onPress={() => { setMenu(false); setReportTarget({ user: chat.userId }); }} /> : null}
      </Sheet>
      <Sheet visible={muteOpen} onClose={() => setMuteOpen(false)} title="Mute notifications">
        {MUTE_OPTIONS.map((o) => <SheetRow key={o.label} icon="bell-off" label={o.label} onPress={() => changeMute(o)} />)}
      </Sheet>

      <Sheet visible={attach} onClose={() => setAttach(false)}>
        <View style={st.attachGrid}>
          {[
            { icon: 'image', label: 'Gallery', color: '#3E8BFF', onPress: pickPhotos },
            ...(NATIVE ? [{ icon: 'camera', label: 'Camera', color: '#FF5A79', onPress: takeCamera }] : []),
            { icon: 'file', label: 'File', color: '#1FB5A8', onPress: pickFile },
            { icon: 'bar-chart-2', label: 'Poll', color: '#F5A524', onPress: () => { setAttach(false); setPollOpen(true); } },
            { icon: 'film', label: 'GIF', color: '#9B6BFF', onPress: () => { setAttach(false); setGifOpen(true); } },
          ].map((a) => (
            <Pressable key={a.label} onPress={a.onPress} style={st.attachItem} accessibilityRole="button" accessibilityLabel={a.label}>
              {({ pressed }) => (
                <>
                  <View style={[st.attachCircle, { backgroundColor: a.color, transform: [{ scale: pressed ? 0.92 : 1 }] }]}><Feather name={a.icon} size={24} color="#fff" /></View>
                  <Text style={{ color: p.sub, fontSize: 13, marginTop: 6 }}>{a.label}</Text>
                </>
              )}
            </Pressable>
          ))}
        </View>
      </Sheet>

      <GifPicker visible={gifOpen} onClose={() => setGifOpen(false)} onPick={(url) => { setGifOpen(false); queue({ media: url, mediaType: 'gif', parentId: replyTo?.id || null }); setReplyTo(null); }} />
      <PollComposer visible={pollOpen} onClose={() => setPollOpen(false)} onSend={(x) => { setPollOpen(false); queue({ content: x.question, poll: x }); }} />
      <PhotoPreview items={photos} onClose={() => setPhotos(null)} onRemove={(i) => setPhotos((cur) => { const n = (cur || []).filter((_, j) => j !== i); return n.length ? n : null; })} onSend={sendPhotos} />
      <PhotoViewer viewer={viewer} onClose={() => setViewer(null)} onSave={saveMedia} onForward={(m) => { setViewer(null); setForward([m]); }} onReply={blocked ? undefined : (m) => { setViewer(null); setReplyTo(m); }} />
      <ForwardSheet visible={!!forward} me={me} count={forward?.length || 0} onClose={() => setForward(null)} onSend={doForward} />
      <InfoSheet msg={info} onClose={() => setInfo(null)} />
      <StarredSheet visible={starredOpen} chat={chat} me={me} people={people} onClose={() => setStarredOpen(false)} onJump={jumpTo} />
      <SharedSheet visible={sharedOpen} chat={chat} me={me} onClose={() => setSharedOpen(false)} onJump={jumpTo}
        onOpenMedia={(m, uri) => { setSharedOpen(false); setViewer({ uri, msg: m, title: m.authorId === me ? 'You' : nameOf(people[m.authorId]), at: m.createdAt, caption: m.content }); }} />
      <DisappearSheet visible={disappearOpen} value={disappear} onClose={() => setDisappearOpen(false)} onPick={changeDisappear} />
      <ReportSheet target={reportTarget} onClose={() => setReportTarget(null)} onSend={sendReport} />
    </KeyboardAvoidingView>
  );
}

function GifPicker({ visible, onClose, onPick }) {
  const p = useChatPalette();
  const [q, setQ] = useState('');
  const [gifs, setGifs] = useState(null);
  useEffect(() => {
    if (!visible) return undefined;
    const t = setTimeout(() => searchGifs(q).then(setGifs).catch(() => setGifs([])), 250);
    return () => clearTimeout(t);
  }, [q, visible]);
  return (
    <Sheet visible={visible} onClose={onClose} title="GIFs">
      <SheetField placeholder="Search GIFs" value={q} onChangeText={setQ} />
      <ScrollView style={{ maxHeight: 400 }} showsVerticalScrollIndicator={false}>
        {gifs === null ? <ActivityIndicator color={p.accent} style={{ margin: 20 }} /> : gifs.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingHorizontal: 8 }}>
            {gifs.map((g) => (
              <Pressable key={g.id} onPress={() => onPick(g.url)} style={{ flexBasis: '31%', flexGrow: 1, aspectRatio: 1, borderRadius: 8, overflow: 'hidden' }} accessibilityLabel={g.title || 'GIF'}>
                <Image source={{ uri: g.url }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
              </Pressable>
            ))}
          </View>
        ) : <Text style={{ color: p.sub, textAlign: 'center', margin: 24 }}>No GIFs found.</Text>}
      </ScrollView>
    </Sheet>
  );
}

const st = StyleSheet.create({
  fill: { flex: 1 },
  center: { alignItems: 'center', justifyContent: 'center' },
  centerRow: { alignItems: 'center', marginVertical: 10 },
  bigIcon: { width: 84, height: 84, borderRadius: 42, alignItems: 'center', justifyContent: 'center' },
  emptyTitle: { fontSize: 21, fontWeight: '700', marginTop: 18, textAlign: 'center' },
  emptySub: { fontSize: 15, lineHeight: 21, textAlign: 'center', marginTop: 6 },
  emptyCard: { alignItems: 'center', paddingHorizontal: 26, paddingVertical: 20, borderRadius: 20, maxWidth: 280 },
  searchBox: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 12, marginTop: 8, marginBottom: 6, paddingHorizontal: 12, height: 38, borderRadius: 19 },
  searchInput: { flex: 1, fontSize: 16, paddingVertical: 0, ...Platform.select({ web: { outlineStyle: 'none' }, default: {} }) },
  section: { fontSize: 13.5, fontWeight: '600', paddingHorizontal: 16, paddingVertical: 5 },
  listRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 12, minHeight: 76 },
  listBody: { flex: 1, minWidth: 0, marginLeft: 12, paddingRight: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, alignSelf: 'stretch', justifyContent: 'center' },
  listTop: { flexDirection: 'row', alignItems: 'center' },
  listTitle: { fontSize: 16.5, fontWeight: '600', flexShrink: 1 },
  listTime: { fontSize: 13, marginLeft: 4 },
  listBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 3 },
  listPreview: { flex: 1, fontSize: 15, lineHeight: 20 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center', marginLeft: 8 },
  badgeText: { color: '#fff', fontSize: 12.5, fontWeight: '700' },
  roundIcon: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  swipeAct: { width: 76, alignItems: 'center', justifyContent: 'center' },
  swipeActText: { color: '#fff', fontSize: 12.5, fontWeight: '600', marginTop: 4 },
  headAv: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  pinBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 14, paddingRight: 4, paddingVertical: 6, borderTopWidth: StyleSheet.hairlineWidth },
  pinLine: { width: 2.5, alignSelf: 'stretch', borderRadius: 2 },
  notePill: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 11, paddingVertical: 5, borderRadius: 12 },
  downWrap: { position: 'absolute', right: 12, bottom: 12 },
  down: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', elevation: 4, shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 6, shadowOffset: { width: 0, height: 2 } },
  downBadge: { position: 'absolute', top: -6, alignSelf: 'center', minWidth: 22, height: 22, borderRadius: 11, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  mentions: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 4 },
  mentionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 14, paddingVertical: 8 },
  blockedBar: { alignItems: 'center', paddingTop: 14, borderTopWidth: StyleSheet.hairlineWidth },
  emojiGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', paddingVertical: 6 },
  emojiBtn: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
  menuHead: { alignItems: 'center', paddingVertical: 10 },
  attachGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-around', paddingVertical: 14, paddingHorizontal: 6 },
  attachItem: { width: '20%', minWidth: 68, alignItems: 'center', marginBottom: 6 },
  attachCircle: { width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center' },
});
