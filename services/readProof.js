import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { supabase } from './supabaseClient';
import { toast } from '../components/Toast';

/*
 * Proof of reading. Points and profile reading time only for real reading.
 *
 * 1. When a chapter opens, the server that serves it hands out a reading ticket
 *    (chapter-text / manga-chapter-pages; only for chapters this reader can open).
 *    It counts the chapter's words / pages and sets the minimum reading time.
 * 2. While the reader is actively reading, the app sends a beat every 15s with how
 *    far down they are. Actively reading = app open, this chapter on screen, and a scroll
 *    or page turn in the last 90s. The server's clock decides the time credited.
 * 3. The server marks the chapter read (and gives 100 points the first time) once they
 *    have read long enough, reached the end, and got there gradually.
 *
 * const proof = useReadProof({ contentType: 'novel', contentId, chapterKey, enabled });
 * proof.touch(progress 0..1) on every scroll / page turn.
 * Show the clock with <ReadingClock proof={proof} /> and the points hint with <ReadProofChip proof={proof} />
 * (components/ReadProof.js) — they tick on their own so the chapter screen doesn't re-render each second.
 */
const BEAT_MS = 15000;
const IDLE_MS = 90000;

async function openTicket(contentType, contentId, chapterKey) {
  const fn = contentType === 'manga' ? 'manga-chapter-pages' : 'chapter-text';
  const body = contentType === 'manga'
    ? { chapterId: chapterKey, readTicket: true }
    : { novelId: contentId, chapter: String(chapterKey), readTicket: true };
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error || !data?.ticket?.ok) return null;
  return data.ticket;
}

export function useReadProof({ contentType, contentId, chapterKey, enabled }) {
  const focused = useIsFocused();
  const [state, setState] = useState({ ticket: null, seconds: 0, minSeconds: 0, earns: false, proven: false, alreadyRead: false, points: 0 });
  const ticketRef = useRef(null);
  const progressRef = useRef(0);
  const lastTouchRef = useRef(0);
  const lastBeatRef = useRef(0);
  const inFlight = useRef(false);
  const activeRef = useRef(false); // app in front + this screen focused
  const appActive = useRef(AppState.currentState === 'active');
  const secondsRef = useRef(0); // ticks every second while reading (the screen doesn't re-render for it)

  // 1. ticket
  useEffect(() => {
    ticketRef.current = null;
    progressRef.current = 0;
    secondsRef.current = 0;
    setState({ ticket: null, seconds: 0, minSeconds: 0, earns: false, proven: false, alreadyRead: false, points: 0 });
    if (!enabled || !contentId || chapterKey == null) return undefined;
    let alive = true;
    (async () => {
      const { data: { session } = {} } = await supabase.auth.getSession().catch(() => ({ data: {} }));
      if (!session?.user || !alive) return;
      const t = await openTicket(contentType, contentId, chapterKey).catch(() => null);
      if (!alive || !t) return;
      ticketRef.current = t.id;
      secondsRef.current = t.activeSeconds || 0;
      progressRef.current = Math.max(progressRef.current, 0);
      lastTouchRef.current = Date.now();
      lastBeatRef.current = Date.now();
      setState({
        ticket: t.id, seconds: t.activeSeconds || 0, minSeconds: t.minSeconds || 0,
        earns: !!t.earns, proven: !!t.proven, alreadyRead: !!t.alreadyRead, points: 0,
      });
    })();
    return () => { alive = false; };
  }, [contentType, contentId, chapterKey, enabled]);

  const isActive = () => activeRef.current && Date.now() - lastTouchRef.current < IDLE_MS;

  const beat = useCallback(async () => {
    const id = ticketRef.current;
    if (!id || inFlight.current || Date.now() - lastBeatRef.current < 8000) return;
    inFlight.current = true;
    lastBeatRef.current = Date.now();
    try {
      const { data } = await supabase.rpc('read_beat', { p_ticket: id, p_progress: progressRef.current });
      if (data?.ok && ticketRef.current === id) {
        secondsRef.current = Math.max(secondsRef.current, data.activeSeconds || 0);
        setState((s) => ({
          ...s,
          seconds: Math.max(s.seconds, data.activeSeconds || 0),
          proven: !!data.proven,
          points: s.points + (data.points || 0),
        }));
        if (data.points > 0) toast.success(`+${data.points} points — chapter read`);
      }
    } catch {}
    inFlight.current = false;
  }, []);

  // 2. app in front / screen focused
  useEffect(() => {
    activeRef.current = focused && appActive.current;
    if (!focused) beat(); // leaving the chapter: send what was read since the last beat
  }, [focused, beat]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const was = appActive.current;
      appActive.current = next === 'active';
      activeRef.current = focused && appActive.current;
      if (was && !appActive.current && Date.now() - lastTouchRef.current < IDLE_MS) beat();
      if (!was && appActive.current) lastBeatRef.current = Date.now(); // time away isn't reading
    });
    return () => sub.remove();
  }, [focused, beat]);

  // beats every 15s while actively reading; the on-screen clock ticks each second
  useEffect(() => {
    if (!state.ticket) return undefined;
    const tick = setInterval(() => {
      if (!isActive()) return;
      secondsRef.current += 1;
      if (Date.now() - lastBeatRef.current >= BEAT_MS) beat();
    }, 1000);
    return () => { clearInterval(tick); };
  }, [state.ticket, beat]);

  // final beat when the chapter closes
  useEffect(() => () => {
    if (ticketRef.current && Date.now() - lastTouchRef.current < IDLE_MS) {
      supabase.rpc('read_beat', { p_ticket: ticketRef.current, p_progress: progressRef.current }).then(() => {}, () => {});
    }
  }, [contentType, contentId, chapterKey]);

  const touch = useCallback((progress) => {
    const was = Date.now() - lastTouchRef.current >= IDLE_MS;
    lastTouchRef.current = Date.now();
    if (was) lastBeatRef.current = Date.now(); // back from idle: the idle time isn't reading
    if (typeof progress === 'number' && progress > progressRef.current) {
      const crossedEnd = progressRef.current < 0.9 && progress >= 0.9;
      progressRef.current = Math.min(1, progress);
      if (crossedEnd) beat(); // reached the end — check right away
    }
  }, [beat]);

  const getSeconds = useCallback(() => secondsRef.current, []);
  return { ...state, touch, getSeconds };
}

/** "Read 2:10 more to earn 100 points" style countdown. */
export function formatClock(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}
