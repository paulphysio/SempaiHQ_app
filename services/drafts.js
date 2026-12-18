import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabaseClient';
import { myId } from './chat';

/*
 * Writing drafts: saved on the device first (AsyncStorage), so writers never lose
 * work to a dropped connection, a crash or closing the app — then copied to the
 * writer's account (writer_drafts), so a half-written chapter follows them to any
 * phone or the web. Readers never see drafts. Every function is safe to call
 * anywhere — failures are logged, never thrown.
 *
 *   key  = draftKey({ novelId, chapterIndex })   e.g. "novel:abc:ch:new"
 *   saveDraft(key, { title, content }) → { title, content, updatedAt, synced }
 *   loadDraft(key) → { title, content, updatedAt } | null   (newest of phone / account)
 *   clearDraft(key)
 *   listDrafts() → phone + account drafts, newest first
 */
const PREFIX = 'sempai_draft:';
const INDEX = 'sempai_draft_index';

export const draftKey = ({ novelId, chapterIndex }) =>
  `novel:${novelId || 'new'}:ch:${chapterIndex === null || chapterIndex === undefined ? 'new' : chapterIndex}`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const parseKey = (key) => {
  const m = String(key || '').match(/^novel:(.+):ch:(.+)$/);
  return m ? { novelId: m[1], chapterIndex: m[2] === 'new' ? null : Number(m[2]) } : null;
};

/* ── account copy (writer_drafts) ── */
const cloudSave = async (key, d) => {
  try {
    const me = await myId();
    if (!me) return false;
    const p = parseKey(key) || {};
    const { error } = await supabase.from('writer_drafts').upsert({
      user_id: me,
      draft_key: key,
      novel_id: UUID.test(p.novelId || '') ? p.novelId : null,
      chapter_index: Number.isInteger(p.chapterIndex) ? p.chapterIndex : null,
      title: d.title,
      content: d.content,
      updated_at: new Date(d.updatedAt).toISOString(),
    }, { onConflict: 'user_id,draft_key' });
    if (error) throw error;
    return true;
  } catch (e) {
    console.warn('[drafts] account save failed (kept on this phone):', e?.message || e);
    return false;
  }
};
const cloudLoad = async (key) => {
  try {
    const me = await myId();
    if (!me) return null;
    const { data } = await supabase.from('writer_drafts').select('title, content, updated_at')
      .eq('user_id', me).eq('draft_key', key).maybeSingle();
    return data ? { title: data.title || '', content: data.content || '', updatedAt: Date.parse(data.updated_at) || 0 } : null;
  } catch {
    return null;
  }
};
const cloudDelete = async (key) => {
  try {
    const me = await myId();
    if (me) await supabase.from('writer_drafts').delete().eq('user_id', me).eq('draft_key', key);
  } catch {
    /* the phone copy is gone; the account copy is cleaned next time */
  }
};

const readIndex = async () => {
  try {
    return JSON.parse((await AsyncStorage.getItem(INDEX)) || '[]');
  } catch {
    return [];
  }
};

export const saveDraft = async (key, { title = '', content = '' }) => {
  try {
    if (!title.trim() && !content.trim()) {
      await clearDraft(key);
      return null;
    }
    const draft = { title, content, updatedAt: Date.now() };
    await AsyncStorage.setItem(PREFIX + key, JSON.stringify(draft));
    const index = await readIndex();
    if (!index.includes(key)) await AsyncStorage.setItem(INDEX, JSON.stringify([key, ...index].slice(0, 100)));
    const synced = await cloudSave(key, draft);
    return { ...draft, synced };
  } catch (e) {
    console.warn('[drafts] save failed:', e?.message || e);
    return null;
  }
};

const loadLocal = async (key) => {
  try {
    const raw = await AsyncStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && (d.title || d.content) ? d : null;
  } catch (e) {
    console.warn('[drafts] load failed:', e?.message || e);
    return null;
  }
};

/** The newest copy: this phone's, or the one saved to the account from another device. */
export const loadDraft = async (key) => {
  const [local, cloud] = await Promise.all([loadLocal(key), cloudLoad(key)]);
  const c = cloud && (cloud.title || cloud.content) ? cloud : null;
  if (c && (!local || c.updatedAt > (local.updatedAt || 0))) return { ...c, fromAccount: true };
  return local;
};

export const clearDraft = async (key) => {
  cloudDelete(key);
  try {
    await AsyncStorage.removeItem(PREFIX + key);
    const index = await readIndex();
    await AsyncStorage.setItem(INDEX, JSON.stringify(index.filter((k) => k !== key)));
  } catch (e) {
    console.warn('[drafts] clear failed:', e?.message || e);
  }
};

/**
 * Every draft on this device, newest first:
 * [{ key, novelId ('new' for a new manuscript), chapterIndex (number | null), title, content, updatedAt }]
 */
export const listDrafts = async () => {
  const [local, cloud] = await Promise.all([listLocalDrafts(), listCloudDrafts()]);
  const byKey = new Map();
  for (const d of [...cloud, ...local]) {
    const have = byKey.get(d.key);
    if (!have || d.updatedAt > have.updatedAt) byKey.set(d.key, d);
  }
  return [...byKey.values()].sort((a, b) => b.updatedAt - a.updatedAt);
};

const listCloudDrafts = async () => {
  try {
    const me = await myId();
    if (!me) return [];
    const { data, error } = await supabase.from('writer_drafts').select('draft_key, title, content, updated_at')
      .eq('user_id', me).order('updated_at', { ascending: false }).limit(100);
    if (error) throw error;
    return (data || []).map((r) => {
      const p = parseKey(r.draft_key);
      return p && (r.title || r.content)
        ? { key: r.draft_key, ...p, title: r.title || '', content: r.content || '', updatedAt: Date.parse(r.updated_at) || 0, fromAccount: true }
        : null;
    }).filter(Boolean);
  } catch (e) {
    console.warn('[drafts] account list failed:', e?.message || e);
    return [];
  }
};

const listLocalDrafts = async () => {
  try {
    const keys = await readIndex();
    if (!keys.length) return [];
    const pairs = await AsyncStorage.multiGet(keys.map((k) => PREFIX + k));
    const out = [];
    pairs.forEach(([fullKey, raw]) => {
      if (!raw) return;
      try {
        const d = JSON.parse(raw);
        if (!d || (!d.title && !d.content)) return;
        const key = fullKey.slice(PREFIX.length);
        const m = key.match(/^novel:(.+):ch:(.+)$/);
        if (!m) return;
        out.push({
          key,
          novelId: m[1],
          chapterIndex: m[2] === 'new' ? null : Number(m[2]),
          title: d.title || '',
          content: d.content || '',
          updatedAt: d.updatedAt || 0,
        });
      } catch {
        /* skip a damaged entry */
      }
    });
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch (e) {
    console.warn('[drafts] list failed:', e?.message || e);
    return [];
  }
};

/** Writer preferences (text size, word goal) — also offline. */
const PREFS = 'sempai_writer_prefs';
export const loadWriterPrefs = async () => {
  try {
    return { fontSize: 17, goal: 2000, ...(JSON.parse((await AsyncStorage.getItem(PREFS)) || '{}')) };
  } catch {
    return { fontSize: 17, goal: 2000 };
  }
};
export const saveWriterPrefs = async (prefs) => {
  try {
    await AsyncStorage.setItem(PREFS, JSON.stringify(prefs));
  } catch {
    /* non-critical */
  }
};

export const timeSince = (ts) => {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
