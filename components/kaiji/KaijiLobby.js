import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, ScrollView, Image, ActivityIndicator, Animated, Easing, Linking, StyleSheet } from 'react-native';
import { getLobby, getMatchLog } from '../../services/kaijiApi';
import { publicName } from '../../utils/people';

/*
 * Kaiji lobby — one live screen of everything happening, so nobody relies on notifications:
 *   Open games (challenges + quick matches waiting) · Tournaments · Live matches · Results · My matches (the log).
 * Landscape: tabs down the left, cards on the right. Polls the `lobby` server action every 4 s.
 */
const FONT = 'Yoruka';
const C = {
  ink: '#0a0807',
  ash: '#1d1713',
  card: '#211a15',
  line: '#3a2b22',
  ember: '#F36316',
  flame: '#ffb02e',
  bone: '#f4efe6',
  dim: '#a99b8d',
  bad: '#e0412f',
  good: '#4cd07d',
};
const POLL_MS = 4000;

const toTokens = (units, dec) => {
  const v = Number(units) / 10 ** (dec ?? 6);
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 100) / 100);
};
const clockOf = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`;
};
const ago = (iso, now) => {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};
const recordText = (r) => {
  const n = (r?.wins || 0) + (r?.losses || 0) + (r?.draws || 0);
  if (!n) return 'New player';
  return `${r.wins}W · ${r.losses}L${r.draws ? ` · ${r.draws}D` : ''}`;
};

function Face({ person, size = 36, ring }) {
  const letter = publicName(person?.name, person?.wallet || '?').replace(/[^A-Za-z0-9]/g, '').charAt(0).toUpperCase() || '?';
  return (
    <View style={[{ width: size, height: size, borderRadius: size / 2, overflow: 'hidden', backgroundColor: C.line, alignItems: 'center', justifyContent: 'center' }, ring && { borderWidth: 2, borderColor: ring }]}>
      {person?.image ? <Image source={{ uri: person.image }} style={{ width: '100%', height: '100%' }} /> : <Text style={{ color: C.bone, fontWeight: '800', fontSize: size * 0.42 }}>{letter}</Text>}
    </View>
  );
}

function LiveDot({ color = C.good, rm }) {
  const a = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (rm) return undefined;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(a, { toValue: 1, duration: 900, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(a, { toValue: 0, duration: 0, useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [a, rm]);
  return (
    <View style={{ width: 10, height: 10, alignItems: 'center', justifyContent: 'center' }}>
      {!rm ? <Animated.View style={{ position: 'absolute', width: 10, height: 10, borderRadius: 5, backgroundColor: color, opacity: a.interpolate({ inputRange: [0, 1], outputRange: [0.6, 0] }), transform: [{ scale: a.interpolate({ inputRange: [0, 1], outputRange: [1, 2.4] }) }] }} /> : null}
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

const TABS = [
  { key: 'games', label: 'Open games', icon: '⚔️' },
  { key: 'tourneys', label: 'Tournaments', icon: '🏟️' },
  { key: 'live', label: 'Live now', icon: '🔥' },
  { key: 'results', label: 'Results', icon: '📜' },
  { key: 'mine', label: 'My matches', icon: '🗂️' },
];

/**
 * props:
 *  wallet          my wallet address (or null)
 *  feeBps          fallback fee
 *  rm              reduce motion
 *  balance         node shown top-right (balance pill)
 *  onBack()
 *  onChallenge()   open the "challenge everyone" wager screen
 *  onQuick()       open the quick-match wager screen
 *  onAccept(game)  a challenge card was tapped
 *  onJoinQuick(game)  play someone's waiting quick match (same wager)
 *  onTourney(t)    join an open tournament table (size + entry)
 *  onWatch(t)      open a running tournament's bracket
 *  busy            a deposit is in progress
 *  initialTab
 */
export default function KaijiLobby({ wallet, feeBps = 1000, rm, balance, onBack, onChallenge, onQuick, onAccept, onJoinQuick, onTourney, onWatch, busy, initialTab = 'games' }) {
  const [tab, setTab] = useState(initialTab);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [log, setLog] = useState(null);
  const [logError, setLogError] = useState(null);
  const [now, setNow] = useState(Date.now());
  const skew = useRef(0); // server clock − phone clock, so countdowns match the server

  const load = useCallback(async () => {
    try {
      const d = await getLobby();
      if (d?.now) skew.current = Date.parse(d.now) - Date.now();
      setData(d);
      setError(null);
    } catch (e) {
      setError(e.message === 'unknown_action' ? 'The lobby needs the latest Kaiji server update.' : "Couldn't reach the Kaiji server.");
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, POLL_MS);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const loadLog = useCallback(async () => {
    if (!wallet) return;
    try {
      setLog(await getMatchLog(wallet));
      setLogError(null);
    } catch (e) {
      setLogError(e.message === 'unknown_action' ? 'Your match log needs the latest Kaiji server update.' : "Couldn't load your matches.");
    }
  }, [wallet]);
  useEffect(() => {
    if (tab !== 'mine') return undefined;
    loadLog();
    const t = setInterval(loadLog, 10000);
    return () => clearInterval(t);
  }, [tab, loadLog]);

  const serverNow = now + skew.current;
  const dec = data?.decimals ?? 6;
  const fee = (data?.feeBps ?? feeBps) / 10000;
  const games = useMemo(() => (data?.games || []).filter((g) => Date.parse(g.expiresAt) > serverNow), [data, serverNow]);
  const counts = {
    games: games.length,
    tourneys: (data?.tourneys || []).length,
    live: (data?.live || []).length,
  };

  const renderGames = () => {
    const sorted = [...games].sort((a, b) => (a.kind === b.kind ? Date.parse(b.createdAt) - Date.parse(a.createdAt) : a.kind === 'challenge' ? -1 : 1));
    if (!sorted.length) {
      return (
        <Empty title="No open games right now" sub="Be the one who starts it. Everyone in Kaiji sees your challenge here, and gets a notification.">
          <Pressable style={[s.cta, busy && { opacity: 0.5 }]} onPress={onChallenge} disabled={busy} accessibilityRole="button">
            <Text style={s.ctaText}>⚔️  CHALLENGE EVERYONE</Text>
          </Pressable>
        </Empty>
      );
    }
    return (
      <View style={s.grid}>
        {sorted.map((g) => {
          const mine = wallet && g.player?.wallet === wallet;
          const left = Date.parse(g.expiresAt) - serverNow;
          const total = g.kind === 'challenge' ? Math.max(1, Date.parse(g.expiresAt) - Date.parse(g.createdAt)) : 45000;
          const wager = toTokens(g.wager, dec);
          const winT = toTokens(Number(g.wager) * 2 * (1 - fee), dec);
          return (
            <View key={g.id} style={[s.gameCard, g.kind === 'challenge' && s.gameCardHot, mine && { borderColor: C.dim }]}>
              <View style={s.rowCenter}>
                <Face person={g.player} size={40} ring={g.kind === 'challenge' ? C.flame : null} />
                <View style={{ flex: 1, marginLeft: 10, minWidth: 0 }}>
                  <Text style={s.name} numberOfLines={1}>{mine ? 'You' : publicName(g.player?.name, g.player?.wallet || 'Kaiji player')}</Text>
                  <Text style={s.recordSmall}>{recordText(g.record)}</Text>
                </View>
                <View style={[s.kindPill, g.kind === 'challenge' ? { backgroundColor: 'rgba(255,176,46,0.16)', borderColor: C.flame } : null]}>
                  <Text style={[s.kindText, g.kind === 'challenge' && { color: C.flame }]}>{g.kind === 'challenge' ? 'CHALLENGE' : 'QUICK'}</Text>
                </View>
              </View>
              <View style={[s.rowCenter, { marginTop: 10 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={s.wagerBig}>{wager} <Text style={s.wagerUnit}>SKR</Text></Text>
                  <Text style={s.small}>Winner takes {winT} SKR</Text>
                </View>
                {mine ? (
                  <Text style={[s.small, { color: C.flame }]}>Waiting for a taker…</Text>
                ) : (
                  <Pressable
                    style={({ pressed }) => [s.accept, (busy || !wallet) && { opacity: 0.5 }, pressed && { transform: [{ scale: 0.96 }] }]}
                    disabled={busy}
                    onPress={() => (g.kind === 'challenge' ? onAccept?.(g) : onJoinQuick?.(g))}
                    accessibilityRole="button"
                    accessibilityLabel={`${g.kind === 'challenge' ? 'Accept challenge from' : 'Play'} ${publicName(g.player?.name, g.player?.wallet || 'Kaiji player')} for ${wager} SKR`}
                  >
                    <Text style={s.acceptText}>{g.kind === 'challenge' ? 'ACCEPT' : 'PLAY'}</Text>
                  </Pressable>
                )}
              </View>
              <View style={s.timeTrack}>
                <View style={[s.timeFill, { width: `${Math.max(0, Math.min(100, (left / total) * 100))}%`, backgroundColor: left < 15000 ? C.bad : C.flame }]} />
              </View>
              <Text style={[s.small, { marginTop: 4 }]}>{left > 0 ? `Closes in ${clockOf(left)}` : 'Closing…'}</Text>
            </View>
          );
        })}
      </View>
    );
  };

  const renderTourneys = () => {
    const list = data?.tourneys || [];
    const closed = data && data.tourneyOpen === false;
    if (!list.length) {
      return (
        <Empty
          title={closed ? 'Tournaments are closed today' : 'No tournaments running'}
          sub={closed ? `They run Friday to Sunday. Next one opens ${data?.tourneyOpensAt ? new Date(data.tourneyOpensAt).toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' }) : 'Friday'}.` : 'Open a table: 6, 12 or 24 players. It starts the moment it fills.'}
        >
          {!closed ? (
            <Pressable style={s.cta} onPress={() => onTourney?.(null)} accessibilityRole="button"><Text style={s.ctaText}>🏟️  OPEN A TABLE</Text></Pressable>
          ) : null}
        </Empty>
      );
    }
    return (
      <View style={s.grid}>
        {list.map((t) => {
          const running = t.status === 'running';
          const pct = Math.round((t.joined / t.size) * 100);
          const pot = toTokens(Number(t.entry) * t.size * (1 - fee), dec);
          const left = t.expiresAt ? Date.parse(t.expiresAt) - serverNow : 0;
          return (
            <View key={t.id} style={[s.gameCard, running && s.gameCardHot]}>
              <View style={s.rowCenter}>
                <Text style={s.tourneyTitle}>{t.size}-player</Text>
                <View style={{ flex: 1 }} />
                {running ? (
                  <View style={[s.rowCenter, { gap: 6 }]}><LiveDot color={C.bad} rm={rm} /><Text style={[s.kindText, { color: C.bad }]}>ROUND {t.round}</Text></View>
                ) : (
                  <Text style={[s.kindText, { color: C.flame }]}>OPEN</Text>
                )}
              </View>
              <Text style={[s.small, { marginTop: 4 }]}>Entry {toTokens(t.entry, dec)} SKR · prize pool {pot} SKR</Text>
              {running ? (
                <Text style={[s.name, { marginTop: 10 }]}>{t.left} of {t.size} still in</Text>
              ) : (
                <>
                  <View style={[s.rowCenter, { marginTop: 10 }]}>
                    <Text style={s.name}>{t.joined}/{t.size} seats</Text>
                    <View style={{ flex: 1 }} />
                    <Text style={s.small}>{left > 0 ? `refunds in ${clockOf(left)}` : ''}</Text>
                  </View>
                  <View style={s.timeTrack}><View style={[s.timeFill, { width: `${pct}%` }]} /></View>
                </>
              )}
              <Pressable
                style={({ pressed }) => [running ? s.ghostBtn : s.accept, { marginTop: 10, alignSelf: 'stretch' }, pressed && { transform: [{ scale: 0.98 }] }]}
                onPress={() => (running ? onWatch?.(t) : onTourney?.(t))}
                accessibilityRole="button"
              >
                <Text style={running ? s.ghostBtnText : s.acceptText}>{running ? 'WATCH BRACKET' : `JOIN · ${toTokens(t.entry, dec)} SKR`}</Text>
              </Pressable>
            </View>
          );
        })}
      </View>
    );
  };

  const vsRow = (m, done) => {
    const aWon = done && m.outcome === 'win' && m.winner === 'a';
    const bWon = done && m.outcome === 'win' && m.winner === 'b';
    return (
      <View key={m.id} style={s.vsRow}>
        <View style={[s.vsSide]}>
          <Face person={m.a} size={30} ring={aWon ? C.flame : null} />
          <Text style={[s.vsName, aWon && { color: C.flame }, done && bWon && { color: C.dim }]} numberOfLines={1}>{m.a?.wallet === wallet ? 'You' : publicName(m.a?.name, m.a?.wallet || 'Kaiji player')}</Text>
        </View>
        <View style={{ alignItems: 'center', minWidth: 86 }}>
          <Text style={s.score}>{m.winsA} – {m.winsB}</Text>
          <Text style={s.tiny}>
            {m.tourneyId ? 'TOURNEY' : m.challenge ? '⚔️ CHALLENGE' : 'MATCH'}{!m.tourneyId ? ` · ${toTokens(m.wager, dec)} SKR` : ''}
          </Text>
          {done ? <Text style={s.tiny}>{m.outcome === 'draw' ? 'Draw · ' : ''}{ago(m.at, serverNow)}</Text> : <Text style={[s.tiny, { color: C.flame }]}>Round {m.round}</Text>}
        </View>
        <View style={[s.vsSide, { flexDirection: 'row-reverse' }]}>
          <Face person={m.b} size={30} ring={bWon ? C.flame : null} />
          <Text style={[s.vsName, { textAlign: 'right' }, bWon && { color: C.flame }, done && aWon && { color: C.dim }]} numberOfLines={1}>{m.b?.wallet === wallet ? 'You' : publicName(m.b?.name, m.b?.wallet || 'Kaiji player')}</Text>
        </View>
      </View>
    );
  };

  const renderLive = () => {
    const list = data?.live || [];
    if (!list.length) return <Empty title="Nobody is playing right now" sub="Matches appear here the moment they start." />;
    return <View>{list.map((m) => vsRow(m, false))}</View>;
  };
  const renderResults = () => {
    const list = data?.recent || [];
    if (!list.length) return <Empty title="No results yet" sub="Finished matches show up here." />;
    return <View>{list.map((m) => vsRow(m, true))}</View>;
  };

  const RESULT = {
    won: { label: 'WON', color: C.good },
    lost: { label: 'LOST', color: C.bad },
    draw: { label: 'DRAW', color: C.flame },
    void: { label: 'VOID', color: C.dim },
    cancelled: { label: 'REFUNDED', color: C.dim },
    no_opponent: { label: 'REFUNDED', color: C.dim },
    waiting: { label: 'WAITING', color: C.flame },
    playing: { label: 'PLAYING', color: C.flame },
    settling: { label: 'PAYING…', color: C.flame },
    settle_failed: { label: 'RETRYING', color: C.bad },
  };
  const renderMine = () => {
    if (!wallet) return <Empty title="Connect your wallet" sub="Your match log is tied to your wallet." />;
    if (logError && !log) return <Empty title="Couldn't load" sub={logError} />;
    if (!log) return <ActivityIndicator color={C.flame} style={{ marginTop: 30 }} />;
    const list = log.matches || [];
    if (!list.length) return <Empty title="No matches yet" sub="Every challenge, quick match and tournament match you play is logged here." />;
    const settled = list.filter((m) => ['won', 'lost', 'draw'].includes(m.result));
    const w = settled.filter((m) => m.result === 'won').length;
    const l = settled.filter((m) => m.result === 'lost').length;
    let net = 0;
    settled.forEach((m) => {
      if (m.kind === 'tourney') return;
      const wager = Number(m.wager) / 10 ** (log.decimals ?? 6);
      if (m.result === 'won') net += wager * 2 * (1 - (log.feeBps ?? 1000) / 10000) - wager;
      else if (m.result === 'lost') net -= wager;
    });
    return (
      <View>
        <View style={s.summary}>
          <Stat label="Played" value={String(settled.length)} />
          <Stat label="Won" value={String(w)} color={C.good} />
          <Stat label="Lost" value={String(l)} color={C.bad} />
          <Stat label="Net (matches)" value={`${net >= 0 ? '+' : ''}${Math.round(net * 100) / 100} SKR`} color={net >= 0 ? C.good : C.bad} />
        </View>
        {list.map((m) => {
          const r = RESULT[m.result] || { label: String(m.result).toUpperCase(), color: C.dim };
          const wagerT = toTokens(m.wager, log.decimals);
          return (
            <Pressable
              key={m.id}
              onPress={m.settleSig ? () => Linking.openURL(`https://solscan.io/tx/${m.settleSig}`) : undefined}
              style={({ pressed }) => [s.logRow, pressed && m.settleSig && { backgroundColor: 'rgba(255,255,255,0.09)' }]}
              accessibilityRole={m.settleSig ? 'link' : undefined}
              accessibilityLabel={`${r.label} against ${publicName(m.opponent?.name, m.opponent?.wallet || 'nobody')}, ${m.myWins} to ${m.oppWins}`}
            >
              <View style={[s.resultPill, { borderColor: r.color }]}><Text style={[s.resultText, { color: r.color }]}>{r.label}</Text></View>
              <Face person={m.opponent} size={28} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={s.vsName} numberOfLines={1}>{m.opponent ? `vs ${publicName(m.opponent.name, m.opponent.wallet || 'Kaiji player')}` : 'No opponent joined'}</Text>
                <Text style={s.tiny}>
                  {m.kind === 'tourney' ? `Tournament${m.tourneyRound ? ` · round ${m.tourneyRound}` : ''}` : m.kind === 'challenge' ? '⚔️ Challenge' : 'Quick match'}
                  {m.kind !== 'tourney' ? ` · ${wagerT} SKR` : ''} · {ago(m.createdAt, serverNow)}
                </Text>
              </View>
              {m.opponent ? <Text style={s.score}>{m.myWins} – {m.oppWins}</Text> : null}
              {m.settleSig ? <Text style={[s.tiny, { color: C.flame, marginLeft: 8 }]}>TX ↗</Text> : null}
            </Pressable>
          );
        })}
      </View>
    );
  };

  const body = { games: renderGames, tourneys: renderTourneys, live: renderLive, results: renderResults, mine: renderMine }[tab];

  return (
    <View style={{ flex: 1 }}>
      <View style={s.header}>
        <Pressable onPress={onBack} style={s.backBtn} accessibilityRole="button" accessibilityLabel="Go back"><Text style={s.backText}>‹</Text></Pressable>
        <Text style={s.title}>Lobby</Text>
        <View style={[s.rowCenter, { marginLeft: 12, gap: 6 }]}>
          <LiveDot rm={rm} />
          <Text style={[s.tiny, { color: C.good, letterSpacing: 1.5 }]}>LIVE</Text>
        </View>
        <View style={{ flex: 1 }} />
        <Pressable style={[s.headBtn, busy && { opacity: 0.5 }]} onPress={onQuick} disabled={busy} accessibilityRole="button">
          <Text style={s.headBtnText}>QUICK MATCH</Text>
        </Pressable>
        <Pressable style={[s.headBtn, s.headBtnHot, busy && { opacity: 0.5 }]} onPress={onChallenge} disabled={busy} accessibilityRole="button">
          <Text style={[s.headBtnText, { color: C.ink }]}>⚔️ CHALLENGE EVERYONE</Text>
        </Pressable>
        {balance}
      </View>

      <View style={{ flex: 1, flexDirection: 'row', gap: 14 }}>
        <View style={s.rail}>
          {TABS.map((t) => {
            const on = tab === t.key;
            const n = counts[t.key];
            return (
              <Pressable key={t.key} onPress={() => setTab(t.key)} style={[s.tab, on && s.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                <Text style={s.tabIcon}>{t.icon}</Text>
                <Text style={[s.tabText, on && { color: C.ink }]} numberOfLines={1}>{t.label}</Text>
                {n ? <View style={[s.count, on && { backgroundColor: C.ink }]}><Text style={[s.countText, on && { color: C.flame }]}>{n}</Text></View> : null}
              </Pressable>
            );
          })}
        </View>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 16 }} showsVerticalScrollIndicator={false}>
          {error && !data ? (
            <Empty title="Lobby unavailable" sub={error}>
              <Pressable style={s.ghostBtn} onPress={load} accessibilityRole="button"><Text style={s.ghostBtnText}>TRY AGAIN</Text></Pressable>
            </Empty>
          ) : !data ? (
            <ActivityIndicator color={C.flame} style={{ marginTop: 30 }} />
          ) : body()}
        </ScrollView>
      </View>
    </View>
  );
}

function Empty({ title, sub, children }) {
  return (
    <View style={s.empty}>
      <Text style={s.emptyTitle}>{title}</Text>
      <Text style={s.emptySub}>{sub}</Text>
      {children ? <View style={{ marginTop: 14 }}>{children}</View> : null}
    </View>
  );
}

function Stat({ label, value, color = C.bone }) {
  return (
    <View style={{ flex: 1, alignItems: 'center' }}>
      <Text style={[s.statVal, { color }]}>{value}</Text>
      <Text style={s.tiny}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 10, gap: 8 },
  backBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.ash, alignItems: 'center', justifyContent: 'center' },
  backText: { color: C.bone, fontSize: 30, marginTop: -4 },
  title: { fontFamily: FONT, color: C.ember, fontSize: 38, marginLeft: 6, transform: [{ rotate: '-2deg' }] },
  headBtn: { borderWidth: 1.5, borderColor: C.flame, borderRadius: 12, paddingVertical: 9, paddingHorizontal: 12 },
  headBtnHot: { backgroundColor: C.flame },
  headBtnText: { color: C.flame, fontWeight: '800', fontSize: 12.5, letterSpacing: 1 },
  rail: { width: 168, gap: 6 },
  tab: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 12, backgroundColor: C.ash, borderWidth: 1, borderColor: C.line },
  tabOn: { backgroundColor: C.flame, borderColor: C.flame },
  tabIcon: { fontSize: 15 },
  tabText: { flex: 1, color: C.bone, fontWeight: '700', fontSize: 13.5 },
  count: { minWidth: 22, height: 20, borderRadius: 10, paddingHorizontal: 6, backgroundColor: C.ember, alignItems: 'center', justifyContent: 'center' },
  countText: { color: C.ink, fontWeight: '800', fontSize: 11.5 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  gameCard: { flexGrow: 1, flexBasis: '46%', minWidth: 240, backgroundColor: C.card, borderRadius: 16, borderWidth: 1.5, borderColor: C.line, padding: 12 },
  gameCardHot: { borderColor: C.ember },
  rowCenter: { flexDirection: 'row', alignItems: 'center' },
  name: { color: C.bone, fontWeight: '800', fontSize: 15 },
  recordSmall: { color: C.flame, fontSize: 12, fontWeight: '700', marginTop: 1, letterSpacing: 0.5 },
  kindPill: { borderWidth: 1, borderColor: C.line, borderRadius: 8, paddingHorizontal: 7, paddingVertical: 3 },
  kindText: { color: C.dim, fontWeight: '800', fontSize: 10.5, letterSpacing: 1.2 },
  wagerBig: { color: C.bone, fontWeight: '900', fontSize: 24 },
  wagerUnit: { color: C.dim, fontSize: 13, fontWeight: '700' },
  small: { color: C.dim, fontSize: 12 },
  tiny: { color: C.dim, fontSize: 11 },
  accept: { backgroundColor: C.flame, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 18, alignItems: 'center' },
  acceptText: { color: C.ink, fontWeight: '900', letterSpacing: 1.2, fontSize: 13.5 },
  ghostBtn: { borderWidth: 1.5, borderColor: C.flame, borderRadius: 12, paddingVertical: 10, paddingHorizontal: 18, alignItems: 'center' },
  ghostBtnText: { color: C.flame, fontWeight: '800', letterSpacing: 1.2, fontSize: 13 },
  timeTrack: { height: 4, borderRadius: 2, backgroundColor: C.line, marginTop: 10, overflow: 'hidden' },
  timeFill: { height: 4, borderRadius: 2, backgroundColor: C.flame },
  tourneyTitle: { fontFamily: FONT, color: C.bone, fontSize: 24 },
  vsRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 10, marginBottom: 6, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  vsSide: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  vsName: { flex: 1, color: C.bone, fontWeight: '700', fontSize: 14 },
  score: { color: C.bone, fontWeight: '900', fontSize: 17, letterSpacing: 1 },
  logRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingHorizontal: 10, marginBottom: 6, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.05)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.08)' },
  resultPill: { width: 78, borderWidth: 1.5, borderRadius: 8, paddingVertical: 3, alignItems: 'center' },
  resultText: { fontWeight: '900', fontSize: 11, letterSpacing: 1 },
  summary: { flexDirection: 'row', backgroundColor: C.ash, borderRadius: 14, borderWidth: 1, borderColor: C.line, paddingVertical: 10, marginBottom: 10 },
  statVal: { fontWeight: '900', fontSize: 18 },
  empty: { alignItems: 'center', paddingVertical: 34, paddingHorizontal: 20 },
  emptyTitle: { fontFamily: FONT, color: C.bone, fontSize: 26, textAlign: 'center' },
  emptySub: { color: C.dim, fontSize: 13.5, textAlign: 'center', marginTop: 6, maxWidth: 420, lineHeight: 19 },
  cta: { backgroundColor: C.flame, borderRadius: 14, paddingVertical: 12, paddingHorizontal: 22, alignItems: 'center' },
  ctaText: { color: C.ink, fontWeight: '900', letterSpacing: 1.2, fontSize: 14 },
});
