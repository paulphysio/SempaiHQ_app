import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as ImageManipulator from 'expo-image-manipulator';
import { supabase } from './supabaseClient';
import { readImageBytes } from '../utils/imageUpload';

/*
 * Chat media, WhatsApp-style (migrations/20261218_chat_whatsapp.sql).
 *   · Compressed on the sender's phone: photos ≤1600px JPEG ~70% (a 4 MB camera
 *     photo becomes ~250 KB); GIFs kept animated (≤8 MB); files ≤25 MB.
 *   · Uploaded to the PRIVATE bucket chat-files; opened through signed links.
 *   · Every phone keeps its own copy in the app's storage (chat-media/), so
 *     photos still open after the server copy is gone.
 *   · When the recipient of a private photo has it saved, the app tells the
 *     server (chat_media_received) and the hourly sweep deletes the server copy.
 *   · The row keeps only a ~1 KB blurred preview.
 * Web has no lasting app storage: it shows signed links and never confirms.
 */
export const CHAT_BUCKET = 'chat-files';
export const NATIVE = Platform.OS !== 'web';
export const MAX_FILE = 25 * 1024 * 1024;
const MAX_GIF = 8 * 1024 * 1024;
const DIR = NATIVE && FileSystem.documentDirectory ? `${FileSystem.documentDirectory}chat-media/` : null;
const OUTBOX_DIR = DIR ? `${DIR}outbox/` : null;

const ALLOWED = new Set([
  'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime',
  'audio/mp4', 'audio/m4a', 'audio/x-m4a', 'audio/aac', 'audio/mpeg', 'audio/ogg', 'audio/webm',
  'application/pdf', 'application/zip', 'application/epub+zip', 'text/plain', 'application/octet-stream',
  'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);
const EXT = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'video/mp4': 'mp4',
  'video/quicktime': 'mov', 'audio/mp4': 'm4a', 'audio/m4a': 'm4a', 'audio/x-m4a': 'm4a', 'audio/aac': 'aac',
  'audio/mpeg': 'mp3', 'application/pdf': 'pdf', 'text/plain': 'txt', 'application/zip': 'zip',
};

export const extOf = (name, mime) => {
  const m = /\.([a-z0-9]{1,6})$/i.exec(name || '');
  return (m && m[1].toLowerCase()) || EXT[mime] || 'bin';
};
export const fmtSize = (n) => {
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
};

const ready = {};
const ensureDir = (dir) => {
  if (!dir) return Promise.resolve(false);
  if (!ready[dir]) ready[dir] = FileSystem.makeDirectoryAsync(dir, { intermediates: true }).then(() => true, () => true);
  return ready[dir];
};

async function sizeOf(uri) {
  try {
    if (NATIVE) return (await FileSystem.getInfoAsync(uri, { size: true })).size || 0;
    return (await (await fetch(uri)).blob()).size;
  } catch {
    return 0;
  }
}

/** ~1 KB blurred preview kept in the database row. */
export async function makeThumb(uri, w = 1, h = 1) {
  try {
    const resize = (w || 1) >= (h || 1) ? { width: 28 } : { height: 28 };
    const out = await ImageManipulator.manipulateAsync(uri, [{ resize }], { compress: 0.5, format: ImageManipulator.SaveFormat.JPEG, base64: true });
    return out.base64 ? `data:image/jpeg;base64,${out.base64}` : null;
  } catch {
    return null;
  }
}

/** A picked photo → ready to send: { kind, uri, mime, ext, width, height, size, thumb } */
export async function preparePhoto(asset) {
  const isGif = /gif$/i.test(asset.mimeType || '') || /\.gif(\?|$)/i.test(asset.fileName || asset.uri || '');
  if (isGif) {
    const size = asset.fileSize || (await sizeOf(asset.uri));
    if (size && size <= MAX_GIF) {
      return { kind: 'gif', uri: asset.uri, mime: 'image/gif', ext: 'gif', width: asset.width, height: asset.height, size, thumb: await makeThumb(asset.uri, asset.width, asset.height) };
    }
  }
  const w = asset.width || 0;
  const h = asset.height || 0;
  const max = 1600;
  const actions = Math.max(w, h) > max || !w ? [{ resize: w >= h ? { width: Math.min(w || max, max) } : { height: Math.min(h, max) } }] : [];
  const out = await ImageManipulator.manipulateAsync(asset.uri, actions, { compress: 0.7, format: ImageManipulator.SaveFormat.JPEG });
  return {
    kind: 'image', uri: out.uri, mime: 'image/jpeg', ext: 'jpg', width: out.width, height: out.height,
    size: await sizeOf(out.uri), thumb: await makeThumb(out.uri, out.width, out.height),
  };
}

/*
 * A picked / recorded video → ready to send. On the new APK it is compressed to
 * ~720p H.264 at ~1.5 Mbps with a still for the blurred preview; on older APKs
 * it is sent as it is (if it fits in 25 MB).
 */
export async function prepareVideo(asset, onProgress) {
  const { compressVideo, videoStill, canCompressVideo } = require('./chatNative');
  const uri = await compressVideo(asset.uri, onProgress);
  const size = await sizeOf(uri);
  if (size > MAX_FILE) {
    throw new Error(canCompressVideo()
      ? `That video is still ${fmtSize(size)} after compressing — the limit is 25 MB. Trim it and try again.`
      : `That video is ${fmtSize(size)} — the limit is 25 MB. The next app update compresses videos so longer ones fit.`);
  }
  const still = await videoStill(uri);
  const mime = uri === asset.uri && asset.mimeType && ALLOWED.has(asset.mimeType) ? asset.mimeType : 'video/mp4';
  return {
    kind: 'video', uri, mime, ext: mime === 'video/quicktime' ? 'mov' : 'mp4', size,
    width: asset.width || 0, height: asset.height || 0,
    duration: Math.round(asset.duration || 0), // ms
    poster: still,
    thumb: still ? await makeThumb(still, asset.width, asset.height) : null,
  };
}

/** A recorded voice message → ready to send. */
export async function prepareVoice(uri, durationMs, wave) {
  const web = !NATIVE;
  return {
    kind: 'voice', uri, mime: web ? 'audio/webm' : 'audio/mp4', ext: web ? 'webm' : 'm4a',
    size: await sizeOf(uri), duration: Math.round(durationMs || 0), wave: wave || '', thumb: null,
  };
}

/** A picked document → ready to send, or throws a readable error. */
export async function prepareFile(asset) {
  const size = asset.size || (await sizeOf(asset.uri));
  if (size > MAX_FILE) throw new Error(`That file is ${fmtSize(size)} — the limit is 25 MB.`);
  const mime = ALLOWED.has(asset.mimeType) ? asset.mimeType : 'application/octet-stream';
  const name = (asset.name || 'file').slice(0, 120);
  return { kind: 'file', uri: asset.uri, mime, ext: extOf(name, mime), name, size, thumb: null };
}

/** Uploads to my folder in chat-files and returns the storage path. onProgress(0..1) on phones. */
export async function uploadChatFile(me, prep, onProgress) {
  const path = `${me}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${prep.ext}`;
  if (NATIVE) {
    try {
      const { data, error } = await supabase.storage.from(CHAT_BUCKET).createSignedUploadUrl(path);
      if (error) throw error;
      const task = FileSystem.createUploadTask(
        data.signedUrl,
        prep.uri,
        { httpMethod: 'PUT', uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT, headers: { 'Content-Type': prep.mime, 'x-upsert': 'false' } },
        (p) => p.totalBytesExpectedToSend && onProgress?.(p.totalBytesSent / p.totalBytesExpectedToSend),
      );
      const res = await task.uploadAsync();
      if (res && res.status >= 200 && res.status < 300) return path;
      throw new Error(`upload ${res?.status}`);
    } catch (e) {
      // fall back to a plain upload below
      if (prep.size > 12 * 1024 * 1024) throw new Error("Couldn't upload — check your connection and try again.");
    }
  }
  const { error } = await supabase.storage
    .from(CHAT_BUCKET)
    .upload(path, await readImageBytes(prep.uri), { contentType: prep.mime, upsert: false });
  if (error) throw new Error(`Upload failed: ${error.message}`);
  onProgress?.(1);
  return path;
}

// ─── signed links ────────────────────────────────────────────────────────────
const signed = new Map(); // path → { url, until }
export async function signedUrl(path, download = false) {
  const key = `${path}|${download ? 1 : 0}`;
  const hit = signed.get(key);
  if (hit && hit.until > Date.now()) return hit.url;
  const { data, error } = await supabase.storage.from(CHAT_BUCKET).createSignedUrl(path, 3600, download ? { download: true } : undefined);
  if (error || !data?.signedUrl) throw error || new Error('no link');
  signed.set(key, { url: data.signedUrl, until: Date.now() + 50 * 60 * 1000 });
  return data.signedUrl;
}

// ─── the phone's own copies ──────────────────────────────────────────────────
const extFromPath = (msg) => (msg.mediaPath ? extOf(msg.mediaPath) : msg.mediaMeta?.ext || 'jpg');
export const localPathFor = (msg) => (DIR ? `${DIR}${msg.kind}-${msg.id}.${extFromPath(msg)}` : null);

const known = new Map(); // local path → exists?
async function hasLocal(p) {
  if (!p) return false;
  if (known.has(p)) return known.get(p);
  let ok = false;
  try { ok = (await FileSystem.getInfoAsync(p)).exists; } catch {}
  known.set(p, ok);
  return ok;
}

/** After my own send: keep my copy under the message id. */
export async function keepLocal(msg, srcUri) {
  const dest = localPathFor(msg);
  if (!dest || !srcUri) return null;
  try {
    await ensureDir(DIR);
    await FileSystem.copyAsync({ from: srcUri, to: dest });
    known.set(dest, true);
    return dest;
  } catch {
    return null;
  }
}

/** Copy a picked file somewhere that survives a restart (for messages waiting to send). */
export async function stashForOutbox(uri, ext) {
  if (!OUTBOX_DIR) return uri;
  try {
    await ensureDir(OUTBOX_DIR);
    const dest = `${OUTBOX_DIR}${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`;
    await FileSystem.copyAsync({ from: uri, to: dest });
    return dest;
  } catch {
    return uri;
  }
}
export async function dropStash(uri) {
  if (OUTBOX_DIR && uri && uri.startsWith(OUTBOX_DIR)) FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
}

/*
 * Where to show this message's media from:
 *   { uri, local }      ready (a phone copy, a signed link, or an old public link)
 *   { remote: true }    still on the server, not fetched (auto = false)
 *   { gone: true }      removed from the server and not on this phone
 * auto: download it now (photos/GIFs always; files on demand).
 */
const resolving = new Map();
let downloadedHook = null;
/** fn(msg, localUri, me) runs when someone else's media has just reached this phone. */
export const onMediaDownloaded = (fn) => { downloadedHook = fn; };
export function resolveMedia(msg, me, { auto = true } = {}) {
  const key = `${msg.kind}-${msg.id}-${auto ? 1 : 0}`;
  if (resolving.has(key)) return resolving.get(key);
  const p = (async () => {
    if (msg.localUri) return { uri: msg.localUri, local: true };
    if (msg.media) return { uri: msg.media, local: false }; // older public photos and GIF-library links
    if (!msg.mediaPath && !msg.mediaThumb && !msg.mediaGoneAt) return null;
    const local = localPathFor(msg);
    if (await hasLocal(local)) return { uri: local, local: true };
    if (!msg.mediaPath || msg.mediaGoneAt || msg.deletedAt) return { gone: true };
    if (!auto) return { remote: true };
    const url = await signedUrl(msg.mediaPath);
    if (!local) return { uri: url, local: false };
    await ensureDir(DIR);
    const res = await FileSystem.downloadAsync(url, local);
    if (res.status < 200 || res.status >= 300) {
      FileSystem.deleteAsync(local, { idempotent: true }).catch(() => {});
      throw new Error(`download ${res.status}`);
    }
    known.set(local, true);
    if (msg.authorId !== me && downloadedHook) Promise.resolve(downloadedHook(msg, local, me)).catch(() => {});
    // a private photo / file is now on the recipient's phone: the server copy can go
    if (msg.kind === 'dm' && msg.recipientId === me) {
      supabase.rpc('chat_media_received', { p_id: String(msg.id) }).then(() => {}, () => {});
    }
    return { uri: local, local: true };
  })();
  resolving.set(key, p);
  p.catch(() => resolving.delete(key));
  return p;
}
export function forgetResolved(msg) {
  for (const k of [...resolving.keys()]) if (k.startsWith(`${msg.kind}-${msg.id}-`)) resolving.delete(k);
}

/** A local file:// copy of this message's media (for forwarding), or null. */
export async function localCopyOf(msg, me) {
  const r = await resolveMedia(msg, me, { auto: true }).catch(() => null);
  if (!r?.uri) return null;
  if (r.local || !NATIVE) return r.uri;
  try {
    await ensureDir(OUTBOX_DIR);
    const dest = `${OUTBOX_DIR}fwd-${Date.now()}.${extFromPath(msg)}`;
    const res = await FileSystem.downloadAsync(r.uri, dest);
    return res.status < 300 ? dest : null;
  } catch {
    return null;
  }
}

/** Space used by chat media on this phone, and clearing it (Settings → storage). */
export async function chatStorageUsed() {
  if (!DIR) return 0;
  try {
    const names = await FileSystem.readDirectoryAsync(DIR);
    let total = 0;
    for (const n of names) {
      const i = await FileSystem.getInfoAsync(DIR + n, { size: true });
      if (!i.isDirectory) total += i.size || 0;
    }
    return total;
  } catch {
    return 0;
  }
}

// ─── link previews (made by the sender's phone, stored with the message) ─────
const URL_RE = /\bhttps?:\/\/[^\s<>"')]+/i;
export const firstUrl = (text) => {
  const m = URL_RE.exec(text || '');
  return m ? m[0].replace(/[.,!?;:]+$/, '') : null;
};
const decode = (s) => (s || '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/\s+/g, ' ').trim();
const meta = (html, names) => {
  for (const n of names) {
    const a = new RegExp(`<meta[^>]+(?:property|name)=["']${n}["'][^>]*content=["']([^"']*)["']`, 'i').exec(html);
    if (a) return decode(a[1]);
    const b = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${n}["']`, 'i').exec(html);
    if (b) return decode(b[1]);
  }
  return '';
};
const previews = new Map();
/** { url, title, description, site, thumb } or null. Phones only (websites block this on web). */
export function linkPreview(url) {
  if (!NATIVE || !url) return Promise.resolve(null);
  if (previews.has(url)) return previews.get(url);
  const p = (async () => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 6000);
    try {
      const res = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/124 Mobile Safari/537.36', Accept: 'text/html' } });
      if (!res.ok || !/html/i.test(res.headers.get('content-type') || 'text/html')) return null;
      const html = (await res.text()).slice(0, 300000);
      const title = meta(html, ['og:title', 'twitter:title']) || decode((/<title[^>]*>([^<]*)<\/title>/i.exec(html) || [])[1]);
      if (!title) return null;
      let image = meta(html, ['og:image', 'og:image:url', 'twitter:image']);
      if (image) { try { image = new URL(image, url).href; } catch { image = ''; } }
      let thumb = null;
      if (image && /^https:/i.test(image)) {
        try {
          const out = await ImageManipulator.manipulateAsync(image, [{ resize: { width: 160 } }], { compress: 0.6, format: ImageManipulator.SaveFormat.JPEG, base64: true });
          if (out.base64 && out.base64.length < 16000) thumb = `data:image/jpeg;base64,${out.base64}`;
        } catch {}
      }
      let site = meta(html, ['og:site_name']);
      if (!site) { try { site = new URL(url).hostname.replace(/^www\./, ''); } catch {} }
      return {
        url,
        title: title.slice(0, 160),
        description: meta(html, ['og:description', 'description', 'twitter:description']).slice(0, 240),
        site: (site || '').slice(0, 60),
        thumb,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  })();
  previews.set(url, p);
  return p;
}
