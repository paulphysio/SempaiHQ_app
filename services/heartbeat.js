/*
 * "I'm here" — tells the server this reader has the app open, so the admin dashboard can show
 * who is online and how many readers were active this month. Signed-in accounts only, once every
 * two minutes while the app is in the foreground, never while it sits in the background.
 */
import { AppState } from 'react-native';
import { readerAction } from './readerActions';
import { markDelivered } from './chat';

const EVERY_MS = 2 * 60 * 1000;

export function startHeartbeat() {
  let timer = null;
  let last = 0;
  const beat = () => {
    if (Date.now() - last < 60 * 1000) return; // coming back to the app twice in a minute counts once
    last = Date.now();
    readerAction('ping').catch(() => {});
    markDelivered(); // chat: messages waiting for me have reached my phone (✓✓ for the sender)
  };
  const run = () => {
    if (timer) return;
    beat();
    timer = setInterval(beat, EVERY_MS);
  };
  const pause = () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
  if (AppState.currentState !== 'background') run();
  const sub = AppState.addEventListener('change', (s) => (s === 'active' ? run() : s === 'background' && pause()));
  return () => {
    pause();
    sub?.remove?.();
  };
}
