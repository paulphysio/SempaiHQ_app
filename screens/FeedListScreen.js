import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, Pressable, FlatList, ActivityIndicator, Platform, RefreshControl, StyleSheet } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { fetchBookmarks, fetchQuotes, fetchLikers, fetchReposters, findUserByName, postImages, displayName } from '../services/feed';
import { useFeed, startFeed, rememberPosts, loadMarks, requireSignIn } from '../services/feedStore';
import { useFeedColors, PostRow, Avatar, CreatorMark, FollowPill, Tabs } from '../components/feed/FeedKit';
import { Composer, Viewer, usePostMenu } from '../components/feed/FeedUI';
import { toast } from '../components/Toast';

/*
 * X's list pages: your Bookmarks (only you see them), or a post's
 * engagements — Quotes / Reposts / Likes tabs (who quoted, reposted, liked).
 * params: { kind: 'bookmarks' | 'quotes' | 'reposts' | 'likes', postId? }
 */
const ENGAGE = [['quotes', 'Quotes'], ['reposts', 'Reposts'], ['likes', 'Likes']];
const NAV_CLEAR = (insets) => Math.max(insets.bottom, 8) + 12 + 68 + 8;

export default function FeedListScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const c = useFeedColors();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const [kind, setKind] = useState(['quotes', 'reposts', 'likes'].includes(route.params?.kind) ? route.params.kind : 'bookmarks');
  const people = kind === 'reposts' || kind === 'likes';
  const postId = route.params?.postId;

  const me = useFeed((s) => s.me);
  const meLoaded = useFeed((s) => s.meLoaded);
  const removed = useFeed((s) => s.removed);
  const bookmarked = useFeed((s) => s.bookmarked);
  const [list, setList] = useState(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [replyTo, setReplyTo] = useState(null);
  const [quote, setQuote] = useState(null);
  const [viewer, setViewer] = useState(null);

  useEffect(() => { startFeed(); }, []);

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Feed'));
  const openPost = useCallback((p) => { rememberPosts([p]); navigation.push('FeedPost', { postId: p.id }); }, [navigation]);
  const openProfile = useCallback((u) => u?.id && navigation.push('FeedProfile', { userId: u.id }), [navigation]);
  const openMention = useCallback(async (name) => {
    const u = await findUserByName(name).catch(() => null);
    if (u) openProfile(u);
    else toast.info(`No one goes by @${name} here.`);
  }, [openProfile]);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      if (kind === 'reposts' || kind === 'likes') {
        setList(kind === 'likes' ? await fetchLikers(postId) : await fetchReposters(postId));
        setRefreshing(false);
        return;
      }
      const rows = kind === 'quotes' ? await fetchQuotes(postId) : await fetchBookmarks(me?.id);
      rememberPosts(rows);
      loadMarks(rows.map((p) => p.id));
      setList(rows);
    } catch {
      setFailed(true);
      setList((cur) => cur || []);
    }
    setRefreshing(false);
  }, [kind, postId, me?.id]);

  useEffect(() => {
    if (kind === 'bookmarks' && !meLoaded) return;
    load();
  }, [load, meLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  const [menuEl, openMenu] = usePostMenu(c, { onQuote: (p) => requireSignIn('quote posts') && setQuote(p) });

  // Un-bookmarked here: it leaves the list.
  const shown = people ? list || [] : (list || []).filter((p) => !removed[p.id] && (kind !== 'bookmarks' || bookmarked[p.id] !== false));

  const title = kind === 'bookmarks' ? 'Bookmarks' : 'Post engagements';
  const empty = list == null ? (
    <ActivityIndicator style={{ marginTop: 40 }} color={c.accent} size="large" />
  ) : failed ? (
    <Pressable onPress={load} style={{ padding: 32, alignItems: 'center' }} accessibilityRole="button">
      <Text style={{ color: c.accent, fontSize: 15, fontWeight: '700' }}>Couldn't load. Tap to retry.</Text>
    </Pressable>
  ) : kind === 'bookmarks' && !me?.id ? (
    <View style={s.empty}><Text style={[s.emptyBig, { color: c.text }]}>Sign in to see your Bookmarks</Text></View>
  ) : (
    <View style={s.empty}>
      <Text style={[s.emptyBig, { color: c.text }]}>{{ quotes: 'No Quotes yet', reposts: 'No Reposts yet', likes: 'No Likes yet' }[kind] || 'Save posts for later'}</Text>
      <Text style={{ color: c.muted, fontSize: 15, lineHeight: 20 }}>
        {kind !== 'bookmarks' ? `When someone ${{ quotes: 'quotes', reposts: 'reposts', likes: 'likes' }[kind]} this post, they'll show up here.` : 'Bookmark posts to easily find them again in the future. Only you can see your Bookmarks.'}
      </Text>
    </View>
  );

  return (
    <View style={[s.page, { backgroundColor: c.bg }]}>
      <View style={s.column}>
        <View style={[s.bar, { paddingTop: top, borderBottomColor: c.border }]}>
          <Pressable onPress={back} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back" style={({ pressed, hovered }) => [s.backBtn, (pressed || hovered) && { backgroundColor: c.raised }]}>
            <Ionicons name="arrow-back" size={22} color={c.text} />
          </Pressable>
          <View style={{ marginLeft: 20 }}>
            <Text style={[s.barTitle, { color: c.text }]}>{title}</Text>
            {kind === 'bookmarks' && me ? <Text style={{ color: c.muted, fontSize: 13 }}>@{displayName(me)}</Text> : null}
          </View>
        </View>
        {kind !== 'bookmarks' ? <Tabs tabs={ENGAGE} value={kind} onChange={(k) => { if (k !== kind) { setList(null); setKind(k); } }} c={c} /> : null}
        <FlatList
          data={shown}
          keyExtractor={(p) => p.id}
          ListEmptyComponent={empty}
          contentContainerStyle={{ paddingBottom: NAV_CLEAR(insets) + 20, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(); }} tintColor={c.accent} colors={[c.accent]} />}
          renderItem={({ item: post }) => (people ? (
            <Pressable onPress={() => openProfile(post)} style={({ pressed, hovered }) => [s.person, (pressed || hovered) && { backgroundColor: c.raised }]} accessibilityRole="button">
              <Avatar user={post} size={40} />
              <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}>
                <Text style={{ color: c.text, fontSize: 15, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>{displayName(post)}</Text>
                <CreatorMark user={post} c={c} />
              </View>
              <FollowPill user={post} c={c} small />
            </Pressable>
          ) : (
            <PostRow
              post={post}
              c={c}
              onOpen={() => openPost(post)}
              onAuthor={() => openProfile(post.author || { id: post.user_id })}
              onMore={() => openMenu(post, 'more')}
              onImage={(i) => setViewer({ urls: postImages(post), index: i, post })}
              onReply={() => requireSignIn('reply') && setReplyTo({ post })}
              onShare={() => openMenu(post, 'share')}
              onRepost={(p) => openMenu(p, 'repost')}
              onQuoted={openPost}
              onMention={openMention}
            />
          ))}
        />
      </View>
      {replyTo ? <Composer me={me} c={c} replyTo={replyTo} onClose={() => setReplyTo(null)} onPosted={() => setReplyTo(null)} /> : null}
      {quote ? <Composer me={me} c={c} quote={quote} onClose={() => setQuote(null)} onPosted={() => setQuote(null)} /> : null}
      {viewer ? (
        <Viewer {...viewer} c={c} onClose={() => setViewer(null)} onReply={() => requireSignIn('reply') && setReplyTo({ post: viewer.post })} onShare={() => openMenu(viewer.post, 'share')} />
      ) : null}
      {menuEl}
    </View>
  );
}

const s = StyleSheet.create({
  page: Platform.OS === 'web' ? { ...StyleSheet.absoluteFillObject } : { flex: 1 },
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingBottom: 4, borderBottomWidth: StyleSheet.hairlineWidth },
  backBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginVertical: 6 },
  barTitle: { fontSize: 20, fontWeight: '700' },
  empty: { paddingHorizontal: 32, paddingVertical: 40, gap: 8 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  emptyBig: { fontSize: 31, lineHeight: 36, fontWeight: '800' },
});
