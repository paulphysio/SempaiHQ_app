import React, { useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Image, Pressable, Animated, Easing, Linking, StyleSheet } from 'react-native';
import { Ionicons, FontAwesome5 } from '@expo/vector-icons';
import { useNavigation } from '@react-navigation/native';
import { useTheme } from '../../context/ThemeContext';
import { displayName, shortTime, compactCount, postImages } from '../../services/feed';
import {
  usePostState, useReplyState, useFeed, useLivePost, sawPost, toggleLike, toggleRepost, toggleReplyLike, toggleFollow, toggleBookmark,
} from '../../services/feedStore';

/*
 * Crazy Corner, built to look and feel like X: X's own colours, sizes and
 * spacing, with X's blue swapped for our orange. Likes stay X's pink and
 * reposts X's green, as on X.
 */
export const ORANGE = '#F36316';           // where X uses its blue
export const LIKE_PINK = '#F91880';
export const REPOST_GREEN = '#00BA7C';
export const DANGER_RED = '#F4212E';
export const LIKE_ORANGE = ORANGE;         // older name, still imported in places

export function useFeedColors() {
  const { isDark } = useTheme();
  return useMemo(() => (isDark
    ? {
        isDark, bg: '#000000', raised: '#16181C', pressed: '#080808', text: '#E7E9EA', muted: '#71767B', border: '#2F3336',
        accent: ORANGE, accentSoft: 'rgba(243,99,22,0.14)', like: LIKE_PINK, likeSoft: 'rgba(249,24,128,0.14)',
        repost: REPOST_GREEN, repostSoft: 'rgba(0,186,124,0.14)', scrim: 'rgba(91,112,131,0.4)',
        input: '#000000', chip: '#202327', banner: '#333639', header: 'rgba(0,0,0,0.85)',
        solid: '#EFF3F4', solidText: '#0F1419', // X's "Follow" button: light on dark
      }
    : {
        isDark, bg: '#FFFFFF', raised: '#F7F9F9', pressed: '#F7F9F9', text: '#0F1419', muted: '#536471', border: '#EFF3F4',
        accent: ORANGE, accentSoft: 'rgba(243,99,22,0.10)', like: LIKE_PINK, likeSoft: 'rgba(249,24,128,0.10)',
        repost: REPOST_GREEN, repostSoft: 'rgba(0,186,124,0.10)', scrim: 'rgba(0,0,0,0.4)',
        input: '#FFFFFF', chip: '#EFF3F4', banner: '#CFD9DE', header: 'rgba(255,255,255,0.85)',
        solid: '#0F1419', solidText: '#FFFFFF',
      }), [isDark]);
}

const AVATAR_TINTS = ['#F36316', '#7C5CFF', '#00BA7C', '#1D9BF0', '#F91880', '#FFAD1F'];

/** Profile picture, or a coloured initial when there isn't one. */
export function Avatar({ user, size = 40, onPress, ring }) {
  const name = displayName(user);
  const tint = AVATAR_TINTS[(name.charCodeAt(0) || 0) % AVATAR_TINTS.length];
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [user?.image]);
  const ringStyle = ring ? { borderWidth: ring.width, borderColor: ring.color } : null;
  const body = user?.image && !broken ? (
    <Image
      source={{ uri: user.image }}
      onError={() => setBroken(true)}
      style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#2F3336' }, ringStyle]}
    />
  ) : (
    <View style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: tint, alignItems: 'center', justifyContent: 'center' }, ringStyle]}>
      <Text style={{ color: '#fff', fontWeight: '800', fontSize: size * 0.42 }}>{name.charAt(0).toUpperCase()}</Text>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${name}'s profile`} hitSlop={4}>
      {body}
    </Pressable>
  );
}

/** Small mark after a writer's / artist's name (where X puts its check mark). */
export function CreatorMark({ user, c, size = 12 }) {
  if (user?.isWriter) return <FontAwesome5 name="feather-alt" size={size} color={c.accent} style={{ marginLeft: 4 }} accessibilityLabel="Writer" />;
  if (user?.isArtist) return <FontAwesome5 name="palette" size={size} color={c.accent} style={{ marginLeft: 4 }} accessibilityLabel="Artist" />;
  return null;
}

/** Name · time, X style. */
export function Byline({ user, time, c, onPressName, big }) {
  return (
    <View style={k.byline}>
      <Pressable onPress={onPressName} disabled={!onPressName} style={k.nameWrap} hitSlop={4}>
        <Text style={[k.name, { color: c.text, fontSize: big ? 16 : 15 }]} numberOfLines={1}>{displayName(user)}</Text>
        <CreatorMark user={user} c={c} />
      </Pressable>
      {time ? <Text style={[k.time, { color: c.muted }]} numberOfLines={1}>{' · '}{shortTime(time)}</Text> : null}
    </View>
  );
}

/*
 * Post text with links, @mentions and #tags in orange (X's blue), the way X
 * shows them. Links open; mentions open that person's profile.
 */
const TOKENS = /(https?:\/\/[^\s]*[^\s.,!?;:)'"]|www\.[^\s]*[^\s.,!?;:)'"]|@[A-Za-z0-9_]{2,30}|#[A-Za-z0-9_]{2,50})/g;
const shortLink = (u) => {
  const t = u.replace(/^https?:\/\//, '').replace(/^www\./, '');
  return t.length > 30 ? `${t.slice(0, 29)}…` : t;
};
export function RichText({ text, style, c, onMention, numberOfLines }) {
  const navigation = useNavigation();
  if (!text) return null;
  const parts = String(text).split(TOKENS);
  return (
    <Text style={style} numberOfLines={numberOfLines}>
      {parts.map((p, i) => {
        if (!p) return null;
        if (i % 2 === 0) return p;
        if (p[0] === '@') {
          return (
            <Text key={i} style={{ color: c.accent }} onPress={onMention ? () => onMention(p.slice(1)) : undefined} suppressHighlighting>
              {p}
            </Text>
          );
        }
        if (p[0] === '#') {
          return (
            <Text key={i} style={{ color: c.accent }} onPress={() => navigation.push('FeedSearch', { q: p })} suppressHighlighting accessibilityRole="link">
              {p}
            </Text>
          );
        }
        const url = p.startsWith('www.') ? `https://${p}` : p;
        return (
          <Text key={i} style={{ color: c.accent }} onPress={() => Linking.openURL(url).catch(() => {})} suppressHighlighting accessibilityRole="link">
            {shortLink(p)}
          </Text>
        );
      })}
    </Text>
  );
}

/** One picture keeps its shape (within X's limits); 2–4 fill X's grid. */
export function MediaGrid({ urls, c, onOpen, tall }) {
  const [ratio, setRatio] = useState(16 / 10);
  if (!urls?.length) return null;
  const n = urls.length;
  const H = tall ? 300 : 230;
  const cell = (u, i, style, onLoad) => (
    <Pressable key={u + i} onPress={() => onOpen?.(i)} style={[{ backgroundColor: c.raised, overflow: 'hidden' }, style]} accessibilityRole="imagebutton" accessibilityLabel={`Picture ${i + 1} of ${n}`}>
      <Image source={{ uri: u }} style={{ width: '100%', height: '100%' }} resizeMode="cover" onLoad={onLoad} />
    </Pressable>
  );
  const gap = 2;
  if (n === 1) {
    const onLoad = (e) => {
      const src = e?.nativeEvent?.source;
      if (src?.width && src?.height) setRatio(Math.max(0.75, Math.min(1.91, src.width / src.height)));
    };
    return (
      <View style={[k.media, { borderColor: c.border, aspectRatio: ratio, maxHeight: tall ? 520 : 420 }]}>
        {cell(urls[0], 0, { flex: 1 }, onLoad)}
      </View>
    );
  }
  return (
    <View style={[k.media, { borderColor: c.border, height: H }]}>
      {n === 2 ? (
        <View style={{ flex: 1, flexDirection: 'row', gap }}>{urls.map((u, i) => cell(u, i, { flex: 1 }))}</View>
      ) : null}
      {n === 3 ? (
        <View style={{ flex: 1, flexDirection: 'row', gap }}>
          {cell(urls[0], 0, { flex: 1 })}
          <View style={{ flex: 1, gap }}>{cell(urls[1], 1, { flex: 1 })}{cell(urls[2], 2, { flex: 1 })}</View>
        </View>
      ) : null}
      {n >= 4 ? (
        <View style={{ flex: 1, gap }}>
          <View style={{ flex: 1, flexDirection: 'row', gap }}>{cell(urls[0], 0, { flex: 1 })}{cell(urls[1], 1, { flex: 1 })}</View>
          <View style={{ flex: 1, flexDirection: 'row', gap }}>{cell(urls[2], 2, { flex: 1 })}{cell(urls[3], 3, { flex: 1 })}</View>
        </View>
      ) : null}
    </View>
  );
}

/** A count that rolls up or down when it changes, like X's. */
function RollingCount({ value, color }) {
  const [shown, setShown] = useState(value);
  const [prev, setPrev] = useState(null);
  const y = useRef(new Animated.Value(1)).current;
  const dir = useRef(1);
  useEffect(() => {
    if (value === shown) return;
    dir.current = value > shown ? 1 : -1;
    setPrev(shown);
    setShown(value);
    y.setValue(0);
    Animated.timing(y, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start(() => setPrev(null));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  const label = (v) => (v > 0 ? compactCount(v) : '');
  const H = 16;
  return (
    <View style={[k.countBox, { height: H }]}>
      {prev != null ? (
        <Animated.Text style={[k.count, { color, position: 'absolute', left: 0, transform: [{ translateY: y.interpolate({ inputRange: [0, 1], outputRange: [0, -H * dir.current] }) }] }]}>
          {label(prev)}
        </Animated.Text>
      ) : null}
      <Animated.Text style={[k.count, { color, transform: [{ translateY: y.interpolate({ inputRange: [0, 1], outputRange: [H * dir.current, 0] }) }] }]}>
        {label(shown)}
      </Animated.Text>
    </View>
  );
}

/** The heart: pops, with a ring and a burst of dots, when liked. */
const DOTS = [0, 1, 2, 3, 4, 5, 6];
function Heart({ on, c, size = 19 }) {
  const pop = useRef(new Animated.Value(1)).current;
  const burst = useRef(new Animated.Value(1)).current;
  const was = useRef(on);
  useEffect(() => {
    if (on && !was.current) {
      pop.setValue(0.2);
      burst.setValue(0);
      Animated.parallel([
        Animated.spring(pop, { toValue: 1, friction: 3.2, tension: 170, useNativeDriver: true }),
        Animated.timing(burst, { toValue: 1, duration: 520, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      ]).start();
    }
    was.current = on;
  }, [on, pop, burst]);
  const ringScale = burst.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.3, 1.1, 1.25] });
  const ringOpacity = burst.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0.55, 0] });
  return (
    <View style={k.iconBox}>
      <Animated.View pointerEvents="none" style={[k.ring, { borderColor: c.like, opacity: ringOpacity, transform: [{ scale: ringScale }] }]} />
      {DOTS.map((d) => {
        const a = (d / DOTS.length) * Math.PI * 2 - Math.PI / 2;
        const dist = burst.interpolate({ inputRange: [0, 1], outputRange: [6, 19] });
        return (
          <Animated.View
            key={d}
            pointerEvents="none"
            style={[
              k.dot,
              {
                backgroundColor: d % 2 ? c.like : '#FFAD1F',
                opacity: burst.interpolate({ inputRange: [0, 0.2, 0.8, 1], outputRange: [0, 1, 0.8, 0] }),
                transform: [
                  { translateX: Animated.multiply(dist, Math.cos(a)) },
                  { translateY: Animated.multiply(dist, Math.sin(a)) },
                  { scale: burst.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] }) },
                ],
              },
            ]}
          />
        );
      })}
      <Animated.View style={{ transform: [{ scale: pop }] }}>
        <Ionicons name={on ? 'heart' : 'heart-outline'} size={size} color={on ? c.like : c.muted} />
      </Animated.View>
    </View>
  );
}

/** One action: icon in a circle that lights up in its colour on press, plus count. */
function Action({ icon, on, tone, soft, count, label, onPress, c, children, size = 19 }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: !!on }} hitSlop={6} style={k.action}>
      {({ pressed, hovered }) => {
        const lit = pressed || hovered;
        const color = on || lit ? tone : c.muted;
        return (
          <>
            <View style={[k.iconCircle, lit && { backgroundColor: soft }]}>
              {children ? React.cloneElement(children, { lit }) : <Ionicons name={icon} size={size} color={color} />}
            </View>
            {count != null ? <RollingCount value={count} color={color} /> : null}
          </>
        );
      }}
    </Pressable>
  );
}

/** Reply · Repost · Like · Share for a post, wired to the shared state. */
/*
 * Reply · Repost · Like · Bookmark · Share for a post, wired to the shared
 * state. onRepost (when given) opens X's Repost / Quote menu instead of
 * reposting straight away.
 */
export function ActionBar({ post, c, onReply, onShare, onRepost, spread, big }) {
  const st = usePostState(post);
  const size = big ? 22 : 19;
  return (
    <View style={[k.actions, spread && k.actionsSpread]}>
      <Action icon="chatbubble-outline" tone={c.accent} soft={c.accentSoft} count={big ? null : st.replies} label={`Reply, ${st.replies} replies`} onPress={onReply} c={c} size={size} />
      <Action icon="repeat" on={st.reposted} tone={c.repost} soft={c.repostSoft} count={big ? null : st.reposts} label={st.reposted ? 'Undo repost' : 'Repost'} onPress={onRepost ? () => onRepost(post) : () => toggleRepost(post)} c={c} size={size + 2} />
      <Action on={st.liked} tone={c.like} soft={c.likeSoft} count={big ? null : st.likes} label={st.liked ? 'Unlike' : 'Like'} onPress={() => toggleLike(post)} c={c}>
        <HeartLit on={st.liked} c={c} size={size} />
      </Action>
      {!big && !spread ? (
        <Action icon="stats-chart-outline" tone={c.accent} soft={c.accentSoft} count={post.views_count || 0} label={`${post.views_count || 0} views`} c={c} size={size - 3} />
      ) : null}
      <View style={k.endPair}>
        <Action icon={st.bookmarked ? 'bookmark' : 'bookmark-outline'} on={st.bookmarked} tone={c.accent} soft={c.accentSoft} label={st.bookmarked ? 'Remove bookmark' : 'Bookmark'} onPress={() => toggleBookmark(post)} c={c} size={size - 1} />
        <Action icon="share-outline" tone={c.accent} soft={c.accentSoft} label="Share" onPress={onShare} c={c} size={size} />
      </View>
    </View>
  );
}
// The heart turns pink while pressed, like the other icons do.
function HeartLit({ on, c, size, lit }) {
  return <Heart on={on} c={lit && !on ? { ...c, muted: c.like } : c} size={size} />;
}

/** Reply · Like for a reply. */
export function ReplyActions({ reply, c, onReply, replyCount }) {
  const st = useReplyState(reply);
  return (
    <View style={[k.actions, { paddingRight: 0, justifyContent: 'flex-start', gap: 28 }]}>
      <Action icon="chatbubble-outline" tone={c.accent} soft={c.accentSoft} count={replyCount || 0} label="Reply" onPress={onReply} c={c} />
      <Action on={st.liked} tone={c.like} soft={c.likeSoft} count={st.likes} label={st.liked ? 'Unlike' : 'Like'} onPress={() => toggleReplyLike(reply)} c={c}>
        <HeartLit on={st.liked} c={c} size={19} />
      </Action>
    </View>
  );
}

/** "Follow" / "Following" pill, X style (hover "Following" → "Unfollow"). */
export function FollowPill({ user, c, small }) {
  const me = useFeed((s) => s.me?.id);
  const on = useFeed((s) => !!s.following[user?.id]);
  if (!user?.id || user.id === me) return null;
  return (
    <Pressable
      onPress={() => toggleFollow(user)}
      accessibilityRole="button"
      accessibilityLabel={on ? `Unfollow ${displayName(user)}` : `Follow ${displayName(user)}`}
      style={({ pressed }) => [
        k.follow,
        small && k.followSmall,
        on ? { borderWidth: 1, borderColor: c.border, backgroundColor: 'transparent' } : { backgroundColor: c.solid },
        pressed && { opacity: 0.8 },
      ]}
    >
      {({ hovered }) => (
        <Text style={[k.followText, { color: on ? (hovered ? DANGER_RED : c.text) : c.solidText }]}>
          {on ? (hovered ? 'Unfollow' : 'Following') : 'Follow'}
        </Text>
      )}
    </Pressable>
  );
}

/** X's tab row: equal tabs, a rounded orange bar under the chosen one, as wide as its word. */
export function Tabs({ tabs, value, onChange, c, style }) {
  return (
    <View style={[k.tabs, { borderBottomColor: c.border }, style]}>
      {tabs.map(([key, label]) => {
        const on = value === key;
        return (
          <Pressable
            key={key}
            onPress={() => onChange(key)}
            style={({ pressed, hovered }) => [k.tab, (pressed || hovered) && { backgroundColor: c.isDark ? 'rgba(231,233,234,0.1)' : 'rgba(15,20,25,0.1)' }]}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
          >
            <View>
              <Text style={[k.tabText, { color: on ? c.text : c.muted, fontWeight: on ? '700' : '500' }]}>{label}</Text>
              <View style={[k.tabBar, { backgroundColor: on ? c.accent : 'transparent' }]} />
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

/*
 * A post in a list. `by` = who reposted it (shows "Name reposted" above).
 * lineAbove / lineBelow draw X's thread line through the avatar column.
 */
/** The small boxed post inside a quote post (X's quote card). */
export function QuoteCard({ quoted, c, onPress, missing }) {
  if (missing || !quoted) {
    return (
      <View style={[k.quote, { borderColor: c.border, backgroundColor: c.raised }]}>
        <Text style={{ color: c.muted, fontSize: 15, padding: 12 }}>This post is unavailable.</Text>
      </View>
    );
  }
  const imgs = postImages(quoted);
  return (
    <Pressable onPress={onPress} disabled={!onPress} style={({ pressed, hovered }) => [k.quote, { borderColor: c.border, backgroundColor: pressed || hovered ? c.raised : 'transparent' }]} accessibilityRole="button" accessibilityLabel={`Quoted post by ${displayName(quoted.author)}`}>
      <View style={{ padding: 12, paddingBottom: quoted.content ? 12 : 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Avatar user={quoted.author} size={20} />
          <Byline user={quoted.author} time={quoted.created_at} c={c} />
        </View>
        {quoted.content ? <RichText text={quoted.content} c={c} numberOfLines={imgs.length ? 3 : 6} style={[k.text, { color: c.text, marginTop: 4 }]} /> : null}
      </View>
      {imgs.length ? (
        <View style={{ height: 160, flexDirection: 'row', gap: 2 }}>
          {imgs.slice(0, 2).map((u, i) => <Image key={u + i} source={{ uri: u }} style={{ flex: 1, height: '100%' }} resizeMode="cover" />)}
        </View>
      ) : null}
    </Pressable>
  );
}

export function PostRow({ post: given, by, pinned, c, onOpen, onAuthor, onMore, onImage, onReply, onShare, onRepost, onQuoted, onMention, onReposter, lineAbove, lineBelow, replyingTo }) {
  const post = useLivePost(given);
  useEffect(() => { sawPost(post); }, [post?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const imgs = postImages(post);
  const me = useFeed((s) => s.me?.id);
  return (
    <Pressable onPress={onOpen} style={({ pressed, hovered }) => [k.row, { borderBottomColor: c.border, borderBottomWidth: lineBelow ? 0 : StyleSheet.hairlineWidth, backgroundColor: pressed || hovered ? c.raised : c.bg }]}>
      {pinned ? (
        <View style={k.context}>
          <View style={k.contextIcon}><Ionicons name="pin" size={14} color={c.muted} /></View>
          <Text style={[k.contextText, { color: c.muted }]}>Pinned</Text>
        </View>
      ) : null}
      {by ? (
        <Pressable onPress={onReposter} disabled={!onReposter} style={k.context} hitSlop={4}>
          <View style={k.contextIcon}><Ionicons name="repeat" size={15} color={c.muted} /></View>
          <Text style={[k.contextText, { color: c.muted }]} numberOfLines={1}>
            {by.id && by.id === me ? 'You reposted' : `${displayName(by)} reposted`}
          </Text>
        </Pressable>
      ) : null}
      <View style={k.rowMain}>
        <View style={k.gutter}>
          <View style={[k.lineTop, lineAbove && { backgroundColor: c.border }]} />
          <Avatar user={post.author} size={40} onPress={onAuthor} />
          {lineBelow ? <View style={[k.lineBelow, { backgroundColor: c.border }]} /> : null}
        </View>
        <View style={k.rowBody}>
          <View style={k.rowTop}>
            <Byline user={post.author} time={post.created_at} c={c} onPressName={onAuthor} />
            {onMore ? (
              <Pressable onPress={onMore} hitSlop={10} accessibilityRole="button" accessibilityLabel="More options" style={k.more}>
                {({ pressed, hovered }) => (
                  <View style={[k.moreCircle, (pressed || hovered) && { backgroundColor: c.accentSoft }]}>
                    <Ionicons name="ellipsis-horizontal" size={17} color={pressed || hovered ? c.accent : c.muted} />
                  </View>
                )}
              </Pressable>
            ) : null}
          </View>
          {replyingTo ? (
            <Text style={[k.replyingTo, { color: c.muted }]} numberOfLines={1}>
              Replying to <Text style={{ color: c.accent }}>@{displayName(replyingTo)}</Text>
            </Text>
          ) : null}
          {post.content ? <RichText text={post.content} c={c} onMention={onMention} style={[k.text, { color: c.text }]} /> : null}
          {post.edited_at ? (
            <View style={k.edited}><Ionicons name="pencil" size={12} color={c.muted} /><Text style={{ color: c.muted, fontSize: 13 }}>Edited</Text></View>
          ) : null}
          <MediaGrid urls={imgs} c={c} onOpen={onImage} />
          {post.quoted_post_id ? <QuoteCard quoted={post.quoted} missing={!post.quoted} c={c} onPress={post.quoted && onQuoted ? () => onQuoted(post.quoted) : undefined} /> : null}
          <ActionBar post={post} c={c} onReply={onReply} onShare={onShare} onRepost={onRepost} />
        </View>
      </View>
    </Pressable>
  );
}

/** A reply on a post's page (or in someone's Replies tab). */
export function ReplyRow({ reply, c, replyingTo, childCount, onAuthor, onReply, onMore, onMention, lineAbove, lineBelow }) {
  return (
    <View style={[k.row, { borderBottomColor: c.border, borderBottomWidth: lineBelow ? 0 : StyleSheet.hairlineWidth }]}>
      <View style={k.rowMain}>
        <View style={k.gutter}>
          <View style={[k.lineTop, lineAbove && { backgroundColor: c.border }]} />
          <Avatar user={reply.author} size={40} onPress={onAuthor} />
          {lineBelow ? <View style={[k.lineBelow, { backgroundColor: c.border }]} /> : null}
        </View>
        <View style={k.rowBody}>
          <View style={k.rowTop}>
            <Byline user={reply.author} time={reply.created_at} c={c} onPressName={onAuthor} />
            {onMore ? (
              <Pressable onPress={onMore} hitSlop={10} accessibilityRole="button" accessibilityLabel="More options" style={k.more}>
                <View style={k.moreCircle}><Ionicons name="ellipsis-horizontal" size={17} color={c.muted} /></View>
              </Pressable>
            ) : null}
          </View>
          {replyingTo ? (
            <Text style={[k.replyingTo, { color: c.muted }]} numberOfLines={1}>
              Replying to <Text style={{ color: c.accent }}>@{displayName(replyingTo)}</Text>
            </Text>
          ) : null}
          <RichText text={reply.content} c={c} onMention={onMention} style={[k.text, { color: c.text }]} />
          <ReplyActions reply={reply} c={c} onReply={onReply} replyCount={childCount} />
        </View>
      </View>
    </View>
  );
}

const k = StyleSheet.create({
  row: { paddingHorizontal: 16 },
  context: { flexDirection: 'row', alignItems: 'center', paddingTop: 10, marginBottom: -6 },
  contextIcon: { width: 40, alignItems: 'flex-end', paddingRight: 2 },
  contextText: { fontSize: 13, fontWeight: '700', marginLeft: 10, flexShrink: 1 },
  rowMain: { flexDirection: 'row', gap: 10 },
  gutter: { width: 40, alignItems: 'center' },
  lineTop: { width: 2, height: 12 },
  lineBelow: { width: 2, flex: 1, marginTop: 4 },
  rowBody: { flex: 1, minWidth: 0, paddingTop: 12, paddingBottom: 2 },
  rowTop: { flexDirection: 'row', alignItems: 'center', minHeight: 20 },
  byline: { flex: 1, flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  nameWrap: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0 },
  name: { fontWeight: '700', flexShrink: 1 },
  time: { fontSize: 15, flexShrink: 0 },
  more: { marginLeft: 6, marginVertical: -8 },
  moreCircle: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginRight: -8 },
  replyingTo: { fontSize: 15, marginTop: 1 },
  text: { fontSize: 15, lineHeight: 20, marginTop: 1 },
  media: { marginTop: 12, borderRadius: 16, overflow: 'hidden', borderWidth: StyleSheet.hairlineWidth, width: '100%' },
  actions: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 4, marginLeft: -8, paddingRight: 8 },
  actionsSpread: { justifyContent: 'space-around', marginLeft: 0, paddingRight: 0, marginTop: 0 },
  action: { flexDirection: 'row', alignItems: 'center', minHeight: 36 },
  edited: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 },
  endPair: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  quote: { marginTop: 12, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  iconCircle: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  iconBox: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', width: 30, height: 30, borderRadius: 15, borderWidth: 2 },
  dot: { position: 'absolute', width: 4, height: 4, borderRadius: 2 },
  countBox: { overflow: 'hidden', minWidth: 16, marginLeft: -2 },
  count: { fontSize: 13, lineHeight: 16 },
  follow: { height: 34, paddingHorizontal: 16, borderRadius: 17, alignItems: 'center', justifyContent: 'center', minWidth: 78 },
  followSmall: { height: 30, paddingHorizontal: 14, minWidth: 0 },
  followText: { fontSize: 14, fontWeight: '700' },
  tabs: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tab: { flex: 1, alignItems: 'center', paddingTop: 14 },
  tabText: { fontSize: 15, paddingBottom: 12, paddingHorizontal: 2 },
  tabBar: { height: 4, borderRadius: 2 },
});
