// deno-lint-ignore-file no-explicit-any
// chapter-text: hands out a novel's chapter text only to people allowed to read it.
// The text lives in novels.chaptercontents, which the public can no longer read directly
// (that let anyone copy every paid chapter). Same rules as the reader (ChapterScreen.checkAccess):
//
//   · chapters 0–9 (1–10) are free for everyone (no sign-in needed)
//   · the novel's author and admins read everything
//   · a recorded payment (chapter_payments) from any of the reader's wallets
//   · an ad unlock (ad_based_unlocks)
//   · the writer's badge (user_badges → badges.writer_id)
//   · a writer subscription that already covered this chapter (writer_access_log — written by
//     reader-actions subscription_access, which also counts it; nothing is counted here), or Gold
//   · a story unlock (unlocked_story_chapters) that hasn't expired and reaches this chapter
//
// POST { novelId, chapters: ["3", "4"] }  → { contents: { "3": "…" }, locked: ["4"], chapters: [every chapter number] }
// POST { novelId, all: true }             → { contents: { …every chapter… } }  (author / admin only)
// POST { novelId, access: true }          → { open: ["0", "1", …] } which chapters this reader may open (no text)
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { withCors } from "../_shared/cors.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.106.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") || "";
const SERVICE_KEY = (Deno.env.get("SB_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) || "";
const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

const FREE_CHAPTERS = 10; // chapters 0–9 (shown as 1–10) are free for everyone
const MAX_CHAPTERS_PER_CALL = 200; // a whole novel for an offline download
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// The signed-in reader (null for guests): their users row and every wallet on the account.
async function reader(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token || !token.includes(".")) return null; // the public key, not a sign-in token
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user?.id) return null;
  const authUser = data.user;
  let { data: row } = await admin.from("users")
    .select("id, wallet_address, \"isSuperuser\"").eq("id", authUser.id).maybeSingle();
  if (!row && authUser.email) {
    const { data: byEmail } = await admin.from("users")
      .select("id, wallet_address, \"isSuperuser\"").eq("email", authUser.email).limit(2);
    if (byEmail?.length === 1) row = byEmail[0];
  }
  if (!row) return null;
  const { data: wallets } = await admin.from("user_wallets").select("address").eq("user_id", row.id);
  const myWallets = [...new Set([row.wallet_address, ...(wallets || []).map((w: any) => w.address)].filter(Boolean))];
  return { id: row.id as string, isAdmin: !!row.isSuperuser, wallets: myWallets as string[] };
}

// Which of the requested (locked) chapters this reader may open. One query per rule, not per chapter.
async function allowedChapters(me: { id: string; wallets: string[] }, novel: any, wanted: number[]) {
  const ok = new Set<number>();
  if (!wanted.length) return ok;
  const now = new Date();

  // Story unlock (whole novel = -1, or up to a chapter)
  const { data: story } = await admin.from("unlocked_story_chapters")
    .select("chapter_unlocked_till, expires_at").eq("user_id", me.id).eq("story_id", novel.id);
  for (const u of story || []) {
    if (u.expires_at && new Date(u.expires_at) <= now) continue;
    for (const c of wanted) if (u.chapter_unlocked_till === -1 || u.chapter_unlocked_till >= c) ok.add(c);
  }

  // The writer's badge opens all of the writer's chapters
  if (ok.size < wanted.length && novel.user_id) {
    const { data: ub } = await admin.from("user_badges").select("badge_id").eq("user_id", me.id);
    const badgeIds = (ub || []).map((b: any) => b.badge_id).filter(Boolean);
    if (badgeIds.length) {
      const { data: b } = await admin.from("badges").select("id")
        .in("id", badgeIds).eq("writer_id", novel.user_id).limit(1);
      if (b?.length) wanted.forEach((c) => ok.add(c));
    }
  }

  let rest = wanted.filter((c) => !ok.has(c));

  // Paid chapters, from any wallet on the account
  if (rest.length && me.wallets.length) {
    const { data: paid } = await admin.from("chapter_payments").select("chapter_number")
      .in("wallet_address", me.wallets).eq("novel_id", novel.id).in("chapter_number", rest);
    (paid || []).forEach((p: any) => ok.add(Number(p.chapter_number)));
    rest = rest.filter((c) => !ok.has(c));
  }

  // Ad unlocks
  if (rest.length) {
    const { data: ads } = await admin.from("ad_based_unlocks").select("chapter_number")
      .eq("user_id", me.id).eq("novel_id", novel.id).in("chapter_number", rest);
    (ads || []).forEach((a: any) => ok.add(Number(a.chapter_number)));
    rest = rest.filter((c) => !ok.has(c));
  }

  // Writer subscription: Gold covers everything; other plans cover the chapters they were used on
  if (rest.length && me.wallets.length && novel.user_id) {
    const { data: subs } = await admin.from("writer_subscriptions").select("id, plan_type, expires_at")
      .in("benefactor_wallet", me.wallets).eq("writer_id", novel.user_id).eq("is_active", true);
    const live = (subs || []).filter((s: any) => !s.expires_at || new Date(s.expires_at) > now);
    if (live.some((s: any) => s.plan_type === "gold")) {
      rest.forEach((c) => ok.add(c));
    } else if (live.length) {
      const { data: used } = await admin.from("writer_access_log").select("chapter_number")
        .in("subscription_id", live.map((s: any) => s.id)).eq("novel_id", novel.id).in("chapter_number", rest);
      (used || []).forEach((u: any) => ok.add(Number(u.chapter_number)));
    }
  }
  return ok;
}

serve(withCors(async (req) => {
  try {
    if (req.method !== "POST") return json({ error: "POST only" }, 405);
    const body = await req.json().catch(() => ({}));
    const novelId = String(body?.novelId || "");
    if (!UUID.test(novelId)) return json({ error: "Novel not found" }, 404);

    const { data: novel, error } = await admin.from("novels")
      .select("id, user_id, chaptercontents").eq("id", novelId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!novel) return json({ error: "Novel not found" }, 404);

    const all = (novel.chaptercontents || {}) as Record<string, unknown>;
    const me = await reader(req);
    const isOwner = !!me && (me.isAdmin || me.id === novel.user_id);

    // The writer's own editor (Novel Dashboard) loads every chapter.
    if (body?.all) {
      if (!isOwner) return json({ error: "Only the author can open every chapter" }, 403);
      return json({ contents: all, chapters: Object.keys(all) }); // same shape as stored (the editor keeps an array)
    }

    // Which chapters can this reader open? Drives the padlocks on the novel page (no text sent).
    if (body?.access) {
      const keys = Object.keys(all).filter((k) => all[k] != null && /^\d{1,5}$/.test(k));
      if (isOwner) return json({ open: keys });
      const free = keys.filter((k) => Number(k) < FREE_CHAPTERS);
      const rest = keys.filter((k) => Number(k) >= FREE_CHAPTERS).map(Number);
      const opened = me && rest.length ? await allowedChapters(me, novel, rest) : new Set<number>();
      return json({ open: [...free, ...rest.filter((n) => opened.has(n)).map(String)] });
    }

    // Reading ticket (proof of reading): only for a signed-in reader who may open this chapter.
    // POST { novelId, chapter: "5", readTicket: true } → { ticket } (no text).
    if (body?.readTicket) {
      const k = String(body?.chapter ?? "").trim();
      if (!me) return json({ error: "Sign in to earn reading points" }, 401);
      if (!/^\d{1,5}$/.test(k) || all[k] == null) return json({ error: "Chapter not found" }, 404);
      const open = Number(k) < FREE_CHAPTERS || isOwner || (await allowedChapters(me, novel, [Number(k)])).has(Number(k));
      if (!open) return json({ error: "This chapter is locked", locked: true }, 402);
      const raw = all[k];
      const text = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
      const words = text.replace(/<[^>]*>/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
      const { data: ticket, error: tErr } = await admin.rpc("issue_read_ticket", {
        p_user: me.id, p_type: "novel", p_content: novel.id, p_chapter: k, p_units: words, p_earns: !isOwner,
      });
      if (tErr) throw new Error(tErr.message);
      return json({ ticket });
    }

    const keys = [...new Set((Array.isArray(body?.chapters) ? body.chapters : [body?.chapter])
      .map((c: unknown) => String(c ?? "").trim())
      .filter((c: string) => /^\d{1,5}$/.test(c)))].slice(0, MAX_CHAPTERS_PER_CALL) as string[];
    if (!keys.length) return json({ error: "Which chapter?" }, 400);

    const exists = keys.filter((k) => all[k] != null);
    const free = exists.filter((k) => Number(k) < FREE_CHAPTERS || isOwner);
    const locked = exists.filter((k) => !free.includes(k));
    const opened = me && locked.length ? await allowedChapters(me, novel, locked.map(Number)) : new Set<number>();

    const contents: Record<string, unknown> = {};
    for (const k of exists) if (free.includes(k) || opened.has(Number(k))) contents[k] = all[k];
    return json({
      contents,
      locked: exists.filter((k) => !(k in contents)),
      missing: keys.filter((k) => all[k] == null),
      chapters: Object.keys(all).filter((k) => all[k] != null), // which chapters exist (no text)
    });
  } catch (e: any) {
    console.error("[chapter-text]", e?.message || e);
    return json({ error: "Couldn't load the chapter — please try again." }, 500);
  }
}));
