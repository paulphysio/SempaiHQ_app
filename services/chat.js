import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabaseClient';
import { readImageBytes } from '../utils/imageUpload';

/*
 * Chat data. Everything runs as the signed-in person; the database decides
 * who can read / write (migrations/20261205_chat.sql, 20261208_chat_reactions.sql,
 * 20261218_chat_whatsapp.sql).
 *   Community = public.messages (everyone)
 *   Private   = public.private_messages between two accounts
 * Media files live in chat-files (services/chatMedia.js); rows keep text only.
 */
export const PAGE = 40;
const PEOPLE = 'id, name, image, isWriter, isArtist';
const MEDIA_COLS = 'media_url, media_type, media_path, media_thumb, media_meta, media_gone_at, deleted_at, link_preview, poll, forwarded';
const GROUP_COLS = `id, user_id, content, parent_id, created_at, edited_at, mentions, ${MEDIA_COLS}`;
const DM_COLS = `id, sender_id, recipient_id, content, parent_id, created_at, edited_at, read_at, delivered_at, media_received_at, expires_at, ${MEDIA_COLS}`;
// before the 20261218 migration runs: the old columns only
const GROUP_COLS_OLD = 'id, user_id, content, media_url, parent_id, created_at, edited_at';
const DM_COLS_OLD = 'id, sender_id, recipient_id, content, media_url, parent_id, created_at, edited_at, read_at';
let legacy = false;
const missingColumn = (e) => e && (e.code === '42703' || /column .* does not exist/i.test(e.message || ''));

export async function myId() {
  const { data } = await supabase.auth.getSession();
  return data?.session?.user?.id || null;
}

/** 'group', or the two account ids in order: one key per private chat. */
export const pairKey = (a, b) => (a < b ? `${a}:${b}` : `${b}:${a}`);
export const chatKeyOf = (chat, me) => (chat.type === 'group' ? 'group' : pairKey(me, chat.userId));
export const scopeOf = (chat) => (chat.type === 'group' ? 'group' : 'dm');

export async function fetchPeople(ids) {
  const list = [...new Set((ids || []).filter(Boolean))];
  if (!list.length) return {};
  const { data } = await supabase.from('users').select(PEOPLE).in('id', list);
  return Object.fromEntries((data || []).map((u) => [u.id, u]));
}

export async function searchPeople(q, me) {
  const term = (q || '').trim();
  if (term.length < 2) return [];
  const { data } = await supabase
    .from('users')
    .select(PEOPLE)
    .ilike('name', `%${term.replace(/[%_]/g, '')}%`)
    .limit(20);
  return (data || []).filter((u) => u.id !== me);
}

/** Conversation list (see chat_inbox in the migration for the columns). */
export async function fetchInbox() {
  const { data, error } = await supabase.rpc('chat_inbox');
  if (error) throw error;
  return data || [];
}

/** Last community message (for the Community row). */
export async function fetchCommunityPreview() {
  const { data } = await supabase
    .from('messages')
    .select(legacy ? 'content, media_url, created_at, user_id' : 'content, media_url, media_type, deleted_at, poll, created_at, user_id')
    .order('created_at', { ascending: false })
    .limit(1);
  return data?.[0] || null;
}

const norm = (m, kind) => ({
  id: m.id,
  kind,
  authorId: kind === 'group' ? m.user_id : m.sender_id,
  recipientId: kind === 'dm' ? m.recipient_id : null,
  content: m.content || '',
  media: m.media_url || null,
  mediaType: m.media_type || (m.media_url ? 'image' : null),
  mediaPath: m.media_path || null,
  mediaThumb: m.media_thumb || null,
  mediaMeta: m.media_meta || null,
  mediaGoneAt: m.media_gone_at || null,
  deletedAt: m.deleted_at || null,
  linkPreview: m.link_preview || null,
  poll: m.poll || null,
  forwarded: !!m.forwarded,
  mentions: m.mentions || null,
  parentId: m.parent_id || null,
  createdAt: m.created_at,
  editedAt: m.edited_at || null,
  readAt: m.read_at || null,
  deliveredAt: m.delivered_at || null,
  expiresAt: m.expires_at || null,
});
export { norm as normMessage };

const pairFilter = (me, other) => `and(sender_id.eq.${me},recipient_id.eq.${other}),and(sender_id.eq.${other},recipient_id.eq.${me})`;

function baseQuery(chat, me, cols) {
  return chat.type === 'group'
    ? supabase.from('messages').select(cols || (legacy ? GROUP_COLS_OLD : GROUP_COLS))
    : supabase.from('private_messages').select(cols || (legacy ? DM_COLS_OLD : DM_COLS)).or(pairFilter(me, chat.userId));
}

/** Older-first page of messages. before = createdAt of the oldest one shown. */
export async function fetchMessages(chat, { before = null, me = null } = {}) {
  const run = () => {
    let q = baseQuery(chat, me).order('created_at', { ascending: false }).limit(PAGE);
    if (before) q = q.lt('created_at', before);
    return q;
  };
  let { data, error } = await run();
  if (error && missingColumn(error) && !legacy) { legacy = true; ({ data, error } = await run()); }
  if (error) throw error;
  return (data || []).map((m) => norm(m, chat.type)).reverse();
}

export async function fetchOne(chat, me, id) {
  const { data } = await baseQuery(chat, me).eq('id', id).maybeSingle();
  return data ? norm(data, chat.type) : null;
}

/** From the message I want to jump to up to now (so the list joins up). */
export async function fetchUntil(chat, me, createdAt) {
  const { data, error } = await baseQuery(chat, me).gte('created_at', createdAt).order('created_at', { ascending: true }).limit(400);
  if (error) throw error;
  return (data || []).map((m) => norm(m, chat.type));
}

/*
 * Send. Fields: content, media (a public link: GIF library), mediaType, mediaPath,
 * mediaThumb, mediaMeta, parentId, linkPreview, poll, forwarded, mentions.
 */
export async function sendMessage(chat, f) {
  const body = { content: (f.content || '').trim() || null, parent_id: f.parentId || null };
  if (f.media) body.media_url = f.media;
  if (!legacy) {
    if (f.mediaType) body.media_type = f.mediaType;
    if (f.mediaPath) body.media_path = f.mediaPath;
    if (f.mediaThumb) body.media_thumb = f.mediaThumb;
    if (f.mediaMeta) body.media_meta = f.mediaMeta;
    if (f.linkPreview) body.link_preview = f.linkPreview;
    if (f.poll) body.poll = f.poll;
    if (f.forwarded) body.forwarded = true;
    if (chat.type === 'group' && f.mentions?.length) body.mentions = f.mentions;
  }
  const res = chat.type === 'group'
    ? await supabase.from('messages').insert(body).select(legacy ? GROUP_COLS_OLD : GROUP_COLS).single()
    : await supabase.from('private_messages').insert({ ...body, recipient_id: chat.userId }).select(legacy ? DM_COLS_OLD : DM_COLS).single();
  if (res.error) {
    if (/can't message this person/i.test(res.error.message || '')) throw new Error("You can't message this person.");
    throw res.error;
  }
  return norm(res.data, chat.type);
}

export async function editMessage(chat, id, content) {
  const table = chat.type === 'group' ? 'messages' : 'private_messages';
  const { error } = await supabase.from(table).update({ content: content.trim() }).eq('id', id);
  if (error) throw error;
}

/** Delete for everyone: the row stays as "This message was deleted"; its file is swept. */
export async function deleteForEveryone(chat, id) {
  const table = chat.type === 'group' ? 'messages' : 'private_messages';
  if (legacy) {
    const { error } = await supabase.from(table).delete().eq('id', id);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from(table).update({ deleted_at: new Date().toISOString() }).eq('id', id);
  if (error) throw error;
}
export const deleteMessage = deleteForEveryone;

/** Delete for me: hidden on all my devices. */
export async function hideForMe(chat, me, ids) {
  const key = chatKeyOf(chat, me);
  const rows = ids.map((id) => ({ user_id: me, scope: scopeOf(chat), message_id: String(id), chat_key: key }));
  const { error } = await supabase.from('chat_hidden').upsert(rows, { onConflict: 'user_id,scope,message_id' });
  if (error) throw error;
}
export async function fetchHidden(chat, me) {
  const { data } = await supabase.from('chat_hidden').select('message_id').eq('user_id', me).eq('chat_key', chatKeyOf(chat, me)).limit(5000);
  return new Set((data || []).map((r) => r.message_id));
}

export async function markRead(otherId) {
  if (!otherId) return;
  try { await supabase.rpc('chat_mark_read', { p_other: otherId }); } catch { /* best effort */ }
}
/** Everything waiting for me has reached my phone (✓✓ for the senders). */
let lastDelivered = 0;
export async function markDelivered() {
  if (Date.now() - lastDelivered < 20000) return;
  lastDelivered = Date.now();
  try { await supabase.rpc('chat_mark_delivered'); } catch {}
}

/** Older photos (before chat-files): public bucket. Kept for the GIF picker's uploads. */
export async function uploadPhoto(me, photo) {
  const path = `${me}/${Date.now()}.jpg`;
  const { error } = await supabase.storage
    .from('chat-media')
    .upload(path, await readImageBytes(photo.uri), { contentType: 'image/jpeg', upsert: false });
  if (error) throw new Error(`Photo upload failed: ${error.message}`);
  return supabase.storage.from('chat-media').getPublicUrl(path).data.publicUrl;
}

export async function searchGifs(q) {
  let query = supabase.from('gifs').select('id, url, title').limit(30);
  if (q?.trim()) query = query.ilike('title', `%${q.trim()}%`);
  const { data } = await query;
  return (data || []).filter((g) => g.url);
}

/** Find text in this chat (newest first). */
export async function searchMessages(chat, me, term) {
  const t = (term || '').trim().replace(/[%_,()]/g, ' ');
  if (t.length < 2) return [];
  let q = baseQuery(chat, me).ilike('content', `%${t}%`).order('created_at', { ascending: false }).limit(60);
  if (!legacy) q = q.is('deleted_at', null);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).map((m) => norm(m, chat.type));
}

/** Media / documents / links shared in this chat. kind = 'media' | 'docs' | 'links' */
export async function fetchShared(chat, me, kind) {
  let q = baseQuery(chat, me).order('created_at', { ascending: false }).limit(120);
  if (kind === 'media') q = legacy ? q.not('media_url', 'is', null) : q.in('media_type', ['image', 'gif', 'video']);
  else if (kind === 'docs') q = q.eq('media_type', 'file');
  else q = q.ilike('content', '%http%');
  if (!legacy) q = q.is('deleted_at', null);
  const { data, error } = await q;
  if (error) throw error;
  return (data || []).map((m) => norm(m, chat.type));
}

/*
 * Live updates for one conversation: new / edited / deleted messages, plus
 * "typing…" (a broadcast nobody stores). Returns { stop, typing() }.
 */
export function watchChat(chat, me, { onInsert, onUpdate, onDelete, onTyping, onPin }) {
  const key = chat.type === 'group' ? 'group' : [me, chat.userId].sort().join(':');
  const table = chat.type === 'group' ? 'messages' : 'private_messages';
  const mine = (row) => chat.type === 'group'
    || (row.sender_id === me && row.recipient_id === chat.userId)
    || (row.sender_id === chat.userId && row.recipient_id === me);
  let ch = supabase
    .channel(`chat:${key}:${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table }, (p) => { if (mine(p.new)) onInsert?.(norm(p.new, chat.type)); })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table }, (p) => { if (mine(p.new)) onUpdate?.(norm(p.new, chat.type)); })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table }, (p) => { if (p.old?.id) onDelete?.(p.old.id); });
  ch = ch.subscribe();
  // pins on their own channel: a problem there must never stop messages arriving
  const chatKey = chatKeyOf(chat, me);
  const pinCh = onPin
    ? supabase
        .channel(`pins:${key}:${Math.random().toString(36).slice(2, 8)}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_pins' }, (p) => {
          const row = p.eventType === 'DELETE' ? p.old : p.new;
          if (row?.chat_key === chatKey) onPin(p.eventType === 'DELETE' ? null : row.message_id || null);
        })
        .subscribe()
    : null;
  const typingCh = supabase.channel(`typing:${key}`, { config: { broadcast: { self: false } } })
    .on('broadcast', { event: 'typing' }, (p) => onTyping?.(p.payload?.userId))
    .subscribe();
  let last = 0;
  return {
    typing: () => {
      const now = Date.now();
      if (now - last < 2500) return;
      last = now;
      typingCh.send({ type: 'broadcast', event: 'typing', payload: { userId: me } }).catch(() => {});
    },
    stop: () => { supabase.removeChannel(ch); supabase.removeChannel(typingCh); if (pinCh) supabase.removeChannel(pinCh); },
  };
}

// ─── reactions (migrations/20261208_chat_reactions.sql) ───────────────────────
export const QUICK_REACTIONS = ['❤️', '😂', '😮', '😢', '🔥', '👍'];
export const MORE_REACTIONS = ['🙏', '👏', '🎉', '💯', '😍', '🥹', '😭', '😡', '🤯', '🤔', '👀', '✨', '💀', '🫡', '🤝', '🥳', '😎', '😅', '💔', '✅'];

/** { [messageId]: { [userId]: emoji } } for these messages. */
export async function fetchReactions(chat, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return {};
  const out = {};
  for (let i = 0; i < list.length; i += 100) {
    const { data } = await supabase
      .from('chat_reactions')
      .select('message_id, user_id, emoji')
      .eq('scope', scopeOf(chat))
      .in('message_id', list.slice(i, i + 100));
    for (const r of data || []) (out[r.message_id] = out[r.message_id] || {})[r.user_id] = r.emoji;
  }
  return out;
}

/** React with `emoji`, or remove my reaction when `emoji` is null. */
export async function setReaction(chat, messageId, emoji, me) {
  const scope = scopeOf(chat);
  if (!emoji) {
    const { error } = await supabase.from('chat_reactions').delete().eq('scope', scope).eq('message_id', String(messageId)).eq('user_id', me);
    if (error) throw error;
    return;
  }
  const { error } = await supabase
    .from('chat_reactions')
    .upsert({ scope, message_id: String(messageId), user_id: me, emoji }, { onConflict: 'scope,message_id,user_id' });
  if (error) throw error;
}

/** Live reaction changes in this chat: onChange({ messageId, userId, emoji|null }). */
export function watchReactions(chat, onChange) {
  const scope = scopeOf(chat);
  const ch = supabase
    .channel(`reactions:${scope}:${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_reactions', filter: `scope=eq.${scope}` }, (p) => {
      const row = p.eventType === 'DELETE' ? p.old : p.new;
      if (!row?.message_id || !row?.user_id) return;
      onChange({ messageId: row.message_id, userId: row.user_id, emoji: p.eventType === 'DELETE' ? null : row.emoji });
    })
    .subscribe();
  return () => supabase.removeChannel(ch);
}

// ─── polls ───────────────────────────────────────────────────────────────────
/** { [messageId]: { [userId]: [optionIndex, …] } } */
export async function fetchVotes(chat, ids) {
  const list = [...new Set((ids || []).map(String))];
  if (!list.length) return {};
  const { data } = await supabase.from('chat_poll_votes').select('message_id, user_id, options').eq('scope', scopeOf(chat)).in('message_id', list);
  const out = {};
  for (const r of data || []) (out[r.message_id] = out[r.message_id] || {})[r.user_id] = r.options || [];
  return out;
}
export async function vote(chat, messageId, me, options) {
  const scope = scopeOf(chat);
  if (!options.length) {
    const { error } = await supabase.from('chat_poll_votes').delete().eq('scope', scope).eq('message_id', String(messageId)).eq('user_id', me);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from('chat_poll_votes').upsert({ scope, message_id: String(messageId), user_id: me, options }, { onConflict: 'scope,message_id,user_id' });
  if (error) throw error;
}
export function watchVotes(chat, onChange) {
  const scope = scopeOf(chat);
  const ch = supabase
    .channel(`votes:${scope}:${Math.random().toString(36).slice(2, 8)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_poll_votes', filter: `scope=eq.${scope}` }, (p) => {
      const row = p.eventType === 'DELETE' ? p.old : p.new;
      if (!row?.message_id || !row?.user_id) return;
      onChange({ messageId: row.message_id, userId: row.user_id, options: p.eventType === 'DELETE' ? null : row.options || [] });
    })
    .subscribe();
  return () => supabase.removeChannel(ch);
}

// ─── stars, pins ─────────────────────────────────────────────────────────────
export async function fetchStars(chat, me) {
  const { data } = await supabase.from('chat_stars').select('message_id').eq('user_id', me).eq('chat_key', chatKeyOf(chat, me)).limit(2000);
  return new Set((data || []).map((r) => r.message_id));
}
export async function setStars(chat, me, ids, on) {
  const scope = scopeOf(chat);
  if (on) {
    const rows = ids.map((id) => ({ user_id: me, scope, message_id: String(id), chat_key: chatKeyOf(chat, me) }));
    const { error } = await supabase.from('chat_stars').upsert(rows, { onConflict: 'user_id,scope,message_id' });
    if (error) throw error;
  } else {
    const { error } = await supabase.from('chat_stars').delete().eq('user_id', me).eq('scope', scope).in('message_id', ids.map(String));
    if (error) throw error;
  }
}
export async function fetchStarredMessages(chat, me) {
  const ids = [...(await fetchStars(chat, me))];
  if (!ids.length) return [];
  const { data } = await baseQuery(chat, me).in('id', ids.slice(0, 300)).order('created_at', { ascending: false });
  return (data || []).map((m) => norm(m, chat.type));
}

export async function fetchPin(chat, me) {
  const { data } = await supabase.from('chat_pins').select('message_id').eq('chat_key', chatKeyOf(chat, me)).maybeSingle();
  return data?.message_id || null;
}
export async function setPin(chat, me, messageId) {
  const key = chatKeyOf(chat, me);
  if (!messageId) {
    const { error } = await supabase.from('chat_pins').delete().eq('chat_key', key);
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from('chat_pins').upsert({ chat_key: key, scope: scopeOf(chat), message_id: String(messageId), pinned_by: me }, { onConflict: 'chat_key' });
  if (error) throw error;
}
let adminCache = null;
export async function amChatAdmin() {
  if (adminCache !== null) return adminCache;
  try { const { data } = await supabase.rpc('chat_is_admin'); adminCache = !!data; } catch { adminCache = false; }
  return adminCache;
}

// ─── my per-chat settings, blocks, reports, disappearing ─────────────────────
/** { [chatKey]: { muted_until, archived, pinned_at } } */
export async function fetchPrefs(me) {
  const { data } = await supabase.from('chat_prefs').select('chat_key, muted_until, archived, pinned_at').eq('user_id', me);
  return Object.fromEntries((data || []).map((r) => [r.chat_key, r]));
}
export async function setPref(me, chatKey, patch) {
  const { error } = await supabase.from('chat_prefs').upsert({ user_id: me, chat_key: chatKey, ...patch }, { onConflict: 'user_id,chat_key' });
  if (error) throw error;
}
export const isMuted = (p) => !!(p?.muted_until && new Date(p.muted_until) > new Date());

export async function fetchBlocks(me) {
  const { data } = await supabase.from('chat_blocks').select('blocked_id').eq('user_id', me);
  return new Set((data || []).map((r) => r.blocked_id));
}
export async function setBlock(me, userId, on) {
  const { error } = on
    ? await supabase.from('chat_blocks').upsert({ user_id: me, blocked_id: userId }, { onConflict: 'user_id,blocked_id' })
    : await supabase.from('chat_blocks').delete().eq('user_id', me).eq('blocked_id', userId);
  if (error) throw error;
}

export async function reportMessage(chat, me, msg, reason) {
  const { error } = await supabase.from('chat_reports').insert({
    reporter_id: me,
    scope: scopeOf(chat),
    message_id: msg ? String(msg.id) : null,
    reported_user: msg ? msg.authorId : chat.userId || null,
    reason: (reason || '').slice(0, 500),
    content_snapshot: msg ? (msg.content || '').slice(0, 2000) : null,
  });
  if (error) throw error;
}

export const DISAPPEAR_OPTIONS = [
  { seconds: null, label: 'Off' },
  { seconds: 86400, label: '24 hours' },
  { seconds: 604800, label: '7 days' },
  { seconds: 7776000, label: '90 days' },
];
export async function fetchDisappear(chat, me) {
  if (chat.type === 'group') return null;
  const { data } = await supabase.from('chat_dm_settings').select('disappear_seconds').eq('chat_key', chatKeyOf(chat, me)).maybeSingle();
  return data?.disappear_seconds || null;
}
export async function setDisappear(chat, me, seconds) {
  const { error } = await supabase.from('chat_dm_settings').upsert(
    { chat_key: chatKeyOf(chat, me), disappear_seconds: seconds, set_by: me, updated_at: new Date().toISOString() },
    { onConflict: 'chat_key' },
  );
  if (error) throw error;
}

export async function lastSeen(userId) {
  try {
    const { data } = await supabase.rpc('chat_last_seen', { p_user: userId });
    return data || null;
  } catch {
    return null;
  }
}

// ─── on this phone: drafts and messages waiting to send ──────────────────────
const draftKey = (k) => `chat:draft:${k}`;
const outboxKey = (k) => `chat:outbox:${k}`;
export async function loadDraft(k) {
  try { return (await AsyncStorage.getItem(draftKey(k))) || ''; } catch { return ''; }
}
export function saveDraft(k, text) {
  (text ? AsyncStorage.setItem(draftKey(k), text) : AsyncStorage.removeItem(draftKey(k))).catch(() => {});
}
export async function loadOutbox(k) {
  try { return JSON.parse((await AsyncStorage.getItem(outboxKey(k))) || '[]'); } catch { return []; }
}
export function saveOutbox(k, list) {
  (list.length ? AsyncStorage.setItem(outboxKey(k), JSON.stringify(list.slice(-50))) : AsyncStorage.removeItem(outboxKey(k))).catch(() => {});
}
