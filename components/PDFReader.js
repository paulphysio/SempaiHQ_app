import React, { useState, useRef, useEffect } from 'react';
import { View, StyleSheet, ActivityIndicator, Text, Pressable, Platform, TextInput } from 'react-native';
import Pdf from 'react-native-pdf';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useTheme } from '../context/ThemeContext';
import ReaderShell from './reader/ReaderShell';

/*
 * PDF reader, in the same frame and feel as the EPUB reader:
 *   Scroll — pages run top to bottom, each fitted to the screen width (pinch to zoom).
 *   Pages  — one page at a time, swipe left/right like a book.
 * Tap a page to hide/show the bars (full screen). "Go to page", page colours (Paper, Sepia,
 * Night dims the page for reading in the dark), page counter — mode and colour are remembered.
 * On the web the browser's own PDF viewer does the work.
 */
const FLOW_KEY = 'reader:pdfFlow'; // 'scroll' | 'pages'
const LOOK_KEY = 'reader:pdfLook'; // 'auto' | 'paper' | 'sepia' | 'night'
const LOOKS = {
  paper: { label: 'Paper', icon: 'sunny-outline', bg: '#EDEDED', tint: null },
  sepia: { label: 'Sepia', icon: 'cafe-outline', bg: '#E9DFC6', tint: 'rgba(222,196,140,0.28)' },
  night: { label: 'Night', icon: 'moon-outline', bg: '#0F1015', tint: 'rgba(0,0,0,0.42)' },
};
const LOOK_ORDER = ['auto', 'paper', 'sepia', 'night'];

// startPage: reopen at this page. onProgress({ page, total }).
const PDFReader = ({ file, title, onBack, onProgress, startPage = 1 }) => {
  const { colors, isDark } = useTheme();
  const [page, setPage] = useState(startPage || 1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [flow, setFlow] = useState('scroll');
  const [look, setLook] = useState('auto');
  const [jumpOpen, setJumpOpen] = useState(false);
  const [jumpText, setJumpText] = useState('');
  const [prefsReady, setPrefsReady] = useState(false);
  const pdfRef = useRef(null);
  const pageRef = useRef(startPage || 1);
  const isWeb = Platform.OS === 'web';

  useEffect(() => {
    Promise.all([AsyncStorage.getItem(FLOW_KEY), AsyncStorage.getItem(LOOK_KEY)])
      .then(([fl, lk]) => {
        if (fl === 'scroll' || fl === 'pages') setFlow(fl);
        if (LOOK_ORDER.includes(lk)) setLook(lk);
      })
      .catch(() => {})
      .finally(() => setPrefsReady(true));
  }, []);

  const pct = total > 1 ? (page - 1) / (total - 1) : total === 1 ? 1 : null;
  const L = LOOKS[look];
  const surround = L ? L.bg : isDark ? '#1A1B24' : '#E9E6D8';

  const changeFlow = () => {
    const next = flow === 'pages' ? 'scroll' : 'pages';
    setFlow(next);
    AsyncStorage.setItem(FLOW_KEY, next).catch(() => {});
  };
  const cycleLook = () => {
    const next = LOOK_ORDER[(LOOK_ORDER.indexOf(look) + 1) % LOOK_ORDER.length];
    setLook(next);
    AsyncStorage.setItem(LOOK_KEY, next).catch(() => {});
  };
  const goPage = (n) => {
    const p = Math.max(1, Math.min(total || 1, Math.round(n)));
    pdfRef.current?.setPage(p);
    setJumpOpen(false);
  };

  const jumpPanel = jumpOpen ? (
    <View style={[st.panel, { borderTopColor: colors.border }]}>
      <Pressable onPress={() => goPage(page - 1)} disabled={page <= 1} style={[st.step, { borderColor: colors.borderStrong, opacity: page <= 1 ? 0.35 : 1 }]} accessibilityRole="button" accessibilityLabel="Previous page">
        <Ionicons name="chevron-back" size={18} color={colors.textPrimary} />
      </Pressable>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
        <Text style={{ color: colors.textMuted, fontSize: 13 }}>Page</Text>
        <TextInput
          value={jumpText}
          onChangeText={(t) => setJumpText(t.replace(/[^0-9]/g, ''))}
          onSubmitEditing={() => jumpText && goPage(Number(jumpText))}
          keyboardType="number-pad"
          returnKeyType="go"
          placeholder={String(page)}
          placeholderTextColor={colors.textMuted}
          style={[st.jumpInput, { color: colors.textPrimary, borderColor: colors.borderStrong }]}
          accessibilityLabel={`Go to page, 1 to ${total}`}
        />
        <Text style={{ color: colors.textMuted, fontSize: 13 }}>of {total}</Text>
        <Pressable onPress={() => jumpText && goPage(Number(jumpText))} style={[st.go, { backgroundColor: colors.accent, opacity: jumpText ? 1 : 0.4 }]} accessibilityRole="button" accessibilityLabel="Go">
          <Text style={{ color: '#fff', fontWeight: '800' }}>Go</Text>
        </Pressable>
      </View>
      <Pressable onPress={() => goPage(page + 1)} disabled={page >= total} style={[st.step, { borderColor: colors.borderStrong, opacity: page >= total ? 0.35 : 1 }]} accessibilityRole="button" accessibilityLabel="Next page">
        <Ionicons name="chevron-forward" size={18} color={colors.textPrimary} />
      </Pressable>
    </View>
  ) : null;

  return (
    <ReaderShell
      title={title || file?.name || 'Book'}
      subtitle={loading ? 'Opening…' : isWeb ? 'PDF' : `Page ${page} of ${total}${pct != null ? ` · ${Math.round(pct * 100)}%` : ''}`}
      progress={isWeb ? null : pct}
      onBack={onBack}
      fullscreen={fullscreen}
      onToggleFullscreen={() => { setJumpOpen(false); setFullscreen((f) => !f); }}
      tools={isWeb ? [] : [
        { icon: flow === 'pages' ? 'swap-vertical-outline' : 'book-outline', label: flow === 'pages' ? 'Switch to scroll' : 'Switch to pages', onPress: changeFlow },
        { icon: L?.icon || 'contrast-outline', label: `Page colour: ${L?.label || 'Match app'} (tap to change)`, onPress: cycleLook, active: look !== 'auto' },
        ...(total > 1 ? [{ icon: 'navigate-outline', label: 'Go to page', onPress: () => { setJumpText(''); setJumpOpen((o) => !o); }, active: jumpOpen }] : []),
      ]}
      panel={jumpPanel}
    >
      {error ? (
        <View style={[st.center, { backgroundColor: colors.bg }]}>
          <Ionicons name="alert-circle-outline" size={44} color={colors.danger} />
          <Text style={[st.msg, { color: colors.textSecondary }]}>{error}</Text>
          <Pressable onPress={onBack} style={[st.btn, { backgroundColor: colors.accent }]} accessibilityRole="button">
            <Text style={st.btnText}>Go back</Text>
          </Pressable>
        </View>
      ) : (
        <>
          {prefsReady ? (
            <Pdf
              key={flow} // switching mode rebuilds the view at the same page
              ref={pdfRef}
              source={{ uri: file.uri, cache: true }}
              page={pageRef.current}
              style={{ flex: 1, backgroundColor: surround }}
              fitPolicy={flow === 'pages' ? 2 : 0} // pages: whole page; scroll: fit width
              spacing={flow === 'pages' ? 0 : 10}
              horizontal={flow === 'pages'}
              enablePaging={flow === 'pages'}
              minScale={1}
              maxScale={4}
              enableAntialiasing
              trustAllCerts={false}
              onPageSingleTap={() => { setJumpOpen(false); setFullscreen((f) => !f); }}
              onLoadComplete={(n) => {
                setTotal(n || 0);
                setLoading(false);
                onProgress?.({ page: Math.min(pageRef.current, n || 1), total: n || 0 });
              }}
              onPageChanged={(p, n) => {
                pageRef.current = p;
                setPage(p);
                if (n) setTotal(n);
                onProgress?.({ page: p, total: n || total });
              }}
              onError={(e) => {
                setLoading(false);
                setError('This PDF could not be opened. Try again, or check your connection.');
                console.warn('[PDFReader]', e?.message || e);
              }}
            />
          ) : null}
          {/* page colour: a light wash over the pages (sepia warms them, night dims them) */}
          {L?.tint ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: L.tint }]} /> : null}
          {loading ? (
            <View style={[st.cover, { backgroundColor: colors.bg }]} pointerEvents="none">
              <ActivityIndicator size="large" color={colors.accent} />
              <Text style={[st.msg, { color: colors.textMuted }]}>Opening book…</Text>
            </View>
          ) : null}
          {!loading && !isWeb && total > 0 ? (
            <View style={[st.pill, { backgroundColor: isDark || look === 'night' ? 'rgba(11,11,20,0.72)' : 'rgba(255,255,255,0.88)', borderColor: colors.border }]} pointerEvents="none">
              <Text style={{ color: isDark || look === 'night' ? '#E6E4EE' : '#1F2430', fontSize: 12, fontWeight: '700' }}>{page} / {total}</Text>
            </View>
          ) : null}
        </>
      )}
    </ReaderShell>
  );
};

const st = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 },
  cover: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 12 },
  msg: { fontSize: 14, textAlign: 'center', lineHeight: 20 },
  btn: { paddingHorizontal: 22, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  btnText: { color: '#fff', fontWeight: '700', fontSize: 14 },
  pill: { position: 'absolute', bottom: 18, alignSelf: 'center', paddingHorizontal: 12, height: 28, borderRadius: 14, justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth },
  panel: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, paddingVertical: 10, gap: 10, borderTopWidth: StyleSheet.hairlineWidth },
  step: { width: 40, height: 38, borderRadius: 19, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  jumpInput: { minWidth: 56, height: 36, borderWidth: 1, borderRadius: 10, textAlign: 'center', fontSize: 15, fontWeight: '700', paddingVertical: 0 },
  go: { height: 34, paddingHorizontal: 14, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
});

export default PDFReader;
