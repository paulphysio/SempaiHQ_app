import { supabase } from './supabaseClient';

/**
 * Chapter text comes from the chapter-text server function, which only hands out chapters the
 * reader may open (free chapters, paid / unlocked ones, or everything for the author).
 * The novels table's chaptercontents column is not readable by the app directly.
 *
 * fetchChapterTexts(novelId, ['3', '4'])  → { ok, contents: { '3': '…' }, locked: ['4'] }
 * fetchAllChapterTexts(novelId)           → { ok, contents }   (author / admin only)
 * Never throws; `network: true` when the phone couldn't reach the server.
 */
async function call(body) {
  try {
    const { data, error } = await supabase.functions.invoke('chapter-text', { body });
    if (error) {
      let message = error.message || 'Request failed';
      let status = 0;
      try {
        status = error.context?.status || 0;
        const b = await error.context?.json?.();
        if (b?.error) message = b.error;
      } catch {}
      const network = !status || /network|fetch|timed? ?out/i.test(message);
      return { ok: false, error: message, status, network, contents: {}, locked: [] };
    }
    return { ok: true, contents: data?.contents || {}, locked: data?.locked || [], missing: data?.missing || [], chapters: data?.chapters || null };
  } catch (e) {
    return { ok: false, error: e?.message || String(e), status: 0, network: true, contents: {}, locked: [] };
  }
}

export const fetchChapterTexts = (novelId, chapters) =>
  call({ novelId, chapters: (chapters || []).map(String) });

export const fetchAllChapterTexts = (novelId) => call({ novelId, all: true });

// Every chapter key of a novel, in reading order, without needing the text.
export function chapterKeysOf(novel) {
  // chapter_keys (from chapter-text) = every chapter that has text; before it arrives, the titles.
  const keys = new Set([
    ...(Array.isArray(novel?.chapter_keys) ? novel.chapter_keys : Object.keys(novel?.chaptertitles || {})),
    ...Object.keys(novel?.chaptercontents || {}),
  ]);
  return [...keys].filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b));
}
