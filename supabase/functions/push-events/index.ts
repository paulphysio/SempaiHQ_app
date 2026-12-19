// @ts-nocheck - Deno edge function
// push-events: called by the database (trigger public.push_event, see
// migrations/20261207_push_events.sql) whenever something notification-worthy is saved.
// Works out who should hear about it, adds it to their in-app bell and sends the phone push.
//
// Auth: the x-push-secret header must match public.push_config.secret (generated inside the
// database; only the service role can read it). Deploy with --no-verify-jwt: the database
// trigger has no user JWT.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.106.1';
import { sendPush, addToBell } from '../_shared/push.ts';

const admin = createClient(
  Deno.env.get('SUPABASE_URL')!,
  (Deno.env.get('SB_SECRET_KEY') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'))!,
);

let secretCache: string | null = null;
async function secret() {
  if (secretCache) return secretCache;
  const { data } = await admin.from('push_config').select('secret').eq('id', 1).maybeSingle();
  secretCache = data?.secret || null;
  return secretCache;
}

const clip = (s: unknown, n: number) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

async function person(id: string | null) {
  if (!id) return null;
  const { data } = await admin.from('users').select('id, name, wallet_address').eq('id', id).maybeSingle();
  return data;
}
const SHORT_ADDR = /^(?:Reader\s+)?[1-9A-HJ-NP-Za-km-z]{3,8}\s*(?:…|\.\.\.)\s*[1-9A-HJ-NP-Za-km-z]{3,8}$/;
const shortW = (w: any) => (w === '71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD' ? 'Treasury 01'
  : typeof w === 'string' && w.length > 12 ? `${w.slice(0, 4)}…${w.slice(-4)}` : '');
// username; otherwise the shortened wallet, never the full address
const nameOf = (u: any) => (u?.name && !BASE58.test(u.name) && !SHORT_ADDR.test(String(u.name).trim()) ? clip(u.name, 40) : shortW(u?.wallet_address) || 'Someone');

async function userIdsForWallets(wallets: string[]) {
  const ws = [...new Set(wallets.filter(Boolean))];
  if (!ws.length) return [];
  const ids = new Set<string>();
  const { data: a } = await admin.from('users').select('id').in('wallet_address', ws);
  (a || []).forEach((r: any) => ids.add(r.id));
  const { data: b } = await admin.from('user_wallets').select('user_id').in('address', ws);
  (b || []).forEach((r: any) => r.user_id && ids.add(r.user_id));
  return [...ids];
}

/** true the first time `key` is seen (a once-only / throttle marker). */
async function once(key: string) {
  const { error } = await admin.from('push_log').insert({ key });
  return !error;
}
/*
 * Crazy Corner @mentions: tell each person named in `text` (by username),
 * skipping anyone in `skip`. At most 10 people per post / reply, and each
 * person once per post (so editing or re-saving doesn't repeat it).
 */
async function tellMentioned(text: string, skip: Set<string>, who: string, actorId: string, postId: string, kind: 'post' | 'reply') {
  const names = [...new Set(String(text || '').match(/@[A-Za-z0-9_]{2,30}/g) || [])].map((m) => m.slice(1)).slice(0, 10);
  for (const name of names) {
    const safe = name.replace(/[\\%_]/g, '\\$&');
    const { data } = await admin.from('users').select('id').ilike('name', safe).limit(1);
    const id = data?.[0]?.id;
    if (!id || skip.has(id)) continue;
    skip.add(id);
    if (!(await once(`mention:${postId}:${id}`))) continue;
    const title = kind === 'post' ? `${who} mentioned you` : `${who} mentioned you in a reply`;
    await addToBell(admin, [id], { type: 'feed_mention', message: `${title}: “${clip(text, 80)}”`, actor_id: actorId, data: { postId } });
    await sendPush(admin, [id], { title, body: clip(text, 160), data: { type: 'feed_post', postId }, category: 'social' });
  }
}

/** true while fewer than `max` markers with this prefix exist (a simple daily/hourly cap). */
async function slot(prefix: string, max: number) {
  for (let k = 0; k < max; k += 1) if (await once(`${prefix}:${k}`)) return true;
  return false;
}
const bucket = (minutes: number) => Math.floor(Date.now() / (minutes * 60_000));

async function everyone(exclude: string | null) {
  const ids: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await admin.from('users').select('id').not('push_token', 'is', null).range(from, from + 999);
    ids.push(...(data || []).map((r: any) => r.id));
    if (!data || data.length < 1000) break;
  }
  return ids.filter((id) => id !== exclude);
}

// ─── money: who hears about each DAO-feed row ───────────────────────────────
// One money_events row = one transaction. `actor` is the person who did it (user_id, or the
// owner of `wallet`); `other` is the person on the receiving side (recipient_user_id, the
// title's creator, or the owner of `counterparty`). Each rule says what each of them gets:
//   push: bell + phone notification · bell: in-app bell only · omitted: nothing.
// Receipts for the reader's own payments are push (chosen 2026-12-13); a person's own wallet
// moves (send, swap, cash-out) only get a quiet bell receipt.

type Who = { id: string; name: string };
type Note = { title: string; body: string; push: boolean; data?: Record<string, unknown> };
type Ctx = { r: any; amt: string; actor: Who | null; other: Who | null; what: string };
type MoneyRule = {
  receipt?: (c: Ctx) => Note | null;
  other?: (c: Ctx) => Note | null;
  self?: boolean; // the actor IS the recipient (payouts): send `other` even when actor === other
  admins?: (c: Ctx) => Note | null; // every admin except the actor
  author?: (c: Ctx) => Note | null; // the Bazaar book's author (refund decisions)
  onceKey?: (r: any) => string; // group several rows into one notification
};

// Sent from the phone (reader-actions → money_event): the server checked the transaction is the
// caller's own, and sets meta.verified_to only when that wallet really received tokens in it.
const CLIENT_TYPES = new Set(['token_send', 'jupiter_swap', 'creator_tip', 'chapter_tip', 'hq_donation', 'cashout_link', 'cashout_cancel', 'wallet_move', 'dapp_tx', 'transfer']);

function fmtAmount(amount: unknown, asset: unknown) {
  const n = Number(amount);
  if (amount == null || !Number.isFinite(n) || n === 0) return '';
  const a = String(asset || '');
  const digits = a === 'SOL' ? 4 : n >= 1000 ? 0 : n >= 1 ? 2 : 4;
  return `${n.toLocaleString('en-US', { maximumFractionDigits: digits })} ${a}`.trim();
}
const withUsd = (r: any, amt: string) => {
  const usd = Number(r.usd_value);
  return amt && Number.isFinite(usd) && usd > 0 && r.asset !== 'USDC' ? `${amt} (~$${usd.toFixed(2)})` : amt;
};

const toDao = (category: string) => ({ type: 'money', category });
const R = (title: string, body: string, push: boolean, data?: Record<string, unknown>): Note => ({ title, body, push, data });

const MONEY_RULES: Record<string, MoneyRule> = {
  // ── reading ──
  chapter_unlock: {
    receipt: (c) => R('Chapter unlocked ✅', `${c.what} — you paid ${c.amt}.`, true, toDao('reading')),
    other: (c) => R('💸 A reader unlocked your chapter', `${c.actor?.name || 'Someone'} paid ${c.amt} for ${c.what}.`, true, toDao('reading')),
  },
  manga_unlock: {
    receipt: (c) => R('Manga unlocked ✅', `${c.what} — you paid ${c.amt}.`, true, toDao('reading')),
    other: (c) => R('💸 A reader unlocked your manga', `${c.actor?.name || 'Someone'} paid ${c.amt} for ${c.what}.`, true, toDao('reading')),
  },
  manga_subscription: {
    receipt: (c) => R('Subscription active ⭐', `${c.what} — you paid ${c.amt}.`, true, toDao('reading')),
    other: (c) => R('⭐ New subscriber', `${c.actor?.name || 'Someone'} subscribed to ${c.what} (${c.amt}).`, true, toDao('reading')),
  },
  ad_unlock: {
    other: (c) => R('📺 Chapter unlocked with an ad', `${c.actor?.name || 'A reader'} unlocked Chapter ${c.r.meta?.chapter ?? ''} of ${c.what} by watching an ad.`, false, toDao('reading')),
  },
  hq_pass: {
    receipt: (c) => R('HQ Access Pass active 🎟️', `You paid ${c.amt}. ${c.r.detail || ''}`.trim(), true, toDao('reading')),
  },

  // ── creators ──
  badge_purchase: {
    receipt: (c) => R('Badge unlocked 🏅', `${c.r.title} — you paid ${c.amt}.`, true, toDao('creators')),
    other: (c) => R('🏅 New badge supporter', `${c.actor?.name || 'Someone'} bought your ${c.r.title} (${c.amt}).`, true, toDao('creators')),
  },
  writer_subscription: {
    receipt: (c) => R('Subscription active ❤️', `${c.r.title} — you paid ${c.amt}.`, true, toDao('creators')),
    other: (c) => R('❤️ New subscriber', `${c.actor?.name || 'Someone'} took your ${c.r.title} (${c.amt}).`, true, toDao('creators')),
  },
  creator_tip: {
    receipt: (c) => R('Tip sent 🎁', `You tipped ${c.other?.name || 'a creator'} ${c.amt}.`, false, toDao('creators')),
    other: (c) => R('🎁 You got a tip!', `${c.actor?.name || 'Someone'} tipped you ${c.amt}.`, true, toDao('creators')),
  },
  chapter_tip: {
    receipt: (c) => R('Tip sent ☕', `You bought ${c.other?.name || 'the author'} a coffee — ${c.amt}.`, false, toDao('creators')),
    other: (c) => R('☕ Coffee & donuts incoming!', `${c.actor?.name || 'Someone'} tipped ${c.amt} for ${c.r.title.replace(/^Tip for /, '') || 'a chapter'}${c.r.meta?.platform_amount ? ' — 80% is yours' : ''}.`, true, toDao('creators')),
  },
  pioneer_badge: {
    receipt: (c) => R("🚩 You're a Pioneer!", `You were the first to pay ${c.other?.name || 'this creator'} — the Pioneer badge is yours.`, true, toDao('creators')),
    other: (c) => R('🚩 You have a new Pioneer', `${c.actor?.name || 'Someone'} was the first to open your account by paying you.`, true, toDao('creators')),
  },
  seeker_badge: {
    receipt: () => R('🔭 Seeker badge earned', 'Your tip opened a creator’s SKR account.', true, toDao('creators')),
    other: (c) => R('🔭 Your SKR account is open', `${c.actor?.name || 'Someone'} opened it with a tip.`, true, toDao('creators')),
  },
  held_earnings_paid: {
    self: true,
    // one payout transaction can settle many held payments: one notification per transaction
    onceKey: (r) => `held-paid:${r.tx_sig || r.id}`,
    other: () => R('💸 Your held earnings arrived', 'Readers’ payments that were waiting for your account just landed in your wallet.', true, toDao('creators')),
  },

  // ── bazaar ──
  bazaar_purchase: {
    receipt: (c) => R('Book purchased 📚', `“${c.what}” is in your library — you paid ${c.amt}.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    other: (c) => R('You made a sale! 💸', `“${c.what}” sold to ${c.actor?.name || 'a reader'} — ${c.amt}.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
  },
  bazaar_lend: {
    receipt: (c) => R('Book borrowed 📖', `“${c.what}” — you paid ${c.amt}.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    other: (c) => R('Someone borrowed your book 📖', `${c.actor?.name || 'A reader'} borrowed “${c.what}”.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
  },
  bazaar_refund_request: {
    receipt: (c) => R('Refund request sent', `${c.r.title}. An admin will review it.`, false, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    other: (c) => R('↩️ Refund requested', `${c.actor?.name || 'Someone'} asked for a refund — ${c.r.title.replace(/^Refund requested: /, '')}.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    admins: (c) => R('↩️ Refund to review', `${c.actor?.name || 'Someone'}: ${c.r.title}.`, true, { type: 'money', category: 'bazaar' }),
  },
  bazaar_refund: {
    other: (c) => R('✅ Refund approved', `${c.r.title.replace(/^Refund approved: /, '')} — ${c.amt || 'your payment'} is being returned.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    author: (c) => R('Refund approved', `${c.r.title}. The buyer no longer has access.`, false, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
  },
  bazaar_refund_declined: {
    other: (c) => R('Refund declined', `${c.r.title.replace(/^Refund declined: /, '')}${c.r.detail ? ` — ${c.r.detail}` : ''}.`, true, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
    author: (c) => R('Refund declined', `${c.r.title}. The buyer keeps access.`, false, { type: 'bazaar_book', bookId: c.r.meta?.book_id }),
  },

  // ── kaiji: results already push from the kaiji function / kaiji_matches — bell entries only ──
  kaiji_payout: { receipt: (c) => R('🏆 Kaiji winnings', `${c.r.title}: ${c.amt} sent to your wallet.`, false, { type: 'kaiji' }) },
  kaiji_refund: { receipt: (c) => R('Kaiji refund', `${c.r.title}: ${c.amt} returned.`, false, { type: 'kaiji' }) },
  kaiji_deposit_refund: { receipt: (c) => R('Kaiji deposit returned', `${c.amt} is back in your wallet.`, false, { type: 'kaiji' }) },

  // ── wallet ──
  token_send: {
    receipt: (c) => R('Sent ✈️', `${c.amt} to ${c.other?.name || 'another wallet'}.`, false, toDao('wallet')),
    other: (c) => R('📥 You received tokens', `${c.actor?.name || 'Someone'} sent you ${c.amt}.`, true, toDao('wallet')),
  },
  jupiter_swap: { receipt: (c) => R('Swap complete 🔄', c.r.title || `Swapped ${c.amt}.`, false, toDao('wallet')) },
  cashout_link: { receipt: (c) => R('Cash-out link created 💵', `${c.amt} is waiting in your Jupiter link. Keep the claim code private.`, false, toDao('wallet')) },
  cashout_cancel: { receipt: (c) => R('Cash-out link cancelled', `${c.amt} came back to your wallet.`, false, toDao('wallet')) },
  wallet_move: { receipt: (c) => R('Wallet upgraded 🔐', c.r.detail || 'Your funds moved to your new wallet.', false, toDao('wallet')) },

  // ── treasury ──
  withdrawal: { receipt: (c) => R('Withdrawal sent 💸', `${c.amt} is on its way to your wallet.`, true, toDao('treasury')) },
  reward_payout: {
    self: true,
    other: (c) => R('🎉 Your reading reward is here', `${c.amt} from the 10-day rewards (${c.r.detail || ''}).`, true, { type: 'rewards' }),
  },
  lending_reward: {
    self: true,
    other: (c) => R('🎉 Lending reward paid', `${c.r.title} — ${c.amt}.`, true, toDao('treasury')),
  },
  reward_pool_set: { admins: (c) => R('Reward pool changed', `${c.actor?.name || 'An admin'}: ${c.r.title}.`, false, { type: 'admin_payouts' }) },
  reward_carry_over: { admins: (c) => R('Rewards carried over', `${c.actor?.name || 'An admin'}: ${c.r.title}.`, false, { type: 'admin_payouts' }) },

  // ── points (only referrals reach this function — see the trigger's WHEN) ──
  points_referral: {
    self: true,
    other: () => R('🎉 +100 referral points', 'Thanks for growing SempaiHQ — the points count toward this cycle’s rewards.', true, { type: 'rewards' }),
  },
};

/** Name of the thing a feed row is about (novel / manga / book), when it has one. */
async function subjectOf(r: any): Promise<{ title: string; owner: string | null }> {
  const m = r.meta || {};
  if (m.novel_id) {
    const { data } = await admin.from('novels').select('title, user_id').eq('id', m.novel_id).maybeSingle();
    if (data) return { title: clip(data.title, 60), owner: data.user_id };
  }
  if (m.manga_id) {
    const { data } = await admin.from('manga').select('title, user_id').eq('id', m.manga_id).maybeSingle();
    if (data) return { title: clip(data.title, 60), owner: data.user_id };
  }
  if (m.book_id) {
    const { data } = await admin.from('bazaar_books').select('title, author_id').eq('id', m.book_id).maybeSingle();
    if (data) return { title: clip(data.title, 60), owner: data.author_id };
  }
  return { title: clip(r.detail || r.title, 60), owner: null };
}

async function deliver(ids: string[], note: Note | null, r: any, actorId: string | null) {
  const to = [...new Set(ids.filter(Boolean))];
  if (!note || !to.length) return;
  const data = { ...(note.data || {}), eventId: r.id };
  await addToBell(admin, to, { type: 'money', message: `${note.title} — ${note.body}`, actor_id: actorId, data: { ...data, label: note.title } });
  if (note.push) {
    await sendPush(admin, to, { title: note.title, body: note.body, data, category: data.type === 'kaiji' ? 'kaiji' : 'money', collapseId: `money-${r.id}` });
  }
}

async function moneyEvent(r: any) {
  const rule = MONEY_RULES[r.event_type];
  if (!rule) return;
  if (!(await once(`money:${r.id}`))) return; // pg_net can retry; one notification per row
  if (rule.onceKey && !(await once(rule.onceKey(r)))) return;

  const actorId: string | null = r.user_id || (r.wallet ? (await userIdsForWallets([r.wallet]))[0] || null : null);
  const subject = await subjectOf(r);

  let otherId: string | null = r.recipient_user_id || r.meta?.writer_id || subject.owner || null;
  if (!otherId && r.counterparty) {
    if (/^[0-9a-f-]{36}$/i.test(r.counterparty)) otherId = r.counterparty; // benefactor-payment stores the writer's id
    else if (BASE58.test(r.counterparty)) {
      // A phone-reported row only names a recipient the server saw receive tokens on-chain.
      const trusted = !CLIENT_TYPES.has(r.event_type) || r.meta?.verified_to === r.counterparty;
      if (trusted) otherId = (await userIdsForWallets([r.counterparty]))[0] || null;
    }
  }

  const actor = actorId ? { id: actorId, name: nameOf(await person(actorId)) } : null;
  const other = otherId ? { id: otherId, name: nameOf(await person(otherId)) } : null;
  const c: Ctx = { r: { ...r, title: String(r.title || '') }, amt: withUsd(r, fmtAmount(r.amount, r.asset)) || 'a payment', actor, other, what: subject.title || 'it' };

  if (rule.receipt && actorId) await deliver([actorId], rule.receipt(c), r, actorId);
  if (rule.other && otherId && (rule.self || otherId !== actorId)) await deliver([otherId], rule.other(c), r, rule.self ? null : actorId);
  if (rule.author && r.meta?.author_id && r.meta.author_id !== actorId) await deliver([r.meta.author_id], rule.author(c), r, actorId);
  if (rule.admins) {
    const { data } = await admin.from('users').select('id').eq('isSuperuser', true);
    const ids = (data || []).map((a: any) => a.id).filter((id: string) => id !== actorId);
    await deliver(ids, rule.admins(c), r, actorId);
  }
}

// ─── chat helpers ───────────────────────────────────────────────────────────
const pairKey = (a: string, b: string) => (a < b ? `${a}:${b}` : `${b}:${a}`);
/** ids from `ids` who have muted this chat (chat_prefs.muted_until in the future). */
async function mutedIn(ids: string[], chatKey: string) {
  if (!ids.length) return new Set<string>();
  const { data } = await admin.from('chat_prefs').select('user_id, muted_until').eq('chat_key', chatKey).in('user_id', ids);
  return new Set((data || []).filter((p: any) => p.muted_until && new Date(p.muted_until) > new Date()).map((p: any) => p.user_id));
}
/** What a chat message says in a notification. */
function chatBody(r: any) {
  if (r.deleted_at) return '';
  if (r.poll) return `📊 Poll: ${clip(r.poll.question || r.content, 140)}`;
  const kind: Record<string, string> = { image: '📷 Photo', gif: '🎞️ GIF', video: '🎥 Video', voice: '🎤 Voice message', file: '📄 Document' };
  const label = r.media_type ? kind[r.media_type] || '📎 Attachment' : r.media_url ? '📷 Photo' : '';
  if (r.content) return label ? `${label} · ${clip(r.content, 140)}` : clip(r.content, 160);
  return label || 'New message';
}

// ─── handlers, one per table ────────────────────────────────────────────────
const handlers: Record<string, (r: any, old: any) => Promise<void>> = {
  // A row in the DAO money feed → receipt / "you earned" / admin notices (rules above)
  async money_events(r) {
    await moneyEvent(r);
  },

  // Private message → the recipient
  async private_messages(r) {
    if (!r.recipient_id || r.recipient_id === r.sender_id) return;
    if (!(await once(`dm:${r.id}`))) return; // the trigger can retry; never push the same message twice
    if ((await mutedIn([r.recipient_id], pairKey(r.sender_id, r.recipient_id))).size) return;
    const from = await person(r.sender_id);
    const body = chatBody(r);
    await sendPush(admin, [r.recipient_id], {
      title: nameOf(from),
      body,
      data: { type: 'dm', userId: r.sender_id },
      category: 'messages',
      collapseId: `dm-${r.sender_id}`,
    });
  },

  // Reaction → the message's author (once per person per message)
  async chat_reactions(r) {
    if (!(await once(`react:${r.scope}:${r.message_id}:${r.user_id}`))) return;
    const table = r.scope === 'group' ? 'messages' : 'private_messages';
    const col = r.scope === 'group' ? 'user_id' : 'sender_id';
    const { data: msg } = await admin.from(table).select(`${col}, content`).eq('id', r.message_id).maybeSingle();
    const author = msg?.[col];
    if (!author || author === r.user_id) return;
    const who = nameOf(await person(r.user_id));
    await sendPush(admin, [author], {
      title: `${who} reacted ${r.emoji}`,
      body: msg.content ? `to: “${clip(msg.content, 120)}”` : 'to your message',
      data: r.scope === 'group' ? { type: 'community' } : { type: 'dm', userId: r.user_id },
      category: r.scope === 'group' ? 'community' : 'messages',
      collapseId: `react-${r.message_id}`,
    });
  },

  // Community chat → the person you replied to, and anyone you @mentioned
  async messages(r) {
    const mentioned: string[] = Array.isArray(r.mentions) ? r.mentions.filter((id: string) => id && id !== r.user_id).slice(0, 20) : [];
    let replyTo: string | null = null;
    if (r.parent_id) {
      const { data: parent } = await admin.from('messages').select('user_id').eq('id', r.parent_id).maybeSingle();
      if (parent?.user_id && parent.user_id !== r.user_id) replyTo = parent.user_id;
    }
    if (!replyTo && !mentioned.length) return;
    if (!(await once(`group:${r.id}`))) return;
    const muted = await mutedIn([...new Set([...(replyTo ? [replyTo] : []), ...mentioned])], 'group');
    const from = nameOf(await person(r.user_id));
    const body = chatBody(r);
    if (replyTo && !muted.has(replyTo)) {
      await sendPush(admin, [replyTo], { title: `${from} replied to you`, body, data: { type: 'community' }, category: 'community' });
    }
    const tagged = mentioned.filter((id) => id !== replyTo && !muted.has(id));
    if (tagged.length) {
      await sendPush(admin, tagged, { title: `${from} mentioned you in Community`, body, data: { type: 'community' }, category: 'community' });
    }
  },

  // Kaiji Tourney reminders (pg_cron): Friday–Sunday, 09:00 and 20:00 WAT, with sound, to every
  // phone with notifications on (anyone who muted Kaiji is skipped). record = { slot: 'morning' | 'night' }.
  async kaiji_weekend(r) {
    const slot = r?.slot === 'night' ? 'night' : 'morning';
    const wat = new Date(Date.now() + 60 * 60 * 1000); // WAT = UTC+1
    const dow = wat.getUTCDay(); // 5 Fri, 6 Sat, 0 Sun
    if (![5, 6, 0].includes(dow)) return;
    if (!(await once(`kaiji-weekend:${wat.toISOString().slice(0, 10)}:${slot}`))) return; // never twice
    const day = dow === 5 ? 'Day 1' : dow === 6 ? 'Day 2' : 'Final day';
    const msg = slot === 'morning'
      ? {
          title: `🏆 Kaiji Tourney · ${day} is live`,
          body: dow === 0
            ? 'Last day of the weekend knockout. Enter with your HQ Access Card and play for SKR prizes.'
            : 'The weekend knockout runs till Sunday night. Enter with your HQ Access Card and play for SKR prizes.',
        }
      : {
          title: dow === 0 ? '⏳ Kaiji Tourney ends at midnight' : `🌙 Kaiji Tourney · ${day} tonight`,
          body: dow === 0 ? 'Last call: get your final games in before the knockout closes.' : 'Get a few games in before bed. The knockout runs till Sunday night.',
        };
    const ids: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await admin.from('users').select('id').like('push_token', 'Expo%').range(from, from + 999);
      ids.push(...(data || []).map((u: any) => u.id));
      if (!data || data.length < 1000) break;
    }
    const res = await sendPush(admin, ids, { ...msg, data: { type: 'kaiji' }, category: 'kaiji', collapseId: `kaiji-weekend-${slot}` });
    console.log('[kaiji_weekend]', slot, day, 'sent', res?.sent ?? 0);
  },

  // Hourly (pg_cron): remove chat files whose time is up — saved by the recipient's phone,
  // expired (Community 14 days, private 30), deleted for everyone, or orphaned.
  async chat_media_sweep() {
    for (let round = 0; round < 10; round += 1) {
      const { data, error } = await admin.rpc('chat_media_due', { p_limit: 200 });
      if (error) { console.error('[sweep] due', error.message); return; }
      const paths = [...new Set((data || []).map((x: any) => x.path).filter(Boolean))] as string[];
      if (!paths.length) return;
      for (let i = 0; i < paths.length; i += 100) {
        const chunk = paths.slice(i, i + 100);
        const rm = await admin.storage.from('chat-files').remove(chunk);
        if (rm.error) { console.error('[sweep] remove', rm.error.message); return; }
        await admin.rpc('chat_media_gone', { p_paths: chunk });
      }
      if (paths.length < 200) return;
    }
  },

  // New Crazy Corner post → whoever it @mentions or quotes (every time), then
  // followers (at most once an hour per author)
  async feed_posts(r) {
    const told = new Set<string>([r.user_id]);
    const who0 = nameOf(await person(r.user_id));
    if (r.quoted_post_id) {
      const { data: q } = await admin.from('feed_posts').select('user_id').eq('id', r.quoted_post_id).maybeSingle();
      if (q?.user_id && !told.has(q.user_id)) {
        told.add(q.user_id);
        await addToBell(admin, [q.user_id], { type: 'feed_quote', message: `${who0} quoted your post: “${clip(r.content, 80)}”`, actor_id: r.user_id, data: { postId: r.id } });
        await sendPush(admin, [q.user_id], { title: `${who0} quoted your post`, body: clip(r.content, 160) || 'Tap to see it', data: { type: 'feed_post', postId: r.id }, category: 'social' });
      }
    }
    await tellMentioned(r.content, told, who0, r.user_id, r.id, 'post');
    if (!(await once(`post:${r.user_id}:${bucket(60)}`))) return;
    const { data } = await admin.from('feed_follows').select('follower_id').eq('following_id', r.user_id).limit(5000);
    const fans = (data || []).map((x: any) => x.follower_id).filter((id: string) => !told.has(id));
    if (!fans.length) return;
    const who = nameOf(await person(r.user_id));
    await sendPush(admin, fans, {
      title: `${who} posted in Crazy Corner`,
      body: clip(r.content, 160) || '📷 New photo',
      data: { type: 'feed_post', postId: r.id },
      category: 'social',
    });
  },

  // Like → the post's author, grouped: at most one push per post every 30 minutes
  async feed_post_likes(r) {
    const { data: post } = await admin.from('feed_posts').select('user_id, content, likes_count').eq('id', r.post_id).maybeSingle();
    if (!post?.user_id || post.user_id === r.user_id) return;
    if (!(await once(`like:${r.post_id}:${bucket(30)}`))) return;
    const who = nameOf(await person(r.user_id));
    const others = Math.max(0, Number(post.likes_count || 1) - 1);
    const title = others > 0 ? `${who} and ${others} other${others === 1 ? '' : 's'} liked your post` : `${who} liked your post`;
    await addToBell(admin, [post.user_id], { type: 'feed_like', message: `${title}: “${clip(post.content, 60)}”`, actor_id: r.user_id, data: { postId: r.post_id } });
    await sendPush(admin, [post.user_id], { title, body: clip(post.content, 120) || 'Your post', data: { type: 'feed_post', postId: r.post_id }, category: 'social', collapseId: `like-${r.post_id}` });
  },

  // Repost → the post's author, grouped: at most one push per post every 30 minutes
  async feed_shares(r) {
    const { data: post } = await admin.from('feed_posts').select('user_id, content, shares_count').eq('id', r.post_id).maybeSingle();
    if (!post?.user_id || post.user_id === r.user_id) return;
    if (!(await once(`repost:${r.post_id}:${bucket(30)}`))) return;
    const who = nameOf(await person(r.user_id));
    const others = Math.max(0, Number(post.shares_count || 1) - 1);
    const title = others > 0 ? `${who} and ${others} other${others === 1 ? '' : 's'} reposted your post` : `${who} reposted your post`;
    await addToBell(admin, [post.user_id], { type: 'feed_repost', message: `${title}: “${clip(post.content, 60)}”`, actor_id: r.user_id, data: { postId: r.post_id } });
    await sendPush(admin, [post.user_id], { title, body: clip(post.content, 120) || 'Your post', data: { type: 'feed_post', postId: r.post_id }, category: 'social', collapseId: `repost-${r.post_id}` });
  },

  // Reply → the post's author, and the person whose reply was answered
  async feed_comments(r) {
    const { data: post } = await admin.from('feed_posts').select('user_id').eq('id', r.post_id).maybeSingle();
    const targets = new Set<string>();
    let parentAuthor: string | null = null;
    if (r.parent_comment_id) {
      const { data: parent } = await admin.from('feed_comments').select('user_id').eq('id', r.parent_comment_id).maybeSingle();
      parentAuthor = parent?.user_id ?? null;
    }
    if (post?.user_id) targets.add(post.user_id);
    if (parentAuthor) targets.add(parentAuthor);
    targets.delete(r.user_id);
    const who = nameOf(await person(r.user_id));
    for (const id of targets) {
      const title = id === parentAuthor ? `${who} replied to you` : `${who} replied to your post`;
      await addToBell(admin, [id], { type: 'feed_reply', message: `${title}: “${clip(r.content, 80)}”`, actor_id: r.user_id, data: { postId: r.post_id } });
      await sendPush(admin, [id], { title, body: clip(r.content, 160), data: { type: 'feed_post', postId: r.post_id }, category: 'social' });
    }
    // @mentions in the reply (people already told above aren't told twice)
    await tellMentioned(r.content, new Set<string>([r.user_id, ...targets]), who, r.user_id, r.post_id, 'reply');
  },

  // Follow → the person followed (once per pair per day)
  async feed_follows(r) {
    if (!r.following_id || r.following_id === r.follower_id) return;
    if (!(await once(`follow:${r.follower_id}:${r.following_id}:${bucket(1440)}`))) return;
    const who = nameOf(await person(r.follower_id));
    await addToBell(admin, [r.following_id], { type: 'follow', message: `${who} started following you`, actor_id: r.follower_id, data: { userId: r.follower_id } });
    await sendPush(admin, [r.following_id], { title: 'New follower', body: `${who} started following you`, data: { type: 'profile', userId: r.follower_id }, category: 'social' });
  },

  // New Bazaar book → everyone (max 3 broadcasts a day per author)
  async bazaar_books(r) {
    if (r.status && r.status !== 'active') return;
    if (!(await once(`bazaar:${r.id}`))) return;
    if (!(await slot(`bazaar-author:${r.author_id}:${bucket(1440)}`, 3))) return; // max 3 announced uploads a day per author
    const who = clip(r.author_name, 40) || nameOf(await person(r.author_id));
    const targets = await everyone(r.author_id);
    const title = 'New in the Bazaar 📚';
    const body = `“${clip(r.title, 60)}” by ${who}`;
    await addToBell(admin, targets, { type: 'bazaar_new', message: `${body} is now in the Bazaar`, actor_id: r.author_id, data: { bookId: r.id } });
    await sendPush(admin, targets, { title, body, data: { type: 'bazaar_book', bookId: r.id }, category: 'bazaar' });
  },

  // Bazaar sale / loan: notified from its money_events row now (buyer receipt + author) — see
  // MONEY_RULES. The bazaar_purchases trigger still fires; with no handler it is skipped.

  // New manga / comic → everyone
  async manga(r) {
    if (!(await once(`manga:${r.id}`))) return;
    const who = clip(r.author, 40) || nameOf(await person(r.user_id));
    const targets = await everyone(r.user_id);
    const body = `“${clip(r.title, 60)}” by ${who}`;
    await addToBell(admin, targets, { type: 'new_manga', message: `New manga: ${body}`, manga_id: r.id, actor_id: r.user_id });
    await sendPush(admin, targets, { title: 'New manga just dropped 🎨', body, data: { type: 'new_manga', mangaId: r.id }, category: 'releases' });
  },

  // New novel → everyone
  async novels(r) {
    if (!(await once(`novel:${r.id}`))) return;
    const who = nameOf(await person(r.user_id));
    const targets = await everyone(r.user_id);
    const body = `“${clip(r.title, 60)}” by ${who}`;
    await addToBell(admin, targets, { type: 'new_novel', message: `New novel: ${body}`, novel_id: r.id, novel_title: clip(r.title, 120), actor_id: r.user_id });
    await sendPush(admin, targets, { title: 'New novel on SempaiHQ ✍️', body, data: { type: 'new_novel', novelId: r.id }, category: 'releases' });
  },

  // 10-day rewards: a cycle closed with payouts waiting → every admin (co-founders sign the batches)
  async reward_cycles(r) {
    if (r.status !== 'ready') return;
    if (!(await once(`reward-cycle-ready:${r.cycle_no}`))) return;
    const { data: admins } = await admin.from('users').select('id').eq('isSuperuser', true);
    const ids = (admins || []).map((a: any) => a.id);
    if (!ids.length) return;
    const { count } = await admin.from('reward_payouts').select('id', { count: 'exact', head: true }).eq('cycle_no', r.cycle_no).eq('status', 'pending');
    const body = `${count || 0} readers are waiting for ${Math.round(Number(r.pool_smp)).toLocaleString()} SMP. Open Admin → Payouts to sign.`;
    await addToBell(admin, ids, { type: 'rewards_ready', message: `10-day rewards ready: ${body}` });
    await sendPush(admin, ids, { title: '💸 Reward payouts ready to sign', body, data: { type: 'admin_payouts' }, category: 'money' });
  },

  // Kaiji: an open game → past Kaiji players; a finished match → both players
  async kaiji_matches(r, old) {
    if (r.status === 'waiting') {
      if (r.challenge) return; // challenges already notify through the kaiji function
      if (!(await once(`kaiji-open:${r.wallet_a}:${bucket(10)}`))) return;
      const { data } = await admin.from('kaiji_matches').select('wallet_a, wallet_b').order('created_at', { ascending: false }).limit(1000);
      const wallets = (data || []).flatMap((m: any) => [m.wallet_a, m.wallet_b]).filter((w: string) => w && w !== r.wallet_a);
      const [me] = await userIdsForWallets([r.wallet_a]);
      const targets = (await userIdsForWallets(wallets)).filter((id) => id !== me);
      if (!targets.length) return;
      const who = nameOf(await person(me));
      const stake = r.wager ? ` for ${Number(r.wager) / 1e6} SKR` : '';
      await sendPush(admin, targets, { title: '⚔️ A Kaiji game is open', body: `${who} is waiting for an opponent${stake}. Tap to play.`, data: { type: 'kaiji' }, category: 'kaiji', collapseId: 'kaiji-open' });
      return;
    }
    if (r.status === 'settled' && old?.status !== 'settled') {
      if (!(await once(`kaiji-done:${r.id}`))) return;
      const [a] = await userIdsForWallets([r.wallet_a]);
      const [b] = await userIdsForWallets([r.wallet_b]);
      const send = (id: string | undefined, title: string, body: string) =>
        id ? sendPush(admin, [id], { title, body, data: { type: 'kaiji' }, category: 'kaiji' }) : null;
      if (r.outcome === 'win') {
        const winner = r.winner === 'a' ? a : b;
        const loser = r.winner === 'a' ? b : a;
        const wName = nameOf(await person(winner));
        await send(winner, '🏆 You won at Kaiji!', 'Your winnings have been sent to your wallet.');
        await send(loser, 'Kaiji match over', `${wName} took this one. Rematch?`);
      } else if (r.outcome === 'draw') {
        await send(a, 'Kaiji: a draw', 'Your wager has been returned.');
        await send(b, 'Kaiji: a draw', 'Your wager has been returned.');
      }
    }
  },
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const s = await secret();
  if (!s || req.headers.get('x-push-secret') !== s) return new Response('Forbidden', { status: 403 });
  let body: any = null;
  try {
    body = await req.json();
  } catch {
    return new Response('Bad request', { status: 400 });
  }
  const h = handlers[body?.table];
  if (!h || !body?.record) return new Response(JSON.stringify({ skipped: true }), { status: 200 });
  try {
    await h(body.record, body.old);
  } catch (e) {
    console.error('[push-events]', body.table, (e as Error)?.message);
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
