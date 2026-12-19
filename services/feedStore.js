import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import { supabase } from './supabaseClient';
import {
  currentUserId, fetchMe, fetchFollowing, fetchMyMarks, fetchMyReplyMarks, fetchMyBookmarks,
  setLiked, setReposted, setFollowing, setReplyLiked, setBookmarked, displayName,
  fetchMutes, fetchBlocked, setMuted, setBlocked, markSeen, fetchPinned, setPinned,
} from './feed';
import { toast } from '../components/Toast';

/*
 * Crazy Corner's shared state: who I am, what I liked / reposted / follow,
 * and the latest counts of every post on screen. The timeline, a post's page
 * and a profile all read from here, so a like on one shows on all of them
 * at once (the way X feels).
 */
let state = {
  me: null,
  meLoaded: false,
  liked: {},       // postId → true
  reposted: {},    // postId → true
  bookmarked: {},  // postId → true (private to me)
  following: {},   // userId → true
  muted: {},       // userId → true (their posts hidden from my timelines)
  blocked: {},     // userId → true (shared with chat; they can't reply to me)
  myPin: null,     // id of the post pinned to my profile
  likedReply: {},  // replyId → true
  counts: {},      // postId → { likes_count, shares_count, comments_count }
  replyLikes: {},  // replyId → likes_count
  posts: {},       // postId → post, so a post's page opens instantly
  removed: {},     // postId → true once deleted
};
const listeners = new Set();
function set(patch) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}
const subscribe = (l) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const feedState = () => state;

/** Read a piece of the state; re-renders only when that piece changes. */
export function useFeed(selector) {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

// ── session ─────────────────────────────────────────────────────────────────
let started = null;
async function loadSession() {
  const id = await currentUserId();
  const [profile, follows, mutes, blocks] = await Promise.all([
    id ? fetchMe(id).catch(() => null) : null,
    id ? fetchFollowing(id).catch(() => []) : [],
    id ? fetchMutes(id).catch(() => []) : [],
    id ? fetchBlocked(id).catch(() => []) : [],
  ]);
  const pin = id ? await fetchPinned(id).catch(() => null) : null;
  set({
    me: profile || (id ? { id } : null),
    meLoaded: true,
    following: Object.fromEntries(follows.map((f) => [f, true])),
    muted: Object.fromEntries(mutes.map((f) => [f, true])),
    blocked: Object.fromEntries(blocks.map((f) => [f, true])),
    myPin: pin?.id || null,
    liked: {},
    reposted: {},
    bookmarked: {},
    likedReply: {},
  });
}
export function startFeed() {
  if (started) return started;
  started = loadSession();
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') started = loadSession();
  });
  return started;
}

// ── posts on screen ─────────────────────────────────────────────────────────
const countsOf = (p) => ({
  likes_count: p.likes_count || 0,
  shares_count: p.shares_count || 0,
  comments_count: p.comments_count || 0,
});

/** Remember posts just fetched: their latest counts, and the post itself. */
export function rememberPosts(list) {
  const fresh = (list || []).filter((p) => p && p.id);
  if (!fresh.length) return;
  const posts = { ...state.posts };
  const counts = { ...state.counts };
  for (const p of fresh) {
    posts[p.id] = p;
    counts[p.id] = countsOf(p);
  }
  set({ posts, counts });
}

export const cachedPost = (id) => state.posts[id] || null;

/** The newest copy of a post (e.g. after it was edited). */
export const useLivePost = (post) => useFeed((s) => (post?.id && s.posts[post.id]) || post);

/** Hide posts by people I muted or blocked (timelines, not their own profile). */
export const isHidden = (post, s = state) => !!(post && (s.muted[post.user_id] || s.blocked[post.user_id]));

// Views: posts that came on screen are sent in small batches, once per session.
const seenSent = new Set();
let seenQueue = [];
let seenTimer = null;
export function sawPost(post) {
  const me = state.me?.id;
  if (!me || !post?.id || post.user_id === me || seenSent.has(post.id)) return;
  seenSent.add(post.id);
  seenQueue.push(post.id);
  if (!seenTimer) {
    seenTimer = setTimeout(() => {
      const ids = seenQueue;
      seenQueue = [];
      seenTimer = null;
      markSeen(ids).catch(() => ids.forEach((x) => seenSent.delete(x)));
    }, 2500);
  }
}

/** Which of these posts I liked / reposted. */
export async function loadMarks(postIds) {
  const id = state.me?.id;
  const ids = [...new Set((postIds || []).filter(Boolean))];
  if (!id || !ids.length) return;
  try {
    const [m, b] = await Promise.all([fetchMyMarks(id, ids), fetchMyBookmarks(id, ids).catch(() => ({}))]);
    const liked = { ...state.liked };
    const reposted = { ...state.reposted };
    const bookmarked = { ...state.bookmarked };
    for (const p of ids) {
      liked[p] = !!m.liked[p];
      reposted[p] = !!m.reposted[p];
      bookmarked[p] = !!b[p];
    }
    set({ liked, reposted, bookmarked });
  } catch {}
}

export async function loadReplyMarks(replies) {
  const id = state.me?.id;
  const list = (replies || []).filter((r) => r && r.id);
  if (!list.length) return;
  const replyLikes = { ...state.replyLikes };
  for (const r of list) replyLikes[r.id] = r.likes_count || 0;
  set({ replyLikes });
  if (!id) return;
  try {
    const mine = await fetchMyReplyMarks(id, list.map((r) => r.id));
    const likedReply = { ...state.likedReply };
    for (const r of list) likedReply[r.id] = !!mine[r.id];
    set({ likedReply });
  } catch {}
}

/** A post's live look: my marks and its counts. */
export function usePostState(post) {
  const id = post?.id;
  const liked = useFeed((s) => !!s.liked[id]);
  const reposted = useFeed((s) => !!s.reposted[id]);
  const bookmarked = useFeed((s) => !!s.bookmarked[id]);
  const counts = useFeed((s) => s.counts[id]);
  const c = counts || (post ? countsOf(post) : countsOf({}));
  return { liked, reposted, bookmarked, likes: c.likes_count, reposts: c.shares_count, replies: c.comments_count };
}

export function useReplyState(reply) {
  const id = reply?.id;
  const liked = useFeed((s) => !!s.likedReply[id]);
  const likes = useFeed((s) => s.replyLikes[id]);
  return { liked, likes: likes ?? reply?.likes_count ?? 0 };
}

// ── actions (optimistic, undone if the server says no) ─────────────────────
const busy = {};
function needMe(what) {
  if (state.me?.id) return true;
  toast.info(`Sign in to ${what}.`);
  return false;
}
export const isSignedIn = () => !!state.me?.id;
export const requireSignIn = (what) => needMe(what);

export function tick() {
  if (Platform.OS !== 'web') Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
}

function bump(post, field, d) {
  const cur = state.counts[post.id] || countsOf(post);
  set({ counts: { ...state.counts, [post.id]: { ...cur, [field]: Math.max(0, (cur[field] || 0) + d) } } });
}
export const bumpReplies = (post, d) => post?.id && bump(post, 'comments_count', d);

export async function toggleLike(post) {
  if (!post?.id || !needMe('like posts') || busy[`l${post.id}`]) return;
  busy[`l${post.id}`] = true;
  const on = !state.liked[post.id];
  if (on) tick();
  set({ liked: { ...state.liked, [post.id]: on } });
  bump(post, 'likes_count', on ? 1 : -1);
  try {
    await setLiked(state.me.id, post.id, on);
  } catch {
    set({ liked: { ...state.liked, [post.id]: !on } });
    bump(post, 'likes_count', on ? -1 : 1);
    toast.error("Couldn't save your like. Check your connection.");
  }
  busy[`l${post.id}`] = false;
}

export async function toggleRepost(post) {
  if (!post?.id || !needMe('repost') || busy[`r${post.id}`]) return;
  busy[`r${post.id}`] = true;
  const on = !state.reposted[post.id];
  tick();
  set({ reposted: { ...state.reposted, [post.id]: on } });
  bump(post, 'shares_count', on ? 1 : -1);
  try {
    await setReposted(state.me.id, post.id, on);
  } catch {
    set({ reposted: { ...state.reposted, [post.id]: !on } });
    bump(post, 'shares_count', on ? -1 : 1);
    toast.error("Couldn't repost. Check your connection.");
  }
  busy[`r${post.id}`] = false;
}

export async function toggleBookmark(post) {
  if (!post?.id || !needMe('bookmark posts') || busy[`b${post.id}`]) return;
  busy[`b${post.id}`] = true;
  const on = !state.bookmarked[post.id];
  tick();
  set({ bookmarked: { ...state.bookmarked, [post.id]: on } });
  try {
    await setBookmarked(state.me.id, post.id, on);
    toast.success(on ? 'Added to your Bookmarks' : 'Removed from your Bookmarks');
  } catch {
    set({ bookmarked: { ...state.bookmarked, [post.id]: !on } });
    toast.error("Couldn't save the bookmark.");
  }
  busy[`b${post.id}`] = false;
}

/** Pin a post of mine to my profile (or unpin it). */
export async function togglePin(post) {
  if (!post?.id || !needMe('pin posts')) return;
  const before = state.myPin;
  const on = before !== post.id;
  set({ myPin: on ? post.id : null });
  try {
    await setPinned(state.me.id, on ? post.id : null);
    toast.success(on ? 'Your post was pinned to your profile' : 'Your post was unpinned from your profile');
  } catch {
    set({ myPin: before });
    toast.error("Couldn't update the pin.");
  }
}

export async function toggleMute(user) {
  if (!user?.id || !needMe('mute people') || user.id === state.me.id) return;
  const on = !state.muted[user.id];
  set({ muted: { ...state.muted, [user.id]: on } });
  try {
    await setMuted(state.me.id, user.id, on);
    toast.success(on ? `You muted @${displayName(user)}` : `You unmuted @${displayName(user)}`);
  } catch {
    set({ muted: { ...state.muted, [user.id]: !on } });
    toast.error("Couldn't update. Try again.");
  }
}

export async function toggleBlock(user) {
  if (!user?.id || !needMe('block people') || user.id === state.me.id) return;
  const on = !state.blocked[user.id];
  set({ blocked: { ...state.blocked, [user.id]: on } });
  try {
    await setBlocked(state.me.id, user.id, on);
    if (on && state.following[user.id]) {
      set({ following: { ...state.following, [user.id]: false } });
      setFollowing(state.me.id, user.id, false).catch(() => {});
    }
    toast.success(on ? `You blocked @${displayName(user)}` : `You unblocked @${displayName(user)}`);
  } catch {
    set({ blocked: { ...state.blocked, [user.id]: !on } });
    toast.error("Couldn't update. Try again.");
  }
}

export async function toggleFollow(user) {
  if (!user?.id || !needMe('follow people') || busy[`f${user.id}`]) return false;
  if (user.id === state.me.id) return false;
  busy[`f${user.id}`] = true;
  const on = !state.following[user.id];
  set({ following: { ...state.following, [user.id]: on } });
  let ok = true;
  try {
    await setFollowing(state.me.id, user.id, on);
    if (!on) toast.success(`Unfollowed ${displayName(user)}`);
  } catch {
    ok = false;
    set({ following: { ...state.following, [user.id]: !on } });
    toast.error("Couldn't update. Try again.");
  }
  busy[`f${user.id}`] = false;
  return ok ? on : !on;
}

export async function toggleReplyLike(reply) {
  if (!reply?.id || !needMe('like replies') || busy[`c${reply.id}`]) return;
  busy[`c${reply.id}`] = true;
  const on = !state.likedReply[reply.id];
  if (on) tick();
  const before = state.replyLikes[reply.id] ?? reply.likes_count ?? 0;
  set({
    likedReply: { ...state.likedReply, [reply.id]: on },
    replyLikes: { ...state.replyLikes, [reply.id]: Math.max(0, before + (on ? 1 : -1)) },
  });
  try {
    await setReplyLiked(state.me.id, reply.id, on);
  } catch {
    set({
      likedReply: { ...state.likedReply, [reply.id]: !on },
      replyLikes: { ...state.replyLikes, [reply.id]: before },
    });
    toast.error("Couldn't save your like.");
  }
  busy[`c${reply.id}`] = false;
}

export function markRemoved(postId) {
  set({ removed: { ...state.removed, [postId]: true } });
}
