// deno-lint-ignore-file no-explicit-any
// manga-chapter-pages: returns short-lived signed URLs for a chapter's pages,
// but only after verifying the caller actually has access (subscription,
// chapter unlock, or recorded payment). Non-premium chapters are free.
// Self-contained: paste whole file into Supabase Edge Functions.
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { withCors } from "../_shared/cors.ts";
import { decodeBase64 } from "jsr:@std/encoding/base64";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.106.1";

const SIGNED_URL_TTL_SECONDS = 3600; // 1 hour
const PREVIEW_PAGES = 5; // free preview: first N pages of the first chapter
const FREE_CHAPTERS = 10; // free for everyone over the holidays; goes to 3 at New Year 2027 (match FREE_MANGA_CHAPTERS in the app)

/** Is this one of the series' first FREE_CHAPTERS chapters (by chapter number)? */
async function isFreeChapter(mangaId: string, chapterId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from("manga_chapters").select("id")
    .eq("manga_id", mangaId).order("chapter_number", { ascending: true }).limit(FREE_CHAPTERS);
  return (data || []).some((c: any) => c.id === chapterId);
}

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseAdminKey = (Deno.env.get("SB_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) || "";
const supabaseAdmin = createClient(supabaseUrl, supabaseAdminKey);

// Who is calling — VERIFIED by Supabase Auth (an unverified token can be forged).
async function verifiedClaims(token: string | undefined): Promise<{ sub?: string; email?: string }> {
  if (!token) return {};
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data?.user) return {};
  return { sub: data.user.id, email: data.user.email ?? undefined };
}

function throwOnError({ data, error }: { data: any; error: any }) {
  if (error) throw new Error(error?.message || "database error");
  return data;
}

// Extract {bucket, path} from a Supabase storage public URL.
// Returns null for external URLs (returned to the client unchanged).
function parseStorageUrl(imageUrl: string): { bucket: string; path: string } | null {
  const m = imageUrl.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+?)(?:\?.*)?$/);
  if (!m) return null;
  return { bucket: m[1], path: decodeURIComponent(m[2]) };
}

// Who is reading: only the signed-in account (Supabase Auth token) counts.
// Accounts are matched by auth id (email and Seeker/web3 sign-ins alike), then
// by email. A wallet address in the request body is NOT trusted: wallet
// addresses are public, so anyone could have read a subscriber's pages with it.
async function resolveUserId(req: Request): Promise<string | null> {
  const jwt = req.headers.get("authorization")?.replace(/^Bearer /, "");
  if (!jwt) return null;
  try {
    const { sub, email } = await verifiedClaims(jwt);
    if (sub) {
      const { data } = await supabaseAdmin.from("users").select("id").eq("id", sub).maybeSingle();
      if (data?.id) return data.id;
    }
    if (email) {
      const { data } = await supabaseAdmin.from("users").select("id").eq("email", email).limit(2);
      if (data?.length === 1) return data[0].id;
    }
  } catch (_) { /* treated as signed out */ }
  return null;
}

async function hasAccess(userId: string | null, mangaId: string, chapterId: string): Promise<boolean> {
  if (!userId) return false;
  const now = new Date().toISOString();

  // Active series subscription covers every chapter
  const { data: subs } = await supabaseAdmin
    .from("manga_subscriptions")
    .select("id")
    .eq("user_id", userId)
    .eq("manga_id", mangaId)
    .gt("expires_at", now)
    .limit(1);
  if (subs?.length) return true;

  // Per-chapter or whole-series unlock
  const { data: unlocks } = await supabaseAdmin
    .from("unlocked_manga_chapters")
    .select("id, expires_at")
    .eq("user_id", userId)
    .eq("manga_id", mangaId)
    .or(`chapter_id.eq.${chapterId},chapter_id.is.null`)
    .limit(5);
  if (unlocks?.some((u: any) => !u.expires_at || u.expires_at > now)) return true;

  // Legacy recorded payment for this chapter
  const { data: userRow } = await supabaseAdmin
    .from("users")
    .select("id, wallet_address")
    .eq("id", userId)
    .maybeSingle();
  if (!userRow) return false;

  // The manga author can always preview their own pages
  const { data: mangaRow } = await supabaseAdmin
    .from("manga")
    .select("user_id")
    .eq("id", mangaId)
    .maybeSingle();
  if (mangaRow?.user_id === userRow.id) return true;

  if (userRow?.wallet_address) {
    const { data: payments } = await supabaseAdmin
      .from("user_payments")
      .select("id")
      .eq("user_wallet", userRow.wallet_address)
      .eq("manga_id", mangaId)
      .eq("chapter_id", chapterId)
      .limit(1);
    if (payments?.length) return true;
  }
  return false;
}

serve(withCors(async (req) => {
  try {
    if (req.method !== "POST") {
      return new Response(JSON.stringify({ error: "POST only" }), { status: 405 });
    }
    const body = await req.json();
    const { chapterId } = body as { chapterId: string };
    if (!chapterId) {
      return new Response(JSON.stringify({ error: "chapterId required" }), { status: 400 });
    }

    const chapter = await supabaseAdmin
      .from("manga_chapters")
      .select("id, manga_id, is_premium")
      .eq("id", chapterId)
      .maybeSingle()
      .then(throwOnError);
    if (!chapter) return new Response(JSON.stringify({ error: "Chapter not found" }), { status: 404 });

    // Chapters 1–10 of every series are free. After that a chapter needs a subscription,
    // chapter unlock, or recorded payment.
    // Reading ticket (proof of reading): signed-in readers with full access only — the sign-in
    // token decides who they are (never a wallet address in the request).
    // POST { chapterId, readTicket: true } → { ticket } (no pages).
    if ((body as any)?.readTicket) {
      const claims = await verifiedClaims(req.headers.get("authorization")?.replace(/^Bearer /, ""));
      let me: string | null = null;
      if (claims.sub) {
        const { data } = await supabaseAdmin.from("users").select("id").eq("id", claims.sub).maybeSingle();
        me = data?.id || null;
      }
      if (!me && claims.email) {
        const { data } = await supabaseAdmin.from("users").select("id").eq("email", claims.email).limit(2);
        if (data?.length === 1) me = data[0].id;
      }
      if (!me) return new Response(JSON.stringify({ error: "Sign in to earn reading points" }), { status: 401 });
      if (!(await isFreeChapter(chapter.manga_id, chapterId)) && !(await hasAccess(me, chapter.manga_id, chapterId))) {
        return new Response(JSON.stringify({ error: "This chapter is locked", locked: true }), { status: 402 });
      }
      const { count } = await supabaseAdmin.from("manga_pages")
        .select("page_number", { count: "exact", head: true }).eq("chapter_id", chapterId);
      const { data: owner } = await supabaseAdmin.from("manga").select("user_id").eq("id", chapter.manga_id).maybeSingle();
      const { data: ticket, error: tErr } = await supabaseAdmin.rpc("issue_read_ticket", {
        p_user: me, p_type: "manga", p_content: chapter.manga_id, p_chapter: String(chapterId),
        p_units: count || 0, p_earns: owner?.user_id !== me,
      });
      if (tErr) throw new Error(tErr.message);
      return new Response(JSON.stringify({ ticket }), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    const userId = await resolveUserId(req);
    let allowed = (await isFreeChapter(chapter.manga_id, chapterId)) || (await hasAccess(userId, chapter.manga_id, chapterId));
    let preview = false;

    if (!allowed) {
      const { data: firstChapter } = await supabaseAdmin
        .from("manga_chapters")
        .select("id")
        .eq("manga_id", chapter.manga_id)
        .order("chapter_number", { ascending: true })
        .limit(1)
        .maybeSingle();
      preview = firstChapter?.id === chapterId;
    }

    if (!allowed && !preview) {
      return new Response(JSON.stringify({ error: "This chapter requires an active subscription or unlock.", locked: true }), { status: 402 });
    }

    let pages = await supabaseAdmin
      .from("manga_pages")
      .select("page_number, image_url")
      .eq("chapter_id", chapterId)
      .order("page_number", { ascending: true })
      .then(throwOnError);

    if (preview) pages = (pages || []).slice(0, PREVIEW_PAGES);

    const result = await Promise.all(
      (pages || []).map(async (p: any) => {
        const parsed = parseStorageUrl(p.image_url || "");
        if (!parsed) return { page_number: p.page_number, image_url: p.image_url };
        const { data, error } = await supabaseAdmin.storage
          .from(parsed.bucket)
          .createSignedUrl(parsed.path, SIGNED_URL_TTL_SECONDS);
        if (error || !data?.signedUrl) {
          console.warn("[manga-chapter-pages] sign failed:", parsed.bucket, parsed.path, error?.message);
          return { page_number: p.page_number, image_url: null };
        }
        return { page_number: p.page_number, image_url: data.signedUrl };
      })
    );

    return new Response(JSON.stringify({ pages: result.filter((p: any) => p.image_url), preview }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  } catch (error: any) {
    console.error("[manga-chapter-pages] Unexpected error:", error);
    return new Response(JSON.stringify({ error: error?.message || "Internal error" }), { status: 500 });
  }
}));
