import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Pressable, FlatList, ActivityIndicator, Animated, Platform, RefreshControl, StyleSheet, useWindowDimensions,
} from 'react-native';
import { useNavigation, useRoute, useIsFocused } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { fetchTimeline, fetchNewSince, findUserByName, postImages, displayName } from '../services/feed';
import { useFeed, startFeed, rememberPosts, loadMarks, requireSignIn, isHidden } from '../services/feedStore';
import { useFeedColors, Avatar, PostRow, Tabs } from '../components/feed/FeedKit';
import { Composer, Viewer, usePostMenu } from '../components/feed/FeedUI';
import { toast } from '../components/Toast';

/*
 * Crazy Corner — the community timeline, built to look and feel like X
 * (with our orange where X has blue). The top bar slides away as you scroll
 * down and comes back as you scroll up; new posts show up as a pill.
 */
const HEAD_ROW = 53;
const NAV_CLEAR = (insets) => Math.max(insets.bottom, 8) + 12 + 68 + 8; // floating bottom bar
const POLL_MS = 30000;
const AnimatedFlatList = Animated.createAnimatedComponent(FlatList);

export default function FeedScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const c = useFeedColors();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const wide = width > 640;

  const me = useFeed((s) => s.me);
  const meLoaded = useFeed((s) => s.meLoaded);
  const followingMap = useFeed((s) => s.following);
  const removed = useFeed((s) => s.removed);
  const muted = useFeed((s) => s.muted);
  const blocked = useFeed((s) => s.blocked);
  const followingKey = useMemo(() => Object.keys(followingMap).filter((k) => followingMap[k]).sort().join(','), [followingMap]);

  const [tab, setTab] = useState('all'); // 'all' | 'following'
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [more, setMore] = useState(false);
  const [ended, setEnded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [fresh, setFresh] = useState([]); // new posts waiting above
  const [composeOpen, setComposeOpen] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [quote, setQuote] = useState(null);
  const [viewer, setViewer] = useState(null);
  const listRef = useRef(null);

  useEffect(() => { startFeed(); }, []);

  // ── navigation ──────────────────────────────────────────────────────────
  const openPost = useCallback((post) => {
    if (!post?.id) return;
    rememberPosts([post]);
    navigation.push('FeedPost', { postId: post.id });
  }, [navigation]);
  const openProfile = useCallback((user) => user?.id && navigation.push('FeedProfile', { userId: user.id }), [navigation]);
  const openMention = useCallback(async (name) => {
    const u = await findUserByName(name).catch(() => null);
    if (u) openProfile(u);
    else toast.info(`No one goes by @${name} here.`);
  }, [openProfile]);

  // Opened from an older notification link: show that post.
  const wantPost = route.params?.postId;
  useEffect(() => {
    if (!wantPost) return;
    navigation.setParams({ postId: undefined });
    navigation.push('FeedPost', { postId: wantPost });
  }, [wantPost]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── timeline ────────────────────────────────────────────────────────────
  const authorFilter = useMemo(() => {
    if (tab !== 'following') return null;
    const ids = followingKey ? followingKey.split(',') : [];
    return me?.id ? [...ids, me.id] : ids;
  }, [tab, followingKey, me?.id]);

  const take = useCallback((list) => {
    rememberPosts(list.map((it) => it.post));
    loadMarks(list.map((it) => it.post.id));
  }, []);

  const load = useCallback(async ({ silent } = {}) => {
    if (!silent) setLoading(true);
    setFailed(false);
    try {
      const { items: list, ended: end } = await fetchTimeline({ authorIds: authorFilter });
      setItems(list);
      setEnded(end);
      setFresh([]);
      take(list);
    } catch (e) {
      setFailed(true);
      console.warn('[Feed] load failed:', e?.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [authorFilter, take]);

  useEffect(() => {
    if (tab === 'following' && !meLoaded) return;
    load();
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps

  // Signed in after the posts arrived: light up my likes / reposts.
  useEffect(() => {
    if (me?.id && items.length) loadMarks(items.map((it) => it.post.id));
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadMore = async () => {
    if (more || ended || !items.length || loading) return;
    setMore(true);
    try {
      const { items: next, ended: end } = await fetchTimeline({ before: items[items.length - 1].at, authorIds: authorFilter });
      setItems((cur) => {
        const shown = new Set(cur.map((it) => it.post.id));
        return [...cur, ...next.filter((it) => !shown.has(it.post.id))];
      });
      setEnded(end);
      take(next);
    } catch {}
    setMore(false);
  };

  // New posts: check every 30s while this screen is open.
  const newestAt = useMemo(() => items.reduce((m, it) => (it.post.created_at > m ? it.post.created_at : m), ''), [items]);
  useEffect(() => {
    if (!focused || !newestAt) return undefined;
    let alive = true;
    const check = async () => {
      const list = await fetchNewSince(newestAt, { authorIds: authorFilter, notBy: me?.id }).catch(() => []);
      if (alive) setFresh(list);
    };
    const t = setInterval(check, POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, [focused, newestAt, authorFilter, me?.id]);

  const toTop = () => listRef.current?.scrollToOffset?.({ offset: 0, animated: true });
  const showFresh = () => {
    toTop();
    load({ silent: true });
  };

  const chooseTab = (key) => {
    if (key === tab) { toTop(); return; }
    if (key === 'following' && !requireSignIn('see who you follow')) return;
    setTab(key);
  };

  // ── the top bar slides away on scroll down, back on scroll up ───────────
  const scrollY = useRef(new Animated.Value(0)).current;
  const clamped = useMemo(
    () => Animated.diffClamp(scrollY.interpolate({ inputRange: [0, 1], outputRange: [0, 1], extrapolateLeft: 'clamp' }), 0, HEAD_ROW),
    [scrollY],
  );
  const headerY = clamped.interpolate({ inputRange: [0, HEAD_ROW], outputRange: [0, -HEAD_ROW] });
  const fabOpacity = clamped.interpolate({ inputRange: [0, HEAD_ROW], outputRange: [1, 0.6] });
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }), [scrollY]);

  const [menuEl, openMenu] = usePostMenu(c, {
    onDeleted: (post) => setItems((cur) => cur.filter((it) => it.post.id !== post.id)),
    onQuote: (post) => requireSignIn('quote posts') && setQuote(post),
  });

  // Deleted posts go; so do posts by people I muted or blocked (and their reposts).
  const visible = useMemo(
    () => items.filter((it) => !removed[it.post.id] && !isHidden(it.post, { muted, blocked }) && !(it.by && (muted[it.by.id] || blocked[it.by.id]))),
    [items, removed, muted, blocked],
  );

  const renderItem = ({ item }) => {
    const { post, by } = item;
    return (
      <PostRow
        post={post}
        by={by}
        c={c}
        onOpen={() => openPost(post)}
        onAuthor={() => openProfile(post.author || { id: post.user_id })}
        onReposter={by ? () => openProfile(by) : undefined}
        onMore={() => openMenu(post, 'more')}
        onImage={(i) => setViewer({ urls: postImages(post), index: i, post })}
        onReply={() => requireSignIn('reply') && setReplyTo({ post })}
        onShare={() => openMenu(post, 'share')}
        onRepost={(p) => openMenu(p, 'repost')}
        onQuoted={openPost}
        onMention={openMention}
      />
    );
  };

  const empty = loading ? (
    <View style={s.center}><ActivityIndicator color={c.accent} size="large" /></View>
  ) : failed ? (
    <View style={s.center}>
      <Text style={[s.emptyTitle, { color: c.text }]}>Something went wrong. Try reloading.</Text>
      <Pressable onPress={() => load()} style={[s.retry, { backgroundColor: c.accent }]} accessibilityRole="button">
        <Text style={s.retryText}>Retry</Text>
      </Pressable>
    </View>
  ) : tab === 'following' ? (
    <View style={[s.center, { alignItems: 'flex-start' }]}>
      <Text style={[s.emptyBig, { color: c.text }]}>Welcome to your timeline!</Text>
      <Text style={[s.emptySub, { color: c.muted }]}>It's empty now, but it won't be for long. Follow people and their posts and reposts show up here.</Text>
    </View>
  ) : (
    <View style={[s.center, { alignItems: 'flex-start' }]}>
      <Text style={[s.emptyBig, { color: c.text }]}>Welcome to Crazy Corner!</Text>
      <Text style={[s.emptySub, { color: c.muted }]}>Nothing posted yet. Be the first — tap the + button.</Text>
    </View>
  );

  return (
    <View style={[s.page, { backgroundColor: c.bg }]}>
      <View style={[s.column, wide && { borderLeftWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: c.border }]}>
        <View style={{ flex: 1, paddingTop: top }}>
          <View style={{ flex: 1, overflow: 'hidden' }}>
            <Animated.View style={{ flex: 1, marginBottom: -HEAD_ROW, transform: [{ translateY: headerY }] }}>
              <View style={[s.headRow, { backgroundColor: c.bg }]}>
                <View style={s.headSide}>
                  {me?.id ? <Avatar user={me} size={32} onPress={() => openProfile(me)} /> : null}
                </View>
                <Pressable onPress={toTop} accessibilityRole="header" style={{ flex: 1 }}>
                  <Text style={[s.headTitle, { color: c.text }]}>Crazy Corner</Text>
                </Pressable>
                <View style={[s.headSide, { flexDirection: 'row', justifyContent: 'flex-end', gap: 16 }]}>
                  <Pressable onPress={() => navigation.push('FeedSearch')} hitSlop={8} accessibilityRole="button" accessibilityLabel="Search">
                    <Ionicons name="search" size={22} color={c.text} />
                  </Pressable>
                  {me?.id ? (
                    <Pressable onPress={() => navigation.push('FeedList', { kind: 'bookmarks' })} hitSlop={8} accessibilityRole="button" accessibilityLabel="Bookmarks">
                      <Ionicons name="bookmark-outline" size={22} color={c.text} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
              <Tabs tabs={[['all', 'For you'], ['following', 'Following']]} value={tab} onChange={chooseTab} c={c} style={{ backgroundColor: c.bg }} />
              <AnimatedFlatList
                ref={listRef}
                data={visible}
                keyExtractor={(it) => it.key}
                renderItem={renderItem}
                ListEmptyComponent={empty}
                ListFooterComponent={more ? <ActivityIndicator style={{ marginVertical: 20 }} color={c.accent} /> : null}
                onEndReached={loadMore}
                onEndReachedThreshold={0.6}
                onScroll={onScroll}
                scrollEventThrottle={16}
                contentContainerStyle={{ paddingBottom: NAV_CLEAR(insets) + HEAD_ROW + 70, flexGrow: 1 }}
                refreshControl={(
                  <RefreshControl
                    refreshing={refreshing}
                    onRefresh={() => { setRefreshing(true); load({ silent: true }); }}
                    tintColor={c.accent}
                    colors={[c.accent]}
                    progressBackgroundColor={c.bg}
                  />
                )}
                style={{ backgroundColor: c.bg }}
                initialNumToRender={8}
                windowSize={11}
              />
              {fresh.length ? <NewPostsPill fresh={fresh} c={c} onPress={showFresh} /> : null}
            </Animated.View>
          </View>
        </View>

        <Animated.View style={[s.fabWrap, { bottom: NAV_CLEAR(insets) + 6, opacity: fabOpacity }]}>
          <Pressable
            onPress={() => requireSignIn('post') && setComposeOpen(true)}
            style={({ pressed }) => [s.fab, { backgroundColor: c.accent, transform: [{ scale: pressed ? 0.94 : 1 }] }]}
            accessibilityRole="button"
            accessibilityLabel="New post"
          >
            <Ionicons name="add" size={30} color="#fff" />
          </Pressable>
        </Animated.View>
      </View>

      {composeOpen ? (
        <Composer
          me={me}
          c={c}
          onClose={() => setComposeOpen(false)}
          onPosted={(post) => {
            setComposeOpen(false);
            setItems((cur) => [{ key: post.id, at: post.created_at, post, by: null }, ...cur]);
            toTop();
          }}
        />
      ) : null}
      {replyTo ? <Composer me={me} c={c} replyTo={replyTo} onClose={() => setReplyTo(null)} onPosted={() => setReplyTo(null)} /> : null}
      {quote ? (
        <Composer
          me={me}
          c={c}
          quote={quote}
          onClose={() => setQuote(null)}
          onPosted={(post) => {
            setQuote(null);
            setItems((cur) => [{ key: post.id, at: post.created_at, post, by: null }, ...cur]);
            toTop();
          }}
        />
      ) : null}
      {viewer ? (
        <Viewer
          {...viewer}
          c={c}
          onClose={() => setViewer(null)}
          onReply={() => requireSignIn('reply') && setReplyTo({ post: viewer.post })}
          onShare={() => openMenu(viewer.post, 'share')}
        />
      ) : null}
      {menuEl}
    </View>
  );
}

/** "↑ [faces] posted" — X's new-posts pill. */
function NewPostsPill({ fresh, c, onPress }) {
  const y = useRef(new Animated.Value(-30)).current;
  useEffect(() => {
    Animated.spring(y, { toValue: 0, friction: 7, useNativeDriver: true }).start();
  }, [y]);
  const faces = [];
  for (const p of fresh) {
    if (p.author && !faces.some((f) => f.id === p.author.id)) faces.push(p.author);
    if (faces.length === 3) break;
  }
  return (
    <Animated.View style={[s.pillWrap, { transform: [{ translateY: y }] }]} pointerEvents="box-none">
      <Pressable onPress={onPress} style={[s.pill, { backgroundColor: c.accent }]} accessibilityRole="button" accessibilityLabel={`${fresh.length} new posts. Show them.`}>
        <Ionicons name="arrow-up" size={16} color="#fff" />
        <View style={{ flexDirection: 'row' }}>
          {faces.map((f, i) => (
            <View key={f.id} style={{ marginLeft: i ? -8 : 0 }}>
              <Avatar user={f} size={22} ring={{ width: 2, color: c.accent }} />
            </View>
          ))}
        </View>
        <Text style={s.pillText}>{faces.length === 1 && fresh.length === 1 ? `${displayName(faces[0])} posted` : 'posted'}</Text>
      </Pressable>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  // Web: pin to the screen so only the timeline scrolls; phones already size it this way.
  page: Platform.OS === 'web' ? { ...StyleSheet.absoluteFillObject } : { flex: 1 },
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center' },
  headRow: { height: HEAD_ROW, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  headSide: { width: 64 },
  headTitle: { textAlign: 'center', fontSize: 17, fontWeight: '800', letterSpacing: 0.2 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 32, paddingVertical: 60, gap: 10 },
  emptyTitle: { fontSize: 15, textAlign: 'center' },
  emptyBig: { fontSize: 31, lineHeight: 36, fontWeight: '800' },
  emptySub: { fontSize: 15, lineHeight: 20 },
  retry: { height: 36, paddingHorizontal: 18, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  retryText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  fabWrap: { position: 'absolute', right: 16 },
  fab: {
    width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center',
    shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 6,
  },
  pillWrap: { position: 'absolute', top: HEAD_ROW + 53 + 12, left: 0, right: 0, alignItems: 'center' },
  pill: {
    flexDirection: 'row', alignItems: 'center', gap: 6, height: 38, paddingLeft: 14, paddingRight: 16, borderRadius: 19,
    shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 5,
  },
  pillText: { color: '#fff', fontSize: 15, fontWeight: '700' },
});
