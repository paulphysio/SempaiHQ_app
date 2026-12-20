// Comics for offline reading (Android app only — browsers have no app file storage).
//
// Pages come from the manga-chapter-pages edge function, which only signs a
// chapter's pages for readers who may read it (subscription, unlock, payment
// or the artist). So only chapters the reader already has access to can be
// downloaded; locked chapters and the free first-chapter preview are skipped.
//
// Files: <documents>/smp-manga/<mangaId>/cover.<ext>
//        <documents>/smp-manga/<mangaId>/<chapterId>/<n>.<ext>
// Index: AsyncStorage `manga_offline_v1` = { [mangaId]: { manga, chapters: { [chapterId]: { chapter, pages, savedAt } } } }

import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { supabase } from './supabaseClient';

export const MANGA_OFFLINE_SUPPORTED = Platform.OS !== 'web';

const INDEX_KEY = 'manga_offline_v1';
const ROOT = (FileSystem.documentDirectory || '') + 'smp-manga/';
const PAGE_CONCURRENCY = 3;

let indexCache = null;

async function readIndex() {
  if (indexCache) return indexCache;
  try {
    indexCache = JSON.parse((await AsyncStorage.getItem(INDEX_KEY)) || '{}') || {};
  } catch {
    indexCache = {};
  }
  return indexCache;
}

async function writeIndex(next) {
  indexCache = next;
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(next));
}

const extOf = (url) => {
  const m = String(url || '').split('?')[0].match(/\.(jpe?g|png|webp|gif|avif)$/i);
  return m ? m[1].toLowerCase() : 'jpg';
};

async function ensureDir(dir) {
  const info = await FileSystem.getInfoAsync(dir);
  if (!info.exists) await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
}

async function downloadTo(url, path) {
  const res = await FileSystem.downloadAsync(url, path);
  if (res.status !== 200) throw new Error(`Page download failed (${res.status})`);
  return res.uri;
}

/** The saved copy of one series, or null. */
export async function getMangaDownload(mangaId) {
  if (!MANGA_OFFLINE_SUPPORTED || !mangaId) return null;
  const idx = await readIndex();
  return idx[mangaId] || null;
}

/** Chapter ids saved for this series. */
export async function getDownloadedChapterIds(mangaId) {
  const entry = await getMangaDownload(mangaId);
  return new Set(Object.keys(entry?.chapters || {}));
}

/** Every saved series (newest first), for offline lists. */
export async function listMangaDownloads() {
  if (!MANGA_OFFLINE_SUPPORTED) return [];
  const idx = await readIndex();
  return Object.values(idx)
    .filter((e) => e?.manga && Object.keys(e.chapters || {}).length)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .map((e) => ({ ...e.manga, savedChapters: Object.keys(e.chapters).length }));
}

/**
 * A saved chapter ready to read: { manga, chapter, chapterList, pages: [{ image_url }] },
 * or null if it isn't saved (or its files were cleared by the system).
 */
export async function getOfflineChapter(mangaId, chapterId) {
  const entry = await getMangaDownload(mangaId);
  const saved = entry?.chapters?.[chapterId];
  if (!saved?.pages?.length) return null;
  const first = await FileSystem.getInfoAsync(saved.pages[0]).catch(() => null);
  if (!first?.exists) return null;
  const chapterList = Object.values(entry.chapters)
    .map((c) => ({ id: c.chapter.id, chapter_number: c.chapter.chapter_number }))
    .sort((a, b) => a.chapter_number - b.chapter_number);
  return { manga: entry.manga, chapter: saved.chapter, chapterList, pages: saved.pages.map((uri) => ({ image_url: uri })) };
}

/**
 * Download every readable chapter of a series that isn't saved yet.
 * manga: { id, title, cover_image, ... }  chapters: [{ id, chapter_number, title }]
 * onProgress({ done, total, chapter }) after each chapter. shouldStop() cancels between chapters.
 * Returns { saved, locked, failed }.
 */
export async function downloadManga({ manga, chapters, walletAddress, onProgress, shouldStop }) {
  if (!MANGA_OFFLINE_SUPPORTED) throw new Error('Offline downloads are available in the Android app.');
  const seriesDir = `${ROOT}${manga.id}/`;
  await ensureDir(seriesDir);

  // Keep the cover too, so the series page and lists open offline.
  let idx = await readIndex();
  let entry = idx[manga.id] || { chapters: {} };
  let cover = entry.manga?.cover_image;
  if (manga.cover_image && /^https?:/i.test(manga.cover_image)) {
    try {
      cover = await downloadTo(manga.cover_image, `${seriesDir}cover.${extOf(manga.cover_image)}`);
    } catch {
      cover = cover || manga.cover_image;
    }
  }
  const mangaInfo = {
    id: manga.id,
    title: manga.title,
    cover_image: cover || manga.cover_image || null,
    summary: manga.summary || '',
    user_id: manga.user_id || null,
    users: manga.users || null,
    tags: manga.tags || [],
    status: manga.status || null,
    viewers_count: manga.viewers_count || 0,
  };

  const todo = chapters.filter((c) => !entry.chapters[c.id]);
  let saved = 0;
  let locked = 0;
  let failed = 0;
  let done = 0;

  for (const ch of todo) {
    if (shouldStop?.()) break;
    try {
      const { data, error } = await supabase.functions.invoke('manga-chapter-pages', {
        body: { chapterId: ch.id, walletAddress },
      });
      if (error) {
        if (error.context?.status === 402 || error.context?.status === 401) {
          locked += 1;
          continue;
        }
        throw error;
      }
      if (data?.error) throw new Error(data.error);
      if (data?.preview || !data?.pages?.length) {
        locked += 1; // only the free preview: not the whole chapter
        continue;
      }

      const chapterDir = `${seriesDir}${ch.id}/`;
      await ensureDir(chapterDir);
      const urls = data.pages.map((p) => p.image_url);
      const local = new Array(urls.length);
      let next = 0;
      const worker = async () => {
        while (next < urls.length) {
          const i = next++;
          local[i] = await downloadTo(urls[i], `${chapterDir}${String(i + 1).padStart(3, '0')}.${extOf(urls[i])}`);
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.min(PAGE_CONCURRENCY, urls.length) }, worker));
      } catch (e) {
        await FileSystem.deleteAsync(chapterDir, { idempotent: true }).catch(() => {});
        throw e;
      }

      idx = await readIndex();
      entry = idx[manga.id] || { chapters: {} };
      entry.manga = mangaInfo;
      entry.updatedAt = Date.now();
      entry.chapters = {
        ...entry.chapters,
        [ch.id]: {
          chapter: { id: ch.id, chapter_number: ch.chapter_number, title: ch.title || null, is_premium: ch.is_premium },
          pages: local,
          savedAt: Date.now(),
        },
      };
      await writeIndex({ ...idx, [manga.id]: entry });
      saved += 1;
    } catch (e) {
      console.warn('[mangaOffline] chapter', ch.chapter_number, 'failed:', e?.message || e);
      failed += 1;
    } finally {
      done += 1;
      onProgress?.({ done, total: todo.length, chapter: ch });
    }
  }

  // Keep the series info current even when nothing new was saved.
  idx = await readIndex();
  if (idx[manga.id]) await writeIndex({ ...idx, [manga.id]: { ...idx[manga.id], manga: mangaInfo } });
  return { saved, locked, failed };
}

/** Remove every saved chapter of a series. */
export async function deleteMangaDownload(mangaId) {
  if (!MANGA_OFFLINE_SUPPORTED) return;
  await FileSystem.deleteAsync(`${ROOT}${mangaId}/`, { idempotent: true }).catch(() => {});
  const idx = { ...(await readIndex()) };
  delete idx[mangaId];
  await writeIndex(idx);
}
