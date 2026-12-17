// deno-lint-ignore-file no-explicit-any
// ════════════════════════════════════════════════════════════════════════
// reader-actions — the server side of things the app used to decide itself
// (Phase 3). The app sends { action, ...params } with the reader's sign-in;
// this function checks the rules and writes with the server key.
//
//   ad_unlock            one free (ad-watched) chapter per reader per day
//   comment_reward       points for commenting (10 rewarded comments / day)
//   comment_notify       tell the parent comment's author / the title's creator
//   notify_readers       creator → their readers (new chapter, new title, …)
//   announcement_notify  deliver an announcement (admins: everyone/audience;
//                        creators: their readers)
//   referral_bonus       +100 points to a new reader and their inviter, once
//   subscription_access  use a writer subscription for one chapter
//   benefactor_activate  verify a writer-subscription payment on-chain, activate
//   reward_timer_reset   restart the weekly reward countdown when it's due
// ════════════════════════════════════════════════════════════════════════
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.106.1";
import nacl from "https://esm.sh/tweetnacl@1.0.3";
import bs58 from "https://esm.sh/bs58@5.0.0";
import { sendPush, CATEGORIES } from "../_shared/push.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (Deno.env.get("SB_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) || "";
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const RPC_ENDPOINT = Deno.env.get("RPC_URL") || Deno.env.get("SOLANA_RPC_URL") ||
  Deno.env.get("HELIUS_RPC_URL") || "https://api.mainnet-beta.solana.com";
const PLATFORM_WALLET = "71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD";
const SYSTEM_USER = "6f859ff9-3557-473c-b8ca-f23fd9f7af27";
const MINTS: Record<string, string> = {
  USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  SKR: "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3",
  SOL: "So11111111111111111111111111111111111111112",
  SMP: "SMP1xiPwpMiLPpnJtdEmsDGSL9fR1rvat6NFGznKPor",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

class Refuse extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const startOfUtcDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.toISOString(); };
const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);
const uniq = (a: any[]) => [...new Set(a.filter(Boolean))];

// ─── who is calling ────────────────────────────────────────────────────────
async function caller(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new Refuse("Please sign in first", 401);
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user?.id) throw new Refuse("Please sign in first", 401);
  const authUser = data.user;

  let { data: row } = await admin.from("users")
    .select("id, name, wallet_address, weekly_points, referred_by, has_updated_profile, \"isSuperuser\", \"isWriter\", \"isArtist\"")
    .eq("id", authUser.id).maybeSingle();
  if (!row && authUser.email) {
    const { data: byEmail } = await admin.from("users")
      .select("id, name, wallet_address, weekly_points, referred_by, has_updated_profile, \"isSuperuser\", \"isWriter\", \"isArtist\"")
      .eq("email", authUser.email).limit(2);
    if (byEmail?.length === 1) row = byEmail[0];
  }
  if (!row) throw new Refuse("Account not found — please sign in again", 401);

  const { data: wallets } = await admin.from("user_wallets").select("address").eq("user_id", row.id);
  const myWallets = new Set(uniq([row.wallet_address, ...(wallets || []).map((w: any) => w.address)]));
  return { user: row, authId: authUser.id, authUser, myWallets, isAdmin: !!row.isSuperuser };
}

// ─── helpers ───────────────────────────────────────────────────────────────
async function amethystOf(userId: string) {
  const { data } = await admin.from("amethyst_balances").select("amethyst_balance").eq("user_id", userId).maybeSingle();
  return Number(data?.amethyst_balance) || 0;
}

async function logEvent(row: Record<string, unknown>) {
  await admin.from("wallet_events").insert({
    source_user_id: SYSTEM_USER, source_chain: "SOL", destination_chain: "SOL",
    timestamp: new Date().toISOString(), ...row,
  });
}

/** Has an event with exactly these details been recorded? (used as a once-only marker) */
async function eventExists(details: string) {
  const { data } = await admin.from("wallet_events").select("id").eq("event_details", details).limit(1);
  return !!data?.length;
}

async function push(userIds: string[], title: string, body: string, data: Record<string, unknown> = {}, category: string | null = null) {
  if (!userIds.length) return;
  try {
    await sendPush(admin, userIds, { title, body, data, category }); // skips people who muted this category
  } catch (e: any) {
    console.warn("[reader-actions] push failed:", e?.message);
  }
}

async function insertNotifications(rows: Record<string, unknown>[]) {
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from("notifications").insert(rows.slice(i, i + 500));
    if (error) console.warn("[reader-actions] notifications insert:", error.message);
  }
}

const CONTENT = {
  novel: { table: "novels", interactions: "novel_interactions", fk: "novel_id" },
  manga: { table: "manga", interactions: "manga_interactions", fk: "manga_id" },
} as const;

async function titleReaders(kind: "novel" | "manga", contentId: string) {
  const k = CONTENT[kind];
  const { data } = await admin.from(k.interactions).select("user_id").eq(k.fk, contentId);
  return uniq((data || []).map((r: any) => r.user_id));
}

async function creatorReaders(creatorId: string, excludeContentId?: string) {
  const ids: string[] = [];
  for (const kind of ["novel", "manga"] as const) {
    const k = CONTENT[kind];
    const { data: titles } = await admin.from(k.table).select("id").eq("user_id", creatorId);
    const titleIds = (titles || []).map((t: any) => t.id).filter((id: string) => id !== excludeContentId);
    for (let i = 0; i < titleIds.length; i += 100) {
      const { data: rows } = await admin.from(k.interactions).select("user_id").in(k.fk, titleIds.slice(i, i + 100));
      ids.push(...(rows || []).map((r: any) => r.user_id));
    }
  }
  return uniq(ids);
}

// ─── on-chain check for writer-subscription payments ──────────────────────
async function rpc(method: string, params: unknown[]) {
  const res = await fetch(RPC_ENDPOINT, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(10000),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

async function usdPrice(currency: string): Promise<number | null> {
  if (currency === "USDC") return 1;
  if (currency === "SMP") {
    // Live: what $1 of USDC buys on Jupiter Ultra (the classic quote API refuses SMP).
    try {
      const r = await fetch(`https://lite-api.jup.ag/ultra/v1/order?inputMint=${MINTS.USDC}&outputMint=${MINTS.SMP}&amount=1000000`, { signal: AbortSignal.timeout(4000) });
      const out = Number((await r.json())?.outAmount);
      if (out > 0) return 1 / (out / 1e6);
    } catch { /* fall back to the website's figure */ }
    try {
      const r = await fetch("https://www.sempaihq.com/api/smp-fallback-price", { signal: AbortSignal.timeout(4000) });
      const perUsd = Number((await r.json())?.fallbackPrice);
      return Number.isFinite(perUsd) && perUsd > 0 ? 1 / perUsd : null;
    } catch { return null; }
  }
  if (!MINTS[currency]) return null;
  try {
    const mint = MINTS[currency];
    const r = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`, { signal: AbortSignal.timeout(4000) });
    const p = Number((await r.json())?.[mint]?.usdPrice);
    return Number.isFinite(p) && p > 0 ? p : null;
  } catch { return null; }
}

/** USD value the writer + platform received from `payer` in this transaction. */
async function verifiedUsdReceived(signature: string, payer: string, authorWallet: string, currency: string) {
  let tx: any = null;
  for (let i = 0; i < 5 && !tx; i++) {
    tx = await rpc("getTransaction", [signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
    if (!tx) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!tx) throw new Refuse("Payment not found on Solana yet — please try again in a minute", 503);
  if (tx.meta?.err) throw new Refuse("Payment transaction failed on-chain");
  if (tx.blockTime && Date.now() / 1000 - tx.blockTime > 24 * 3600) throw new Refuse("Payment transaction is too old");

  const keys = (tx.transaction?.message?.accountKeys || []).map((k: any) => (typeof k === "string" ? k : k.pubkey));
  if (keys[0] !== payer) throw new Refuse("Payment was not made by this wallet");

  const recipients = new Set([authorWallet, PLATFORM_WALLET].filter((w) => w !== payer));
  let raw = 0;
  let decimals = currency === "SOL" ? 9 : 6;
  if (currency === "SOL") {
    keys.forEach((k: string, i: number) => {
      if (recipients.has(k)) raw += (tx.meta.postBalances[i] ?? 0) - (tx.meta.preBalances[i] ?? 0);
    });
  } else {
    const mint = MINTS[currency];
    if (!mint) throw new Refuse("Unsupported currency");
    const pre = new Map<number, number>();
    for (const b of tx.meta?.preTokenBalances || []) if (b.mint === mint) pre.set(b.accountIndex, Number(b.uiTokenAmount?.amount || 0));
    for (const b of tx.meta?.postTokenBalances || []) {
      if (b.mint !== mint || !recipients.has(b.owner)) continue;
      decimals = b.uiTokenAmount?.decimals ?? decimals;
      raw += Number(b.uiTokenAmount?.amount || 0) - (pre.get(b.accountIndex) || 0);
    }
  }
  if (raw <= 0) throw new Refuse("This transaction didn't pay the writer");
  const price = await usdPrice(currency);
  return { usd: price ? (raw / 10 ** decimals) * price : null, raw, tx };
}

// What the phone may add to the DAO money feed itself (its own wallet moves).
const PHONE_EVENT_TYPES = new Set([
  "token_send", "jupiter_swap", "creator_tip", "cashout_link", "cashout_cancel", "wallet_move", "dapp_tx", "transfer",
  "hq_donation", "chapter_tip",
]);
// Donations to SempaiHQ (DAO Governance donation jar) must land in this wallet
const HQ_TREASURY = "71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD";

/** How much `wallet` received in a parsed transaction: SOL, or the largest token it gained. */
function receivedBy(tx: any, wallet: string): { asset: string; amount: number; mint?: string } | null {
  const keys: string[] = (tx?.transaction?.message?.accountKeys || []).map((k: any) => (typeof k === "string" ? k : k.pubkey));
  const symbolOf = (mint: string) => Object.keys(MINTS).find((s) => MINTS[s] === mint) || `${mint.slice(0, 4)}…`;
  let best: { asset: string; amount: number; mint?: string } | null = null;
  const pre = new Map<string, number>();
  for (const b of tx?.meta?.preTokenBalances || []) {
    if (b.owner === wallet) pre.set(`${b.accountIndex}:${b.mint}`, Number(b.uiTokenAmount?.uiAmount || 0));
  }
  for (const b of tx?.meta?.postTokenBalances || []) {
    if (b.owner !== wallet) continue;
    const gained = Number(b.uiTokenAmount?.uiAmount || 0) - (pre.get(`${b.accountIndex}:${b.mint}`) || 0);
    if (gained > 0 && (!best || gained > best.amount)) best = { asset: symbolOf(b.mint), amount: gained, mint: b.mint };
  }
  if (best) return best;
  const i = keys.indexOf(wallet);
  if (i >= 0) {
    const lamports = (tx.meta?.postBalances?.[i] ?? 0) - (tx.meta?.preBalances?.[i] ?? 0);
    if (lamports > 0) return { asset: "SOL", amount: lamports / 1e9 };
  }
  return null;
}

function memosOf(tx: any): string[] {
  const out: string[] = [];
  const all: any[] = [...(tx?.transaction?.message?.instructions || [])];
  for (const inner of tx?.meta?.innerInstructions || []) all.push(...(inner.instructions || []));
  for (const ix of all) {
    if (ix?.program === "spl-memo" && typeof ix.parsed === "string") out.push(ix.parsed);
  }
  return out;
}

// HQ Access Pass: $1, 30 days, renewals stack onto the current expiry.
const HQ_PASS_USD = 1;
const HQ_PASS_DAYS = 30;
const BORROWS_PER_WEEK = 5;

// ─── actions ───────────────────────────────────────────────────────────────
type Ctx = Awaited<ReturnType<typeof caller>>;

/** Every badge a person owns: bought badges, badges bought as writer subscriptions (older built-in
 *  badges were only recorded there), and pioneer badges — across all of their wallets. */
async function badgesOf(userId: string, myWallets: Set<string>) {
  const TIER: Record<string, string> = { blue: "Blue", iron: "Iron", silver: "Silver", gold: "Gold" };
  const DESC: Record<string, string> = { blue: "Unlock 3 chapters", iron: "Unlock 6 chapters", silver: "Unlock 10 chapters", gold: "Unlock all chapters" };
  const [{ data: owned }, { data: pioneers }] = await Promise.all([
    admin.from("user_badges").select("id, badge_id, acquired_at, badges(*)").eq("user_id", userId),
    admin.from("pioneer_creators").select("creator_id, first_payment_at").eq("user_id", userId),
  ]);
  const wallets = [...myWallets].filter(Boolean);
  const { data: subs } = wallets.length
    ? await admin.from("writer_subscriptions").select("id, writer_id, plan_type, paid_at, expires_at")
        .in("benefactor_wallet", wallets).order("paid_at", { ascending: false }).limit(200)
    : { data: [] as any[] };

  const writerIds = uniq([
    ...(owned || []).map((b: any) => b.badges?.writer_id),
    ...(pioneers || []).map((p: any) => p.creator_id),
    ...(subs || []).map((s: any) => s.writer_id),
  ].filter(Boolean));
  const writers: Record<string, string> = {};
  if (writerIds.length) {
    const { data: ws } = await admin.from("users").select("id, name, wallet_address").in("id", writerIds);
    const addressy = /^(?:Reader\s+)?[1-9A-HJ-NP-Za-km-z]{3,8}\s*(?:…|\.\.\.)\s*[1-9A-HJ-NP-Za-km-z]{3,8}$|^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    (ws || []).forEach((w: any) => {
      const n = String(w.name || "").trim();
      const a = String(w.wallet_address || "");
      writers[w.id] = n && !addressy.test(n) ? n : a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : "Writer";
    });
  }

  const out: any[] = [...(owned || [])];
  const have = new Set(out.map((b: any) => `${b.badges?.writer_id}:${String(b.badges?.type || "").toLowerCase()}`));
  for (const s of subs || []) {
    const type = String(s.plan_type || "blue").toLowerCase();
    const key = `${s.writer_id}:${type}`;
    if (have.has(key)) continue;
    have.add(key);
    out.push({
      id: `sub-${s.id}`, badge_id: `sub-${s.id}`, acquired_at: s.paid_at, expires_at: s.expires_at,
      badges: { name: `${TIER[type] || "Writer"} Badge`, description: DESC[type] || "", type, image_url: "local", writer_id: s.writer_id },
    });
  }
  for (const p of pioneers || []) {
    const who = writers[p.creator_id] || "this writer";
    out.push({
      id: `pioneer-${p.creator_id}`, badge_id: `pioneer-${p.creator_id}`, acquired_at: p.first_payment_at,
      badges: { name: `Pioneer of ${who}`, description: `First reader to support ${who}`, type: "pioneer", image_url: "local", writer_id: p.creator_id },
    });
  }
  out.sort((a, b) => String(b.acquired_at || "").localeCompare(String(a.acquired_at || "")));
  return { badges: out, writers };
}

const FEATURED_MAX = 5;
async function featuredOf(userId: string): Promise<string[]> {
  const { data } = await admin.from("profile_featured_badges").select("badge_keys").eq("user_id", userId).maybeSingle();
  return Array.isArray(data?.badge_keys) ? data!.badge_keys.slice(0, FEATURED_MAX).map(String) : [];
}

const actions: Record<string, (ctx: Ctx, p: any) => Promise<unknown>> = {
  // ── HQ Access Pass ──────────────────────────────────────────────────────
  async hq_pass_status({ user }) {
    const { data: until } = await admin.rpc("hq_pass_expiry", { p_user: user.id });
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const { count } = await admin.from("bazaar_purchases").select("id", { count: "exact", head: true })
      .eq("buyer_id", user.id).eq("access_type", "lend").gte("created_at", since);
    return { expiresAt: until || null, active: !!until, borrowsThisWeek: count || 0, borrowLimit: BORROWS_PER_WEEK, priceUsd: HQ_PASS_USD, days: HQ_PASS_DAYS };
  },

  async hq_pass_buy({ user, myWallets }, p) {
    const wallet = String(p.walletAddress || "");
    const signature = String(p.signature || "");
    const currency = String(p.currency || "");
    if (!myWallets.has(wallet)) throw new Refuse("That wallet isn't yours");
    if (!signature) throw new Refuse("Missing payment");
    // The app offers USDC, SOL, SKR; SMP stays accepted for older app versions.
    if (!["SOL", "USDC", "SKR", "SMP"].includes(currency)) throw new Refuse("Pay with USDC, SOL or SKR");

    const { data: used } = await admin.from("hq_passes").select("user_id, expires_at").eq("tx_signature", signature).maybeSingle();
    if (used) {
      if (used.user_id === user.id) return { active: true, expiresAt: used.expires_at, already: true };
      throw new Refuse("This payment was already used");
    }

    const { usd, raw, tx } = await verifiedUsdReceived(signature, wallet, PLATFORM_WALLET, currency);
    if (!memosOf(tx).some((m) => m.includes(`hqpass:${user.id}`))) throw new Refuse("This payment isn't tagged for an HQ Pass");
    if (usd != null && usd < HQ_PASS_USD * 0.8) throw new Refuse("Payment is below the $1 pass price");

    const { data: current } = await admin.rpc("hq_pass_expiry", { p_user: user.id });
    const startsAt = current && new Date(current) > new Date() ? new Date(current) : new Date();
    const expiresAt = new Date(startsAt.getTime() + HQ_PASS_DAYS * 86400000);
    const decimals = currency === "SOL" ? 9 : 6;
    const { error } = await admin.from("hq_passes").insert({
      user_id: user.id, wallet, tx_signature: signature, currency, amount: raw / 10 ** decimals,
      usd: usd ?? HQ_PASS_USD, starts_at: startsAt.toISOString(), expires_at: expiresAt.toISOString(),
    });
    if (error) {
      if ((error as any).code === "23505") return { active: true, already: true };
      throw new Error(error.message);
    }
    // DAO money feed: the pass payment went straight to the platform (revenue) wallet
    try {
      await admin.from("money_events").insert({
        event_type: "hq_pass", direction: "in", asset: currency, amount: raw / 10 ** decimals,
        usd_value: usd ?? HQ_PASS_USD, wallet, counterparty: PLATFORM_WALLET, user_id: user.id,
        title: "HQ Access Pass", detail: `${HQ_PASS_DAYS} days`, tx_sig: signature,
        meta: { expires_at: expiresAt.toISOString() },
      });
    } catch (_) { /* the feed never blocks the pass */ }
    return { active: true, expiresAt: expiresAt.toISOString() };
  },

  // Before paying for a borrow: does this person have a pass, and borrows left this week?
  async lend_check({ user }) {
    const { data: until } = await admin.rpc("hq_pass_expiry", { p_user: user.id });
    if (!until) return { ok: false, reason: "pass_required" };
    const since = new Date(Date.now() - 7 * 86400000).toISOString();
    const { count } = await admin.from("bazaar_purchases").select("id", { count: "exact", head: true })
      .eq("buyer_id", user.id).eq("access_type", "lend").gte("created_at", since);
    if ((count || 0) >= BORROWS_PER_WEEK) return { ok: false, reason: "weekly_limit", used: count, limit: BORROWS_PER_WEEK };
    return { ok: true, used: count || 0, limit: BORROWS_PER_WEEK, passExpiresAt: until };
  },

  // ── Admin: who the admins are ───────────────────────────────────────────
  async admin_list_admins({ isAdmin }) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const { data, error } = await admin.from("users")
      .select("id, name, image, email, wallet_address, created_at")
      .eq("isSuperuser", true)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    const { count: passes } = await admin.from("hq_passes").select("user_id", { count: "exact", head: true }).gt("expires_at", new Date().toISOString());
    const { data: rewards } = await admin.from("lending_rewards")
      .select("period, rank, borrows, amount_smp, pool_smp, status, error, tx_signature, bazaar_books(title)")
      .order("period", { ascending: false }).order("rank", { ascending: true }).limit(9);
    return { count: data?.length || 0, admins: data || [], activePasses: passes || 0, lendingRewards: rewards || [] };
  },

  async ad_unlock({ user, myWallets }, p) {
    const novelId = String(p.novelId || "");
    const chapterNumber = parseInt(p.chapterNumber, 10);
    if (!novelId || !Number.isFinite(chapterNumber)) throw new Refuse("Missing chapter");
    const wallet = p.walletAddress ? String(p.walletAddress) : user.wallet_address;
    if (wallet && !myWallets.has(wallet)) throw new Refuse("That wallet isn't yours");

    const { data: today } = await admin.from("ad_based_unlocks").select("id")
      .eq("user_id", user.id).gte("ad_watched_at", startOfUtcDay()).limit(1);
    if (today?.length) throw new Refuse("You've already used today's free ad unlock — come back tomorrow", 429);

    const now = new Date().toISOString();
    const { error } = await admin.from("ad_based_unlocks").insert({
      user_id: user.id, novel_id: novelId, chapter_number: chapterNumber, unlocked_at: now, ad_watched_at: now,
    });
    if (error) throw new Error(error.message);
    if (wallet) {
      await admin.from("chapter_payments").insert({
        wallet_address: wallet, novel_id: novelId, chapter_number: chapterNumber, payment_type: "AD_BASED",
        currency: "FREE", amount: 0, transaction_id: `AD_UNLOCK_${user.id}_${Date.now()}`, created_at: now,
      });
    }
    return { unlocked: true };
  },

  async comment_reward({ user }, p) {
    const table = String(p.table || "");
    if (!["comments", "manga_comments", "manga_detail_comments"].includes(table)) throw new Refuse("Unknown comment type");
    const { data: c } = await admin.from(table).select("id, user_id, created_at, content").eq("id", p.commentId).maybeSingle();
    if (!c || c.user_id !== user.id) throw new Refuse("Comment not found");
    if (Date.now() - new Date(c.created_at).getTime() > 15 * 60 * 1000) throw new Refuse("Too late to reward this comment");
    if (String(c.content || "").trim().length < 2) return { rewarded: false, reason: "too_short" };

    const marker = `comment_reward:${table}:${c.id}`;
    if (await eventExists(marker)) return { rewarded: false, reason: "already" };
    const { count } = await admin.from("wallet_events").select("id", { count: "exact", head: true })
      .eq("destination_user_id", user.id).like("event_details", "comment_reward:%").gte("timestamp", startOfUtcDay());
    if ((count || 0) >= 10) return { rewarded: false, reason: "daily_limit" };

    const bal = await amethystOf(user.id);
    const points = bal >= 5e6 ? 25 : bal >= 1e6 ? 20 : bal >= 5e5 ? 17 : bal >= 2.5e5 ? 15 : bal >= 1e5 ? 12 : 10;
    // award_points records the reason (source) so the DAO Points tab can say "Comment points"
    await admin.rpc("award_points", { p_user: user.id, p_points: points, p_source: "comment_reward", p_ref: marker });
    await admin.from(table).update({ is_rewarded: true }).eq("id", c.id);
    await logEvent({ destination_user_id: user.id, event_type: "credit", amount_change: points, source_currency: "Token",
      event_details: marker, wallet_address: user.wallet_address });
    return { rewarded: true, points };
  },

  async comment_notify({ user }, p) {
    const table = String(p.table || "");
    if (!["comments", "manga_comments", "manga_detail_comments"].includes(table)) throw new Refuse("Unknown comment type");
    const { data: c } = await admin.from(table).select("*").eq("id", p.commentId).maybeSingle();
    if (!c || c.user_id !== user.id) throw new Refuse("Comment not found");
    if (Date.now() - new Date(c.created_at).getTime() > 15 * 60 * 1000) return { notified: 0 };

    const who = clip(user.name || "A reader", 40);
    const rows: Record<string, unknown>[] = [];
    const scope: Record<string, unknown> = {};
    let owner: string | null = null;
    let title = "";
    if (c.novel_id) {
      const { data: n } = await admin.from("novels").select("user_id, title").eq("id", c.novel_id).maybeSingle();
      owner = n?.user_id ?? null; title = n?.title || "";
      Object.assign(scope, { novel_id: c.novel_id, novel_title: title, ...(c.chapter != null ? { chapter: c.chapter } : {}) });
    } else if (c.manga_id) {
      const { data: m } = await admin.from("manga").select("user_id, title").eq("id", c.manga_id).maybeSingle();
      owner = m?.user_id ?? null; title = m?.title || "";
      Object.assign(scope, { manga_id: c.manga_id });
    }

    let parentAuthor: string | null = null;
    if (c.parent_id) {
      const { data: parent } = await admin.from(table).select("user_id").eq("id", c.parent_id).maybeSingle();
      parentAuthor = parent?.user_id ?? null;
      if (parentAuthor && parentAuthor !== user.id) {
        rows.push({ user_id: parentAuthor, type: "reply", message: `${who} replied to your comment${title ? ` on ${title}` : ""}`, comment_id: c.id, is_read: false, ...scope });
      }
    }
    if (p.notifyOwner && owner && owner !== user.id && owner !== parentAuthor) {
      rows.push({ user_id: owner, type: "comment", message: `${who} commented on ${title || "your work"}`, comment_id: c.id, is_read: false, ...scope });
    }
    await insertNotifications(rows);
    const open: Record<string, unknown> = c.novel_id ? { type: "comment", novelId: c.novel_id } : c.manga_id ? { type: "comment", mangaId: c.manga_id } : { type: "comment" };
    for (const row of rows) {
      await push([row.user_id as string], row.type === "reply" ? `${who} replied to you` : `New comment on ${clip(title || "your work", 50)}`, clip(c.content || c.comment || "", 160) || String(row.message), open, "social");
    }
    return { notified: rows.length };
  },

  // Notification settings: which categories this person wants on their phone
  async notif_prefs_get({ user }) {
    const { data } = await admin.from("notification_prefs").select("prefs").eq("user_id", user.id).maybeSingle();
    const prefs: Record<string, boolean> = {};
    for (const k of CATEGORIES) prefs[k] = data?.prefs?.[k] !== false;
    return { prefs };
  },
  async notif_prefs_set({ user }, p) {
    const prefs: Record<string, boolean> = {};
    for (const k of CATEGORIES) if (typeof p?.prefs?.[k] === "boolean") prefs[k] = p.prefs[k];
    const { data: cur } = await admin.from("notification_prefs").select("prefs").eq("user_id", user.id).maybeSingle();
    const next = { ...(cur?.prefs || {}), ...prefs };
    const { error } = await admin.from("notification_prefs").upsert({ user_id: user.id, prefs: next, updated_at: new Date().toISOString() });
    if (error) throw new Refuse("Could not save your settings");
    return { prefs: next };
  },

  async notify_readers({ user, isAdmin }, p) {
    const kind = p.kind === "manga" ? "manga" : "novel";
    const contentId = String(p.contentId || "");
    const { data: content } = await admin.from(CONTENT[kind].table).select("id, user_id, title").eq("id", contentId).maybeSingle();
    if (!content) throw new Refuse("Title not found");
    if (content.user_id !== user.id && !isAdmin) throw new Refuse("Only the creator can notify this title's readers", 403);

    const targets = (p.audience === "creator"
      ? await creatorReaders(content.user_id, contentId)
      : await titleReaders(kind, contentId)).filter((id) => id !== user.id);
    if (!targets.length) return { notified: 0 };

    const type = ["new_chapter", "new_novel", "new_manga", "new_title", "announcement", "update"].includes(p.type) ? p.type : "update";
    const message = clip(p.message || p.body || `New update on ${content.title}`, 300);
    const extra: Record<string, unknown> = kind === "novel"
      ? { novel_id: contentId, novel_title: content.title, ...(p.chapter != null ? { chapter: clip(p.chapter, 20) } : {}) }
      : { manga_id: contentId };
    // Push "tap to open" data: only known keys, and the title id always comes from the server.
    const d = (p.data && typeof p.data === "object") ? p.data : {};
    const bellData = d.chapterId != null ? { data: { type, chapterId: clip(d.chapterId, 40) } } : {};
    await insertNotifications(targets.map((id) => ({ user_id: id, type, message, is_read: false, ...extra, ...bellData })));

    const pushData: Record<string, string> = { type };
    if (kind === "novel") pushData.novelId = contentId; else pushData.mangaId = contentId;
    if (d.chapterId != null) pushData.chapterId = clip(d.chapterId, 40);
    await push(targets, clip(p.title || content.title, 80), clip(p.body || message, 180), pushData, "releases");
    return { notified: targets.length };
  },

  async announcement_notify({ user, isAdmin }, p) {
    const { data: a } = await admin.from("announcements").select("*").eq("id", p.announcementId).maybeSingle();
    if (!a) throw new Refuse("Announcement not found");
    if (a.user_id !== user.id && !isAdmin) throw new Refuse("Not your announcement", 403);

    let targets: string[] = [];
    if (a.is_superuser_announcement) {
      if (!isAdmin) throw new Refuse("Admins only", 403);
      let q = admin.from("users").select("id");
      if (a.audience === "writers") q = q.eq("isWriter", true);
      else if (a.audience === "artists") q = q.eq("isArtist", true);
      else if (a.audience === "creators") q = q.or("isWriter.eq.true,isArtist.eq.true");
      for (let from = 0; ; from += 1000) {
        const { data } = await q.range(from, from + 999);
        targets.push(...(data || []).map((r: any) => r.id));
        if (!data || data.length < 1000) break;
      }
    } else {
      targets = await creatorReaders(user.id);
    }
    targets = uniq(targets).filter((id) => id !== user.id);
    const message = clip(`${a.title}: ${a.message}`, 400);
    await insertNotifications(targets.map((id) => ({ user_id: id, type: "announcement", message, is_read: false })));
    await push(targets, clip(a.title, 80), clip(a.message, 180), { type: "announcement", announcementId: a.id }, "announcements");
    return { notified: targets.length };
  },

  async referral_bonus({ user }) {
    if (!user.referred_by) return { awarded: false, reason: "no_referrer" };
    const marker = `referral_bonus:${user.id}`;
    if (await eventExists(marker)) return { awarded: false, reason: "already" };

    // referred_by may hold the inviter's id or wallet address
    const ref = String(user.referred_by);
    const isUuid = /^[0-9a-f-]{36}$/i.test(ref);
    const { data: inviter } = await admin.from("users").select("id, wallet_address")
      .eq(isUuid ? "id" : "wallet_address", ref).maybeSingle();
    if (!inviter || inviter.id === user.id) return { awarded: false, reason: "bad_referrer" };

    // source "referral" → DAO Points tab + a "+100 referral points" notification to both
    await admin.rpc("award_points", { p_user: user.id, p_points: 100, p_source: "referral", p_ref: marker });
    await admin.rpc("award_points", { p_user: inviter.id, p_points: 100, p_source: "referral", p_ref: `referral_inviter:${user.id}` });
    await logEvent({ destination_user_id: user.id, event_type: "credit", amount_change: 100, source_currency: "Token",
      event_details: marker, wallet_address: user.wallet_address });
    await logEvent({ destination_user_id: inviter.id, event_type: "credit", amount_change: 100, source_currency: "Token",
      event_details: `referral_inviter:${user.id}`, wallet_address: inviter.wallet_address });
    return { awarded: true, points: 100 };
  },

  async subscription_access({ myWallets }, p) {
    const novelId = String(p.novelId || "");
    const chapterNumber = parseInt(p.chapterNumber, 10);
    const wallet = String(p.walletAddress || "");
    if (!myWallets.has(wallet)) throw new Refuse("That wallet isn't yours");
    const { data: novel } = await admin.from("novels").select("id, user_id").eq("id", novelId).maybeSingle();
    if (!novel || !Number.isFinite(chapterNumber)) throw new Refuse("Chapter not found");

    const { data: sub } = await admin.from("writer_subscriptions").select("*")
      .eq("benefactor_wallet", wallet).eq("writer_id", novel.user_id).eq("is_active", true).maybeSingle();
    if (!sub) return { access: false };
    if (sub.expires_at && new Date(sub.expires_at) <= new Date()) {
      await admin.from("writer_subscriptions").update({ is_active: false }).eq("id", sub.id);
      return { access: false, reason: "expired" };
    }
    const { data: seen } = await admin.from("writer_access_log").select("id")
      .eq("subscription_id", sub.id).eq("novel_id", novelId).eq("chapter_number", chapterNumber).maybeSingle();
    if (seen) return { access: true, subscription: sub };
    if (sub.plan_type !== "gold" && !(sub.chapters_remaining > 0)) return { access: false, reason: "used_up" };

    await admin.from("writer_access_log").insert({
      subscription_id: sub.id, novel_id: novelId, chapter_number: chapterNumber, accessed_at: new Date().toISOString(),
    });
    let remaining = sub.chapters_remaining;
    if (sub.plan_type !== "gold") {
      remaining = sub.chapters_remaining - 1;
      await admin.from("writer_subscriptions").update({ chapters_remaining: remaining }).eq("id", sub.id);
    }
    return { access: true, subscription: { ...sub, chapters_remaining: remaining } };
  },

  async benefactor_activate({ user, myWallets }, p) {
    const tiers: Record<string, { price: number; chapters: number; name: string; days: number }> = {
      blue: { price: 1, chapters: 3, name: "Blue", days: 14 },
      iron: { price: 2, chapters: 6, name: "Iron", days: 14 },
      silver: { price: 3, chapters: 10, name: "Silver", days: 14 },
      gold: { price: 5, chapters: 999, name: "Gold", days: 30 },
    };
    const tier = tiers[p.plan];
    if (!tier) throw new Refuse("Invalid plan");
    const wallet = String(p.walletAddress || "");
    const signature = String(p.signature || "");
    const currency = String(p.currency || "");
    if (!myWallets.has(wallet)) throw new Refuse("That wallet isn't yours");
    if (!signature) throw new Refuse("Missing payment");

    const { data: used } = await admin.from("writer_subscriptions").select("id, benefactor_wallet")
      .eq("transaction_id", signature).limit(1);
    if (used?.length) {
      if (used[0].benefactor_wallet === wallet) return { activated: true, already: true };
      throw new Refuse("This payment was already used");
    }

    const { data: novel } = await admin.from("novels").select("user_id").eq("id", p.novelId).maybeSingle();
    if (!novel) throw new Refuse("Novel not found");
    const { data: author } = await admin.from("users").select("wallet_address").eq("id", novel.user_id).maybeSingle();
    if (!author?.wallet_address) throw new Refuse("Writer wallet not found");

    const { usd } = await verifiedUsdReceived(signature, wallet, author.wallet_address, currency);
    const expected = author.wallet_address === wallet ? tier.price * 0.2 : tier.price; // 80/20 split
    if (usd != null && usd < expected * 0.5) throw new Refuse("Payment amount is too low for this plan");

    const expiresAt = new Date(Date.now() + tier.days * 24 * 3600 * 1000).toISOString();
    const { error } = await admin.from("writer_subscriptions").insert({
      benefactor_wallet: wallet, writer_id: novel.user_id, plan_type: p.plan,
      chapters_unlocked: tier.chapters, chapters_remaining: tier.chapters,
      payment_amount: tier.price, payment_currency: currency, transaction_id: signature,
      paid_at: new Date().toISOString(), expires_at: expiresAt, is_active: true,
    });
    if (error) throw new Error(error.message);
    await admin.from("users").update({ is_benefactor: true, benefactor_level: p.plan }).eq("id", user.id);
    // DAO feed (+ receipt to the reader, "new subscriber" to the writer via push-events)
    try {
      await admin.from("money_events").insert({
        event_type: "writer_subscription", direction: "in", asset: currency, amount: null, usd_value: usd ?? tier.price,
        wallet, counterparty: author.wallet_address, user_id: user.id, recipient_user_id: novel.user_id,
        title: `${tier.name} writer subscription`,
        detail: `${tier.chapters === 999 ? "all chapters" : `${tier.chapters} chapters`} · ${tier.days}d`,
        tx_sig: signature, meta: { writer_id: novel.user_id, novel_id: p.novelId, plan_type: p.plan },
      });
    } catch (_) { /* the feed never blocks the plan */ }
    return { activated: true, expiresAt, chapters: tier.chapters };
  },

  // Public money feed (DAO Governance): swaps, sends, tips made from the app.
  // Seeker badge: the caller's tip OPENED a writer/artist's SKR account
  // (it didn't exist before) and paid SKR into it. Everything is checked
  // on-chain — the app's word is never enough.
  async seeker_badge({ user, myWallets }, p) {
    const sig = String(p.signature || "");
    const creatorWallet = String(p.creatorWallet || "");
    if (!sig || !creatorWallet) throw new Refuse("Missing transaction");
    if (myWallets.has(creatorWallet)) throw new Refuse("You can't open your own account");

    let tx: any = null;
    for (let i = 0; i < 4 && !tx; i++) {
      tx = await rpc("getTransaction", [sig, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
      if (!tx) await new Promise((r) => setTimeout(r, 1500));
    }
    if (!tx) throw new Refuse("Transaction not found yet", 503);
    if (tx.meta?.err) throw new Refuse("Transaction failed on-chain");
    if (tx.blockTime && Date.now() / 1000 - tx.blockTime > 24 * 3600) throw new Refuse("Transaction is too old");

    const keys = (tx.transaction?.message?.accountKeys || []);
    const keyList: string[] = keys.map((k: any) => (typeof k === "string" ? k : k.pubkey));
    const signers: string[] = keys.filter((k: any) => typeof k !== "string" && k.signer).map((k: any) => k.pubkey);
    if (!signers.some((s) => myWallets.has(s))) throw new Refuse("Not your transaction", 403);

    // The receiver must be a writer or artist
    const { data: creator } = await admin.from("users").select("id, \"isWriter\", \"isArtist\"")
      .eq("wallet_address", creatorWallet).limit(1).maybeSingle();
    if (!creator || !(creator.isWriter || creator.isArtist)) throw new Refuse("That wallet isn't a writer or artist");

    // Find "open SKR account for creatorWallet, paid by the caller"
    const all = [
      ...(tx.transaction?.message?.instructions || []),
      ...((tx.meta?.innerInstructions || []).flatMap((x: any) => x.instructions || [])),
    ];
    const open = all.find((ix: any) =>
      ix?.program === "spl-associated-token-account" &&
      (ix?.parsed?.type === "create" || ix?.parsed?.type === "createIdempotent") &&
      ix.parsed.info?.wallet === creatorWallet &&
      ix.parsed.info?.mint === MINTS.SKR &&
      myWallets.has(ix.parsed.info?.source));
    if (!open) throw new Refuse("This tip didn't open an SKR account");
    const ata = open.parsed.info.account;
    const idx = keyList.indexOf(ata);
    // It must be NEW: no lamports before this transaction
    if (idx < 0 || (tx.meta?.preBalances?.[idx] ?? 1) !== 0) throw new Refuse("That SKR account already existed");
    const post = (tx.meta?.postTokenBalances || []).find((b: any) => b.accountIndex === idx && b.mint === MINTS.SKR);
    if (!post || !(Number(post.uiTokenAmount?.amount || 0) > 0)) throw new Refuse("No SKR reached the new account");

    // Badge definition (created once) + grant (once per person)
    let { data: badge } = await admin.from("badges").select("id").eq("type", "seeker").limit(1).maybeSingle();
    if (!badge) {
      const { data: made, error } = await admin.from("badges").insert({
        name: "Seeker", description: "Opened a creator's SKR account with a tip", type: "seeker", price: 0,
      }).select("id").single();
      if (error) throw new Error(error.message);
      badge = made;
    }
    const { data: owned } = await admin.from("user_badges").select("id")
      .eq("user_id", user.id).eq("badge_id", badge!.id).maybeSingle();
    if (owned) return { granted: false, already: true };
    const { error: gErr } = await admin.from("user_badges").insert({
      user_id: user.id, badge_id: badge!.id, acquired_at: new Date().toISOString(),
    });
    if (gErr) throw new Error(gErr.message);
    try {
      await admin.from("money_events").insert({
        event_type: "seeker_badge", direction: "in", asset: "SKR",
        amount: Number(post.uiTokenAmount?.uiAmount ?? 0) || null,
        wallet: signers.find((s) => myWallets.has(s)), counterparty: creatorWallet,
        user_id: user.id, recipient_user_id: creator.id, title: "Seeker badge", tx_sig: sig,
        meta: { creator_id: creator.id },
      });
    } catch (_) { /* the feed never blocks the badge */ }
    return { granted: true };
  },

  // Everything for "My badges" (and the 5 I picked for my profile)
  async my_badges({ user, myWallets }) {
    const [all, featured] = await Promise.all([badgesOf(user.id, myWallets), featuredOf(user.id)]);
    return { ...all, featured };
  },

  // Someone's badges for their profile page, with the (up to 5) they chose to show first
  async profile_badges(_ctx, p) {
    const id = String(p.userId || "");
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) throw new Refuse("Unknown profile");
    const { data: u } = await admin.from("users").select("id, wallet_address").eq("id", id).maybeSingle();
    if (!u) throw new Refuse("Unknown profile", 404);
    const { data: ws } = await admin.from("user_wallets").select("address").eq("user_id", id);
    const wallets = new Set<string>(uniq([u.wallet_address, ...(ws || []).map((w: any) => w.address)]));
    const [all, featured] = await Promise.all([badgesOf(id, wallets), featuredOf(id)]);
    return { ...all, featured };
  },

  // Change a Bazaar book's sale price (its author, or an admin). $1 and $3 keep their copy limits
  // (100 / 50); any other price keeps the book's current limit. Past sales are untouched.
  async bazaar_set_price({ user, isAdmin }, p) {
    const bookId = String(p.bookId || "");
    const price = Math.round(Number(p.price) * 100) / 100;
    if (!Number.isFinite(price) || price < 0.5 || price > 100) throw new Refuse("Price must be between $0.50 and $100");
    const { data: book } = await admin.from("bazaar_books").select("id, author_id, max_copies, sale_enabled").eq("id", bookId).maybeSingle();
    if (!book) throw new Refuse("Book not found", 404);
    if (book.author_id !== user.id && !isAdmin) throw new Refuse("Only the author can change this price", 403);
    if (!book.sale_enabled) throw new Refuse("This book is listed for lending only");
    const patch: Record<string, unknown> = { price_usd: price };
    const tierCopies = price === 1 ? 100 : price === 3 ? 50 : null;
    if (tierCopies) {
      const { count } = await admin.from("bazaar_purchases").select("id", { count: "exact", head: true })
        .eq("book_id", bookId).neq("access_type", "lend").in("status", ["completed", "confirmed", "active"]);
      patch.max_copies = Math.max(tierCopies, count || 0);
    }
    const { error } = await admin.from("bazaar_books").update(patch).eq("id", bookId);
    if (error) throw new Error(error.message);
    return { price, max_copies: patch.max_copies ?? book.max_copies };
  },

  // Pick up to 5 of my own badges to show first on my profile
  async set_featured_badges({ user, myWallets }, p) {
    const want = uniq((Array.isArray(p.keys) ? p.keys : []).map((k: unknown) => String(k).slice(0, 80)));
    if (want.length > FEATURED_MAX) throw new Refuse(`Pick up to ${FEATURED_MAX} badges`);
    const { badges } = await badgesOf(user.id, myWallets);
    const mine = new Set(badges.map((b: any) => String(b.id)));
    const keys = want.filter((k: string) => mine.has(k));
    const { error } = await admin.from("profile_featured_badges")
      .upsert({ user_id: user.id, badge_keys: keys, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) throw new Error(error.message);
    return { featured: keys };
  },

  // Only logged for a real transaction signed by one of the caller's wallets.
  async money_event({ user, myWallets }, p) {
    const sig = String(p.tx_sig || "");
    if (!sig) throw new Refuse("Missing transaction");
    // The phone may only report its own wallet moves. Payments (unlocks, badges, Bazaar …) are
    // logged by the server functions that verify them — a phone can't add those to the feed.
    const eventType = clip(p.event_type || "transfer", 40);
    if (!PHONE_EVENT_TYPES.has(eventType)) throw new Refuse("This kind of activity is logged by the server");
    const { data: dupe } = await admin.from("money_events").select("id").eq("tx_sig", sig).limit(1);
    if (dupe?.length) return { logged: false, reason: "already" };

    let tx: any = null;
    for (let i = 0; i < 4 && !tx; i++) {
      tx = await rpc("getTransaction", [sig, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
      if (!tx) await new Promise((r) => setTimeout(r, 1500));
    }
    if (!tx || tx.meta?.err) throw new Refuse("Transaction not found or failed", tx ? 400 : 503);
    const signers = (tx.transaction?.message?.accountKeys || [])
      .filter((k: any) => typeof k !== "string" && k.signer).map((k: any) => k.pubkey);
    if (!signers.some((s: string) => myWallets.has(s))) throw new Refuse("Not your transaction", 403);

    const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : null);
    // Dollar value from a live price for the token — never the app's own figure
    // (it used to treat every non-SOL token as $1, so 5 SKR showed as $5).
    let asset = clip(p.asset || "", 16).toUpperCase();
    let amount = num(p.amount);
    const counterparty = p.counterparty ? clip(p.counterparty, 64) : null;
    const meta: Record<string, unknown> = (p.meta && typeof p.meta === "object" && !Array.isArray(p.meta)) ? { ...p.meta } : {};
    delete meta.verified_to; // only the server sets this

    // A send or tip notifies the person who received it — so the amount and the receiver come
    // from the transaction itself, never from the phone.
    // A donation counts only if the treasury really received it
    if (eventType === "hq_donation") {
      if (counterparty !== HQ_TREASURY) throw new Refuse("Donations go to the SempaiHQ treasury");
      if (!receivedBy(tx, HQ_TREASURY)) throw new Refuse("The treasury didn't receive this donation");
    }
    if (eventType === "chapter_tip" && (!counterparty || !receivedBy(tx, counterparty))) throw new Refuse("The writer didn't receive this tip");
    if ((eventType === "token_send" || eventType === "creator_tip" || eventType === "hq_donation" || eventType === "chapter_tip") && counterparty && !myWallets.has(counterparty)) {
      const got = receivedBy(tx, counterparty);
      if (got) {
        asset = got.asset;
        amount = got.amount;
        meta.verified_to = counterparty;
        if (got.mint) meta.mint = got.mint;
      }
    }

    // A chapter tip is split 80/20 with the treasury in one transaction: the jar counts the whole tip
    if (eventType === "chapter_tip" && amount != null) {
      const fee = receivedBy(tx, HQ_TREASURY);
      if (fee && fee.asset === asset) { meta.author_amount = amount; meta.platform_amount = fee.amount; amount = amount + fee.amount; }
    }
    const price = amount != null ? await usdPrice(asset) : null;
    await admin.from("money_events").insert({
      event_type: eventType,
      direction: ["in", "out"].includes(p.direction) ? p.direction : "out",
      asset,
      amount,
      usd_value: price != null && amount != null ? amount * price : null,
      wallet: signers.find((s: string) => myWallets.has(s)),
      counterparty,
      user_id: user.id,
      title: clip(p.title || "", 120),
      detail: clip(p.detail || "", 240),
      tx_sig: sig,
      meta: Object.keys(meta).length ? meta : null,
      ...(eventType === "hq_donation" ? { category: "treasury" } : eventType === "chapter_tip" ? { category: "creators" } : {}),
    });
    return { logged: true };
  },

  // Become a writer/artist. Today applications are approved instantly (as the
  // app always did); set AUTO_APPROVE_CREATORS=false in the function's secrets
  // to make them wait for an admin instead.
  async apply_creator({ user }, p) {
    const role = p.role === "artist" ? "artist" : p.role === "writer" ? "writer" : null;
    if (!role) throw new Refuse("Choose writer or artist");
    const reason = clip(p.reason, 2000).trim();
    if (!reason) throw new Refuse("A reason for applying is required");
    const auto = (Deno.env.get("AUTO_APPROVE_CREATORS") ?? "true") !== "false";

    const { error: appErr } = await admin.from("creator_applications").insert({
      user_id: user.id, name: clip(p.name, 120), email: clip(p.email, 200), role, reason,
      submission_link: p.submissionLink ? clip(p.submissionLink, 500) : null,
      application_status: auto ? "approved" : "pending",
    });
    if (appErr) throw new Error(appErr.message);
    if (auto) {
      const { error } = await admin.from("users")
        .update(role === "writer" ? { isWriter: true } : { isArtist: true }).eq("id", user.id);
      if (error) throw new Error(error.message);
    }
    return { approved: auto, role };
  },

  // Delete one of YOUR titles and everything attached to it (other readers'
  // comments, unlocks, purchase records) — which a creator can't do directly.
  async delete_title({ user, isAdmin }, p) {
    if (p.kind !== "manga") throw new Refuse("Only manga titles are deleted this way");
    const { data: m } = await admin.from("manga").select("id, user_id").eq("id", p.id).maybeSingle();
    if (!m) throw new Refuse("Title not found");
    if (m.user_id !== user.id && !isAdmin) throw new Refuse("Only the creator can delete this title", 403);

    const { data: chapters } = await admin.from("manga_chapters").select("id").eq("manga_id", m.id);
    const chapterIds = (chapters || []).map((c: any) => c.id);
    await admin.from("manga_comments").delete().eq("manga_id", m.id);
    if (chapterIds.length) await admin.from("manga_pages").delete().in("chapter_id", chapterIds);
    await admin.from("manga_chapters").delete().eq("manga_id", m.id);
    await admin.from("manga_subscriptions").delete().eq("manga_id", m.id);
    await admin.from("unlocked_manga_chapters").delete().eq("manga_id", m.id);
    await admin.from("user_payments").delete().eq("manga_id", m.id);
    const { error } = await admin.from("manga").delete().eq("id", m.id);
    if (error) throw new Error(error.message);
    return { deleted: true };
  },

  // Switch this account to a NEW wallet whose key is locked with the user's
  // own password (vault v2). Used for brand-new wallets and for moving off an
  // old (server-encrypted, now considered stolen) wallet. The phone proves it
  // holds the new wallet by signing; the account's history follows the wallet.
  async wallet_secure({ user, authId, myWallets }, p) {
    const address = String(p.address || "");
    const vault = String(p.vault || "");
    const ts = Number(p.ts);
    if (!vault.startsWith("v2:") || vault.length > 20000) throw new Refuse("Invalid wallet backup");
    if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 10 * 60 * 1000) throw new Refuse("This request expired — please try again");
    // The phone signs with the Google sign-in id; older accounts have a
    // different users-row id. Accept either of THIS caller's own ids.
    let ok = false;
    try {
      const sig = bs58.decode(String(p.signature || ""));
      const pub = bs58.decode(address);
      for (const id of uniq([authId, user.id])) {
        const msg = new TextEncoder().encode(`SempaiHQ: secure wallet ${address} for ${id} at ${ts}`);
        if (nacl.sign.detached.verify(msg, sig, pub)) { ok = true; break; }
      }
    } catch { ok = false; }
    if (!ok) throw new Refuse("Couldn't verify the new wallet");

    // Not someone else's wallet
    const { data: taken } = await admin.from("users").select("id").eq("wallet_address", address).neq("id", user.id).limit(1);
    if (taken?.length) throw new Refuse("That wallet belongs to another account");

    const oldAddress = user.wallet_address && user.wallet_address !== address ? user.wallet_address : null;

    // The new locked backup replaces the old one (one stored wallet per account).
    const { error: wErr } = await admin.from("user_wallets")
      .upsert({ user_id: user.id, address, private_key: vault }, { onConflict: "user_id" });
    if (wErr) throw new Error(wErr.message);
    const { error: uErr } = await admin.from("users").update({ wallet_address: address }).eq("id", user.id);
    if (uErr) throw new Error(uErr.message);

    // History follows the wallet (unlocks, purchases, subscriptions, saves, chats…)
    const moved: Record<string, number> = {};
    if (oldAddress && myWallets.has(oldAddress)) {
      const refs: [string, string][] = [
        ["chapter_payments", "wallet_address"], ["writer_subscriptions", "benefactor_wallet"],
        ["benefactor_early_access", "benefactor_wallet"], ["players", "wallet_address"],
        ["private_messages", "sender_wallet"], ["private_messages", "recipient_wallet"],
        ["notifications", "recipient_wallet_address"], ["notifications", "sender_wallet_address"],
        ["messages", "wallet_address"], ["messages", "recipient_wallet_address"],
        ["wallet_balances", "wallet_address"], ["user_payments", "user_wallet"],
        ["bazaar_purchases", "buyer_wallet"], ["bazaar_read_sessions", "wallet_address"],
        ["novel_interactions", "wallet_address"], ["amethyst_balances", "wallet_address"],
      ];
      for (const [table, col] of refs) {
        try {
          const { data, error } = await admin.from(table).update({ [col]: address }).eq(col, oldAddress).select(col);
          if (!error) moved[`${table}.${col}`] = data?.length || 0;
        } catch { /* table/column may not exist — skip */ }
      }
    }
    await logEvent({
      destination_user_id: user.id, event_type: "wallet_secured", amount_change: 0, source_currency: "SOL",
      event_details: `wallet_secured:${oldAddress || "new"}->${address}`.slice(0, 255), wallet_address: address,
    });
    return { secured: true, address, oldAddress, moved };
  },

  // ─── Wallet apps (Seeker Seed Vault, Phantom… via Mobile Wallet Adapter) ───
  // The key stays in the wallet app; the account just records the address.
  // Proof: the account signed in WITH this wallet (Supabase checked the
  // signature), or the wallet signed "SempaiHQ: link wallet <addr> for <id> at <ts>".
  async wallet_link_external({ user, authId, authUser }, p) {
    const address = String(p.address || "").trim();
    let pub: Uint8Array | null = null;
    try { pub = bs58.decode(address); } catch { pub = null; }
    if (!pub || pub.length !== 32) throw new Refuse("Invalid wallet address");

    const signedInWithIt = (authUser?.identities || []).some((i: any) =>
      i?.provider === "web3" && JSON.stringify(i?.identity_data || {}).includes(address));
    let ok = signedInWithIt;
    if (!ok && p.signature) {
      const ts = Number(p.ts);
      if (!Number.isFinite(ts) || Math.abs(Date.now() - ts) > 10 * 60 * 1000) throw new Refuse("This request expired — please try again");
      try {
        const sig = bs58.decode(String(p.signature));
        for (const id of uniq([authId, user.id])) {
          const msg = new TextEncoder().encode(`SempaiHQ: link wallet ${address} for ${id} at ${ts}`);
          if (nacl.sign.detached.verify(msg, sig, pub)) { ok = true; break; }
        }
      } catch { ok = false; }
      if (!ok) throw new Refuse("Couldn't verify your wallet");
    }
    if (!ok) throw new Refuse("needs_signature", 403);

    if (user.wallet_address === address) return { linked: true, address };
    const { data: taken } = await admin.from("users").select("id").eq("wallet_address", address).neq("id", user.id).limit(1);
    if (taken?.length) throw new Refuse("That wallet belongs to another account");
    if (user.wallet_address) {
      // Switching wallets moves history and needs the funds moved first — not done from here.
      throw new Refuse(`This account already uses the wallet ${user.wallet_address.slice(0, 4)}…${user.wallet_address.slice(-4)}`);
    }
    const { error } = await admin.from("users").update({ wallet_address: address }).eq("id", user.id);
    if (error) throw new Error(error.message);
    await logEvent({
      destination_user_id: user.id, event_type: "wallet_linked", amount_change: 0, source_currency: "SOL",
      event_details: `wallet_linked:${signedInWithIt ? "web3" : "signed"}:${address}`.slice(0, 255), wallet_address: address,
    });
    return { linked: true, address };
  },

  // ─── Activity (admin dashboard) ──────────────────────────────────────────
  /** "I'm here" — the app sends it every couple of minutes while open. */
  async ping({ user }) {
    await admin.from("users").update({ last_seen_at: new Date().toISOString() }).eq("id", user.id);
    return { pong: true };
  },

  /** Online now, new and monthly-active readers, plus who they are. Admins only. */
  async admin_stats({ user, isAdmin }) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const now = Date.now();
    const MIN = 60_000, DAY = 86_400_000, WAT = 3_600_000; // days run midnight to midnight Lagos time
    const ago = (ms: number) => new Date(now - ms).toISOString();
    const todayStart = Math.floor((now + WAT) / DAY) * DAY - WAT;
    const lagos = new Date(now + WAT);
    const monthStart = Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), 1) - WAT;
    const iso = (ms: number) => new Date(ms).toISOString();
    const count = async (build: (q: any) => any) => {
      const { count: n, error } = await build(admin.from("users").select("id", { count: "exact", head: true }));
      if (error) throw new Error(error.message);
      return n || 0;
    };
    const PROFILE = 'id, name, image, wallet_address, created_at, last_seen_at, weekly_points, "isWriter", "isArtist", "isSuperuser"';

    const [total, online, active24h, active7d, monthly, newToday, new7d, new30d, newThisMonth, withWallet] = await Promise.all([
      count((q) => q),
      count((q) => q.gte("last_seen_at", ago(5 * MIN))),
      count((q) => q.gte("last_seen_at", ago(DAY))),
      count((q) => q.gte("last_seen_at", ago(7 * DAY))),
      count((q) => q.gte("last_seen_at", ago(30 * DAY))),
      count((q) => q.gte("created_at", iso(todayStart))),
      count((q) => q.gte("created_at", ago(7 * DAY))),
      count((q) => q.gte("created_at", ago(30 * DAY))),
      count((q) => q.gte("created_at", iso(monthStart))),
      count((q) => q.not("wallet_address", "is", null)),
    ]);

    // New sign-ups per day, last 30 days (oldest first)
    const firstDay = todayStart - 29 * DAY;
    const { data: recent } = await admin.from("users").select("created_at").gte("created_at", iso(firstDay)).limit(20000);
    const perDay = Array.from({ length: 30 }, (_, i) => ({ day: iso(firstDay + i * DAY).slice(0, 10), n: 0 }));
    for (const r of recent || []) {
      const i = Math.floor((new Date(r.created_at).getTime() - firstDay) / DAY);
      if (i >= 0 && i < 30) perDay[i].n++;
    }

    const [{ data: onlineUsers }, { data: newest }, { data: me }] = await Promise.all([
      admin.from("users").select(PROFILE).gte("last_seen_at", ago(5 * MIN)).order("last_seen_at", { ascending: false }).limit(60),
      admin.from("users").select(PROFILE).order("created_at", { ascending: false }).limit(25),
      admin.from("users").select(PROFILE + ", email").eq("id", user.id).maybeSingle(),
    ]);

    return {
      at: new Date(now).toISOString(),
      counts: { total, online, active24h, active7d, monthly, newToday, new7d, new30d, newThisMonth, withWallet },
      perDay,
      onlineUsers: onlineUsers || [],
      newest: newest || [],
      me,
    };
  },

  // ─── 10-day reward cycles (migrations/20261211_reward_cycles.sql) ─────────
  // The database closes each cycle and splits payouts into batches of 8; a
  // co-founder signs each batch in their own wallet, then confirms it here.

  /** Admin → Payouts: the pool, recent cycles and the batches still to send. */
  // ── Edit profile: is this X (Twitter) username real and not already someone else's? ──
  // Browsers can't load x.com from the web app (cross-site rules), so the check runs here.
  // x.com answers 200 for an existing public profile and 404 for one that doesn't exist.
  async x_check({ user }, p) {
    const username = String(p.username || "").trim().replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{1,15}$/.test(username)) throw new Refuse("Enter a valid X username (1–15 letters, numbers or underscores)");
    const { data: taken } = await admin.from("users").select("id").ilike("x_account", username).neq("id", user.id).limit(1);
    if (taken?.length) return { taken: true, username };
    let exists: boolean | null = null;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 7000);
      const r = await fetch(`https://x.com/${encodeURIComponent(username)}`, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36", Accept: "text/html" },
        redirect: "manual",
        signal: ctrl.signal,
      });
      clearTimeout(t);
      await r.body?.cancel();
      if (r.status === 404) exists = false;
      else if (r.status === 200) exists = true;
    } catch (_) { /* X unreachable — answer "couldn't check" */ }
    return { taken: false, exists, username };
  },

  // ── Admin → Kaiji: what was paid out, and anything stuck or failed ─────────
  async kaiji_admin({ isAdmin }) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const since = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    const TYPES = ["kaiji_deposit", "kaiji_payout", "kaiji_fee", "kaiji_refund", "kaiji_deposit_refund"];
    const [{ data: ev30 }, { data: recent }, { data: stuckMatches }, { data: stuckTourneys }] = await Promise.all([
      admin.from("money_events").select("event_type, amount, title, created_at").in("event_type", TYPES).gte("created_at", since(30)).limit(20000),
      admin.from("money_events").select("event_type, amount, wallet, title, detail, tx_sig, created_at")
        .in("event_type", ["kaiji_payout", "kaiji_fee", "kaiji_refund", "kaiji_deposit_refund"])
        .order("created_at", { ascending: false }).limit(40),
      admin.from("kaiji_matches").select("id, status, error, wager, outcome, updated_at, tourney_id")
        .in("status", ["settling", "settle_failed"]).order("updated_at", { ascending: true }).limit(50),
      admin.from("kaiji_tourneys").select("id, status, error, entry, size, updated_at")
        .in("status", ["paying", "pay_failed", "finished"]).order("updated_at", { ascending: true }).limit(50),
    ]);
    const sum = (rows: any[], pred: (r: any) => boolean) => rows.filter(pred).reduce((s, r) => s + Number(r.amount || 0), 0);
    const rows = ev30 || [];
    const weekAgo = since(7);
    const totals = (from: string | null) => {
      const r = from ? rows.filter((x) => x.created_at >= from) : rows;
      return {
        entries: sum(r, (x) => x.event_type === "kaiji_deposit"),
        prizes: sum(r, (x) => x.event_type === "kaiji_payout" && x.title !== "Kaiji fee"),
        fees: sum(r, (x) => x.event_type === "kaiji_fee" || (x.event_type === "kaiji_payout" && x.title === "Kaiji fee")),
        refunds: sum(r, (x) => x.event_type === "kaiji_refund" || x.event_type === "kaiji_deposit_refund"),
        payouts: r.filter((x) => x.event_type === "kaiji_payout" && x.title !== "Kaiji fee").length,
      };
    };
    return {
      week: totals(weekAgo),
      month: totals(null),
      recent: recent || [],
      stuck: [
        ...(stuckMatches || []).map((m: any) => ({ kind: "match", id: m.id, status: m.status, error: m.error, raw: m.wager, outcome: m.outcome, updated_at: m.updated_at })),
        ...(stuckTourneys || []).map((t: any) => ({ kind: "tourney", id: t.id, status: t.status, error: t.error, raw: t.entry, size: t.size, updated_at: t.updated_at })),
      ],
    };
  },

  async rewards_admin({ isAdmin }) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const { data: poolRow } = await admin.from("settings").select("value").eq("key", "reward_pool_10d").maybeSingle();
    const { data: cycles } = await admin.from("reward_cycles").select("*").order("cycle_no", { ascending: false }).limit(8);
    const { data: pending } = await admin.from("reward_payouts")
      .select("id, cycle_no, batch_no, user_id, wallet_address, amount_smp, points")
      .eq("status", "pending").order("cycle_no").order("batch_no").order("amount_smp", { ascending: false }).limit(2000);
    const ids = uniq((pending || []).map((p: any) => p.user_id));
    const names: Record<string, string> = {};
    for (let i = 0; i < ids.length; i += 200) {
      const { data } = await admin.from("users").select("id, name").in("id", ids.slice(i, i + 200));
      (data || []).forEach((u: any) => { names[u.id] = u.name; });
    }
    const batches: Record<string, any> = {};
    for (const p of pending || []) {
      const key = `${p.cycle_no}:${p.batch_no}`;
      batches[key] ||= { cycle_no: p.cycle_no, batch_no: p.batch_no, total_smp: 0, recipients: [] };
      batches[key].total_smp += Number(p.amount_smp);
      batches[key].recipients.push({ id: p.id, name: names[p.user_id] || "Reader", wallet: p.wallet_address, amount_smp: Number(p.amount_smp), points: p.points });
    }
    const { data: now } = await admin.rpc("get_reward_board");
    return {
      pool_smp: Number(poolRow?.value) || 0,
      current: now ? { cycle_no: now.cycle_no, ends_at: now.ends_at, total_points: now.total_points, readers: now.readers, started: now.started } : null,
      cycles: cycles || [],
      batches: Object.values(batches),
      mint: MINTS.SMP,
    };
  },

  /** Admin → Payouts: SMP shared per 10-day cycle. */
  async rewards_set_pool({ user, isAdmin }, p) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const pool = Math.round(Number(p.pool));
    if (!Number.isFinite(pool) || pool <= 0 || pool > 1e12) throw new Refuse("Enter a pool amount in SMP");
    const { data: row } = await admin.from("settings").select("key").eq("key", "reward_pool_10d").maybeSingle();
    const { error } = row
      ? await admin.from("settings").update({ value: String(pool) }).eq("key", "reward_pool_10d")
      : await admin.from("settings").insert({ key: "reward_pool_10d", value: String(pool) });
    if (error) throw new Error(error.message);
    await logEvent({ destination_user_id: user.id, event_type: "reward_pool_set", amount_change: pool, source_currency: "SMP",
      event_details: `reward_pool_10d:${pool}` });
    // Public: treasury decisions are shown in the DAO feed (Treasury tab)
    try {
      await admin.from("money_events").insert({
        event_type: "reward_pool_set", direction: "out", asset: "SMP", amount: pool, wallet: user.wallet_address,
        user_id: user.id, title: `10-day reward pool set to ${pool.toLocaleString("en-US")} SMP`,
        detail: "Applies to every reward cycle from now on",
      });
    } catch (_) { /* never blocks the setting */ }
    // Cycles that ended while no pool was set can close now
    try { await admin.rpc("close_due_reward_cycles"); } catch { /* the daily job will */ }
    return { pool_smp: pool };
  },

  /** Readers with no SMP token account yet aren't paid this round: their share carries into their next cycle. */
  async rewards_carry_over({ user, isAdmin }, p) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const cycleNo = Number(p.cycle_no), batchNo = Number(p.batch_no);
    const ids = (Array.isArray(p.ids) ? p.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 50);
    if (!Number.isInteger(cycleNo) || !Number.isInteger(batchNo) || !ids.length) throw new Refuse("Bad request");
    const { data: moved, error } = await admin.from("reward_payouts").update({ status: "rolled_over", batch_no: null })
      .in("id", ids).eq("cycle_no", cycleNo).eq("batch_no", batchNo).eq("status", "pending").select("id, amount_smp");
    if (error) throw new Error(error.message);
    const { count } = await admin.from("reward_payouts").select("id", { count: "exact", head: true }).eq("cycle_no", cycleNo).eq("status", "pending");
    if (!count) await admin.from("reward_cycles").update({ status: "paid" }).eq("cycle_no", cycleNo);
    await logEvent({ destination_user_id: user.id, event_type: "reward_carry_over", amount_change: 0, source_currency: "SMP",
      event_details: `reward_cycle:${cycleNo}:batch:${batchNo}:no_token_account:${(moved || []).length}` });
    if ((moved || []).length) {
      try {
        const total = (moved || []).reduce((n: number, m: any) => n + (Number(m.amount_smp) || 0), 0);
        await admin.from("money_events").insert({
          event_type: "reward_carry_over", direction: "out", asset: "SMP", amount: total, wallet: user.wallet_address,
          user_id: user.id, title: `${(moved || []).length} reward${(moved || []).length === 1 ? "" : "s"} carried to the next cycle`,
          detail: `Cycle ${cycleNo}, batch ${batchNo} — readers with no SMP account yet`,
          meta: { cycle_no: cycleNo, batch_no: batchNo },
        });
      } catch (_) { /* never blocks the carry-over */ }
    }
    return { carried: (moved || []).length };
  },

  /** A co-founder sent a batch from their wallet: check every transfer on-chain, then mark it paid. */
  // ── Admin → Held: writers' shares that went to the treasury (no account for the coin yet) ──
  // One group per writer + coin, with the writer's CURRENT wallet (they may have moved since).
  async held_earnings_admin({ isAdmin }) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const { data: rows, error } = await admin.from("writer_held_earnings")
      .select("id, author_id, currency, amount_raw, decimals, created_at")
      .eq("status", "held").order("created_at", { ascending: true }).limit(5000);
    if (error) throw new Error(error.message);
    const ids = [...new Set((rows || []).map((r: any) => r.author_id))];
    const { data: authors } = ids.length
      ? await admin.from("users").select("id, name, image, wallet_address").in("id", ids)
      : { data: [] as any[] };
    const byId = new Map((authors || []).map((a: any) => [a.id, a]));
    const groups = new Map<string, any>();
    for (const r of rows || []) {
      const key = `${r.author_id}:${r.currency}`;
      const a = byId.get(r.author_id) || {};
      const g = groups.get(key) || {
        key, author_id: r.author_id, name: a.name || "Writer", image: a.image || null, wallet: a.wallet_address || null,
        currency: r.currency, decimals: r.decimals, mint: MINTS[r.currency] || null, amount_raw: 0n, count: 0, ids: [] as string[], since: r.created_at,
      };
      g.amount_raw += BigInt(String(r.amount_raw).split(".")[0]);
      g.count += 1;
      g.ids.push(r.id);
      groups.set(key, g);
    }
    return {
      groups: [...groups.values()].map((g) => ({ ...g, amount_raw: g.amount_raw.toString() }))
        .sort((x, y) => (x.since < y.since ? -1 : 1)),
    };
  },

  // Mark a writer's held earnings paid — only after the transaction is checked on-chain: the writer's
  // current wallet received at least the full amount of that coin.
  async held_earnings_confirm({ user, isAdmin }, p) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const authorId = String(p.author_id || "");
    const currency = String(p.currency || "");
    const sig = String(p.signature || "");
    if (!authorId || !MINTS[currency] || sig.length < 60) throw new Refuse("Bad request");
    const { data: used } = await admin.from("writer_held_earnings").select("id").eq("paid_signature", sig).limit(1);
    if (used?.length) throw new Refuse("That transaction was already recorded");
    const { data: rows } = await admin.from("writer_held_earnings").select("id, amount_raw")
      .eq("author_id", authorId).eq("currency", currency).eq("status", "held");
    if (!rows?.length) throw new Refuse("Nothing held for this writer in that coin");
    const { data: author } = await admin.from("users").select("wallet_address").eq("id", authorId).maybeSingle();
    const to = author?.wallet_address;
    if (!to) throw new Refuse("This writer has no wallet yet");
    const due = rows.reduce((a: bigint, r: any) => a + BigInt(String(r.amount_raw).split(".")[0]), 0n);

    let tx: any = null;
    for (let i = 0; i < 6 && !tx; i++) {
      tx = await rpc("getTransaction", [sig, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
      if (!tx) await new Promise((r) => setTimeout(r, 2500));
    }
    if (!tx) throw new Refuse("Transaction not found yet — try Confirm again in a minute");
    if (tx.meta?.err) throw new Refuse("That transaction failed on-chain");

    let got = 0n;
    if (currency === "SOL") {
      const keys: string[] = (tx.transaction?.message?.accountKeys || []).map((k: any) => (typeof k === "string" ? k : k.pubkey));
      const i = keys.indexOf(to);
      if (i >= 0) got = BigInt((tx.meta.postBalances[i] ?? 0) - (tx.meta.preBalances[i] ?? 0));
    } else {
      const mint = MINTS[currency];
      const sum = (list: any[]) => (list || []).filter((b: any) => b.mint === mint && b.owner === to)
        .reduce((a: bigint, b: any) => a + BigInt(b.uiTokenAmount?.amount || "0"), 0n);
      got = sum(tx.meta?.postTokenBalances) - sum(tx.meta?.preTokenBalances);
    }
    if (got < due) throw new Refuse(`The writer received ${got} but is owed ${due} (base units) in that transaction`);

    const paidAt = new Date().toISOString();
    const { error } = await admin.from("writer_held_earnings")
      .update({ status: "paid", paid_signature: sig, paid_at: paidAt })
      .in("id", rows.map((r: any) => r.id)).eq("status", "held");
    if (error) throw new Error(error.message);
    await logEvent({ destination_user_id: authorId, event_type: "held_earnings_paid", amount_change: Number(due), source_currency: currency,
      event_details: `held_earnings:${rows.length}:${sig}`.slice(0, 255), wallet_address: to });
    // The writer's notification + DAO feed row come from the writer_held_earnings trigger
    // (migrations/20261216_money_feed_everything.sql → push-events).
    return { paid: rows.length, amount_raw: due.toString(), by: user.id };
  },

  async rewards_batch_confirm({ user, isAdmin }, p) {
    if (!isAdmin) throw new Refuse("Admins only", 403);
    const cycleNo = Number(p.cycle_no), batchNo = Number(p.batch_no);
    const sig = String(p.signature || "");
    if (!Number.isInteger(cycleNo) || !Number.isInteger(batchNo) || sig.length < 60) throw new Refuse("Bad request");
    const { data: used } = await admin.from("reward_payouts").select("id").eq("tx_sig", sig).limit(1);
    if (used?.length) throw new Refuse("That transaction was already recorded");

    const { data: rows } = await admin.from("reward_payouts").select("id, user_id, wallet_address, amount_smp")
      .eq("cycle_no", cycleNo).eq("batch_no", batchNo).eq("status", "pending");
    if (!rows?.length) throw new Refuse("This batch is already paid");

    let tx: any = null;
    for (let i = 0; i < 6 && !tx; i++) {
      tx = await rpc("getTransaction", [sig, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]).catch(() => null);
      if (!tx) await new Promise((r) => setTimeout(r, 2500));
    }
    if (!tx) throw new Refuse("Transaction not found yet — try Confirm again in a minute");
    if (tx.meta?.err) throw new Refuse("That transaction failed on-chain");

    // SMP received per owner = post − pre token balance for the SMP mint
    const delta: Record<string, bigint> = {};
    const bal = (list: any[], sign: bigint) => (list || []).forEach((b: any) => {
      if (b.mint !== MINTS.SMP || !b.owner) return;
      delta[b.owner] = (delta[b.owner] || 0n) + sign * BigInt(b.uiTokenAmount?.amount || "0");
    });
    bal(tx.meta?.postTokenBalances, 1n);
    bal(tx.meta?.preTokenBalances, -1n);

    const missing = rows.filter((r: any) => !r.wallet_address ||
      (delta[r.wallet_address] || 0n) < BigInt(Math.floor(Number(r.amount_smp) * 1e6)));
    if (missing.length) throw new Refuse(`${missing.length} of ${rows.length} readers in this batch didn't receive their full share in that transaction`);

    const paidAt = new Date().toISOString();
    const { error } = await admin.from("reward_payouts").update({ status: "paid", tx_sig: sig, paid_at: paidAt })
      .in("id", rows.map((r: any) => r.id)).eq("status", "pending");
    if (error) throw new Error(error.message);
    const { count } = await admin.from("reward_payouts").select("id", { count: "exact", head: true }).eq("cycle_no", cycleNo).eq("status", "pending");
    if (!count) await admin.from("reward_cycles").update({ status: "paid" }).eq("cycle_no", cycleNo);

    const total = rows.reduce((a: number, r: any) => a + Number(r.amount_smp), 0);
    await logEvent({ destination_user_id: user.id, event_type: "reward_batch_paid", amount_change: total, source_currency: "SMP",
      event_details: `reward_cycle:${cycleNo}:batch:${batchNo}:${sig}`.slice(0, 255) });
    for (const r of rows) {
      await push([r.user_id], "💸 10-day reward sent",
        `${Math.floor(Number(r.amount_smp)).toLocaleString()} SMP from the reading pool just landed in your wallet.`,
        { type: "rewards" }, "money");
    }
    return { paid: rows.length, total_smp: total, cycle_paid: !count };
  },

  async reward_timer_reset() {
    const { data } = await admin.from("settings").select("value").eq("key", "weekly_reward_timer").maybeSingle();
    const last = data?.value ? new Date(data.value) : new Date(0);
    const next = new Date(last);
    next.setDate(last.getDate() + ((7 - last.getDay()) % 7 || 7));
    next.setHours(0, 0, 0, 0);
    if (Date.now() < next.getTime()) return { reset: false, value: data?.value };
    const value = new Date().toISOString();
    await admin.from("settings").update({ value }).eq("key", "weekly_reward_timer");
    return { reset: true, value };
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const fn = actions[body?.action];
    if (!fn) return json({ error: "Unknown action" }, 400);
    const ctx = await caller(req);
    const result = await fn(ctx, body);
    return json({ ok: true, ...(result as object) });
  } catch (e: any) {
    const status = e instanceof Refuse ? e.status : 500;
    if (status === 500) console.error("[reader-actions]", e?.message);
    return json({ error: e?.message || "Something went wrong" }, status);
  }
});
