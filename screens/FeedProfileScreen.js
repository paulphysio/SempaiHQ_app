import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, Pressable, FlatList, Image, ActivityIndicator, Animated, Platform, StyleSheet, useWindowDimensions,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  fetchProfile, fetchTimeline, fetchUserReplies, fetchUserMedia, fetchUserLikes, findUserByName, fetchPinned, APP_URL,
  postImages, displayName, compactCount,
} from '../services/feed';
import {
  useFeed, startFeed, rememberPosts, loadMarks, loadReplyMarks, requireSignIn, toggleMute, toggleBlock,
} from '../services/feedStore';
import * as Clipboard from 'expo-clipboard';
import { useFeedColors, Avatar, CreatorMark, RichText, PostRow, ReplyRow, FollowPill, Tabs } from '../components/feed/FeedKit';
import { Composer, Viewer, Sheet, SheetItem, usePostMenu } from '../components/feed/FeedUI';
import { toast } from '../components/Toast';

/*
 * Someone's Crazy Corner profile, like a profile on X: banner, picture,
 * name, bio, follow counts, and their Posts / Replies / Media / Likes.
 */
const BANNER = 130;
const NAV_CLEAR = (insets) => Math.max(insets.bottom, 8) + 12 + 68 + 8;
const TABS = [['posts', 'Posts'], ['replies', 'Replies'], ['media', 'Media'], ['likes', 'Likes']];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const AnimatedFlatList = Animated.createAnimatedComponent(FlatList);

export default function FeedProfileScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const c = useFeedColors();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const userId = route.params?.userId;
  const colW = Math.min(width, 600);

  const me = useFeed((s) => s.me);
  const followingNow = useFeed((s) => !!s.following[userId]);
  const removed = useFeed((s) => s.removed);
  const [profile, setProfile] = useState(null);
  const [missing, setMissing] = useState(false);
  const followedAtLoad = useRef(null);
  const [tab, setTab] = useState('posts');
  const [pinned, setPinned] = useState(null);
  const [profileMenu, setProfileMenu] = useState(false);
  const myPin = useFeed((s) => s.myPin);
  const isMuted = useFeed((s) => !!s.muted[userId]);
  const isBlocked = useFeed((s) => !!s.blocked[userId]);
  const [data, setData] = useState({}); // tab → { list, ended, loading, failed }
  const [replyTo, setReplyTo] = useState(null);
  const [quote, setQuote] = useState(null);
  const [viewer, setViewer] = useState(null);
  const listRef = useRef(null);

  useEffect(() => { startFeed(); }, []);

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Feed'));
  const openPost = useCallback((post) => {
    rememberPosts([post]);
    navigation.push('FeedPost', { postId: post.id });
  }, [navigation]);
  const openProfile = useCallback((u) => {
    if (!u?.id) return;
    if (u.id === userId) listRef.current?.scrollToOffset?.({ offset: 0, animated: true });
    else navigation.push('FeedProfile', { userId: u.id });
  }, [navigation, userId]);
  const openMention = useCallback(async (name) => {
    const u = await findUserByName(name).catch(() => null);
    if (u) openProfile(u);
    else toast.info(`No one goes by @${name} here.`);
  }, [openProfile]);

  // ── the profile ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!userId) { setMissing(true); return undefined; }
    let alive = true;
    fetchProfile(userId)
      .then((p) => { if (alive) (p ? setProfile(p) : setMissing(true)); })
      .catch(() => alive && setMissing(true));
    return () => { alive = false; };
  }, [userId]);

  // Their pinned post (mine refreshes when I pin / unpin).
  useEffect(() => {
    if (!userId) return undefined;
    let alive = true;
    fetchPinned(userId).then((p) => {
      if (!alive) return;
      if (p) { rememberPosts([p]); loadMarks([p.id]); }
      setPinned(p);
    }).catch(() => {});
    return () => { alive = false; };
  }, [userId, me?.id === userId ? myPin : null]); // eslint-disable-line react-hooks/exhaustive-deps

  const meLoaded = useFeed((s) => s.meLoaded);
  useEffect(() => {
    if (meLoaded && profile && followedAtLoad.current == null) followedAtLoad.current = followingNow;
  }, [meLoaded, profile]); // eslint-disable-line react-hooks/exhaustive-deps
  const followers = profile
    ? Math.max(0, profile.followers + (followedAtLoad.current == null ? 0 : (followingNow ? 1 : 0) - (followedAtLoad.current ? 1 : 0)))
    : 0;

  // ── the tabs ────────────────────────────────────────────────────────────
  const patch = (key, p) => setData((d) => ({ ...d, [key]: { ...(d[key] || {}), ...p } }));
  const loadTab = useCallback(async (key, { more } = {}) => {
    const cur = data[key];
    if (cur?.loading || (more && (cur?.ended || !cur?.list?.length))) return;
    patch(key, { loading: true, failed: false });
    try {
      if (key === 'posts') {
        const before = more ? cur.list[cur.list.length - 1].at : null;
        const { items, ended } = await fetchTimeline({ before, authorIds: [userId] });
        rememberPosts(items.map((it) => it.post));
        loadMarks(items.map((it) => it.post.id));
        const list = more ? [...cur.list, ...items.filter((it) => !cur.list.some((x) => x.post.id === it.post.id))] : items;
        patch(key, { list, ended, loading: false });
      } else if (key === 'replies') {
        const list = await fetchUserReplies(userId);
        rememberPosts(list.map((r) => r.post));
        loadMarks(list.map((r) => r.post.id));
        loadReplyMarks(list);
        patch(key, { list, ended: true, loading: false });
      } else if (key === 'media') {
        const list = await fetchUserMedia(userId);
        rememberPosts(list);
        patch(key, { list, ended: true, loading: false });
      } else {
        const list = await fetchUserLikes(userId);
        rememberPosts(list);
        loadMarks(list.map((p) => p.id));
        patch(key, { list, ended: true, loading: false });
      }
    } catch {
      patch(key, { loading: false, failed: true });
    }
  }, [data, userId]);

  useEffect(() => {
    if (!data[tab]) loadTab(tab);
  }, [tab, userId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!me?.id) return;
    const d = data.posts?.list;
    if (d?.length) loadMarks(d.map((it) => it.post.id));
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const [menuEl, openMenu] = usePostMenu(c, {
    onDeleted: () => setProfile((p) => (p ? { ...p, postsCount: Math.max(0, p.postsCount - 1) } : p)),
    onQuote: (post) => requireSignIn('quote posts') && setQuote(post),
  });

  // ── rows for the list (row 0 is the sticky tab bar) ─────────────────────
  const rows = useMemo(() => {
    const out = [{ key: 'tabs', kind: 'tabs' }];
    const d = data[tab];
    if (!d?.list) return out;
    if (tab === 'posts') {
      if (pinned && !removed[pinned.id]) out.push({ key: `pin${pinned.id}`, kind: 'post', post: pinned, pinned: true });
      d.list.filter((it) => !removed[it.post.id]).forEach((it) => out.push({ key: it.key, kind: 'post', post: it.post, by: it.by }));
    } else if (tab === 'likes') {
      d.list.filter((p) => !removed[p.id]).forEach((p) => out.push({ key: p.id, kind: 'post', post: p }));
    } else if (tab === 'replies') {
      d.list.filter((r) => !removed[r.post.id]).forEach((r) => {
        out.push({ key: `p${r.id}`, kind: 'post', post: r.post, lineBelow: true });
        out.push({ key: r.id, kind: 'reply', reply: r, post: r.post });
      });
    } else {
      const list = d.list.filter((p) => !removed[p.id]);
      for (let i = 0; i < list.length; i += 3) out.push({ key: `m${i}`, kind: 'media', posts: list.slice(i, i + 3) });
    }
    return out;
  }, [data, tab, removed, pinned]);

  const name = profile ? displayName(profile) : '';
  const isMe = !!me?.id && me.id === userId;

  // ── header that fades in once the banner scrolls away ───────────────────
  const scrollY = useRef(new Animated.Value(0)).current;
  const onScroll = useMemo(() => Animated.event([{ nativeEvent: { contentOffset: { y: scrollY } } }], { useNativeDriver: true }), [scrollY]);
  const barOpacity = scrollY.interpolate({ inputRange: [BANNER - 40, BANNER + 10], outputRange: [0, 1], extrapolate: 'clamp' });
  const bannerScale = scrollY.interpolate({ inputRange: [-120, 0], outputRange: [1.6, 1], extrapolate: 'clamp' });

  const header = (
    <View>
      <Animated.View style={{ height: BANNER + top, backgroundColor: c.banner, transform: [{ scale: bannerScale }] }} />
      <View style={s.headBody}>
        <View style={s.avatarRow}>
          <View style={[s.avatarRing, { backgroundColor: c.bg }]}>
            <Avatar user={profile || { id: userId }} size={80} />
          </View>
          <View style={s.buttons}>
            {isMe ? (
              <Pressable onPress={() => navigation.navigate('EditProfile')} style={({ pressed }) => [s.outlinePill, { borderColor: c.border, backgroundColor: pressed ? c.raised : 'transparent' }]} accessibilityRole="button">
                <Text style={[s.outlineText, { color: c.text }]}>Edit profile</Text>
              </Pressable>
            ) : profile ? (
              <>
                <CircleButton c={c} icon="ellipsis-horizontal" label="More" onPress={() => setProfileMenu(true)} />
                <CircleButton c={c} icon="person-circle-outline" label="Full profile" onPress={() => navigation.navigate('Profile', { userId })} />
                <CircleButton c={c} icon="mail-outline" label="Message" onPress={() => requireSignIn('send messages') && navigation.navigate('Chat', { userId })} />
                <FollowPill user={profile} c={c} />
              </>
            ) : null}
          </View>
        </View>
        {profile ? (
          <>
            <View style={s.nameRow}>
              <Text style={[s.name, { color: c.text }]} numberOfLines={1}>{name}</Text>
              <CreatorMark user={profile} c={c} size={15} />
            </View>
            {profile.isWriter || profile.isArtist ? (
              <Text style={[s.role, { color: c.muted }]}>{profile.isWriter ? 'Writer on Sempai HQ' : 'Artist on Sempai HQ'}</Text>
            ) : null}
            {profile.bio ? <RichText text={profile.bio} c={c} onMention={openMention} style={[s.bio, { color: c.text }]} /> : null}
            {profile.joined ? (
              <View style={s.meta}>
                <Ionicons name="calendar-outline" size={16} color={c.muted} />
                <Text style={{ color: c.muted, fontSize: 15 }}>Joined {MONTHS[new Date(profile.joined).getMonth()]} {new Date(profile.joined).getFullYear()}</Text>
              </View>
            ) : null}
            {isBlocked || isMuted ? (
              <View style={[s.notice, { backgroundColor: c.raised }]}>
                <Ionicons name={isBlocked ? 'ban-outline' : 'volume-mute-outline'} size={18} color={c.muted} />
                <Text style={{ color: c.text, fontSize: 14, flex: 1 }}>
                  {isBlocked ? `You blocked @${name}. They can't reply to your posts or message you.` : `You muted @${name}. Their posts are hidden from your timeline.`}
                </Text>
                <Pressable onPress={() => (isBlocked ? toggleBlock(profile) : toggleMute(profile))} accessibilityRole="button">
                  <Text style={{ color: c.accent, fontSize: 14, fontWeight: '700' }}>{isBlocked ? 'Unblock' : 'Unmute'}</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={s.counts}>
              <Text style={{ color: c.muted, fontSize: 15 }}><Text style={{ color: c.text, fontWeight: '700' }}>{compactCount(profile.followingCount)}</Text> Following</Text>
              <Text style={{ color: c.muted, fontSize: 15 }}><Text style={{ color: c.text, fontWeight: '700' }}>{compactCount(followers)}</Text> {followers === 1 ? 'Follower' : 'Followers'}</Text>
            </View>
          </>
        ) : missing ? (
          <View style={{ paddingVertical: 24 }}>
            <Text style={[s.name, { color: c.text }]}>This account doesn't exist</Text>
            <Text style={{ color: c.muted, fontSize: 15, marginTop: 6 }}>Try searching for another.</Text>
          </View>
        ) : (
          <ActivityIndicator style={{ marginVertical: 24 }} color={c.accent} />
        )}
      </View>
    </View>
  );

  const d = data[tab];
  const emptyText = {
    posts: [`@${name} hasn't posted`, 'When they do, their posts will show up here.'],
    replies: [`@${name} hasn't replied yet`, 'When they do, their replies will show up here.'],
    media: [`@${name} hasn't posted media`, 'Once they do, those posts will show up here.'],
    likes: [`@${name} hasn't liked any posts`, 'When they do, those posts will show up here.'],
  }[tab];
  if (isMe && tab === 'posts') emptyText[0] = "You haven't posted yet";

  const renderItem = ({ item }) => {
    if (item.kind === 'tabs') {
      return <Tabs tabs={TABS} value={tab} onChange={(k) => (k === tab ? null : setTab(k))} c={c} style={{ backgroundColor: c.bg }} />;
    }
    if (item.kind === 'media') {
      const cell = (colW - 4) / 3;
      return (
        <View style={{ flexDirection: 'row', gap: 2, marginBottom: 2 }}>
          {item.posts.map((p) => (
            <Pressable key={p.id} onPress={() => openPost(p)} style={{ width: cell, height: cell, backgroundColor: c.raised }} accessibilityRole="imagebutton" accessibilityLabel="Open post">
              <Image source={{ uri: postImages(p)[0] }} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
              {postImages(p).length > 1 ? (
                <View style={s.multi}><Ionicons name="copy-outline" size={14} color="#fff" /></View>
              ) : null}
            </Pressable>
          ))}
        </View>
      );
    }
    if (item.kind === 'reply') {
      return (
        <ReplyRow
          reply={item.reply}
          c={c}
          lineAbove
          replyingTo={item.post.author}
          onAuthor={() => openProfile(item.reply.author)}
          onMention={openMention}
          onReply={() => requireSignIn('reply') && setReplyTo({ post: item.post, reply: item.reply })}
        />
      );
    }
    const { post, by, lineBelow, pinned: isPin } = item;
    return (
      <PostRow
        post={post}
        by={by}
        c={c}
        lineBelow={lineBelow}
        pinned={isPin}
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

  const footer = !d || d.loading ? (
    <ActivityIndicator style={{ marginVertical: 28 }} color={c.accent} />
  ) : d.failed ? (
    <Pressable onPress={() => loadTab(tab)} style={{ padding: 28, alignItems: 'center' }} accessibilityRole="button">
      <Text style={{ color: c.accent, fontSize: 15, fontWeight: '700' }}>Couldn't load. Tap to retry.</Text>
    </Pressable>
  ) : rows.length === 1 && profile ? (
    <View style={s.empty}>
      <Text style={[s.emptyBig, { color: c.text }]}>{emptyText[0]}</Text>
      <Text style={{ color: c.muted, fontSize: 15, lineHeight: 20 }}>{emptyText[1]}</Text>
    </View>
  ) : null;

  return (
    <View style={[s.page, { backgroundColor: c.bg }]}>
      <View style={[s.column, width > 640 && { borderLeftWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, borderColor: c.border }]}>
        <AnimatedFlatList
          ref={listRef}
          data={rows}
          keyExtractor={(r) => r.key}
          renderItem={renderItem}
          ListHeaderComponent={header}
          ListFooterComponent={footer}
          stickyHeaderIndices={[1]}
          onEndReached={() => tab === 'posts' && loadTab('posts', { more: true })}
          onEndReachedThreshold={0.6}
          onScroll={onScroll}
          scrollEventThrottle={16}
          contentContainerStyle={{ paddingBottom: NAV_CLEAR(insets) + 20 }}
          initialNumToRender={8}
          windowSize={11}
        />

        {/* Top bar: back button over the banner; the name fades in once it scrolls away. */}
        <View style={[s.topBar, { paddingTop: top }]} pointerEvents="box-none">
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: c.header, opacity: barOpacity }]} />
          <Pressable onPress={back} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back" style={s.backCircle}>
            <Ionicons name="arrow-back" size={20} color="#fff" />
          </Pressable>
          <Animated.View style={{ marginLeft: 16, flex: 1, opacity: barOpacity }} pointerEvents="none">
            <Text style={[s.barName, { color: c.text }]} numberOfLines={1}>{name}</Text>
            {profile ? <Text style={{ color: c.muted, fontSize: 13 }}>{compactCount(profile.postsCount)} {profile.postsCount === 1 ? 'post' : 'posts'}</Text> : null}
          </Animated.View>
        </View>
      </View>

      {replyTo ? (
        <Composer
          me={me}
          c={c}
          replyTo={replyTo}
          onClose={() => setReplyTo(null)}
          onPosted={() => {
            setReplyTo(null);
            if (isMe) setData((cur) => ({ ...cur, replies: undefined }));
          }}
        />
      ) : null}
      {quote ? <Composer me={me} c={c} quote={quote} onClose={() => setQuote(null)} onPosted={() => setQuote(null)} /> : null}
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
      {profileMenu && profile ? (
        <Sheet c={c} onClose={() => setProfileMenu(false)}>
          <SheetItem c={c} icon={<Ionicons name="link-outline" size={21} color={c.text} />} label="Copy link to profile" onPress={async () => {
            setProfileMenu(false);
            try { await Clipboard.setStringAsync(`${APP_URL}/feed/user/${userId}`); toast.success('Copied to clipboard'); } catch { toast.error("Couldn't copy the link."); }
          }} />
          <SheetItem c={c} icon={<Ionicons name={isMuted ? 'volume-high-outline' : 'volume-mute-outline'} size={21} color={c.text} />} label={`${isMuted ? 'Unmute' : 'Mute'} @${name}`} onPress={() => { setProfileMenu(false); toggleMute(profile); }} />
          <SheetItem c={c} danger={!isBlocked} icon={<Ionicons name="ban-outline" size={21} color={isBlocked ? c.text : '#F4212E'} />} label={`${isBlocked ? 'Unblock' : 'Block'} @${name}`} onPress={() => { setProfileMenu(false); toggleBlock(profile); }} />
        </Sheet>
      ) : null}
    </View>
  );
}

function CircleButton({ c, icon, label, onPress }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={({ pressed }) => [s.circle, { borderColor: c.border, backgroundColor: pressed ? c.raised : 'transparent' }]}>
      <Ionicons name={icon} size={18} color={c.text} />
    </Pressable>
  );
}

const s = StyleSheet.create({
  page: Platform.OS === 'web' ? { ...StyleSheet.absoluteFillObject } : { flex: 1 },
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center', overflow: 'hidden' },
  headBody: { paddingHorizontal: 16, paddingBottom: 12 },
  avatarRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between' },
  avatarRing: { marginTop: -44, padding: 4, borderRadius: 48 },
  buttons: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12 },
  outlinePill: { height: 34, paddingHorizontal: 16, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  outlineText: { fontSize: 15, fontWeight: '700' },
  circle: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
  name: { fontSize: 20, fontWeight: '800', flexShrink: 1 },
  role: { fontSize: 15, marginTop: 1 },
  bio: { fontSize: 15, lineHeight: 20, marginTop: 12 },
  meta: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 12 },
  notice: { flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12, padding: 12, marginTop: 12 },
  counts: { flexDirection: 'row', gap: 20, marginTop: 12 },
  topBar: { position: 'absolute', top: 0, left: 0, right: 0, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingBottom: 6 },
  backCircle: { width: 34, height: 34, borderRadius: 17, backgroundColor: 'rgba(15,20,25,0.75)', alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  barName: { fontSize: 17, fontWeight: '800' },
  empty: { paddingHorizontal: 32, paddingVertical: 40, gap: 8 },
  emptyBig: { fontSize: 31, lineHeight: 36, fontWeight: '800' },
  multi: { position: 'absolute', top: 6, right: 6 },
});
