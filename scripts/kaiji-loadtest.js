#!/usr/bin/env node
/*
 * Kaiji tournament load test.
 *
 * Fills tournaments with made-up players ("bots") and plays every match to the end, the way real phones do:
 *   · each bot polls tourney_state every 3 s, and its match state every 1.5 s while it is playing;
 *   · it picks a random card from its hand after a human-like delay;
 *   · optional "viewers" poll the lobby every 4 s, like people sitting on the lobby screen.
 * No tokens move: the server's load-test mode (KAIJI_LOADTEST_KEY) skips deposits and payouts.
 *
 * Before running: set the KAIJI_LOADTEST_KEY secret on the kaiji function (24+ random characters) and
 * redeploy. Remove the secret again afterwards — without it the load-test actions are switched off.
 *
 * Usage (from the project folder):
 *   KAIJI_LOADTEST_KEY=... node scripts/kaiji-loadtest.js [--tourneys 3] [--size 24] [--entry 25]
 *        [--noshow 0] [--viewers 20] [--pick-min 0.6] [--pick-max 4] [--max-minutes 25] [--keep]
 *
 *   --noshow 0.05   chance a bot skips a whole match (tests pick timeouts and forfeits; slower: 35 s per round)
 *   --keep          leave the test tournaments in the database (default: delete them at the end)
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// ---------------------------------------------------------------- settings
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return dflt;
  const v = args[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
};
const TOURNEYS = Number(opt('tourneys', 3));
const SIZE = Number(opt('size', 24));
const ENTRY = Number(opt('entry', 25));
const NOSHOW = Number(opt('noshow', 0));
const VIEWERS = Number(opt('viewers', 20));
const PICK_MIN = Number(opt('pick-min', 0.6)) * 1000;
const PICK_MAX = Number(opt('pick-max', 4)) * 1000;
const MAX_MS = Number(opt('max-minutes', 25)) * 60_000;
const KEEP = !!opt('keep', false);

const env = {};
try {
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
  }
} catch { /* no .env */ }
const URL_ = process.env.SUPABASE_URL || env.SUPABASE_URL;
const ANON = process.env.SUPABASE_KEY || env.SUPABASE_KEY || env.SUPABASE_ANON_KEY;
const KEY = process.env.KAIJI_LOADTEST_KEY;
if (!URL_ || !ANON) { console.error('SUPABASE_URL / SUPABASE_KEY missing (.env)'); process.exit(1); }
if (!KEY) { console.error('Set KAIJI_LOADTEST_KEY (the same value as the kaiji function secret).'); process.exit(1); }

// ---------------------------------------------------------------- calls + stats
const stats = {}; // action -> { n, errors: {msg: count}, ms: [] }
let inFlight = 0;
let peakInFlight = 0;
const t0 = Date.now();

async function call(action, payload = {}) {
  const s = (stats[action] ??= { n: 0, errors: {}, ms: [] });
  const started = Date.now();
  inFlight++;
  peakInFlight = Math.max(peakInFlight, inFlight);
  try {
    const res = await fetch(`${URL_}/functions/v1/kaiji`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: ANON, Authorization: `Bearer ${ANON}` },
      body: JSON.stringify({ action, ...payload }),
    });
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { error: `HTTP ${res.status}: ${text.slice(0, 80)}` }; }
    if (!res.ok || body?.error) throw new Error(body?.error || `HTTP ${res.status}`);
    return body;
  } catch (e) {
    const msg = String(e.message || e).slice(0, 120);
    s.errors[msg] = (s.errors[msg] || 0) + 1;
    throw e;
  } finally {
    inFlight--;
    s.n++;
    s.ms.push(Date.now() - started);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => ms * (0.85 + Math.random() * 0.3);
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const fakeWallet = () => 'LoadTest' + Array.from(crypto.randomBytes(36), (b) => B58[b % 58]).join('');
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const a = [...arr].sort((x, y) => x - y);
  return a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
};
const elapsed = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;

let stopping = false;
const tourneyIds = new Set();
const done = new Set(); // bots finished

// ---------------------------------------------------------------- one bot
async function playMatch(bot, matchId) {
  const skip = Math.random() < NOSHOW;
  let lockedRound = 0;
  while (!stopping) {
    let st;
    try { st = await call('state', { secret: bot.secret, matchId }); } catch { await sleep(1500); continue; }
    const m = st.match;
    if (!m || ['settling', 'settled', 'settle_failed'].includes(m.status)) return;
    if (m.status === 'active' && !skip) {
      const mine = st.side === 'a' ? m.locked_a : m.locked_b;
      if (!mine && lockedRound !== m.round) {
        const hand = st.side === 'a' ? m.hand_a : m.hand_b;
        const cards = Object.entries(hand || {}).flatMap(([k, n]) => Array(Math.max(0, n)).fill(k));
        if (cards.length) {
          await sleep(PICK_MIN + Math.random() * (PICK_MAX - PICK_MIN));
          try {
            await call('pick', { secret: bot.secret, matchId, card: cards[Math.floor(Math.random() * cards.length)] });
            lockedRound = m.round;
            bot.picks++;
          } catch (e) {
            if (/already_locked|not_active/.test(e.message)) lockedRound = m.round;
          }
          continue;
        }
      }
    }
    await sleep(jitter(1500));
  }
}

async function runBot(bot) {
  // join (no deposit in load-test mode)
  for (let attempt = 0; attempt < 3 && !bot.tourneyId; attempt++) {
    try {
      const st = await call('loadtest_join', { key: KEY, wallet: bot.wallet, size: SIZE, entry: ENTRY, secret: bot.secret });
      bot.tourneyId = st.tourney.id;
      tourneyIds.add(bot.tourneyId);
    } catch (e) {
      if (/forbidden/.test(e.message)) { console.error('\nThe server refused the load-test key. Is KAIJI_LOADTEST_KEY set on the kaiji function and redeployed?'); process.exit(1); }
      await sleep(1000);
    }
  }
  if (!bot.tourneyId) { done.add(bot.wallet); return; }

  const played = new Set();
  while (!stopping) {
    let st;
    try { st = await call('tourney_state', { tourneyId: bot.tourneyId, secret: bot.secret }); } catch { await sleep(3000); continue; }
    const t = st.tourney;
    // knocked-out bots keep watching until the end, like real players (and semi-final losers still get
    // the 3rd-place match, which appears a moment after they are marked out)
    if (['paid', 'cancelled', 'pay_failed'].includes(t.status)) break;
    const mid = st.me?.matchId;
    if (mid && !played.has(mid)) {
      played.add(mid);
      bot.matches++;
      await playMatch(bot, mid);
      continue;
    }
    await sleep(jitter(3000));
  }
  done.add(bot.wallet);
}

async function runViewer() {
  while (!stopping) {
    try { await call('lobby'); } catch { /* counted */ }
    await sleep(jitter(4000));
  }
}

// ---------------------------------------------------------------- main
(async () => {
  const total = TOURNEYS * SIZE;
  console.log(`Kaiji load test: ${TOURNEYS} × ${SIZE}-player tournaments (${total} bots), ${VIEWERS} lobby viewers, entry ${ENTRY} SKR (no tokens move)`);
  console.log(`picks after ${PICK_MIN / 1000}–${PICK_MAX / 1000}s · no-show chance ${NOSHOW} · stops after ${MAX_MS / 60000} min\n`);

  const bots = Array.from({ length: total }, () => ({ wallet: fakeWallet(), secret: crypto.randomBytes(32).toString('hex'), tourneyId: null, matches: 0, picks: 0 }));
  const viewers = Array.from({ length: VIEWERS }, () => runViewer());
  // everyone joins within ~5 s, like a busy start
  const runs = bots.map((b, i) => sleep((i / total) * 5000).then(() => runBot(b)));

  const ticker = setInterval(() => {
    const reqs = Object.values(stats).reduce((n, s) => n + s.n, 0);
    const errs = Object.values(stats).reduce((n, s) => n + Object.values(s.errors).reduce((a, b) => a + b, 0), 0);
    process.stdout.write(`\r[${elapsed()}] tourneys ${tourneyIds.size} · bots done ${done.size}/${total} · requests ${reqs} (${(reqs / ((Date.now() - t0) / 1000)).toFixed(1)}/s) · errors ${errs} · in flight ${inFlight}   `);
  }, 1000);
  const timeout = setTimeout(() => { stopping = true; console.log('\n\nTime limit reached — stopping.'); }, MAX_MS);

  await Promise.all(runs);
  stopping = true;
  clearTimeout(timeout);
  await Promise.all(viewers);
  clearInterval(ticker);
  const secs = (Date.now() - t0) / 1000;
  console.log(`\n\nFinished in ${secs.toFixed(0)} s. Peak requests in flight: ${peakInFlight}.\n`);

  // latency table
  const rows = Object.entries(stats).sort((a, b) => b[1].n - a[1].n);
  console.log('action            calls   errors   p50 ms   p95 ms   p99 ms   max ms');
  for (const [a, s] of rows) {
    const e = Object.values(s.errors).reduce((x, y) => x + y, 0);
    console.log(`${a.padEnd(16)} ${String(s.n).padStart(6)} ${String(e).padStart(8)} ${String(pct(s.ms, 50)).padStart(8)} ${String(pct(s.ms, 95)).padStart(8)} ${String(pct(s.ms, 99)).padStart(8)} ${String(Math.max(0, ...s.ms)).padStart(8)}`);
  }
  const allErrors = rows.flatMap(([a, s]) => Object.entries(s.errors).map(([m, n]) => `  ${a}: ${m} × ${n}`));
  if (allErrors.length) console.log(`\nErrors:\n${allErrors.join('\n')}`);

  // server-side checks
  let failed = false;
  try {
    const rep = await call('loadtest_report', { key: KEY });
    console.log('\nTournaments:');
    for (const t of rep.tourneys) {
      const ok = t.status === 'paid' && !t.problems.length;
      if (!ok) failed = true;
      console.log(`  ${ok ? 'OK  ' : 'FAIL'} ${t.id.slice(0, 8)} ${t.size}p · ${t.status} · seated ${t.seated} · ${t.matches} matches (${t.replays} replays, ${t.draws} draws, ${t.voids} void) · filled in ${t.secondsToFill ?? '—'}s · played in ${t.secondsToFinish ?? '—'}s${t.problems.length ? ` · ${t.problems.join('; ')}` : ''}${t.error ? ` · server error: ${t.error}` : ''}`);
    }
    if (rep.tourneys.length !== TOURNEYS) { failed = true; console.log(`  FAIL expected ${TOURNEYS} tournaments, found ${rep.tourneys.length}`); }
  } catch (e) {
    failed = true;
    console.log(`\nCould not get the report: ${e.message}`);
  }

  if (!KEEP) {
    try {
      const c = await call('loadtest_cleanup', { key: KEY });
      console.log(`\nCleaned up: ${c.tourneysDeleted} test tournaments, ${c.matchesDeleted} test matches deleted.`);
    } catch (e) { console.log(`\nCleanup failed (${e.message}) — run again with nothing but: node scripts/kaiji-loadtest.js --tourneys 0`); }
  }
  console.log(failed ? '\nRESULT: problems found (see above).' : '\nRESULT: all tournaments completed correctly.');
  process.exit(failed ? 1 : 0);
})();
