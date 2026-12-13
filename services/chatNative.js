import { NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/*
 * Chat features that need native code from the new APK:
 *   gallery saving (expo-media-library), video compression + thumbnails
 *   (react-native-compressor 1.x), haptics (expo-haptics).
 * Each one is loaded lazily and returns null on an older APK, so the same
 * JavaScript (an OTA) runs safely everywhere and the features light up after
 * the update. Never import these packages at the top of a file.
 */
const NATIVE = Platform.OS !== 'web';

let ml;
export function mediaLibrary() {
  if (ml !== undefined) return ml;
  ml = null;
  if (!NATIVE) return ml;
  try {
    const m = require('expo-media-library'); // throws on an APK without ExpoMediaLibrary
    if (m && typeof m.saveToLibraryAsync === 'function') ml = m;
  } catch {}
  return ml;
}

let comp;
export function compressor() {
  if (comp !== undefined) return comp;
  comp = null;
  if (!NATIVE || !NativeModules.Compressor) return comp;
  try { comp = require('react-native-compressor'); } catch {}
  return comp;
}

let hap;
export function haptic(kind = 'light') {
  if (hap === undefined) {
    hap = null;
    if (NATIVE) { try { hap = require('expo-haptics'); } catch {} }
  }
  if (!hap) return;
  try {
    if (kind === 'select') hap.selectionAsync();
    else if (kind === 'success') hap.notificationAsync(hap.NotificationFeedbackType.Success);
    else hap.impactAsync(kind === 'medium' ? hap.ImpactFeedbackStyle.Medium : hap.ImpactFeedbackStyle.Light);
  } catch {}
}

/* ── gallery ────────────────────────────────────────────────────────────── */
export const canSaveToGallery = () => !!mediaLibrary();

/** Saves a file:// photo or video to the phone's gallery. true when saved. */
export async function saveToGallery(uri, { ask = true } = {}) {
  const m = mediaLibrary();
  if (!m || !uri || !/^file:/.test(uri)) return false;
  try {
    let p = await m.getPermissionsAsync(true);
    if (!p.granted && ask && p.canAskAgain !== false) p = await m.requestPermissionsAsync(true);
    if (!p.granted) return false;
    await m.saveToLibraryAsync(uri);
    return true;
  } catch {
    return false;
  }
}

/* ── "save received media to gallery" (on by default) ───────────────────── */
const AUTO_KEY = 'chat:autosave';
const SAVED_KEY = 'chat:autosaved';
let auto = null;
let saved = null;
export async function getAutoSave() {
  if (auto === null) {
    try { auto = (await AsyncStorage.getItem(AUTO_KEY)) !== 'off'; } catch { auto = true; }
  }
  return auto;
}
export async function setAutoSave(on) {
  auto = !!on;
  try { await AsyncStorage.setItem(AUTO_KEY, on ? 'on' : 'off'); } catch {}
}
async function savedSet() {
  if (!saved) {
    try { saved = new Set(JSON.parse((await AsyncStorage.getItem(SAVED_KEY)) || '[]')); } catch { saved = new Set(); }
  }
  return saved;
}

/** Called when a photo / video someone sent me has just reached this phone. */
export async function autoSaveReceived(msg, uri) {
  if (!canSaveToGallery() || !(await getAutoSave())) return;
  if (msg.mediaType !== 'image' && msg.mediaType !== 'video' && msg.mediaType !== 'gif') return;
  const key = `${msg.kind}-${msg.id}`;
  const s = await savedSet();
  if (s.has(key)) return;
  // only ask for permission once; after that save quietly or not at all
  const m = mediaLibrary();
  let ask = false;
  try {
    const p = await m.getPermissionsAsync(true);
    ask = !p.granted && (await AsyncStorage.getItem('chat:autosave-asked')) !== '1';
    if (ask) await AsyncStorage.setItem('chat:autosave-asked', '1');
  } catch {}
  if (await saveToGallery(uri, { ask })) {
    s.add(key);
    try { await AsyncStorage.setItem(SAVED_KEY, JSON.stringify([...s].slice(-3000))); } catch {}
  }
}

/* ── video ──────────────────────────────────────────────────────────────── */
export const canCompressVideo = () => !!compressor();

/** H.264 ~720p at ~1.5 Mbps (a 1-minute phone video: ~150 MB → ~11 MB). Returns the original if not possible. */
export async function compressVideo(uri, onProgress) {
  const c = compressor();
  if (!c?.Video?.compress) return uri;
  try {
    const out = await c.Video.compress(uri, { compressionMethod: 'manual', maxSize: 1280, bitrate: 1500000, minimumFileSizeForCompress: 2 }, (p) => onProgress?.(p));
    return out || uri;
  } catch {
    return uri;
  }
}

/** A still from the video (file:// path), or null. */
export async function videoStill(uri) {
  const c = compressor();
  if (!c?.createVideoThumbnail) return null;
  try {
    const t = await c.createVideoThumbnail(uri);
    if (!t?.path) return null;
    return t.path.startsWith('file:') ? t.path : `file://${t.path}`;
  } catch {
    return null;
  }
}
