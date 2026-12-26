import ShareSheet from '../components/ShareSheet';
import React, { useState, useEffect, useMemo, useContext, useCallback, useRef } from 'react';
import { View, Text, FlatList, RefreshControl, Animated } from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { PublicKey } from '@solana/web3.js';
import { supabase } from '../services/supabaseClient';
import { EmbeddedWalletContext } from '../components/ConnectButtonEnhanced';
import MangaDetailCommentSection from '../components/MangaDetailCommentSection';
import { formatNumber } from '../utils/formatNumber';
import { getContentReadingProgress } from '../services/readingProgress';
import { useTheme } from '../context/ThemeContext';
import { EmptyState, Sheet, StatTile, GhostButton } from '../components/ui';
import ScreenSkeleton from '../components/ScreenSkeleton';
import { cacheSet, cacheValue } from '../services/localCache';
import { isErrorNetworkError } from '../services/offlineCache';
import { toast } from '../components/Toast';
import { space } from '../theme/tokens';
import { DetailHero, ChapterRow, TagRow, makeDetailStyles, STATUS, formatCount } from '../components/detail/DetailKit';
import { BOTTOM_NAV_CLEARANCE } from '../components/GlobalBottomNav';
import { gelAlert } from '../components/gel/GelAlert';
import { FREE_MANGA_CHAPTERS } from '../constants';
import { useOnline } from '../hooks/useOnline';
import {
  MANGA_OFFLINE_SUPPORTED,
  getMangaDownload,
  downloadManga,
  deleteMangaDownload,
} from '../services/mangaOffline';

/*
 * Same layout as Novel Detail (components/detail/DetailKit), which mirrors
 * <ScreenSkeleton variant="detail" /> block for block.
 */
const MangaDetailScreen = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const { id } = route.params || {};
  const { isDark, colors } = useTheme();
  const styles = useMemo(() => makeDetailStyles(colors, isDark), [colors, isDark]);
  const walletContext = useContext(EmbeddedWalletContext);
  const wallet = walletContext?.wallet;
  const isWalletConnected = !!wallet?.publicKey;

  const [manga, setManga] = useState(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [chapters, setChapters] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [balance, setBalance] = useState(0);
  const [weeklyPoints, setWeeklyPoints] = useState(0);
  const [loadError, setLoadError] = useState(null);
  const [expanded, setExpanded] = useState(false);
  const [newestFirst, setNewestFirst] = useState(false);
  const [userId, setUserId] = useState(null);
  const [readingProgress, setReadingProgress] = useState(null);
  const contentFade = useRef(new Animated.Value(0)).current;
  const hasLoaded = useRef(false);
  const isOnline = useOnline();
  const offline = isOnline === false;
  // Offline downloads: saved chapter ids, and progress while downloading.
  const [savedIds, setSavedIds] = useState(() => new Set());
  const [dl, setDl] = useState(null); // { done, total } while downloading
  const stopDl = useRef(false);

  // Chapters this reader can already open ('all' or a Set of chapter ids), so owned
  // chapters show unlocked instead of a padlock. Same checks as the reader screen.
  const [openChapters, setOpenChapters] = useState(null);
  useEffect(() => {
    if (!userId || !id || !manga) {
      setOpenChapters(null);
      return undefined;
    }
    let alive = true;
    (async () => {
      try {
        if (manga.user_id === userId) return alive && setOpenChapters('all');
        const nowIso = new Date().toISOString();
        const [subs, unlocks, payments] = await Promise.all([
          supabase.from('manga_subscriptions').select('id').eq('user_id', userId).eq('manga_id', id).gt('expires_at', nowIso).limit(1),
          supabase.from('unlocked_manga_chapters').select('chapter_id, expires_at').eq('user_id', userId).eq('manga_id', id),
          wallet?.publicKey
            ? supabase.from('user_payments').select('chapter_id').eq('user_wallet', String(wallet.publicKey)).eq('manga_id', id)
            : Promise.resolve({ data: [] }),
        ]);
        if (!alive) return;
        if (subs.data?.length) return setOpenChapters('all');
        const live = (unlocks.data || []).filter((u) => !u.expires_at || u.expires_at > nowIso);
        if (live.some((u) => u.chapter_id == null)) return setOpenChapters('all');
        setOpenChapters(new Set([...live.map((u) => String(u.chapter_id)), ...(payments.data || []).map((p) => String(p.chapter_id))]));
      } catch {
        if (alive) setOpenChapters(null);
      }
    })();
    return () => { alive = false; };
  }, [userId, id, manga, wallet?.publicKey]);
  // The first FREE_MANGA_CHAPTERS chapters are free for everyone.
  const freeIds = useMemo(() => new Set(chapters.slice(0, FREE_MANGA_CHAPTERS).map((c) => String(c.id))), [chapters]);
  const isOpen = useCallback(
    (chapterId) => openChapters === 'all' || (openChapters instanceof Set && openChapters.has(String(chapterId))),
    [openChapters]
  );

  const loadSaved = useCallback(async () => {
    const entry = await getMangaDownload(id).catch(() => null);
    setSavedIds(new Set(Object.keys(entry?.chapters || {})));
    return entry;
  }, [id]);
  useEffect(() => { loadSaved(); }, [loadSaved]);
  useEffect(() => () => { stopDl.current = true; }, []);

  const activePublicKey = useMemo(() => {
    try {
      return wallet?.publicKey ? new PublicKey(wallet.publicKey) : null;
    } catch (err) {
      console.error('Error creating PublicKey:', err);
      return null;
    }
  }, [wallet?.publicKey]);

  const fetchMangaDetails = async () => {
    try {
      // Series + chapters are independent: fetch them together.
      const [mangaRes, chaptersRes] = await Promise.all([
        supabase
          .from('manga')
          .select('id, title, cover_image, summary, user_id, users:user_id (name), tags, status, viewers_count')
          .eq('id', id)
          .eq('is_visible', true)
          .single(),
        supabase
          .from('manga_chapters')
          .select('id, chapter_number, title, is_premium')
          .eq('manga_id', id)
          .order('chapter_number', { ascending: true }),
      ]);
      if (mangaRes.error) throw mangaRes.error;
      if (chaptersRes.error) throw chaptersRes.error;

      setManga(mangaRes.data);
      setChapters(chaptersRes.data || []);
      setLoadError(null);
      Animated.timing(contentFade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
      cacheSet(`manga:${id}`, { manga: mangaRes.data, chapters: chaptersRes.data || [] });
    } catch (e) {
      // Offline / flaky connection: open the last copy of this page we saw.
      const cached = await cacheValue(`manga:${id}`);
      if (!cached?.manga) {
        // Never opened this page online on this phone, but chapters were downloaded.
        const entry = await getMangaDownload(id).catch(() => null);
        if (entry?.manga) {
          setManga(entry.manga);
          setChapters(
            Object.values(entry.chapters || {})
              .map((c) => c.chapter)
              .sort((a, b) => a.chapter_number - b.chapter_number)
          );
          setLoadError(null);
          Animated.timing(contentFade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
          return;
        }
      }
      if (cached?.manga) {
        setManga(cached.manga);
        setChapters(cached.chapters || []);
        setLoadError(null);
        Animated.timing(contentFade, { toValue: 1, duration: 320, useNativeDriver: true }).start();
        if (hasLoaded.current) toast.info('You’re offline — showing the last saved copy of this page.');
        return;
      }
      console.warn('Error fetching manga details:', e.message);
      setLoadError(isErrorNetworkError(e) ? 'You’re offline and this series isn’t on your device yet.' : e.message);
      if (hasLoaded.current) toast.error(`Could not refresh — ${e.message}`);
    }
  };

  const checkBalance = async () => {
    if (!activePublicKey) return;
    try {
      const { data: user, error: userErr } = await supabase
        .from('users')
        .select('id, weekly_points')
        .eq('wallet_address', activePublicKey.toString())
        .single();
      if (userErr || !user) return;
      setUserId(user.id);
      setWeeklyPoints(user.weekly_points || 0);

      const { data: walletBalance, error: balanceError } = await supabase
        .from('wallet_balances')
        .select('amount')
        .eq('user_id', user.id)
        .eq('currency', 'SMP')
        .eq('chain', 'SOL')
        .single();
      if (balanceError && balanceError.code !== 'PGRST116') throw balanceError;
      setBalance(walletBalance?.amount || 0);
    } catch (e) {
      console.error('Error checking balance:', e.message);
    }
  };

  useEffect(() => {
    // Skeleton only on the first load — wallet changes refresh in place.
    if (!hasLoaded.current) setLoading(true);
    const jobs = [fetchMangaDetails()];
    if (isWalletConnected && activePublicKey) jobs.push(checkBalance());
    Promise.all(jobs).finally(() => {
      hasLoaded.current = true;
      setLoading(false);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, isWalletConnected, activePublicKey]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      const jobs = [fetchMangaDetails()];
      if (isWalletConnected && activePublicKey) jobs.push(checkBalance());
      await Promise.all(jobs);
    } finally {
      setRefreshing(false);
    }
  };

  // Reading progress: last-read chapter + page position for this series.
  const loadProgress = useCallback(async () => {
    if (!userId || !id) {
      setReadingProgress(null);
      return;
    }
    setReadingProgress(await getContentReadingProgress(userId, 'manga', id));
  }, [userId, id]);

  useEffect(() => {
    loadProgress();
  }, [loadProgress, refreshing]);

  // Refresh progress when coming back from the reader.
  useEffect(() => navigation.addListener('focus', loadProgress), [navigation, loadProgress]);

  // Eye count: a signed-in reader is counted once per series when they open its page (as novels
  // are). The server keeps it to once per person; it updates the number shown here straight away.
  useEffect(() => {
    if (!id) return undefined;
    let alive = true;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (!session?.user) return;
        const { data, error } = await supabase.rpc('record_title_view', { p_content_type: 'manga', p_content_id: id });
        if (error || !alive || !data?.counted) return;
        setManga((m) => (m ? { ...m, viewers_count: (Number(m.viewers_count) || 0) + 1 } : m));
      } catch {
        /* the count is best effort: never disturbs the page */
      }
    })();
    return () => { alive = false; };
  }, [id]);

  const openChapter = useCallback(
    (chapterId) => navigation.navigate('MangaChapter', { mangaId: id, chapterId }),
    [navigation, id]
  );

  const handleDownload = useCallback(async () => {
    if (dl || !manga) return;
    const run = async () => {
      if (offline) {
        toast.info('Connect to the internet to download chapters.');
        return;
      }
      stopDl.current = false;
      setDl({ done: 0, total: chapters.length - savedIds.size });
      try {
        const res = await downloadManga({
          manga,
          chapters,
          walletAddress: wallet?.publicKey ? String(wallet.publicKey) : null,
          onProgress: (p) => setDl({ done: p.done, total: p.total }),
          shouldStop: () => stopDl.current,
        });
        await loadSaved();
        const parts = [];
        if (res.saved) parts.push(`Saved ${res.saved} chapter${res.saved === 1 ? '' : 's'} for offline reading.`);
        if (res.locked) parts.push(`${res.locked} locked chapter${res.locked === 1 ? '' : 's'} skipped — unlock or subscribe to download ${res.locked === 1 ? 'it' : 'them'}.`);
        if (res.failed) parts.push(`${res.failed} couldn't download — try again on a better connection.`);
        if (!parts.length) parts.push('Everything you can read is already saved.');
        if (res.saved) toast.success(parts.join(' ')); else toast.info(parts.join(' '));
      } catch (e) {
        toast.error(`Download failed — ${e.message}`);
      } finally {
        setDl(null);
      }
    };
    if (!savedIds.size) return run();
    gelAlert('Offline chapters', `${savedIds.size} chapter${savedIds.size === 1 ? ' is' : 's are'} saved on this phone.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove downloads',
        style: 'destructive',
        onPress: async () => {
          await deleteMangaDownload(id);
          await loadSaved();
          toast.info('Removed from downloads');
        },
      },
      ...(savedIds.size < chapters.length && !offline ? [{ text: 'Download new chapters', onPress: run }] : []),
    ]);
  }, [dl, manga, chapters, savedIds, offline, wallet?.publicKey, loadSaved, id]);

  // Offline: only the chapters saved on this phone can be opened.
  const readable = useMemo(
    () => (offline ? chapters.filter((c) => savedIds.has(String(c.id))) : chapters),
    [offline, chapters, savedIds]
  );
  const shownChapters = useMemo(() => (newestFirst ? [...readable].reverse() : readable), [readable, newestFirst]);
  const first = readable[0];
  const latest = readable[readable.length - 1];
  const resumeKey = readingProgress ? String(readingProgress.chapter_key) : null;
  const resumePct = readingProgress ? Math.max(0, Math.min(100, Number(readingProgress.scroll_pct) || 0)) : 0;

  /* ─────────────── states ─────────────── */
  if (loading) {
    return <ScreenSkeleton variant="detail" label="Loading manga" />;
  }

  if (!manga) {
    return (
      <View style={[styles.page, styles.center]}>
        <EmptyState
          icon="search"
          title="Manga not found"
          subtitle={loadError || 'This series may have been removed or is not public.'}
          action="Back to Home"
          onAction={() => navigation.navigate('Home')}
        />
      </View>
    );
  }

  const status = STATUS[manga.status || 'ongoing'];
  const statusColor = status ? colors[status.key] : null;
  const isAdult = manga.tags?.includes('Adult(18+)');
  const creatorName = manga.users?.name || 'Unknown';
  const openCreator = manga.user_id ? () => navigation.navigate('CreatorsProfile', { id: manga.user_id }) : undefined;

  const header = (
    <Animated.View style={{ opacity: contentFade }}>
      <DetailHero
        image={manga.cover_image}
        title={manga.title}
        author={{ name: creatorName, onPress: openCreator }}
        chips={[
          offline ? { label: 'Offline', icon: 'wifi', color: colors.warning } : null,
          isAdult ? { label: '18+', color: colors.danger } : null,
          status ? { label: status.label, dot: true, color: statusColor } : null,
          { label: formatCount(manga.viewers_count), icon: 'eye', accessibilityLabel: String(manga.viewers_count || 0) + ' views' },
          isWalletConnected
            ? {
                label: `${formatNumber(balance)} SMP`,
                icon: 'coins',
                color: colors.gold,
                onPress: () => setWalletOpen(true),
                accessibilityLabel: `Wallet: ${formatNumber(balance)} SMP. Open wallet summary`,
              }
            : null,
        ]}
        primary={{
          icon: resumeKey !== null ? 'book-reader' : 'book-open',
          label: resumeKey !== null
            ? `Continue Ch. ${readingProgress.chapter_number ?? '—'}`
            : first
            ? 'Start reading'
            : 'No chapters yet',
          disabled: resumeKey === null && !first,
          onPress: () => (resumeKey !== null ? openChapter(readingProgress.chapter_key) : first && openChapter(first.id)),
        }}
        secondary={
          MANGA_OFFLINE_SUPPORTED
            ? {
                icon: dl ? 'spinner' : savedIds.size ? 'check-circle' : 'arrow-circle-down',
                label: dl
                  ? `Saving ${dl.done}/${dl.total}`
                  : savedIds.size
                  ? `Downloaded · ${savedIds.size}`
                  : 'Download',
                accessibilityLabel: savedIds.size
                  ? `${savedIds.size} chapters downloaded. Tap to manage downloads`
                  : 'Download chapters for offline reading',
                onPress: dl ? undefined : handleDownload,
              }
            : latest && readable.length > 1
            ? { icon: 'fast-forward', label: `Latest Ch. ${latest.chapter_number}`, onPress: () => openChapter(latest.id) }
            : openCreator
            ? { icon: 'paint-brush', label: 'Creator', onPress: openCreator }
            : undefined
        }
        synopsis={manga.summary}
        more={
          manga.summary?.length > 180
            ? { label: expanded ? 'Show less' : 'Read more', icon: expanded ? 'chevron-up' : 'chevron-down', expanded, onPress: () => setExpanded((v) => !v) }
            : undefined
        }
        section={{
          title: offline ? 'Saved chapters' : 'Chapters',
          count: readable.length,
          newestFirst,
          onToggleSort: () => setNewestFirst((v) => !v),
        }}
        onBack={navigation.canGoBack() ? () => navigation.goBack() : undefined}
        onShare={offline ? undefined : () => setShareOpen(true)}
        styles={styles}
        colors={colors}
        isDark={isDark}
      >
        <TagRow tags={manga.tags || []} styles={styles} colors={colors} />
      </DetailHero>
    </Animated.View>
  );

  const footer = (
    <View style={{ paddingBottom: BOTTOM_NAV_CLEARANCE + 24 }}>
      <View style={[styles.pad, { marginTop: space.xl }]}>
        <MangaDetailCommentSection
          mangaId={manga.id}
          mangaTitle={manga.title}
          isWalletConnected={isWalletConnected}
          activePublicKey={activePublicKey}
        />
      </View>
    </View>
  );

  return (
    <View style={styles.page}>
      <FlatList
        data={shownChapters}
        keyExtractor={(item) => item.id.toString()}
        renderItem={({ item }) => {
          const resume = resumeKey !== null && resumeKey === String(item.id);
          return (
            <View style={styles.rowWrap}>
              <ChapterRow
                number={item.chapter_number}
                title={item.title || `Chapter ${item.chapter_number}`}
                state={resume ? 'resume' : freeIds.has(String(item.id)) ? 'free' : isOpen(item.id) || savedIds.has(String(item.id)) ? 'unlocked' : 'premium'}
                resumePct={resumePct}
                badge={savedIds.has(String(item.id)) ? { icon: 'download', label: 'Saved' } : undefined}
                onPress={() => openChapter(item.id)}
                styles={styles}
                colors={colors}
              />
            </View>
          );
        }}
        ListHeaderComponent={header}
        ListFooterComponent={footer}
        ListEmptyComponent={
          offline ? (
            <EmptyState icon="download" title="No saved chapters" subtitle="Tap “Download” while you’re connected to read this series offline." />
          ) : (
            <EmptyState icon="paint-brush" title="No chapters yet" subtitle="The creator hasn’t published any chapters yet." />
          )
        }
        showsVerticalScrollIndicator={false}
        initialNumToRender={14}
        windowSize={11}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} colors={[colors.accent]} />
        }
      />

      <Sheet visible={walletOpen} onClose={() => setWalletOpen(false)} title="Your wallet">
        <View style={styles.statRow}>
          <StatTile icon="coins" label="SMP balance" value={formatNumber(balance)} color={colors.accent} />
          <StatTile icon="star" label="Weekly points" value={formatNumber(weeklyPoints)} color={colors.gold} />
        </View>
        <Text style={[styles.sheetText, { marginBottom: space.lg }]}>
          Withdrawals live on the Manga library’s wallet panel.
        </Text>
        <GhostButton
          label="Go to Manga library"
          icon="book-open"
          onPress={() => {
            setWalletOpen(false);
            navigation.navigate('MangaPage');
          }}
        />
        <View style={{ height: space.xl }} />
      </Sheet>
      <ShareSheet visible={shareOpen} onClose={() => setShareOpen(false)} kind="manga" id={id} title={manga?.title} />
    </View>
  );
};

export default MangaDetailScreen;
