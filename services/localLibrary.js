/*
 * "My books" — PDFs and EPUBs the reader opened from their phone (downloads, scans, files from
 * WhatsApp/Drive…). Each one is copied into the app's own storage so it stays even if the original
 * is moved or deleted, and remembers where you stopped. Everything stays on this phone.
 *
 *   files : <documentDirectory>/library/<id>.<pdf|epub>
 *   list  : AsyncStorage 'reader:library' → [{ id, name, type, size, addedAt, openedAt, pos }]
 *   pos   : EPUB { cfi, pct (0..1), index, total }   PDF { page, total, pct }
 *
 * Web: browsers can't keep files here, so the web app opens files without saving them.
 */
import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'reader:library';
const DIR = Platform.OS !== 'web' && FileSystem.documentDirectory ? `${FileSystem.documentDirectory}library/` : null;

export const libraryAvailable = () => !!DIR;

async function readList() {
  try {
    const v = JSON.parse((await AsyncStorage.getItem(KEY)) || '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}
async function writeList(list) {
  try { await AsyncStorage.setItem(KEY, JSON.stringify(list)); } catch {}
}

export const fileUriOf = (book) => (DIR && book ? `${DIR}${book.id}.${book.type}` : null);

/** Books, most recently opened first (files that went missing are dropped). */
export async function listBooks() {
  const list = await readList();
  if (!DIR) return [];
  const kept = [];
  for (const b of list) {
    try {
      const info = await FileSystem.getInfoAsync(fileUriOf(b));
      if (info.exists) kept.push(b);
    } catch {}
  }
  if (kept.length !== list.length) await writeList(kept);
  return kept.sort((a, b) => (b.openedAt || b.addedAt || 0) - (a.openedAt || a.addedAt || 0));
}

/**
 * Keep a picked file. Re-opening the same file (same name and size) returns the saved copy —
 * with its reading spot — instead of a duplicate.
 */
export async function addBook({ uri, name, size, type }) {
  if (!DIR) return null;
  const list = await readList();
  const same = list.find((b) => b.name === name && (!size || !b.size || b.size === size) && b.type === type);
  if (same) {
    const info = await FileSystem.getInfoAsync(fileUriOf(same)).catch(() => ({ exists: false }));
    if (info.exists) return touch(same.id);
  }
  const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});
  const book = { id, name: name || `Book.${type}`, type, size: size || null, addedAt: Date.now(), openedAt: Date.now(), pos: null };
  await FileSystem.copyAsync({ from: uri, to: fileUriOf(book) });
  await writeList([book, ...list.filter((b) => b.id !== (same && same.id))]);
  return book;
}

/** Mark as just opened; returns the book. */
export async function touch(id) {
  const list = await readList();
  const b = list.find((x) => x.id === id);
  if (!b) return null;
  b.openedAt = Date.now();
  await writeList(list);
  return b;
}

/** Remember the reading spot (called as you read; cheap and frequent). */
let pending = null;
let timer = null;
export function savePosition(id, pos) {
  if (!id || !pos) return;
  pending = { id, pos };
  clearTimeout(timer);
  timer = setTimeout(flush, 800);
}
export async function flush() {
  clearTimeout(timer);
  if (!pending) return;
  const { id, pos } = pending;
  pending = null;
  const list = await readList();
  const b = list.find((x) => x.id === id);
  if (!b) return;
  b.pos = { ...(b.pos || {}), ...pos, at: Date.now() };
  await writeList(list);
}

export async function removeBook(id) {
  const list = await readList();
  const b = list.find((x) => x.id === id);
  if (b) await FileSystem.deleteAsync(fileUriOf(b), { idempotent: true }).catch(() => {});
  await writeList(list.filter((x) => x.id !== id));
}

/** "Ch. 3 · 42%" / "Page 12 of 80" / "New". */
export function progressLabel(b) {
  const p = b?.pos;
  if (!p) return 'New';
  if (b.type === 'pdf' && p.page) return `Page ${p.page}${p.total ? ` of ${p.total}` : ''}`;
  const pct = typeof p.pct === 'number' ? `${Math.round(p.pct * 100)}%` : null;
  return [p.index != null ? `Ch. ${p.index + 1}` : null, pct].filter(Boolean).join(' · ') || 'Started';
}
export const progressPct = (b) => {
  const p = b?.pos;
  if (!p) return 0;
  if (typeof p.pct === 'number') return Math.max(0, Math.min(1, p.pct));
  if (p.page && p.total) return Math.min(1, p.page / p.total);
  return 0;
};
