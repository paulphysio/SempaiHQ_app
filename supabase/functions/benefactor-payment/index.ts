// @ts-nocheck - Deno edge function with Deno-specific imports
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { withCors } from "../_shared/cors.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.106.1";

const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
const supabaseAdminKey = (Deno.env.get("SB_SECRET_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) || "";
const solanaRpcUrl = Deno.env.get("SOLANA_RPC_URL") || "https://api.devnet.solana.com";
const treasuryWallet = Deno.env.get("TREASURY_WALLET") || "71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD";
const supabaseAdmin = createClient(supabaseUrl, supabaseAdminKey);

const SOL_MINT = "So11111111111111111111111111111111111111112";
const USDC_MINT = Deno.env.get("USDC_MINT_ADDRESS") || "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SKR_MINT = Deno.env.get("SKR_MINT_ADDRESS") || "SKRbvo6Gf7GondiT3BbTfuRDPqLWei4j2Qy2NPGZhW3";
// The app quotes 2% over the live price; this floor leaves room for the
// price moving between the app's quote and this check.
const MIN_PAID_FRACTION = 0.9;

/** Live USD price per whole token (Jupiter). null if unavailable. */
async function usdPrice(mint: string): Promise<number | null> {
  try {
    const res = await fetch(`https://lite-api.jup.ag/price/v3?ids=${mint}`, { signal: AbortSignal.timeout(4000) });
    const json = await res.json();
    const p = Number(json?.[mint]?.usdPrice);
    return Number.isFinite(p) && p > 0 ? p : null;
  } catch {
    return null;
  }
}

function throwOnError({ data, error }: any) {
  if (error) {
    console.error("[supabase] Error:", error?.message);
    throw new Error(error?.message);
  }
  return data;
}

// Public money-activity feed (DAO Governance). Fire-and-forget: never breaks payments.
async function logFeed(row: Record<string, unknown>) {
  try {
    await supabaseAdmin.from("money_events").insert(row);
  } catch (e: any) {
    console.warn("[money_events] insert failed:", e?.message);
  }
}

async function verifyPayment({ signature, payer, mint, minRaw }: {
  signature: string; payer: string; mint: string | null; minRaw: bigint;
}): Promise<void> {
  const res = await fetch(solanaRpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "getTransaction",
      params: [signature, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }],
    }),
  });
  const { result: tx } = await res.json();
  if (!tx || tx.meta?.err) throw new Error("Payment transaction not found or failed");

  const keys = tx.transaction.message.accountKeys;
  if (keys[0].pubkey !== payer) throw new Error("Payer mismatch");
  const blockTime = tx.blockTime || 0;
  if (Date.now() / 1000 - blockTime > 600) throw new Error("Transaction too old");

  let received = 0n;
  if (!mint) {
    const i = keys.findIndex((k: any) => k.pubkey === treasuryWallet);
    if (i < 0) throw new Error("Treasury not in transaction");
    received = BigInt(tx.meta.postBalances[i]) - BigInt(tx.meta.preBalances[i]);
  } else {
    const sum = (arr: any[]) => arr
      .filter((b) => b.owner === treasuryWallet && b.mint === mint)
      .reduce((a: bigint, b: any) => a + BigInt(b.uiTokenAmount.amount), 0n);
    received = sum(tx.meta.postTokenBalances ?? []) - sum(tx.meta.preTokenBalances ?? []);
  }
  if (received < minRaw) throw new Error("Insufficient payment amount");
}

serve(withCors(async (req) => {
  try {
    console.log("[benefactor-payment] Request received");

    const jwt = req.headers.get("authorization")?.replace(/^Bearer /, "");
    if (!jwt) throw new Error("Authorization header missing");

    // Verify JWT with Supabase instead of manual parsing
    const { data: { user }, error: authError } = await supabaseAdmin.auth.getUser(jwt);
    if (authError || !user) throw new Error("Invalid or expired JWT");

    const body = await req.json();
    const { novelId, writerId, badgeId, planType, signature, userPublicKey, currency } = body ?? {};

    console.log("[benefactor-payment] Received fields:", { novelId, writerId, badgeId, planType, signature, userPublicKey, currency });

    const isMissing = (v: unknown) =>
      v === null || v === undefined || (typeof v === "string" && v.trim().length === 0);

    // writerId is required, novelId is optional (for backward compatibility)
    if (isMissing(writerId) || isMissing(signature) || isMissing(userPublicKey)) {
      throw new Error("Missing required fields (writerId, signature, userPublicKey)");
    }

    // The buyer's account: by sign-in id (wallet sign-ins have no email), then by email
    let userData: any = throwOnError(await supabaseAdmin.from("users").select("id, wallet_address").eq("id", user.id).maybeSingle());
    if (!userData && user.email) {
      userData = throwOnError(await supabaseAdmin.from("users").select("id, wallet_address").eq("email", user.email).maybeSingle());
    }
    if (!userData) throw new Error("Account not found — please sign in again");
    // The paying wallet must be this account's main wallet or one linked to it
    if (userData.wallet_address !== userPublicKey) {
      const { data: link } = await supabaseAdmin.from("user_wallets").select("address")
        .eq("user_id", userData.id).eq("address", userPublicKey).maybeSingle();
      if (!link) throw new Error("Wallet address does not match authenticated user");
    }

    // Use writerId from request, or derive from novelId for backward compatibility
    let finalWriterId = writerId;
    if (!finalWriterId && novelId) {
      const novelResult = await supabaseAdmin.from("novels").select("id, user_id").eq("id", novelId).maybeSingle();
      const novel = throwOnError(novelResult);
      if (!novel) throw new Error("Novel not found");
      finalWriterId = novel.user_id;
    }

    if (!finalWriterId) throw new Error("Writer ID not provided and could not be derived from novel");

    // Fetch badge if provided to get pricing and type
    let finalPlanType = planType;
    let finalBadgeId = badgeId;
    let tier: { price: number; chapters: number; name: string; durationDays: number };

    // Writers without their own badges show built-in ones ("default-silver-<writer>"); those aren't
    // rows yet, so they go by planType and get a real badges row once paid (below).
    const isRealBadge = !!badgeId && !String(badgeId).startsWith("default-");
    if (!isRealBadge) finalBadgeId = null;
    if (isRealBadge) {
      const badgeResult = await supabaseAdmin.from("badges").select("id, type, price, writer_id").eq("id", badgeId).maybeSingle();
      const badge = throwOnError(badgeResult);
      if (!badge) throw new Error("Badge not found");
      if (badge.writer_id !== finalWriterId) throw new Error("Badge does not belong to this writer");
      finalPlanType = badge.type;
      finalBadgeId = badge.id;
    }

    // Pricing tiers
    const pricingTiers: Record<string, { price: number; chapters: number; name: string; durationDays: number }> = {
      blue: { price: 1, chapters: 3, name: "Blue", durationDays: 14 },
      iron: { price: 2, chapters: 6, name: "Iron", durationDays: 14 },
      silver: { price: 3, chapters: 10, name: "Silver", durationDays: 14 },
      gold: { price: 5, chapters: 999, name: "Gold", durationDays: 30 },
    };

    tier = pricingTiers[finalPlanType];
    if (!tier) {
      throw new Error("Invalid plan type");
    }

    console.log("[benefactor-payment] Payment details:", {
      tier: tier.name,
      price: tier.price,
      durationDays: tier.durationDays,
    });

    // Verify payment on-chain
    // Badge prices are in dollars. USDC is 1:1; SOL and SKR are converted at
    // the live price (SKR used to be charged 1 SKR per dollar, SOL 1 SOL per dollar).
    if (!['USDC', 'SOL', 'SKR'].includes(currency)) throw new Error("Pay with USDC, SOL or SKR");
    const mint = currency === 'USDC' ? USDC_MINT : currency === 'SKR' ? SKR_MINT : null;
    const decimals = currency === 'SOL' ? 9 : 6;
    let minRaw = 1n;
    if (currency === 'USDC') {
      minRaw = BigInt(Math.round(tier.price * 1e6));
    } else {
      const live = await usdPrice(currency === 'SOL' ? SOL_MINT : SKR_MINT);
      if (live) {
        minRaw = BigInt(Math.floor((tier.price / live) * 10 ** decimals * MIN_PAID_FRACTION));
      } else {
        console.warn("[benefactor-payment] No live price for", currency, "- amount floor skipped");
      }
    }

    await verifyPayment({
      signature,
      payer: userPublicKey,
      mint,
      minRaw,
    });

    console.log("[benefactor-payment] Payment verified successfully");

    // Check if user already has an active subscription to this writer
    const { data: existingSubscription } = await supabaseAdmin
      .from("writer_subscriptions")
      .select("*")
      .eq("benefactor_wallet", userPublicKey)
      .eq("writer_id", finalWriterId)
      .eq("is_active", true)
      .maybeSingle();

    if (existingSubscription) {
      console.log("[benefactor-payment] User already has active subscription to this writer");
      throw new Error("You already have an active subscription to this writer. Please wait for it to expire or contact support.");
    }

    // Calculate expiration date
    const expiresAt = new Date(Date.now() + (tier.durationDays * 24 * 60 * 60 * 1000)).toISOString();

    // Record writer subscription
    const { error: subscriptionError } = await supabaseAdmin
      .from("writer_subscriptions")
      .insert({
        benefactor_wallet: userPublicKey,
        writer_id: finalWriterId,
        plan_type: planType,
        chapters_unlocked: tier.chapters,
        chapters_remaining: tier.chapters,
        payment_amount: tier.price,
        payment_currency: currency || "SMP",
        transaction_id: signature,
        paid_at: new Date().toISOString(),
        expires_at: expiresAt,
        is_active: true,
      });

    if (subscriptionError) {
      // Check if it's a duplicate key error
      if (subscriptionError.code === '23505') {
        console.log("[benefactor-payment] Subscription already recorded, checking if valid");
        // Verify the existing subscription
        const { data: existingSub } = await supabaseAdmin
          .from("writer_subscriptions")
          .select("*")
          .eq("benefactor_wallet", userPublicKey)
          .eq("writer_id", finalWriterId)
          .eq("transaction_id", signature)
          .maybeSingle();
        
        if (existingSub) {
          console.log("[benefactor-payment] Found existing subscription:", existingSub);
          return Response.json({ 
            success: true, 
            signature,
            message: "Subscription already recorded"
          });
        }
      }
      throw new Error(`Failed to record subscription: ${subscriptionError.message}`);
    }

    // A built-in badge gets its real row the first time anyone buys it from this writer
    if (!finalBadgeId) {
      const { data: found } = await supabaseAdmin.from("badges").select("id")
        .eq("writer_id", finalWriterId).eq("type", finalPlanType).limit(1).maybeSingle();
      if (found) finalBadgeId = found.id;
      else {
        const { data: made, error: makeErr } = await supabaseAdmin.from("badges").insert({
          name: `${tier.name} Badge`,
          description: tier.chapters >= 999 ? "Unlock all chapters" : `Unlock ${tier.chapters} chapters`,
          type: finalPlanType, price: tier.price, writer_id: finalWriterId,
        }).select("id").single();
        if (makeErr) console.warn("[benefactor-payment] Could not create badge row:", makeErr.message);
        else finalBadgeId = made.id;
      }
    }

    // Record the badge so it shows in My badges
    if (finalBadgeId) {
      const { error: badgeError } = await supabaseAdmin
        .from("user_badges")
        .insert({
          user_id: userData.id,
          badge_id: finalBadgeId,
          acquired_at: new Date().toISOString(),
        });

      if (badgeError) {
        console.warn("[benefactor-payment] Failed to record badge purchase:", badgeError.message);
        // Don't fail the transaction if badge recording fails
      } else {
        console.log("[benefactor-payment] Badge recorded:", finalBadgeId);
      }
    }

    // Update user's benefactor status
    const { data: currentUserData } = await supabaseAdmin
      .from("users")
      .select("is_benefactor, benefactor_level, benefactor_since, total_benefactor_payments")
      .eq("id", userData.id)
      .maybeSingle();

    if (currentUserData) {
      const newTotalPayments = (currentUserData.total_benefactor_payments || 0) + tier.price;
      let newLevel = currentUserData.benefactor_level || 'bronze';

      // Determine benefactor level based on total payments
      if (newTotalPayments >= 50) {
        newLevel = 'platinum';
      } else if (newTotalPayments >= 20) {
        newLevel = 'gold';
      } else if (newTotalPayments >= 10) {
        newLevel = 'silver';
      } else {
        newLevel = 'bronze';
      }

      const { error: updateError } = await supabaseAdmin
        .from("users")
        .update({
          is_benefactor: true,
          benefactor_level: newLevel,
          benefactor_since: currentUserData.benefactor_since || new Date().toISOString(),
          total_benefactor_payments: newTotalPayments,
          current_writer_subscription: finalPlanType,
          current_writer_subscription_expires: expiresAt,
        })
        .eq("id", userData.id);

      if (updateError) {
        console.warn("[benefactor-payment] Failed to update benefactor status:", updateError.message);
      } else {
        console.log("[benefactor-payment] Updated benefactor status:", { level: newLevel, total: newTotalPayments, currentSubscription: finalPlanType });
      }
    }

    console.log(`[benefactor-payment] Success - ${tier.name} writer subscription activated for user ${userData.id}, writer ${finalWriterId}`);

    await logFeed({
      event_type: badgeId ? "badge_purchase" : "writer_subscription",
      direction: "in",
      asset: currency || "SMP",
      amount: tier.price,
      usd_value: tier.price,
      wallet: userPublicKey,
      counterparty: finalWriterId,
      user_id: userData.id,
      title: badgeId ? `${tier.name} badge` : `${tier.name} writer subscription`,
      detail: `${tier.chapters === 999 ? "all chapters" : tier.chapters + " chapters"} · ${tier.durationDays}d`,
      tx_sig: signature,
      meta: { writer_id: finalWriterId, badge_id: finalBadgeId, plan_type: finalPlanType },
    });

    return Response.json({
      success: true,
      signature,
      plan_type: finalPlanType,
      chapters_unlocked: tier.chapters,
      expires_at: expiresAt,
      writer_id: finalWriterId,
      badge_id: finalBadgeId,
    });

  } catch (error: any) {
    console.error("[benefactor-payment] Error:", error.message);
    return Response.json(
      { error: error.message || "Internal server error" },
      { status: error.message.includes("not found") || error.message.includes("requires") ? 400 : 500 }
    );
  }
}));
