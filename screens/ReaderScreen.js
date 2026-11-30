/*
 * Reader — your own PDFs and EPUBs (downloads, scans, files from WhatsApp/Drive…).
 * Like Lithium: every book you open is kept on this phone in "My books" and reopens exactly
 * where you stopped (services/localLibrary). On the web, files open without being saved.
 */
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { View, Text, Pressable, FlatList, Platform, AppState, StyleSheet } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import { Ionicons, FontAwesome5 } from '@expo/vector-icons';
import PDFReader from '../components/PDFReader';
import EPUBReader from '../components/EPUBReader';
import { useTheme } from '../context/ThemeContext';
import GelOrb from '../components/nav/GelOrb';
import { GelButton } from '../components/gel/GelKit';
import { GelPageHeader } from '../components/gel/GelGate';
import { gelAlert } from '../components/gel/GelAlert';
import {
  libraryAvailable, listBooks, addBook, touch, savePosition, flush, removeBook, fileUriOf, progressLabel, progressPct,
} from '../services/localLibrary';

const typeOf = (asset) => {
  const ext = String(asset?.name || '').split('.').pop().toLowerCase();
  if (ext === 'pdf' || ext === 'epub') return ext;
  const mime = asset?.mimeType || '';
  if (mime.includes('pdf')) return 'pdf';
  if (mime.includes('epub')) return 'epub';
  return null;
};
const titleOf = (name) => String(name || 'Book').replace(/\.(pdf|epub)$/i, '');
const ago = (ms) => {
  if (!ms) return '';
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
};

export default function ReaderScreen({ navigation }) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const s = useMemo(() => styles(colors, isDark), [colors, isDark]);
  const [books, setBooks] = useState([]);
  const [open, setOpen] = useState(null); // { book?, file: { uri, name, size }, type }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const saveLocal = libraryAvailable();

  const refresh = useCallback(() => { if (saveLocal) listBooks().then(setBooks).catch(() => {}); }, [saveLocal]);
  useFocusEffect(useCallback(() => { refresh(); }, [refresh]));

  // Never lose the spot when the app goes to the background
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => { if (st !== 'active') flush(); });
    return () => { flush(); sub?.remove?.(); };
  }, []);

  const openBook = async (book) => {
    setError(null);
    const b = (await touch(book.id)) || book;
    setOpen({ book: b, type: b.type, file: { uri: fileUriOf(b), name: titleOf(b.name), size: b.size } });
  };

  const pickFile = async () => {
    try {
      setLoading(true);
      setError(null);
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/pdf', 'application/epub+zip', 'application/octet-stream'],
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      const type = typeOf(asset);
      if (!type) { setError('Only PDF and EPUB files can be opened.'); return; }
      if (saveLocal) {
        const book = await addBook({ uri: asset.uri, name: asset.name, size: asset.size, type });
        if (book) { refresh(); return openBook(book); }
      }
      setOpen({ book: null, type, file: { uri: asset.uri, name: titleOf(asset.name), size: asset.size } });
    } catch (err) {
      console.error('[Reader] open file:', err?.message);
      setError('That file could not be opened. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const close = () => { flush().finally(refresh); setOpen(null); };

  const confirmRemove = (b) => gelAlert('Remove from My books?', `“${titleOf(b.name)}” will be deleted from this phone. The original file isn't touched.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => removeBook(b.id).then(refresh) },
  ]);

  // ── an open book gets the whole screen ──
  if (open) {
    const id = open.book?.id;
    const pos = open.book?.pos || null;
    if (open.type === 'pdf') {
      return (
        <PDFReader
          file={open.file}
          title={open.file.name}
          onBack={close}
          startPage={pos?.page || 1}
          onProgress={({ page, total }) => id && savePosition(id, { page, total, pct: total ? page / total : null })}
        />
      );
    }
    return (
      <EPUBReader
        file={open.file}
        title={open.file.name}
        onBack={close}
        startAt={pos?.cfi || null}
        onProgress={({ index, total, cfi, pct }) => id && savePosition(id, { index, total, cfi, pct })}
      />
    );
  }

  const header = (
    <View>
      <View style={s.hero}>
        <View pointerEvents="none"><GelOrb icon={error ? 'exclamation-circle' : 'book-reader'} size={64} lit breathe={false} tone={error ? '#E5484D' : undefined} /></View>
        <Text style={s.heroTitle}>{error ? "Couldn't open that file" : 'Read your own books'}</Text>
        <Text style={s.heroSub}>
          {error || (saveLocal
            ? 'Open a PDF or EPUB from your phone. It stays here in My books and reopens where you stopped.'
            : 'Open a PDF or EPUB to read it here. (The phone app also keeps your books and your place.)')}
        </Text>
        <GelButton label={error ? 'Try another file' : 'Open a file'} icon="folder-open" loading={loading} onPress={pickFile} style={{ marginTop: 18, alignSelf: 'stretch' }} />
      </View>
      {books.length ? <Text style={s.section}>My books</Text> : null}
    </View>
  );

  return (
    <View style={[s.root, { paddingTop: Platform.OS === 'web' ? 0 : insets.top }]}>
      <GelPageHeader title="Reader" subtitle="Your own PDF and EPUB files" onBack={() => navigation.goBack()} />
      <FlatList
        data={books}
        keyExtractor={(b) => b.id}
        ListHeaderComponent={header}
        contentContainerStyle={{ padding: 16, paddingBottom: 120 }}
        renderItem={({ item: b }) => {
          const pct = progressPct(b);
          return (
            <Pressable
              onPress={() => openBook(b)}
              onLongPress={() => confirmRemove(b)}
              style={({ pressed }) => [s.card, pressed && { transform: [{ scale: 0.985 }], opacity: 0.92 }]}
              accessibilityRole="button"
              accessibilityLabel={`Open ${titleOf(b.name)}, ${progressLabel(b)}`}
            >
              <View style={[s.cover, { backgroundColor: b.type === 'pdf' ? `rgba(${colors.accentRgb},0.14)` : `rgba(${colors.accentRgb},0.22)` }]}>
                <FontAwesome5 name={b.type === 'pdf' ? 'file-pdf' : 'book'} size={20} color={colors.accent} solid />
                <Text style={s.coverTag}>{b.type.toUpperCase()}</Text>
              </View>
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={s.title} numberOfLines={2}>{titleOf(b.name)}</Text>
                <Text style={s.meta}>{progressLabel(b)} · {ago(b.openedAt)}</Text>
                <View style={s.track}><View style={[s.fill, { width: `${Math.round(pct * 100)}%` }]} /></View>
              </View>
              <Pressable onPress={() => confirmRemove(b)} hitSlop={10} style={s.more} accessibilityLabel={`Remove ${titleOf(b.name)}`}>
                <Ionicons name="close" size={18} color={colors.textMuted} />
              </Pressable>
            </Pressable>
          );
        }}
      />
    </View>
  );
}

const styles = (c, isDark) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.bg },
  hero: { alignItems: 'center', paddingHorizontal: 12, paddingTop: 8, paddingBottom: 8 },
  heroTitle: { fontFamily: 'Yoruka', fontSize: 24, color: c.textPrimary, marginTop: 14, textAlign: 'center' },
  heroSub: { color: c.textSecondary, fontSize: 14, lineHeight: 21, textAlign: 'center', marginTop: 6, maxWidth: 340 },
  section: { color: c.textPrimary, fontSize: 18, fontWeight: '900', marginTop: 26, marginBottom: 10 },
  card: { flexDirection: 'row', alignItems: 'center', padding: 12, marginBottom: 10, borderRadius: 22, backgroundColor: c.bgCard, borderWidth: 1, borderColor: c.border },
  cover: { width: 52, height: 68, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 4 },
  coverTag: { color: c.accent, fontSize: 9, fontWeight: '900', letterSpacing: 1 },
  title: { color: c.textPrimary, fontSize: 15, fontWeight: '800' },
  meta: { color: c.textMuted, fontSize: 12, marginTop: 3 },
  track: { height: 4, borderRadius: 2, backgroundColor: isDark ? 'rgba(255,255,255,0.08)' : 'rgba(30,41,59,0.10)', marginTop: 8, overflow: 'hidden' },
  fill: { height: 4, borderRadius: 2, backgroundColor: c.accent },
  more: { padding: 6, marginLeft: 6 },
});
