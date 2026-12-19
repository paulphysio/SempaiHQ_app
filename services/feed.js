import { supabase } from './supabaseClient';
import { readImageBytes } from '../utils/imageUpload';
import { publicName } from '../utils/people';

/*
 * Crazy Corner data. Everything runs as the signed-in person (the database
 * rules check it), and the like / reply / repost counts are kept by the
 * database (migrations/20261202_crazy_corner.sql).
 */
export const FEED_PAGE = 20;
export const POST_MAX = 280;
export const MAX_IMAGES = 4;
export const SITE_URL = 'https://sempaihq.com';

// The quoted post (if any) comes along, small, for the quote card.
const QUOTED =
  'quoted:quoted_post_id(id, user_id, content, image_url, image_urls, gif_url, created_at, ' +
  'author:users!feed_posts_user_id_fkey(id, name, image, isWriter, isArtist))';
const POST_FIELDS =
  'id, user_id, content, image_url, image_urls, gif_url, likes_count, comments_count, shares_count, views_count, created_at, edited_at, edit_count, reply_policy, quoted_post_id, ' +
  'author:users!feed_posts_user_id_fkey(id, name, image, isWriter, isArtist), ' + QUOTED;
// A post's author is named by its exact link: bookmarks and views also join posts to
// users, and without the hint the API can't tell which link is meant (PGRST201).
const POST_AUTHOR = 'author:users!feed_posts_user_id_fkey(id, name, image, isWriter, isArtist)';
const AUTHOR = 'author:users(id, name, image, isWriter, isArtist)';
const REPLY_FIELDS = `id, post_id, user_id, parent_comment_id, content, likes_count, created_at, ${AUTHOR}`;
const REPOST_FIELDS = `id, user_id, created_at, reposter:users(id, name, image, isWriter, isArtist), post:feed_posts(${POST_FIELDS})`;
export const APP_URL = 'https://app.sempaihq.com';

/** The signed-in person's id, or null for guests / expired sessions. */
export async function currentUserId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id || null;
}

export async function fetchMe(userId) {
  if (!userId) return null;
  const { data } = await supabase.from('users').select('id, name, image, isWriter, isArtist').eq('id', userId).maybeSingle();
  return data || null;
}

/** A page of posts, newest first. `before` = created_at of the last post shown. */
export async function fetchPosts({ before = null, authorIds = null } = {}) {
  let q = supabase.from('feed_posts').select(POST_FIELDS).order('created_at', { ascending: false }).limit(FEED_PAGE);
  if (before) q = q.lt('created_at', before);
  if (authorIds) {
    if (!authorIds.length) return [];
    q = q.in('user_id', authorIds);
  }
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

export async function fetchPost(postId) {
  const { data, error } = await supabase.from('feed_posts').select(POST_FIELDS).eq('id', postId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Which of these posts I liked / reposted. */
export async function fetchMyMarks(userId, postIds) {
  if (!userId || !postIds.length) return { liked: {}, reposted: {} };
  const [likes, shares] = await Promise.all([
    supabase.from('feed_post_likes').select('post_id').eq('user_id', userId).in('post_id', postIds),
    supabase.from('feed_shares').select('post_id').eq('user_id', userId).in('post_id', postIds),
  ]);
  const toMap = (rows) => Object.fromEntries((rows || []).map((r) => [r.post_id, true]));
  return { liked: toMap(likes.data), reposted: toMap(shares.data) };
}

export async function fetchFollowing(userId) {
  if (!userId) return [];
  const { data } = await supabase.from('feed_follows').select('following_id').eq('follower_id', userId);
  return (data || []).map((r) => r.following_id);
}

const ignoreDuplicate = (error) => (error && error.code !== '23505' ? error : null);

export async function setLiked(userId, postId, on) {
  const { error } = on
    ? await supabase.from('feed_post_likes').insert({ post_id: postId, user_id: userId })
    : await supabase.from('feed_post_likes').delete().eq('post_id', postId).eq('user_id', userId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}

export async function setReposted(userId, postId, on) {
  const { error } = on
    ? await supabase.from('feed_shares').insert({ post_id: postId, user_id: userId })
    : await supabase.from('feed_shares').delete().eq('post_id', postId).eq('user_id', userId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}

export async function setFollowing(userId, otherId, on) {
  const { error } = on
    ? await supabase.from('feed_follows').insert({ follower_id: userId, following_id: otherId })
    : await supabase.from('feed_follows').delete().eq('follower_id', userId).eq('following_id', otherId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}

/** Uploads already-shrunk photos ({uri}) and creates the post; quotedId makes it a quote post. */
export async function createPost(userId, { content, images = [], quotedId = null, replyPolicy = 'everyone' }) {
  const urls = [];
  for (let i = 0; i < images.length; i++) {
    const path = `${userId}/${Date.now()}-${i}.jpg`;
    const { error } = await supabase.storage
      .from('feed-images')
      .upload(path, await readImageBytes(images[i].uri), { contentType: 'image/jpeg', upsert: false });
    if (error) throw new Error(`Picture upload failed: ${error.message}`);
    urls.push(supabase.storage.from('feed-images').getPublicUrl(path).data.publicUrl);
  }
  const { data, error } = await supabase
    .from('feed_posts')
    .insert({ user_id: userId, content: content.trim(), image_urls: urls.length ? urls : null, ...(quotedId ? { quoted_post_id: quotedId } : {}), ...(replyPolicy !== 'everyone' ? { reply_policy: replyPolicy } : {}) })
    .select(POST_FIELDS)
    .single();
  if (error) throw error;
  return data;
}

export async function deletePost(postId) {
  const { error } = await supabase.from('feed_posts').delete().eq('id', postId);
  if (error) throw error;
}

export async function fetchReplies(postId) {
  const { data, error } = await supabase.from('feed_comments').select(REPLY_FIELDS).eq('post_id', postId).order('created_at', { ascending: true });
  if (error) throw error;
  return data || [];
}

export async function addReply(userId, postId, content, parentId = null) {
  const row = { post_id: postId, user_id: userId, content: content.trim() };
  if (parentId) row.parent_comment_id = parentId;
  const { data, error } = await supabase
    .from('feed_comments')
    .insert(row)
    .select(REPLY_FIELDS)
    .single();
  if (error) throw error;
  return data;
}

export async function deleteReply(replyId) {
  const { error } = await supabase.from('feed_comments').delete().eq('id', replyId);
  if (error) throw error;
}

/** Reposts, newest first (who reposted + the post). */
export async function fetchReposts({ before = null, userIds = null, limit = FEED_PAGE } = {}) {
  if (userIds && !userIds.length) return [];
  let q = supabase.from('feed_shares').select(REPOST_FIELDS).order('created_at', { ascending: false }).limit(limit);
  if (before) q = q.lt('created_at', before);
  if (userIds) q = q.in('user_id', userIds);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).filter((r) => r.post);
}

/*
 * A page of the timeline: posts and reposts mixed by time, X style. Each item
 * is { key, at, post, by } — `by` is who reposted it. A post shows once (its
 * newest appearance). `before` = the `at` of the last item shown.
 */
export async function fetchTimeline({ before = null, authorIds = null } = {}) {
  const [posts, reposts] = await Promise.all([
    fetchPosts({ before, authorIds }),
    fetchReposts({ before, userIds: authorIds }).catch(() => []),
  ]);
  const items = [
    ...posts.map((p) => ({ key: p.id, at: p.created_at, post: p, by: null })),
    ...reposts.map((r) => ({ key: `r${r.id}`, at: r.created_at, post: r.post, by: r.reposter || { id: r.user_id } })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  const seen = new Set();
  const page = [];
  for (const it of items) {
    if (seen.has(it.post.id)) continue;
    seen.add(it.post.id);
    page.push(it);
    if (page.length >= FEED_PAGE) break;
  }
  return { items: page, ended: posts.length < FEED_PAGE && reposts.length < FEED_PAGE };
}

/** Posts newer than `since` by other people — for the "new posts" pill. */
export async function fetchNewSince(since, { authorIds = null, notBy = null } = {}) {
  if (!since || (authorIds && !authorIds.length)) return [];
  let q = supabase.from('feed_posts').select(`id, user_id, created_at, ${POST_AUTHOR}`).gt('created_at', since).order('created_at', { ascending: false }).limit(10);
  if (authorIds) q = q.in('user_id', authorIds);
  if (notBy) q = q.neq('user_id', notBy);
  const { data } = await q;
  return data || [];
}

/** Someone's Crazy Corner profile: name, bio, when they joined, follow counts. */
export async function fetchProfile(userId) {
  const head = (q) => q.then((r) => r.count || 0, () => 0);
  const soft = (q) => q.then((r) => r, () => ({}));
  const [u, bio, joined, followers, following, posts] = await Promise.all([
    supabase.from('users').select('id, name, image, isWriter, isArtist').eq('id', userId).maybeSingle(),
    soft(supabase.from('writer_profiles').select('bio').eq('user_id', userId).maybeSingle()),
    soft(supabase.from('users').select('created_at').eq('id', userId).maybeSingle()),
    head(supabase.from('feed_follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', userId)),
    head(supabase.from('feed_follows').select('following_id', { count: 'exact', head: true }).eq('follower_id', userId)),
    head(supabase.from('feed_posts').select('id', { count: 'exact', head: true }).eq('user_id', userId)),
  ]);
  if (u.error) throw u.error;
  if (!u.data) return null;
  return {
    ...u.data,
    bio: bio?.data?.bio || '',
    joined: joined?.data?.created_at || null,
    followers,
    followingCount: following,
    postsCount: posts,
  };
}

/** Their replies, each with the post it answers. */
export async function fetchUserReplies(userId, limit = 40) {
  const { data, error } = await supabase
    .from('feed_comments')
    .select(`${REPLY_FIELDS}, post:feed_posts(${POST_FIELDS})`)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []).filter((r) => r.post);
}

/** Their posts with pictures. */
export async function fetchUserMedia(userId, limit = 60) {
  const { data, error } = await supabase
    .from('feed_posts')
    .select(POST_FIELDS)
    .eq('user_id', userId)
    .or('image_urls.not.is.null,image_url.not.is.null,gif_url.not.is.null')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []).filter((p) => postImages(p).length);
}

/** Posts they liked, newest like first. */
export async function fetchUserLikes(userId, limit = 40) {
  const sel = () => supabase.from('feed_post_likes').select(`post_id, post:feed_posts(${POST_FIELDS})`).eq('user_id', userId).limit(limit);
  let { data, error } = await sel().order('created_at', { ascending: false });
  if (error) ({ data, error } = await sel());
  if (error) throw error;
  return (data || []).map((r) => r.post).filter(Boolean);
}

/** Which of these replies I liked. */
export async function fetchMyReplyMarks(userId, replyIds) {
  if (!userId || !replyIds.length) return {};
  const { data } = await supabase.from('feed_comment_likes').select('comment_id').eq('user_id', userId).in('comment_id', replyIds);
  return Object.fromEntries((data || []).map((r) => [r.comment_id, true]));
}

export async function setReplyLiked(userId, replyId, on) {
  const { error } = on
    ? await supabase.from('feed_comment_likes').insert({ comment_id: replyId, user_id: userId })
    : await supabase.from('feed_comment_likes').delete().eq('comment_id', replyId).eq('user_id', userId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}

/** Which of these posts I bookmarked. */
export async function fetchMyBookmarks(userId, postIds) {
  if (!userId || !postIds.length) return {};
  const { data, error } = await supabase.from('feed_bookmarks').select('post_id').eq('user_id', userId).in('post_id', postIds);
  if (error) return {};
  return Object.fromEntries((data || []).map((r) => [r.post_id, true]));
}

export async function setBookmarked(userId, postId, on) {
  const { error } = on
    ? await supabase.from('feed_bookmarks').insert({ user_id: userId, post_id: postId })
    : await supabase.from('feed_bookmarks').delete().eq('user_id', userId).eq('post_id', postId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}

/** My bookmarks, newest first (only I can see them). */
export async function fetchBookmarks(userId, limit = 60) {
  if (!userId) return [];
  const { data, error } = await supabase
    .from('feed_bookmarks')
    .select(`created_at, post:feed_posts(${POST_FIELDS})`)
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return (data || []).map((r) => r.post).filter(Boolean);
}

/** Posts that quote this one, newest first. */
export async function fetchQuotes(postId, limit = 60) {
  const { data, error } = await supabase
    .from('feed_posts')
    .select(POST_FIELDS)
    .eq('quoted_post_id', postId)
    .order('created_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

export async function countQuotes(postId) {
  const { count } = await supabase.from('feed_posts').select('id', { count: 'exact', head: true }).eq('quoted_post_id', postId);
  return count || 0;
}

/** People whose username starts with this (for the @ suggestions while typing). */
export async function searchPeople(prefix, limit = 5) {
  const p = String(prefix || '').replace(/[\\%_]/g, '\\$&');
  if (!p) return [];
  const { data } = await supabase.from('users').select('id, name, image, isWriter, isArtist').ilike('name', `${p}%`).not('name', 'is', null).limit(limit);
  return data || [];
}

/** Edit a post's words (within an hour of posting, up to 5 times — the database checks). */
export async function editPost(postId, content) {
  const { data, error } = await supabase.from('feed_posts').update({ content: content.trim() }).eq('id', postId).select(POST_FIELDS).single();
  if (error) throw error;
  return data;
}
export const EDIT_WINDOW_MS = 60 * 60 * 1000;
export const canEdit = (post) => !!post && Date.now() - new Date(post.created_at).getTime() < EDIT_WINDOW_MS && (post.edit_count || 0) < 5;

/** Change who can reply: 'everyone' | 'following' | 'mentioned'. */
export async function setReplyPolicy(postId, policy) {
  const { error } = await supabase.from('feed_posts').update({ reply_policy: policy }).eq('id', postId);
  if (error) throw error;
}
export const REPLY_POLICIES = [
  ['everyone', 'Everyone', 'earth'],
  ['following', 'Accounts you follow', 'people-outline'],
  ['mentioned', 'Only accounts you mention', 'at'],
];

/** Count these posts as seen by me (each person counts once per post). */
export async function markSeen(postIds) {
  if (!postIds?.length) return;
  await supabase.rpc('feed_saw_posts', { p_ids: postIds.slice(0, 50) });
}

/** Someone's pinned post (or null). */
export async function fetchPinned(userId) {
  const { data } = await supabase.from('feed_pins').select(`post:feed_posts(${POST_FIELDS})`).eq('user_id', userId).maybeSingle();
  return data?.post || null;
}
export async function setPinned(userId, postId) {
  const { error } = postId
    ? await supabase.from('feed_pins').upsert({ user_id: userId, post_id: postId, pinned_at: new Date().toISOString() }, { onConflict: 'user_id' })
    : await supabase.from('feed_pins').delete().eq('user_id', userId);
  if (error) throw error;
}

/** People I muted / blocked (blocks are the app's one list, shared with chat). */
export async function fetchMutes(userId) {
  if (!userId) return [];
  const { data } = await supabase.from('feed_mutes').select('muted_id').eq('user_id', userId);
  return (data || []).map((r) => r.muted_id);
}
export async function setMuted(userId, otherId, on) {
  const { error } = on
    ? await supabase.from('feed_mutes').insert({ user_id: userId, muted_id: otherId })
    : await supabase.from('feed_mutes').delete().eq('user_id', userId).eq('muted_id', otherId);
  const e = ignoreDuplicate(error);
  if (e) throw e;
}
export async function fetchBlocked(userId) {
  if (!userId) return [];
  const { data } = await supabase.from('chat_blocks').select('blocked_id').eq('user_id', userId);
  return (data || []).map((r) => r.blocked_id);
}
export async function setBlocked(userId, otherId, on) {
  const { error } = on
    ? await supabase.from('chat_blocks').upsert({ user_id: userId, blocked_id: otherId }, { onConflict: 'user_id,blocked_id' })
    : await supabase.from('chat_blocks').delete().eq('user_id', userId).eq('blocked_id', otherId);
  if (error) throw error;
}

/** Report a post or a reply to the admins. */
export async function reportContent(userId, { post, reply, reason }) {
  const item = reply || post;
  const { error } = await supabase.from('chat_reports').insert({
    reporter_id: userId,
    scope: reply ? 'reply' : 'post',
    message_id: String(item.id),
    reported_user: item.user_id || null,
    reason: String(reason || '').slice(0, 500),
    content_snapshot: String(item.content || '').slice(0, 2000),
  });
  if (error) throw error;
}
export const REPORT_REASONS = [
  'Hate or harassment',
  'Spam',
  'Scam or fraud',
  'Violent or graphic content',
  'Sexual content',
  'Self-harm',
  'Something else',
];

/** Who liked / reposted a post (newest first when the table records it). */
const PERSON = 'person:users(id, name, image, isWriter, isArtist)';
export async function fetchLikers(postId, limit = 100) {
  const sel = () => supabase.from('feed_post_likes').select(`user_id, ${PERSON}`).eq('post_id', postId).limit(limit);
  let { data, error } = await sel().order('created_at', { ascending: false });
  if (error) ({ data, error } = await sel());
  if (error) throw error;
  return (data || []).map((r) => r.person || { id: r.user_id });
}
export async function fetchReposters(postId, limit = 100) {
  const { data, error } = await supabase.from('feed_shares').select(`user_id, created_at, ${PERSON}`).eq('post_id', postId).order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return (data || []).map((r) => r.person || { id: r.user_id });
}

/** Search posts by words or a #tag, newest first. */
export async function searchPosts(query, limit = 40) {
  const q = String(query || '').trim().replace(/[\\%_]/g, '\\$&');
  if (!q) return [];
  const { data, error } = await supabase.from('feed_posts').select(POST_FIELDS).ilike('content', `%${q}%`).order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return data || [];
}

/** People whose username contains the words. */
export async function searchUsers(query, limit = 20) {
  const q = String(query || '').trim().replace(/^@/, '').replace(/[\\%_]/g, '\\$&');
  if (!q) return [];
  const { data } = await supabase.from('users').select('id, name, image, isWriter, isArtist').ilike('name', `%${q}%`).not('name', 'is', null).limit(limit);
  return data || [];
}

/** Hashtags used most in the last week's posts: [{ tag, count }]. */
export async function fetchTrending(limit = 10) {
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const { data } = await supabase.from('feed_posts').select('content').gte('created_at', since).ilike('content', '%#%').limit(500);
  const counts = {};
  for (const r of data || []) {
    const seen = new Set();
    for (const m of String(r.content || '').match(/#[A-Za-z0-9_]{2,50}/g) || []) {
      const t = m.toLowerCase();
      if (seen.has(t)) continue;
      seen.add(t);
      counts[t] = (counts[t] || { tag: m, count: 0 });
      counts[t].count += 1;
    }
  }
  return Object.values(counts).sort((a, b) => b.count - a.count).slice(0, limit);
}

/** Find a person by their username (for @mentions). */
export async function findUserByName(name) {
  const { data } = await supabase.from('users').select('id, name, image, isWriter, isArtist').ilike('name', String(name).replace(/[\\%_]/g, '\\$&')).limit(1);
  return data?.[0] || null;
}

/** Link to a post on the web app (opens the post's page). */
export const postUrl = (postId) => `${APP_URL}/feed/post/${postId}`;

/** Pictures of a post, old (image_url) and new (image_urls) style. */
export const postImages = (p) => {
  const list = Array.isArray(p?.image_urls) ? p.image_urls.filter(Boolean) : [];
  if (!list.length && p?.image_url) list.push(p.image_url);
  if (p?.gif_url) list.push(p.gif_url);
  return list.slice(0, MAX_IMAGES);
};

/*
 * Posting to X without X's paid API: X's own "share" page opens with the text
 * filled in (in the X app if installed) and the person taps Post there.
 */
export function xShareUrl(text, url = `${SITE_URL}/feed`) {
  const room = 280 - 24 - 1; // X counts any link as 23–24 characters
  const body = text.length > room ? `${text.slice(0, room - 1).trimEnd()}…` : text;
  return `https://x.com/intent/post?text=${encodeURIComponent(body)}&url=${encodeURIComponent(url)}`;
}

/** Display name: the person's username — never a wallet address. */
export const displayName = (u) => publicName(u);

/** X-style time: now · 5m · 3h · 2d · Nov 5 · Nov 5, 2025 */
export function shortTime(iso) {
  const d = new Date(iso);
  const s = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d`;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const base = `${months[d.getMonth()]} ${d.getDate()}`;
  return d.getFullYear() === new Date().getFullYear() ? base : `${base}, ${d.getFullYear()}`;
}

export const compactCount = (n) => {
  const v = Number(n) || 0;
  if (v < 1000) return String(v);
  if (v < 1e6) return `${(v / 1000).toFixed(v < 1e4 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(v / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
};
