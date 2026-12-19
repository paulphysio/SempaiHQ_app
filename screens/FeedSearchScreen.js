import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, FlatList, Image, ActivityIndicator, Platform, StyleSheet, useWindowDimensions,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { searchPosts, searchUsers, fetchTrending, findUserByName, postImages, displayName, compactCount } from '../services/feed';
import { useFeed, startFeed, rememberPosts, loadMarks, requireSignIn, isHidden } from '../services/feedStore';
import { useFeedColors, PostRow, Avatar, CreatorMark, FollowPill, Tabs } from '../components/feed/FeedKit';
import { Composer, Viewer, usePostMenu } from '../components/feed/FeedUI';
import { toast } from '../components/Toast';

/*
 * Explore / search, like X: trending #tags when empty; with a search,
 * Top / Latest / People / Media.  params: { q? } — tapping a #tag opens this.
 */
const NAV_CLEAR = (insets) => Math.max(insets.bottom, 8) + 12 + 68 + 8;
const TABS = [['top', 'Top'], ['latest', 'Latest'], ['people', 'People'], ['media', 'Media']];

export default function FeedSearchScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const c = useFeedColors();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const colW = Math.min(width, 600);

  const me = useFeed((s) => s.me);
  const muted = useFeed((s) => s.muted);
  const blocked = useFeed((s) => s.blocked);
  const [input, setInput] = useState(route.params?.q || '');
  const [query, setQuery] = useState(route.params?.q || '');
  const [tab, setTab] = useState('top');
  const [posts, setPosts] = useState(null);
  const [people, setPeople] = useState(null);
  const [trending, setTrending] = useState(null);
  const [replyTo, setReplyTo] = useState(null);
  const [quote, setQuote] = useState(null);
  const [viewer, setViewer] = useState(null);
  const inputRef = useRef(null);

  useEffect(() => { startFeed(); }, []);
  useEffect(() => {
    if (route.params?.q && route.params.q !== query) { setInput(route.params.q); setQuery(route.params.q); }
  }, [route.params?.q]); // eslint-disable-line react-hooks/exhaustive-deps

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Feed'));
  const openPost = useCallback((p) => { rememberPosts([p]); navigation.push('FeedPost', { postId: p.id }); }, [navigation]);
  const openProfile = useCallback((u) => u?.id && navigation.push('FeedProfile', { userId: u.id }), [navigation]);
  const openMention = useCallback(async (name) => {
    const u = await findUserByName(name).catch(() => null);
    if (u) openProfile(u);
    else toast.info(`No one goes by @${name} here.`);
  }, [openProfile]);

  useEffect(() => {
    if (query) return;
    fetchTrending().then(setTrending).catch(() => setTrending([]));
  }, [query]);

  useEffect(() => {
    if (!query) { setPosts(null); setPeople(null); return undefined; }
    let alive = true;
    setPosts(null);
    setPeople(null);
    searchPosts(query).then((list) => {
      if (!alive) return;
      rememberPosts(list);
      loadMarks(list.map((p) => p.id));
      setPosts(list);
    }).catch(() => alive && setPosts([]));
    searchUsers(query).then((list) => alive && setPeople(list)).catch(() => alive && setPeople([]));
    return () => { alive = false; };
  }, [query]);

  const submit = () => {
    const q = input.trim();
    setQuery(q);
    navigation.setParams({ q: q || undefined });
  };
  const searchFor = (q) => { setInput(q); setQuery(q); setTab('top'); navigation.setParams({ q }); };

  const [menuEl, openMenu] = usePostMenu(c, { onQuote: (p) => requireSignIn('quote posts') && setQuote(p) });

  const visiblePosts = useMemo(() => (posts || []).filter((p) => !isHidden(p, { muted, blocked })), [posts, muted, blocked]);
  const rows = useMemo(() => {
    if (!query) return [];
    if (tab === 'people') return (people || []).map((p) => ({ key: p.id, kind: 'person', person: p }));
    if (tab === 'media') {
      const list = visiblePosts.filter((p) => postImages(p).length);
      const out = [];
      for (let i = 0; i < list.length; i += 3) out.push({ key: `m${i}`, kind: 'media', posts: list.slice(i, i + 3) });
      return out;
    }
    const list = tab === 'top'
      ? [...visiblePosts].sort((a, b) => (b.likes_count + 2 * b.shares_count + b.comments_count) - (a.likes_count + 2 * a.shares_count + a.comments_count))
      : visiblePosts;
    const out = list.map((p) => ({ key: p.id, kind: 'post', post: p }));
    // "Top" starts with a few matching people, as on X
    if (tab === 'top' && people?.length) out.unshift({ key: 'ppl', kind: 'people', people: people.slice(0, 3) });
    return out;
  }, [query, tab, people, visiblePosts]);

  const loading = query && (tab === 'people' ? people == null : posts == null);

  const personRow = (p) => (
    <Pressable key={p.id} onPress={() => openProfile(p)} style={({ pressed, hovered }) => [s.person, (pressed || hovered) && { backgroundColor: c.raised }]} accessibilityRole="button">
      <Avatar user={p} size={40} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>{displayName(p)}</Text>
          <CreatorMark user={p} c={c} />
        </View>
        <Text style={{ color: c.muted, fontSize: 15 }} numberOfLines={1}>@{displayName(p)}</Text>
      </View>
      <FollowPill user={p} c={c} small />
    </Pressable>
  );

  const renderItem = ({ item }) => {
    if (item.kind === 'person') return personRow(item.person);
    if (item.kind === 'people') {
      return (
        <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border }}>
          <Text style={[s.section, { color: c.text }]}>People</Text>
          {item.people.map(personRow)}
          <Pressable onPress={() => setTab('people')} style={{ paddingHorizontal: 16, paddingVertical: 14 }} accessibilityRole="button">
            <Text style={{ color: c.accent, fontSize: 15 }}>View all</Text>
          </Pressable>
        </View>
      );
    }
    if (item.kind === 'media') {
      const cell = (colW - 4) / 3;
      return (
        <View style={{ flexDirection: 'row', gap: 2, marginBottom: 2 }}>
          {item.posts.map((p) => (
            <Pressable key={p.id} onPress={() => openPost(p)} style={{ width: cell, height: cell, backgroundColor: c.raised }} accessibilityRole="imagebutton" accessibilityLabel="Open post">
              <Image source={{ uri: postImages(p)[0] }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            </Pressable>
          ))}
        </View>
      );
    }
    const { post } = item;
    return (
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
    );
  };

  const explore = (
    <View>
      <Text style={[s.heading, { color: c.text }]}>Trending in Crazy Corner</Text>
      {trending == null ? <ActivityIndicator style={{ marginTop: 20 }} color={c.accent} /> : trending.length === 0 ? (
        <Text style={{ color: c.muted, fontSize: 15, paddingHorizontal: 16, paddingVertical: 12 }}>No #tags used this week yet. Start one in a post.</Text>
      ) : trending.map((t, i) => (
        <Pressable key={t.tag} onPress={() => searchFor(t.tag)} style={({ pressed, hovered }) => [s.trend, (pressed || hovered) && { backgroundColor: c.raised }]} accessibilityRole="button">
          <Text style={{ color: c.muted, fontSize: 13 }}>{i + 1} · Trending this week</Text>
          <Text style={{ color: c.text, fontSize: 15, fontWeight: '700', marginTop: 2 }}>{t.tag}</Text>
          <Text style={{ color: c.muted, fontSize: 13, marginTop: 2 }}>{compactCount(t.count)} {t.count === 1 ? 'post' : 'posts'}</Text>
        </Pressable>
      ))}
    </View>
  );

  const empty = !query ? explore : loading ? (
    <ActivityIndicator style={{ marginTop: 40 }} color={c.accent} size="large" />
  ) : (
    <View style={s.empty}>
      <Text style={[s.emptyBig, { color: c.text }]}>No results for “{query}”</Text>
      <Text style={{ color: c.muted, fontSize: 15, lineHeight: 20 }}>Try searching for something else, or check your spelling.</Text>
    </View>
  );

  return (
    <View style={[s.page, { backgroundColor: c.bg }]}>
      <View style={s.column}>
        <View style={[s.bar, { paddingTop: top + 6, backgroundColor: c.bg }]}>
          <Pressable onPress={back} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back" style={s.backBtn}>
            <Ionicons name="arrow-back" size={22} color={c.text} />
          </Pressable>
          <View style={[s.searchBox, { backgroundColor: c.chip }]}>
            <Ionicons name="search" size={17} color={c.muted} />
            <TextInput
              ref={inputRef}
              value={input}
              onChangeText={setInput}
              onSubmitEditing={submit}
              placeholder="Search"
              placeholderTextColor={c.muted}
              returnKeyType="search"
              autoFocus={!route.params?.q}
              autoCapitalize="none"
              style={[s.searchInput, { color: c.text }]}
            />
            {input ? (
              <Pressable onPress={() => { setInput(''); setQuery(''); navigation.setParams({ q: undefined }); inputRef.current?.focus(); }} hitSlop={8} accessibilityRole="button" accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={18} color={c.accent} />
              </Pressable>
            ) : null}
          </View>
        </View>
        {query ? <Tabs tabs={TABS} value={tab} onChange={setTab} c={c} /> : <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: c.border }} />}
        <FlatList
          data={rows}
          keyExtractor={(r) => r.key}
          renderItem={renderItem}
          ListEmptyComponent={empty}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ paddingBottom: NAV_CLEAR(insets) + 20, flexGrow: 1 }}
          initialNumToRender={8}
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
  bar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 8, paddingBottom: 8 },
  backBtn: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  searchBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, borderRadius: 20, paddingHorizontal: 14, marginRight: 8 },
  searchInput: { flex: 1, fontSize: 15, paddingVertical: 0, ...Platform.select({ web: { outlineStyle: 'none' } }) },
  heading: { fontSize: 20, fontWeight: '800', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 },
  section: { fontSize: 20, fontWeight: '800', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  trend: { paddingHorizontal: 16, paddingVertical: 12 },
  person: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  empty: { paddingHorizontal: 32, paddingVertical: 40, gap: 8 },
  emptyBig: { fontSize: 31, lineHeight: 36, fontWeight: '800' },
});
