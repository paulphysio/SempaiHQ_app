import React, { useState, useEffect, useContext, useCallback, useRef, useMemo } from 'react';
import { publicName } from '../utils/people';
import ShareSheet from '../components/ShareSheet';
import { View, Text, StyleSheet, ScrollView, Dimensions, Animated, Image, TouchableOpacity, Modal, StatusBar, SafeAreaView, Linking, ActivityIndicator, Share, TextInput, Platform, Pressable, FlatList } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { Video, ResizeMode, Audio } from 'expo-av';
import Tts from 'react-native-tts';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as Network from 'expo-network';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase, FUNCTIONS_URL, chapterUsdCost } from '../services/supabaseClient';
import { getNovelForOffline, isErrorNetworkError } from '../services/offlineCache';
import { fetchChapterTexts, chapterKeysOf } from '../services/chapterText';
import { safeFetch } from '../utils/urlValidation';
import { EmbeddedWalletContext } from '../components/ConnectButtonEnhanced';
import { Connection, PublicKey, Transaction, SystemProgram } from '@solana/web3.js';
import { FontAwesome5 } from '@expo/vector-icons';
import * as SecureStore from 'expo-secure-store';
import { getAssociatedTokenAddress, createAssociatedTokenAccountInstruction, getAssociatedTokenAddressSync, createTransferInstruction, createBurnInstruction } from '@solana/spl-token';
import {
  RPC_URL,
  FALLBACK_RPC_URL,
  SMP_MINT_ADDRESS,
  USDC_MINT_ADDRESS,
  SKR_MINT_ADDRESS,
  SKR_DECIMALS,
  SMP_DECIMALS,
  AMETHYST_MINT_ADDRESS,
  AMETHYST_DECIMALS,
  WEB_API_BASE_URL,
  SITE_API,
} from '../constants';
import CommentSection from '../components/Comments/CommentSection';
import ChapterTipJar from '../components/ChapterTipJar';
import UBBadge from '../components/UBBadge';
import AutopaySettings from '../components/AutopaySettings';
import { CardStyleInterpolators } from '@react-navigation/stack';
import { formatNumber } from '../utils/formatNumber';
import { chapterBlocks, plainText } from '../utils/richText';
import { useTheme } from '../context/ThemeContext';
import { getChapterScreenStyles } from '../styles/ChapterScreenStyles';
import pioneerBadge from '../assets/badges/pioneer.webp';
import { useReadProof } from '../services/readProof';
import { ReadingClock, ReadProofChip } from '../components/ReadProof';
import { saveReadingProgress, getContentReadingProgress } from '../services/readingProgress';
import { toast } from '../components/Toast';
import { readerAction } from '../services/readerActions';
import ScreenSkeleton from '../components/ScreenSkeleton';
import { useOnline } from '../hooks/useOnline';
import { EmptyState, Sheet } from '../components/ui';
import GelOrb from '../components/nav/GelOrb';
import { ActionButton, makeDetailStyles } from '../components/detail/DetailKit';
import { Page, PageHeader, Card, Field, TextField } from '../components/page/PageKit';
import { radius, space } from '../theme/tokens';
import { GelModal, GelInset, GelRow } from '../components/gel/GelKit';
import { FREE_CHAPTERS } from '../constants';

const { height, width: SCREEN_WIDTH } = Dimensions.get('window');

// Create connection with fallback logic
const connection = new Connection(RPC_URL, 'confirmed', {
  confirmTransactionInitialTimeout: 60000,
});

const MIN_ATA_SOL = 0.00103928;
const MIN_USER_SOL = 0.001;

// Check if writer has SMP ATA
const checkWriterAta = async (writerWalletAddress, mintAddress = SMP_MINT_ADDRESS) => {
  try {
    const smpMint = new PublicKey(mintAddress);
    const writerATA = getAssociatedTokenAddressSync(smpMint, new PublicKey(writerWalletAddress));
    const ataInfo = await connection.getAccountInfo(writerATA);
    return ataInfo !== null;
  } catch (error) {
    return false; // ATA doesn't exist
  }
};

// Poll getSignatureStatuses instead of confirmTransaction — the websocket
// subscription used by confirmTransaction often never connects in React
// Native / on rate-limited RPC, which hangs payment flows indefinitely.
const waitForSignature = async (connection, signature, lastValidBlockHeight, timeoutMs = 45000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true });
      const st = value?.[0];
      if (st?.err) throw new Error('Transaction failed on-chain.');
      if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return true;
      const height = await connection.getBlockHeight('confirmed');
      if (height > lastValidBlockHeight) return false;
    } catch (e) {
      if (e.message === 'Transaction failed on-chain.') throw e;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return false;
};

// Create writer ATA
const createWriterAta = async (walletAddress, publicKey, signAndSendTransaction) => {
  try {
    const smpMint = new PublicKey(SMP_MINT_ADDRESS);
    const writerPublicKey = new PublicKey(walletAddress);
    const writerATA = getAssociatedTokenAddressSync(smpMint, writerPublicKey);

    // Check if ATA already exists
    const existingAta = await connection.getAccountInfo(writerATA);
    if (existingAta) {
      if (__DEV__) console.log('[createWriterAta] ATA already exists, skipping creation');
      return true;
    }

    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');

    const ataTransaction = new Transaction({
      recentBlockhash: blockhash,
      feePayer: publicKey,
    }).add(
      createAssociatedTokenAccountInstruction(
        publicKey,
        writerATA,
        writerPublicKey,
        smpMint
      )
    );

    const ataSignature = await signAndSendTransaction(ataTransaction);
    if (__DEV__) console.log('[createWriterAta] ATA created:', ataSignature);

    const landed = await waitForSignature(connection, ataSignature, lastValidBlockHeight);
    if (!landed) {
      throw new Error('ATA creation transaction was not confirmed. Please check your wallet before retrying.');
    }

    return true;
  } catch (error) {
    console.error('[createWriterAta] Error:', error.message);
    throw error;
  }
};

const SQUADS_WALLET = new PublicKey("71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD");
const TREASURY_WALLET = new PublicKey("71fLWcS1rvkfyYZvBjHUwHZQbcenk5Bdj2ebXBsgfZzD");

// Ad video configuration - use local asset
const AD_VIDEO_URI = require('../assets/ad_video.mp4');

// USD cost of unlocking a single chapter. Centralized here so the displayed
// SMP cost (SMP_READ_COST) and the amount actually charged on-chain
// (processChapterPayment) can never drift apart.
const CHAPTER_READ_USD_COST = 0.025; // matches the server (supabase/functions/unlock-chapter)

// ---------------------------------------------------------------------------
// Payment errors readers can act on
// ---------------------------------------------------------------------------
// `sent` = the transaction was already signed and submitted. Before that point
// nothing can have left the wallet, so we can promise "you were not charged";
// after it, we must never invite a second payment.
const SIGN_IN_REQUIRED = 'SIGN_IN_REQUIRED';
const shortSig = (sig) => (sig ? `${String(sig).slice(0, 4)}…${String(sig).slice(-4)}` : '');

const friendlyPaymentError = (err, currency = 'SMP', sent = false, signature = null) => {
  const raw = String(err?.message || err || '');
  const m = raw.toLowerCase();

  if (raw.startsWith('UNLOCK_REFUSED: ')) {
    return `We couldn't confirm this payment for the chapter: ${raw.slice(16)}. ` +
      `If tokens left your wallet, please DON'T pay again — contact support with code ${shortSig(signature)}.`;
  }
  if (raw === SIGN_IN_REQUIRED) {
    return 'Please sign in with Google to unlock chapters — your unlocks are saved to your account so you never pay twice. You were not charged.';
  }
  if (m.includes('user rejected') || m.includes('cancelled') || m.includes('canceled')) {
    return 'Payment cancelled. You were not charged.';
  }
  if (m.includes('failed on-chain') || m.includes('transaction failed:')) {
    return 'The Solana network rejected this payment, so no tokens were taken (only a tiny network fee). Please try again.';
  }
  if (sent && (m.includes('not confirmed') || m.includes('timeout') || m.includes('network request failed') || m.includes('fetch'))) {
    return `Your payment was sent but hasn't confirmed yet. Please DON'T pay again — wait a minute and reopen this chapter. If it's still locked, contact support with code ${shortSig(signature)}.`;
  }
  if (m.includes('insufficient lamports') || m.includes('no record of a prior credit') ||
      m.includes('insufficient funds for fee') || m.includes('insufficient sol')) {
    return 'Not enough SOL for the network fee. Add a little SOL (about 0.003 SOL covers it, more the first time you hold a token) and try again. You were not charged.';
  }
  if (m.includes('insufficient') || m.includes('custom program error: 0x1') || m.includes('"custom":1')) {
    return `Not enough ${currency} in your wallet for this chapter. You were not charged.`;
  }
  if (m.includes('token account')) {
    return `You don't hold any ${currency} yet. Get some ${currency} first, then unlock the chapter. You were not charged.`;
  }
  if (m.includes('blockhash') || m.includes('block height exceeded') || m.includes('expired')) {
    return 'The network was busy and the payment expired before it went through. You were not charged — please try again.';
  }
  if (m.includes('429') || m.includes('rate limit') || m.includes('too many requests')) {
    return 'The Solana network is busy right now. Wait a few seconds and try again. You were not charged.';
  }
  if (m.includes('network request failed') || m.includes('timeout') || m.includes('fetch')) {
    return 'Connection problem — the payment was not sent. Check your internet and try again.';
  }
  if (m.includes('author wallet') || m.includes('novel data')) {
    return "Couldn't load this writer's payment details. You were not charged — please try again shortly.";
  }
  if (m.includes('price')) {
    return "Couldn't get the current token price. You were not charged — please try again.";
  }
  if (m.includes('connect your wallet')) return raw;
  return sent
    ? `Something went wrong after your payment was sent (${raw}). Please DON'T pay again — contact support with code ${shortSig(signature)}.`
    : `Payment failed: ${raw}. You were not charged — please try again.`;
};

// Payments that went through on-chain but whose unlock couldn't be saved yet.
// Kept on the phone and retried, and they count as "paid" so nobody is
// charged twice for the same chapter.
const PENDING_UNLOCKS_KEY = 'pending_chapter_unlocks';
const UNLOCK_FUNCTION_URL = `${FUNCTIONS_URL}/unlock-chapter`;

const readPendingUnlocks = async () => {
  try {
    return JSON.parse((await AsyncStorage.getItem(PENDING_UNLOCKS_KEY)) || '[]');
  } catch {
    return [];
  }
};
const writePendingUnlocks = async (list) => {
  try {
    await AsyncStorage.setItem(PENDING_UNLOCKS_KEY, JSON.stringify(list));
  } catch {}
};

/** Save a paid unlock on the server, retrying briefly. Returns { ok, data, error }. */
const recordChapterUnlock = async (body, attempts = 3) => {
  let lastError = 'Unknown error';
  for (let i = 0; i < attempts; i++) {
    try {
      const { data: s } = await supabase.auth.getSession();
      const token = s?.session?.access_token;
      if (!token) return { ok: false, error: 'Not signed in' };
      const res = await safeFetch(UNLOCK_FUNCTION_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && !data?.error) return { ok: true, data };
      lastError = data?.error || `Server error ${res.status}`;
      if (/already recorded/i.test(lastError)) return { ok: true, data };
      // 400 = the server checked the blockchain and refused this payment
      // (fake, reused, too small…). Retrying can't change that.
      if (res.status === 400) return { ok: false, permanent: true, error: lastError };
    } catch (e) {
      lastError = e?.message || String(e);
    }
    if (i < attempts - 1) await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  return { ok: false, error: lastError };
};

/** Retry any saved-but-unrecorded unlocks (called when the reader opens). */
const flushPendingUnlocks = async () => {
  const pending = await readPendingUnlocks();
  if (!pending.length) return;
  const left = [];
  for (const body of pending) {
    const r = await recordChapterUnlock(body, 1);
    if (!r.ok && !r.permanent) left.push(body);
  }
  await writePendingUnlocks(left);
};

// ---------------------------------------------------------------------------
// Live pricing (Jupiter)
// ---------------------------------------------------------------------------
const SOL_MINT_ADDRESS = 'So11111111111111111111111111111111111111112';
const PRICE_CACHE_KEY = 'kaito_live_price_cache_v2';
const PRICE_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

const priceV3Endpoint = (ids) => `https://lite-api.jup.ag/price/v3?ids=${ids.join(',')}`;
const quoteEndpoint = (inputMint, amountBaseUnits) =>
  `https://lite-api.jup.ag/swap/v1/quote?inputMint=${inputMint}&outputMint=${USDC_MINT_ADDRESS.toString()}&amount=${amountBaseUnits}&slippageBps=50`;

// A token's live USD price from what $1 of USDC buys right now. Asked this way round so very cheap
// tokens stay precise ("what is 1 SMP worth" rounds to $0). Jupiter Ultra first — the classic quote
// API refuses some tokens (SMP included) — then the classic quote.
async function fetchQuoteDerivedUsdcPrice(mint, decimals) {
  const usdc = USDC_MINT_ADDRESS.toString();
  const urls = [
    `https://lite-api.jup.ag/ultra/v1/order?inputMint=${usdc}&outputMint=${mint}&amount=1000000`,
    `https://lite-api.jup.ag/swap/v1/quote?inputMint=${usdc}&outputMint=${mint}&amount=1000000&slippageBps=50`,
  ];
  for (const url of urls) {
    try {
      const data = await (await fetch(url)).json();
      const out = Number(data?.outAmount);
      if (out > 0) return 1 / (out / 10 ** decimals);
    } catch (err) {
      console.warn('[fetchQuoteDerivedUsdcPrice]', err?.message);
    }
  }
  return null;
}

async function fetchSmpFallbackPrice() {
  try {
    const res = await fetch(`${SITE_API}/smp-fallback-price`); // same site on the web (cross-site calls are blocked)
    if (!res.ok) {
      console.warn('[fetchSmpFallbackPrice] Web API unavailable');
      return null;
    }
    const data = await res.json();
    if (data?.fallbackPrice) {
      return 1 / data.fallbackPrice;
    }
    return null;
  } catch (err) {
    console.error('[fetchSmpFallbackPrice] Error:', err.message);
    return null;
  }
}

function splitAmountWithResidual(amount, ratios) {
  const totalRatio = ratios.reduce((a, b) => a + b, 0);
  const r = [];
  let runningTotal = 0;
  for (let i = 0; i < ratios.length - 1; i++) {
    r[i] = Math.floor((amount * ratios[i]) / totalRatio);
    runningTotal += r[i];
  }
  r[ratios.length - 1] = amount - runningTotal;
  return r;
}

async function createBenefactorPaymentTransaction({ paymentMint, paymentAmount, userPublicKey, authorPublicKey }) {
  const [authorAmount, treasuryAmount] = splitAmountWithResidual(paymentAmount, [80, 20]);
  const instructions = [];

  if (!paymentMint) {
    instructions.push(
      SystemProgram.transfer({
        fromPubkey: userPublicKey,
        toPubkey: authorPublicKey,
        lamports: authorAmount,
      }),
      SystemProgram.transfer({
        fromPubkey: userPublicKey,
        toPubkey: TREASURY_WALLET,
        lamports: treasuryAmount,
      })
    );
  } else {
    const userAta = await getAssociatedTokenAddressSync(paymentMint, userPublicKey);
    const authorAta = await getAssociatedTokenAddressSync(paymentMint, authorPublicKey);
    const treasuryAta = await getAssociatedTokenAddressSync(paymentMint, TREASURY_WALLET);

    instructions.push(
      createTransferInstruction(userAta, authorAta, userPublicKey, authorAmount),
      createTransferInstruction(userAta, treasuryAta, userPublicKey, treasuryAmount)
    );
  }

  const tx = new Transaction();
  tx.add(...instructions);
  tx.feePayer = userPublicKey;
  return tx;
}

// Chapter payment: the reader pays exactly the price shown, split
// 70% to the writer, 20% to the SempaiHQ treasury and 10% burned.
// Only SMP can be burned — when paying in SOL / USDC / SKR that 10% goes to
// the treasury instead.
const WRITER_SHARE_PCT = 70;
const TREASURY_SHARE_PCT = 20;
const BURN_SHARE_PCT = 10;

// Solana keeps every wallet at a minimum balance (or empty): a payment that would leave the reader
// below it is refused — that's what showed "Not enough SOL for the network fee" while the app thought
// it could also afford the writer's account. ~0.00089 SOL + a margin for fees.
const PAYER_RESERVE_LAMPORTS = 890880 + 20000;

/**
 * writerAccount: 'open' — the reader opens the writer's token account (Pioneer);
 *                'held' — the writer's share goes to the treasury, recorded for the writer;
 *                undefined — open it only if the reader can easily afford it (older callers).
 */
async function createPaymentTransactionClient({ paymentMint, paymentAmount, userPublicKey, authorPublicKey, writerAccount }) {
  const [writerAmount, treasuryBase, burnShare] = splitAmountWithResidual(paymentAmount, [WRITER_SHARE_PCT, TREASURY_SHARE_PCT, BURN_SHARE_PCT]);
  const isSmp = !!paymentMint && paymentMint.toString() === SMP_MINT_ADDRESS;
  const burnAmount = isSmp ? burnShare : 0;
  const treasuryAmount = isSmp ? treasuryBase : treasuryBase + burnShare;
  const instructions = [];

  if (!paymentMint) {
    // A writer's brand-new wallet with no SOL can't receive less than Solana's minimum balance —
    // then their share goes to the treasury, recorded for them (held earnings).
    const writerLamports = await connection.getBalance(authorPublicKey).catch(() => 0);
    if (writerLamports + writerAmount < 890880) {
      instructions.push(SystemProgram.transfer({ fromPubkey: userPublicKey, toPubkey: TREASURY_WALLET, lamports: writerAmount + treasuryAmount }));
    } else {
      instructions.push(
        SystemProgram.transfer({ fromPubkey: userPublicKey, toPubkey: authorPublicKey, lamports: writerAmount }),
        SystemProgram.transfer({ fromPubkey: userPublicKey, toPubkey: TREASURY_WALLET, lamports: treasuryAmount }),
      );
    }
  } else {
    const userAta = getAssociatedTokenAddressSync(paymentMint, userPublicKey);
    const writerAta = getAssociatedTokenAddressSync(paymentMint, authorPublicKey);
    const treasuryAta = getAssociatedTokenAddressSync(paymentMint, TREASURY_WALLET, true);

    const userAtaInfo = await connection.getAccountInfo(userAta);
    if (!userAtaInfo) {
      throw new Error('You do not have an SMP token account. Please get some SMP tokens first.');
    }

    const [writerAtaInfo, treasuryAtaInfo] = await connection.getMultipleAccountsInfo([writerAta, treasuryAta]);

    // Create any missing token accounts (the reader pays the small rent).
    // The treasury account comes first; if the wallet can't also afford the
    // writer's account, the writer's share goes to the treasury for now.
    const userBalance = await connection.getBalance(userPublicKey);
    const ataRentExemption = Math.ceil(0.00203928 * 1e9); // lamports per token account
    const TX_FEE_LAMPORTS = 5000;
    let ataBudget = userBalance - TX_FEE_LAMPORTS - PAYER_RESERVE_LAMPORTS;

    let treasuryReady = !!treasuryAtaInfo;
    if (!treasuryReady && ataBudget >= ataRentExemption) {
      instructions.push(createAssociatedTokenAccountInstruction(userPublicKey, treasuryAta, TREASURY_WALLET, paymentMint));
      ataBudget -= ataRentExemption;
      treasuryReady = true;
    }
    if (!treasuryReady) {
      throw new Error('Insufficient SOL to create required token accounts. Please add SOL to your wallet.');
    }

    let writerReady = !!writerAtaInfo;
    if (!writerReady && writerAccount !== 'held' && ataBudget >= ataRentExemption) {
      instructions.push(createAssociatedTokenAccountInstruction(userPublicKey, writerAta, authorPublicKey, paymentMint));
      ataBudget -= ataRentExemption;
      writerReady = true;
    }
    if (!writerReady && writerAccount === 'open') {
      throw new Error("Not enough SOL to open the writer's account (about 0.003 SOL with fees). You were not charged.");
    }

    if (writerReady) {
      instructions.push(
        createTransferInstruction(userAta, writerAta, userPublicKey, writerAmount),
        createTransferInstruction(userAta, treasuryAta, userPublicKey, treasuryAmount),
      );
    } else {
      instructions.push(createTransferInstruction(userAta, treasuryAta, userPublicKey, writerAmount + treasuryAmount));
    }

    // The 10% burn comes out of the price (never on top of it).
    if (burnAmount > 0) {
      instructions.push(createBurnInstruction(userAta, paymentMint, userPublicKey, burnAmount));
    }
  }

  const tx = new Transaction();
  tx.add(...instructions);
  tx.feePayer = userPublicKey;
  return tx;
}

const ChapterScreen = () => {
  const navigation = useNavigation();
  const route = useRoute();
  const { novelId, chapterId } = route.params || {};
  const { wallet, isWalletConnected: contextWalletConnected, signAndSendTransaction } = useContext(EmbeddedWalletContext);
  const { isDark, colors } = useTheme();
  const styles = useMemo(() => getChapterScreenStyles(isDark), [isDark]);

  const [novel, setNovel] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [successMessage, setSuccessMessage] = useState('');
  const [warningMessage, setWarningMessage] = useState('');
  const [inputNovelId, setInputNovelId] = useState('');
  const [inputChapterId, setInputChapterId] = useState('');
  const [useInput, setUseInput] = useState(false);
  const [isLocked, setIsLocked] = useState(true);
  const [userId, setUserId] = useState(null);
  const [advanceInfo, setAdvanceInfo] = useState(null);

  // Restore user ID from AsyncStorage (works offline)
  useEffect(() => {
    (async () => {
      try {
        const storedUserId = await AsyncStorage.getItem('offline_user_id');
        if (storedUserId) {
          if (__DEV__) console.log('[ChapterScreen] Restored user ID from storage:', storedUserId);
          setUserId(storedUserId);
        }
      } catch (e) {
        console.error('[ChapterScreen] Failed to restore user ID:', e);
      }
    })();
  }, []);
  const [canUnlockNextThree, setCanUnlockNextThree] = useState(false);
  const [readingMode, setReadingMode] = useState('free');
  const [smpBalance, setSmpBalance] = useState(0);
  const [weeklyPoints, setWeeklyPoints] = useState(0);
  const [amethystBalance, setAmethystBalance] = useState(0);
  const [skrBalance, setSkrBalance] = useState(0);
  const [showTransactionPopup, setShowTransactionPopup] = useState(false);
  const [transactionDetails, setTransactionDetails] = useState(null);
  const [solPrice, setSolPrice] = useState(100); // Live SOL price in USD (fallback until first fetch resolves)
  const [smpPrice, setSmpPrice] = useState(0.01); // Live SMP price in USD (fallback until first fetch resolves)
  const [pricesAreLive, setPricesAreLive] = useState(false); // false = showing fallback, not confirmed live data
  const [recentlyUnlocked, setRecentlyUnlocked] = useState(false);
  const [hasReadChapter, setHasReadChapter] = useState(false);
  const [showPioneerModal, setShowPioneerModal] = useState(false);
  const [isClaimingPioneer, setIsClaimingPioneer] = useState(false);
  const [pioneerPayload, setPioneerPayload] = useState(null);
  const [currentCreatorId, setCurrentCreatorId] = useState(null);
  const [showAtaFundingModal, setShowAtaFundingModal] = useState(false);
  const [writerHasAta, setWriterHasAta] = useState(true);
  const [ataFundingCost, setAtaFundingCost] = useState(0);
  const [writerAtaAddress, setWriterAtaAddress] = useState(null);
  const [pendingPaymentDetails, setPendingPaymentDetails] = useState(null);
  const [pendingAuthorData, setPendingAuthorData] = useState(null);
  const usdcPrice = 1; // USDC is pegged to $1
  const [isAdvanceChapter, setIsAdvanceChapter] = useState(false);
  const [isUnlockedViaSubscription, setIsUnlockedViaSubscription] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const paymentInProgressRef = useRef(false);
  const isOnline = useOnline(); // shared app-wide monitor (hooks/useOnline)
  const emberAnims = useRef([]);

  // Proof of reading (services/readProof.js): reading time and the 100 points for a chapter
  // only count while actually reading — the server checks time, scrolling and reaching the end.
  const proof = useReadProof({ contentType: 'novel', contentId: novelId, chapterKey: chapterId, enabled: !isLocked && !!novel && isOnline !== false });
  const proofTouch = proof.touch;
  const embersData = useRef([]);
  const embersInitialized = useRef(false);


  // Ad unlock system
  const [hasUsedAdUnlockToday, setHasUsedAdUnlockToday] = useState(false);
  const [showAdOption, setShowAdOption] = useState(false);
  const [showVideoAd, setShowVideoAd] = useState(false);
  const videoRef = useRef(null);
  const [status, setStatus] = useState({});
  const [watchDuration, setWatchDuration] = useState(0);
  const [adWatched, setAdWatched] = useState(false);

  // Benefactor subscription system
  const [benefactorAccess, setBenefactorAccess] = useState(null);
  const [showBenefactorOption, setShowBenefactorOption] = useState(false);
  const [showBenefactorModal, setShowBenefactorModal] = useState(false);
  const [selectedBenefactorToken, setSelectedBenefactorToken] = useState('USDC');
  const [hasWriterBadge, setHasWriterBadge] = useState(false);
  const [autopayEnabled, setAutopayEnabled] = useState(false);
  const [autopayPreferenceLoaded, setAutopayPreferenceLoaded] = useState(false);
  const [solBalance, setSolBalance] = useState(0);
  const [usdcBalance, setUsdcBalance] = useState(0);
  const [showPlanDetailsModal, setShowPlanDetailsModal] = useState(false);
  const [selectedPlanDetails, setSelectedPlanDetails] = useState(null);
  
  // Payment animation
  const [showPaymentAnimation, setShowPaymentAnimation] = useState(false);
  const paymentAnimationProgress = useRef(new Animated.Value(0)).current;
  const paymentPulseAnimation = useRef(new Animated.Value(1)).current;

  // Animate payment processing
  useEffect(() => {
    if (showPaymentAnimation) {
      // Reset animations
      paymentAnimationProgress.setValue(0);
      paymentPulseAnimation.setValue(1);
      
      // Create pulse animation
      const pulseAnimation = Animated.loop(
        Animated.sequence([
          Animated.timing(paymentPulseAnimation, {
            toValue: 1.2,
            duration: 800,
            useNativeDriver: true,
          }),
          Animated.timing(paymentPulseAnimation, {
            toValue: 1,
            duration: 800,
            useNativeDriver: true,
          }),
        ])
      );
      
      // Create progress animation
      const progressAnimation = Animated.timing(paymentAnimationProgress, {
        toValue: 1,
        duration: 3000,
        useNativeDriver: false,
      });
      
      pulseAnimation.start();
      progressAnimation.start();
      
      return () => {
        pulseAnimation.stop();
        progressAnimation.stop();
      };
    }
  }, [showPaymentAnimation]);
  const planAnimations = useRef([
    new Animated.Value(0),
    new Animated.Value(0),
    new Animated.Value(0),
    new Animated.Value(0),
  ]).current;
  const planDetailsAnimation = useRef(new Animated.Value(0)).current;

  // Rating system
  const [userRating, setUserRating] = useState(null);
  const [averageRating, setAverageRating] = useState(null);

  // Text-to-speech
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isPaused, setIsPaused] = useState(false);

  // Chapter selector
  const [showChapterSelector, setShowChapterSelector] = useState(false);

  // Author's note system
  const [authorNote, setAuthorNote] = useState('');
  const [isEditingAuthorNote, setIsEditingAuthorNote] = useState(false);
  const [isAuthor, setIsAuthor] = useState(false);

  // Fullscreen mode
  const [isFullscreen, setIsFullscreen] = useState(false);



  const isWalletConnected = !!wallet?.publicKey;
  const activePublicKey = useMemo(() => {
    try {
      return wallet?.publicKey ? new PublicKey(wallet.publicKey) : null;
    } catch (err) {
      console.error('[activePublicKey] Error:', err);
      setError('Invalid wallet public key.');
      return null;
    }
  }, [wallet?.publicKey]);

  const activeWalletAddress = activePublicKey?.toString();

  // Dynamic SMP cost for CHAPTER_READ_USD_COST, using the live SMP price
  const SMP_READ_COST = useMemo(() => {
    if (!smpPrice || smpPrice <= 0) {
      console.warn('[SMP_READ_COST] Invalid SMP price, using default value');
      return 2500000000000; // Fallback (no live price): 0.025 USD at the 0.00000001 USD fallback rate = 2,500,000 SMP, in 6-decimal base units
    }
    const costInSmp = Math.ceil((chapterUsdCost() / smpPrice) * 10 ** SMP_DECIMALS);
    if (__DEV__) console.log('[SMP_READ_COST] Calculated SMP cost for $' + chapterUsdCost() + ':', costInSmp, 'SMP price:', smpPrice);
    return costInSmp;
  }, [smpPrice]);

  // Must follow SMP_READ_COST: computed earlier it compared against undefined
  // (NaN), so the low-balance prompt could never show.
  const hasInsufficientSmp = smpBalance < (SMP_READ_COST / 10 ** SMP_DECIMALS);

  // Fetch live SOL + SMP prices from Jupiter, with a short-lived cache and a
  // /quote-based fallback for any mint Jupiter's price index omits.
  const fetchPrices = useCallback(async () => {
    try {
      const cachedRaw = await SecureStore.getItemAsync(PRICE_CACHE_KEY);
      if (cachedRaw) {
        try {
          const { timestamp, solPrice: cachedSol, smpPrice: cachedSmp } = JSON.parse(cachedRaw);
          if (Date.now() - timestamp < PRICE_CACHE_TTL_MS && cachedSol > 0 && cachedSmp > 0) {
            if (__DEV__) console.log('[fetchPrices] Using cached prices:', { solPrice: cachedSol, smpPrice: cachedSmp });
            setSolPrice(cachedSol);
            setSmpPrice(cachedSmp);
            setPricesAreLive(true);
            return;
          }
          if (__DEV__) console.warn('[fetchPrices] Cache expired or invalid, fetching new prices');
        } catch (err) {
          console.error('[fetchPrices] Cache parse error:', err.message);
          await SecureStore.deleteItemAsync(PRICE_CACHE_KEY);
        }
      }

      let liveSolPrice = null;
      let liveSmpPrice = null;

      try {
        const ids = [SOL_MINT_ADDRESS, SMP_MINT_ADDRESS.toString(), USDC_MINT_ADDRESS.toString()];
        const res = await fetch(priceV3Endpoint(ids));
        if (!res.ok) throw new Error(`Price API error: ${res.status}`);
        const json = await res.json();

        liveSolPrice = json?.[SOL_MINT_ADDRESS]?.usdPrice || null;
        liveSmpPrice = json?.[SMP_MINT_ADDRESS.toString()]?.usdPrice || null;

        // v3 silently drops low-liquidity / single-pool tokens (SMP's lone
        // Meteora pool is exactly that profile) — fall back to a live quote.
        if (!liveSmpPrice) {
          liveSmpPrice = await fetchQuoteDerivedUsdcPrice(SMP_MINT_ADDRESS.toString(), SMP_DECIMALS);
          // If Jupiter quote also fails, try web API fallback
          if (!liveSmpPrice) {
            liveSmpPrice = await fetchSmpFallbackPrice();
            if (liveSmpPrice) {
              if (__DEV__) console.log('[fetchPrices] Using web API fallback for SMP price');
            }
          }
        }
        if (!liveSolPrice) {
          liveSolPrice = await fetchQuoteDerivedUsdcPrice(SOL_MINT_ADDRESS, 9);
        }
      } catch (err) {
        console.error('[fetchPrices] Live price fetch failed:', err.message);
      }

      if (liveSolPrice && liveSmpPrice) {
        setSolPrice(liveSolPrice);
        setSmpPrice(liveSmpPrice);
        setPricesAreLive(true);
        await SecureStore.setItemAsync(
          PRICE_CACHE_KEY,
          JSON.stringify({ timestamp: Date.now(), solPrice: liveSolPrice, smpPrice: liveSmpPrice })
        );
        if (__DEV__) console.log('[fetchPrices] Live prices cached:', { solPrice: liveSolPrice, smpPrice: liveSmpPrice });
      } else {
        // Total failure (no network, both API paths down): keep whatever
        // was already in state (last good value) rather than silently
        // resetting to a made-up number, and flag prices as non-live so the
        // UI can warn the user costs shown may be stale.
        console.warn('[fetchPrices] Live pricing unavailable — keeping last known values.');
        setPricesAreLive(false);
      }
    } catch (err) {
      console.error('[fetchPrices] Error:', err.message);
      setPricesAreLive(false);
    }
  }, []);

  const fetchSmpBalanceOnChain = useCallback(async (retryCount = 3, retryDelay = 1000) => {
    if (!activeWalletAddress || !activePublicKey) return 0;

    // Skip if offline or status unknown
    if (isOnline === false || isOnline === null) {
      if (__DEV__) console.log('[fetchSmpBalanceOnChain] Offline - skipping RPC call');
      return 0;
    }

    const rpcUrls = [RPC_URL, FALLBACK_RPC_URL];
    let lastError = null;

    for (const rpcUrl of rpcUrls) {
      for (let attempt = 1; attempt <= retryCount; attempt++) {
        try {
          const fallbackConnection = new Connection(rpcUrl, 'confirmed');
          const smpMint = new PublicKey(SMP_MINT_ADDRESS);
          const ataAddress = await getAssociatedTokenAddress(smpMint, activePublicKey);
          const ataInfo = await fallbackConnection.getAccountInfo(ataAddress);
          if (!ataInfo) {
            if (__DEV__) console.log(`[fetchSmpBalanceOnChain] No ATA found for SMP, returning 0`);
            setSmpBalance(0);
            return 0;
          }
          const balance = Number(ataInfo.data.readBigUInt64LE(64)) / 10 ** SMP_DECIMALS;
          if (__DEV__) console.log(`[fetchSmpBalanceOnChain] SMP balance:`, balance);
          setSmpBalance(balance);
          return balance;
        } catch (error) {
          lastError = error;
          console.error(`[fetchSmpBalanceOnChain] Attempt ${attempt} error:`, error.message);

          // Handle RPC authorization issues gracefully
          if (error.message.includes('401') || error.message.includes('Unauthorized')) {
            console.warn('[fetchSmpBalanceOnChain] RPC authorization issue, trying next RPC');
            break; // Try next RPC
          }

          if (attempt === retryCount) {
            console.warn(`[fetchSmpBalanceOnChain] All attempts failed, trying next RPC`);
            break; // Try next RPC
          }
          await new Promise((resolve) => setTimeout(resolve, retryDelay * attempt));
        }
      }
    }

    // All RPCs failed
    setError('Unable to fetch SMP balance.');
    setTimeout(() => setError(null), 5000);
    return 0;
  }, [activeWalletAddress, activePublicKey, isOnline]);

  const fetchTokenBalances = useCallback(async () => {
    // Skip if offline
    if (isOnline === false || isOnline === null) {
      return;
    }

    if (!activeWalletAddress || !activePublicKey) {
      setSolBalance(0);
      setUsdcBalance(0);
      setSkrBalance(0);
      return;
    }

    try {
      // Fetch SOL balance
      const solBal = await connection.getBalance(activePublicKey);
      setSolBalance(solBal / 1e9);

      // Fetch USDC balance
      const usdcMint = new PublicKey(USDC_MINT_ADDRESS);
      const usdcAta = await getAssociatedTokenAddress(usdcMint, activePublicKey);
      const usdcAtaInfo = await connection.getAccountInfo(usdcAta);
      if (usdcAtaInfo) {
        const usdcBal = Number(usdcAtaInfo.data.readBigUInt64LE(64)) / 1e6;
        setUsdcBalance(usdcBal);
      } else {
        setUsdcBalance(0);
      }

      // Fetch SKR balance
      const skrMint = new PublicKey(SKR_MINT_ADDRESS);
      const skrAta = await getAssociatedTokenAddress(skrMint, activePublicKey);
      const skrAtaInfo = await connection.getAccountInfo(skrAta);
      if (skrAtaInfo) {
        const skrBal = Number(skrAtaInfo.data.readBigUInt64LE(64)) / 1e6;
        setSkrBalance(skrBal);
      } else {
        setSkrBalance(0);
      }
    } catch (error) {
      console.error('[fetchTokenBalances] Error:', error.message);
      setSolBalance(0);
      setUsdcBalance(0);
      setSkrBalance(0);
    }
  }, [activeWalletAddress, activePublicKey]);

  const fetchAmethystBalance = useCallback(async () => {
    if (!activeWalletAddress || !activePublicKey) return 0;

    // Skip if offline or status unknown
    if (isOnline === false || isOnline === null) {
      if (__DEV__) console.log('[fetchAmethystBalance] Offline - skipping RPC call');
      return 0;
    }

    const rpcUrls = [RPC_URL, FALLBACK_RPC_URL];
    let lastError = null;

    for (const rpcUrl of rpcUrls) {
      try {
        const fallbackConnection = new Connection(rpcUrl, 'confirmed');
        const amethystMint = new PublicKey(AMETHYST_MINT_ADDRESS);
        const ataAddress = await getAssociatedTokenAddress(amethystMint, activePublicKey);
        const ataInfo = await fallbackConnection.getAccountInfo(ataAddress);
        const balance = ataInfo ? Number(ataInfo.data.readBigUInt64LE(64)) / 10 ** AMETHYST_DECIMALS : 0;
        if (__DEV__) console.log(`[fetchAmethystBalance] Balance:`, balance);
        setAmethystBalance(balance);
        return balance;
      } catch (error) {
        lastError = error;
        console.error(`[fetchAmethystBalance] Error:`, error.message);

        // Don't show error to user for RPC issues, just log it and try next RPC
        if (error.message.includes('401') || error.message.includes('Unauthorized')) {
          console.warn('[fetchAmethystBalance] RPC authorization issue, trying next RPC');
          continue;
        }
        console.warn(`[fetchAmethystBalance] Failed, trying next RPC`);
      }
    }

    // All RPCs failed
    console.error('[fetchAmethystBalance] All RPCs failed:', lastError);
    setAmethystBalance(0);
    return 0;
  }, [activeWalletAddress, activePublicKey, isOnline]);

  const fetchSkrBalance = useCallback(async () => {
    if (!activeWalletAddress || !activePublicKey) return 0;

    // Skip if offline or status unknown
    if (isOnline === false || isOnline === null) {
      if (__DEV__) console.log('[fetchSkrBalance] Offline - skipping RPC call');
      return 0;
    }

    const rpcUrls = [RPC_URL, FALLBACK_RPC_URL];
    let lastError = null;

    for (const rpcUrl of rpcUrls) {
      try {
        const fallbackConnection = new Connection(rpcUrl, 'confirmed');
        const skrMint = new PublicKey(SKR_MINT_ADDRESS);
        const ataAddress = await getAssociatedTokenAddress(skrMint, activePublicKey);
        const ataInfo = await fallbackConnection.getAccountInfo(ataAddress);
        const balance = ataInfo ? Number(ataInfo.data.readBigUInt64LE(64)) / 10 ** SKR_DECIMALS : 0;
        if (__DEV__) console.log(`[fetchSkrBalance] Balance:`, balance);
        setSkrBalance(balance);
        return balance;
      } catch (error) {
        lastError = error;
        console.error(`[fetchSkrBalance] Error:`, error.message);

        // Don't show error to user for RPC issues, just log it and try next RPC
        if (error.message.includes('401') || error.message.includes('Unauthorized')) {
          console.warn('[fetchSkrBalance] RPC authorization issue, trying next RPC');
          continue;
        }
        console.warn(`[fetchSkrBalance] Failed, trying next RPC`);
      }
    }

    // All RPCs failed
    console.error('[fetchSkrBalance] All RPCs failed:', lastError);
    setSkrBalance(0);
    return 0;
  }, [activeWalletAddress, activePublicKey, isOnline]);

  const fetchUserData = useCallback(async () => {
    // Skip if offline
    if (isOnline === false || isOnline === null) {
      if (__DEV__) console.log('[ChapterScreen] Offline - skipping user data fetch');
      return;
    }

    if (!activeWalletAddress) return;

    try {
      const { data, error } = await supabase
        .from('users')
        .select('id, weekly_points')
        .eq('wallet_address', activeWalletAddress)
        .single();
      if (error) throw new Error(error.message);
      setUserId(data.id);
      setWeeklyPoints(data.weekly_points || 0);
      await Promise.all([fetchSmpBalanceOnChain(), fetchAmethystBalance(), fetchSkrBalance()]);

      // Check ad unlock eligibility
      const chapterNum = parseInt(chapterId, 10);
      const today = new Date().toISOString().split('T')[0];
      const { data: todayUnlock, error: todayError } = await supabase
        .from('ad_based_unlocks')
        .select('id')
        .eq('user_id', data.id)
        .gte('ad_watched_at', today)
        .limit(1);

      const hasUsedToday = todayUnlock && todayUnlock.length > 0;
      setHasUsedAdUnlockToday(hasUsedToday);

      const { data: chapterUnlock, error: chapterError } = await supabase
        .from('ad_based_unlocks')
        .select('id')
        .eq('user_id', data.id)
        .eq('novel_id', novelId)
        .eq('chapter_number', chapterNum)
        .maybeSingle();

      const isAdEligible = !hasUsedToday && !chapterUnlock;
      setShowAdOption(isAdEligible);

      // Check benefactor access — track locally so fetchUserData doesn't
      // depend on benefactorAccess state (a new object every fetch would
      // retrigger this callback in an infinite loop).
      let activeSubscription = null;
      let badgeHolder = false;
      const { data: novelData } = await supabase
        .from('novels')
        .select('user_id')
        .eq('id', novelId)
        .single();

      if (novelData) {
        const writerId = novelData.user_id;
        const { data: subscriptionData, error: subscriptionError } = await supabase
          .from('writer_subscriptions')
          .select('*')
          .eq('benefactor_wallet', activeWalletAddress)
          .eq('writer_id', writerId)
          .eq('is_active', true)
          .maybeSingle();

        if (subscriptionData && !subscriptionError) {
          if (new Date(subscriptionData.expires_at) <= new Date()) {
            // Expired — treated as inactive here; the server marks it when next used.
            setBenefactorAccess(null);
          } else if (subscriptionData.chapters_remaining <= 0 && subscriptionData.plan_type !== 'gold') {
            setBenefactorAccess(null);
          } else {
            activeSubscription = subscriptionData;
            setBenefactorAccess(subscriptionData);
          }
        } else {
          setBenefactorAccess(null);
        }
      }

      // Check for writer badge access
      if (novel?.user_id) {
        const { data: userBadges, error: badgeError } = await supabase
          .from('user_badges')
          .select('badge_id')
          .eq('user_id', data.id)
          .maybeSingle();

        if (!badgeError && userBadges) {
          const { data: badge, error: badgeDetailError } = await supabase
            .from('badges')
            .select('writer_id')
            .eq('id', userBadges.badge_id)
            .single();

          if (!badgeDetailError && badge && badge.writer_id === novel.user_id) {
            badgeHolder = true;
            setHasWriterBadge(true);
          } else {
            setHasWriterBadge(false);
          }
        } else {
          setHasWriterBadge(false);
        }
      }

      setShowBenefactorOption(!activeSubscription && !badgeHolder);

      // Fetch autopay preference
      if (data.id) {
        const { data: autopayData } = await supabase
          .from('users')
          .select('autopay_enabled')
          .eq('id', data.id)
          .single();
        setAutopayEnabled(autopayData?.autopay_enabled || false);
      }
      setAutopayPreferenceLoaded(true);
    } catch (error) {
      console.error('[fetchUserData] Error:', error.message);
      setError('Failed to load user data.');
      setTimeout(() => setError(null), 5000);
    }
  }, [activeWalletAddress, fetchSmpBalanceOnChain, fetchAmethystBalance, novelId, chapterId, isOnline]);

  const fetchNovel = useCallback(async (id, chapter) => {
    if (!id) {
      setError('Invalid novel ID.');
      setLoading(false);
      return;
    }
    try {
      // Offline: read from the device
      if (isOnline === false) {
        if (__DEV__) console.log('[ChapterScreen] Offline/status unknown - loading novel from cache');
        const cachedData = await getNovelForOffline(id, userId || 'guest');
        if (cachedData) {
          if (__DEV__) console.log('[ChapterScreen] Novel loaded from cache:', cachedData.novel.title);
          setNovel(cachedData.novel);
          // Chapters are now in cachedData.chapters
          if (cachedData.chapters && cachedData.chapters.length > 0) {
            if (__DEV__) console.log('[ChapterScreen] Loaded', cachedData.chapters.length, 'chapters from cache');
          }
          setLoading(false);
          return;
        } else {
          if (__DEV__) console.log('[ChapterScreen] Novel not in cache');
          setError('Novel not available offline. Please save it for offline reading first.');
          setLoading(false);
          return;
        }
      }

      // Online: the novel's details (no chapter text — the public can't read that column), then
      // this chapter's text from the chapter-text server function, which only returns it if this
      // reader may open it. Locked chapters come back without text and get the unlock panel.
      let { data, error } = await supabase
        .from('novels')
        .select('id, title, chaptertitles, advance_chapters, user_id')
        .eq('id', id)
        .single();

      let isNetworkError = isErrorNetworkError(error);
      if (!isNetworkError && error && error.code !== 'PGRST116') throw new Error(error.message);
      if (data && !isNetworkError) {
        const t = await fetchChapterTexts(id, [chapter]);
        if (t.ok) {
          data = { ...data, chaptercontents: t.contents, chapter_keys: t.chapters || undefined };
          if (t.chapters && !t.chapters.includes(String(chapter))) data = null; // no such chapter
        } else if (t.network) {
          isNetworkError = true;
        } else {
          data = { ...data, chaptercontents: {} };
        }
      }
      // failed to fetch from network, try cache
      if (isNetworkError) {
        if (__DEV__) console.log(`[ChapterScreen] could not load novel ${id} from network, trying from cache`);
        const cachedData = await getNovelForOffline(id, userId || 'guest');
        if (cachedData?.novel?.chaptercontents?.[String(chapter)]) {
          data = cachedData.novel;
          if (__DEV__) console.log(`[ChapterScreen] novel ${id} loaded successfully from cache`);
        } else if (!data) {
          throw new Error(cachedData ? 'Chapter not available offline' : 'Chapter not found');
        }
      }

      if (!data) {
        // If offline, check if chapter is in cached .smp file
        if (isOnline === false) {
          const cachedData = await getNovelForOffline(id, userId || 'guest');
          if (cachedData) {
            // (Used to declare `const chapter` here, shadowing the chapter id
            // being searched for — the lookup could never match.)
            if (cachedData.novel?.chaptercontents?.[String(chapter)]) {
              if (__DEV__) console.log('[ChapterScreen] Chapter found in offline cache');
              data = cachedData.novel;
            } else {
              throw new Error('Chapter not available offline');
            }
          } else {
            throw new Error('Chapter not found');
          }
        } else {
          throw new Error('Chapter not found');
        }
      }
      setNovel(data);
      setAdvanceInfo(
        (() => {
          const row = data.advance_chapters?.find((c) => c.index === parseInt(chapter));
          // a released advance chapter is an ordinary chapter
          return row && !(row.free_release_date && new Date(row.free_release_date) <= new Date()) ? row : null;
        })() || {
          is_advance: false,
          free_release_date: null,
        }
      );

      // Check if current user is the author
      if (userId && data.user_id === userId) {
        setIsAuthor(true);
      }

      // Fetch author's note for this chapter (skip if offline)
      if (isOnline === true) {
        const chapterNum = parseInt(chapter, 10);
        const { data: chapterData, error: chapterError } = await supabase
          .from('novel_chapters')
          .select('author_note')
          .eq('novel_id', id)
          .eq('chapter_number', chapterNum)
          .maybeSingle();

        if (!chapterError && chapterData) {
          setAuthorNote(chapterData.author_note || '');
        } else {
          setAuthorNote('');
        }
      }
    } catch (error) {
      console.error('[fetchNovel] Error:', error.message);
      setError(error.message || 'Unable to load chapter.');
      setNovel(null);
    } finally {
      setLoading(false);
    }
  }, [userId, isOnline, isWalletConnected]); // isWalletConnected: reload the full chapter once the wallet connects

  const handleSaveAuthorNote = async () => {
    try {
      const chapterNum = parseInt(chapterId, 10);
      const { error } = await supabase
        .from('novel_chapters')
        .upsert({
          novel_id: novelId,
          chapter_number: chapterNum,
          author_note: authorNote,
        }, {
          onConflict: ['novel_id', 'chapter_number'],
        });

      if (error) throw error;
      setSuccessMessage("Author's note saved successfully!");
      setTimeout(() => setSuccessMessage(''), 3000);
      setIsEditingAuthorNote(false);
    } catch (error) {
      setError("Failed to save author's note: " + error.message);
      setTimeout(() => setError(''), 5000);
    }
  };

  // Ad unlock eligibility check
  const checkAdUnlockEligibility = useCallback(async (currentUserId = null) => {
    const targetUserId = currentUserId || userId;
    if (!targetUserId || !novelId || !chapterId) return false;
    try {
      const chapterNum = parseInt(chapterId, 10);

      // Check if user has already used ad unlock today
      const today = new Date().toISOString().split('T')[0];
      const { data: todayUnlock, error: todayError } = await supabase
        .from('ad_based_unlocks')
        .select('id')
        .eq('user_id', targetUserId)
        .gte('ad_watched_at', today)
        .limit(1);

      if (todayError && todayError.code !== 'PGRST116') throw new Error(todayError.message);

      const hasUsedToday = todayUnlock && todayUnlock.length > 0;
      setHasUsedAdUnlockToday(hasUsedToday);

      // Check if this specific chapter was already unlocked via ad
      const { data: chapterUnlock, error: chapterError } = await supabase
        .from('ad_based_unlocks')
        .select('id')
        .eq('user_id', targetUserId)
        .eq('novel_id', novelId)
        .eq('chapter_number', chapterNum)
        .maybeSingle();

      if (chapterError && chapterError.code !== 'PGRST116') throw new Error(chapterError.message);

      return !hasUsedToday && !chapterUnlock;
    } catch (error) {
      console.error('[checkAdUnlockEligibility] Error:', error.message);
      return false;
    }
  }, [userId, novelId, chapterId]);

  // Handle ad-based unlock
  const handleAdBasedUnlock = useCallback(async () => {
    if (!userId || !novelId || !chapterId || isProcessing) {
      setError('Unable to process ad unlock. Please try again.');
      return;
    }

    setIsProcessing(true);
    setError(null);

    try {
      // Check eligibility again
      const isEligible = await checkAdUnlockEligibility();
      if (!isEligible) {
        setError(hasUsedAdUnlockToday
          ? 'You have already used your free ad unlock for today. Come back tomorrow!'
          : 'This chapter was already unlocked via ad.');
        setIsProcessing(false);
        return;
      }

      // Show video ad
      setShowVideoAd(true);
    } catch (error) {
      console.error('[handleAdBasedUnlock] Error:', error.message);
      setError(`Ad unlock failed: ${error.message}`);
      setTimeout(() => setError(null), 5000);
    } finally {
      setIsProcessing(false);
    }
  }, [userId, novelId, chapterId, isProcessing, checkAdUnlockEligibility, hasUsedAdUnlockToday]);

  // Handle video ad completion
  const handleVideoAdEnd = useCallback(async () => {
    try {
      const chapterNum = parseInt(chapterId, 10);

      // The server records the unlock and enforces one free ad unlock per day.
      const res = await readerAction('ad_unlock', {
        novelId,
        chapterNumber: chapterNum,
        walletAddress: activeWalletAddress || undefined,
      });
      if (!res.ok) throw new Error(res.error);

      // Unlock the chapter
      setIsLocked(false);
      setRecentlyUnlocked(true);
      setShowVideoAd(false);

      setSuccessMessage('Chapter unlocked successfully! You can read it now.');
      setTimeout(() => setSuccessMessage(''), 5000);

      await checkAdUnlockEligibility();
      setTimeout(() => setRecentlyUnlocked(false), 10000);
    } catch (error) {
      console.error('[handleVideoAdEnd] Error:', error.message);
      setError(`Failed to complete ad unlock: ${error.message}`);
      setShowVideoAd(false);
      setTimeout(() => setError(null), 5000);
    }
  }, [userId, novelId, chapterId, activeWalletAddress, checkAdUnlockEligibility]);

  // Auto-play video when modal opens
  useEffect(() => {
    if (showVideoAd && videoRef.current) {
      if (__DEV__) console.log('[Video Ad] Modal opened, starting playback');
      setWatchDuration(0);
      setAdWatched(false);
      // Add a small delay to ensure the modal is fully rendered
      setTimeout(() => {
        videoRef.current?.playAsync().catch(err => {
          console.error('[Video Ad] Failed to play:', err);
        });
      }, 500);
    }
  }, [showVideoAd]);

  // Benefactor access check
  const checkBenefactorAccess = useCallback(async () => {
    if (!activeWalletAddress || !novelId) return null;

    try {
      // First get the novel to find the writer (author)
      const { data: novelData, error: novelError } = await supabase
        .from('novels')
        .select('user_id')
        .eq('id', novelId)
        .single();

      if (novelError || !novelData) {
        console.error('[checkBenefactorAccess] Error fetching novel:', novelError?.message);
        return null;
      }

      const writerId = novelData.user_id;

      // Check for active subscription to this writer
      const { data: subscriptionData, error: subscriptionError } = await supabase
        .from('writer_subscriptions')
        .select('*')
        .eq('benefactor_wallet', activeWalletAddress)
        .eq('writer_id', writerId)
        .eq('is_active', true)
        .single();

      if (subscriptionError && subscriptionError.code !== 'PGRST116') {
        console.error('[checkBenefactorAccess] Error:', subscriptionError.message);
        return null;
      }

      if (subscriptionData) {
        // Check if subscription has expired
        if (new Date(subscriptionData.expires_at) <= new Date()) {
          // Expired — treated as inactive; the server marks it when next used.
          return null;
        }

        // Check remaining chapters (only applies to non-gold plans)
        if (subscriptionData.chapters_remaining <= 0 && subscriptionData.plan_type !== 'gold') {
          return null;
        }

        return subscriptionData;
      }

      return null;
    } catch (error) {
      console.error('[checkBenefactorAccess] Error:', error.message);
      return null;
    }
  }, [activeWalletAddress, novelId]);

  // Process benefactor payment
  const processBenefactorPayment = useCallback(async (paymentAmount, novelIdParam, paymentMint) => {
    // Set once the transaction is submitted — after that, never invite a retry.
    let signature = null;
    try {
      // The subscription is saved to the reader's account: sign in before paying.
      const { data: preSession } = await supabase.auth.getSession();
      if (!preSession?.session?.access_token) throw new Error(SIGN_IN_REQUIRED);

      if (!activeWalletAddress || !novelIdParam || !activePublicKey || !signAndSendTransaction) {
        return { success: false, error: 'Please connect your wallet and try again.' };
      }

      // Get novel author wallet
      const { data: novelData, error: novelError } = await supabase
        .from('novels')
        .select('user_id')
        .eq('id', novelIdParam)
        .single();

      if (novelError || !novelData) {
        return { success: false, error: 'Could not fetch novel data' };
      }

      const { data: authorData, error: authorError } = await supabase
        .from('users')
        .select('wallet_address')
        .eq('id', novelData.user_id)
        .single();

      if (authorError || !authorData?.wallet_address) {
        return { success: false, error: 'Could not fetch author wallet' };
      }

      const authorPublicKey = new PublicKey(authorData.wallet_address);

      // Build transaction using benefactor payment function (80/20 split)
      const transaction = await createBenefactorPaymentTransaction({
        paymentMint,
        paymentAmount,
        userPublicKey: activePublicKey,
        authorPublicKey,
      });

      // Get fresh blockhash
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
      transaction.recentBlockhash = blockhash;
      transaction.feePayer = activePublicKey;

      // Sign and send
      signature = await signAndSendTransaction(transaction);

      // Wait for confirmation (same 45s polling as chapter payments — 10s was
      // too short on a busy network and invited a second payment)
      const landed = await waitForSignature(connection, signature, lastValidBlockHeight);
      if (!landed) throw new Error('Transaction not confirmed yet.');

      return { success: true, signature };

    } catch (error) {
      console.error('[processBenefactorPayment] Error:', error);
      return { success: false, error, sent: !!signature, signature };
    }
  }, [activeWalletAddress, activePublicKey, signAndSendTransaction]);

  // Handle benefactor unlock
  const handleBenefactorUnlock = useCallback(async (plan) => {
    if (!activeWalletAddress || !novelId || !chapterId || isProcessing) {
      setError('Unable to process benefactor unlock. Please try again.');
      return;
    }

    setIsProcessing(true);
    setError(null);
    setSuccessMessage('');

    try {
      const pricingTiers = {
        blue:  { price: 1,   chapters: 3,   name: 'Blue' },
        iron:  { price: 2,   chapters: 6,   name: 'Iron' },
        silver: { price: 3,   chapters: 10,  name: 'Silver' },
        gold:  { price: 5,   chapters: 999, name: 'Gold' },
      };

      const tier = pricingTiers[plan.id];
      if (!tier) throw new Error('Invalid plan selected');

      const existingAccess = await checkBenefactorAccess();
      if (existingAccess) {
        setError('You already have an active subscription to this writer.');
        return;
      }

      setSuccessMessage(`Processing ${tier.name} writer subscription...`);

      // Get selected token from plan (USDC or SOL)
      const currency = plan.selectedToken || selectedBenefactorToken;

      // Check balance before attempting transaction
      if (currency === 'USDC') {
        if (usdcBalance < tier.price) {
          throw new Error(`Insufficient USDC balance. You need ${tier.price} USDC but have ${usdcBalance.toFixed(2)} USDC.`);
        }
      } else if (currency === 'SOL') {
        const solNeeded = tier.price * (solPrice || 100);
        if (solBalance < solNeeded) {
          throw new Error(`Insufficient SOL balance. You need ${solNeeded.toFixed(4)} SOL (~$${tier.price}) but have ${solBalance.toFixed(4)} SOL.`);
        }
      } else if (currency === 'SKR') {
        if (skrBalance < tier.price) {
          throw new Error(`Insufficient SKR balance. You need ${tier.price} SKR but have ${skrBalance.toFixed(2)} SKR.`);
        }
      }

      let paymentAmount = 0;
      let paymentMint = null;

      if (currency === 'USDC') {
        paymentMint = new PublicKey(USDC_MINT_ADDRESS);
        paymentAmount = Math.floor(tier.price * 1_000_000);
      } else if (currency === 'SOL') {
        paymentAmount = Math.floor(tier.price * (solPrice || 100) * 1_000_000_000);
      } else if (currency === 'SKR') {
        paymentMint = new PublicKey(SKR_MINT_ADDRESS);
        paymentAmount = Math.floor(tier.price * 1_000_000); // Using same decimals as SMP
      } else {
        throw new Error('Invalid token selected. Only USDC, SOL, or SKR are allowed for benefactor plans.');
      }

      const paymentResult = await processBenefactorPayment(paymentAmount, novelId, paymentMint);

      if (!paymentResult.success) {
        setSuccessMessage('');
        setError(friendlyPaymentError(paymentResult.error, currency, paymentResult.sent, paymentResult.signature));
        toast.error(paymentResult.sent ? 'Payment sent — please don’t pay again' : 'Payment didn’t go through', { duration: 5000 });
        setTimeout(() => setError(null), paymentResult.sent ? 20000 : 10000);
        return;
      }
      const paidSignature = paymentResult.signature;

      // The server verifies the payment on-chain and activates the plan.
      // Paid already, so retry a few times rather than give up.
      let activation = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        activation = await readerAction('benefactor_activate', {
          signature: paidSignature,
          novelId,
          plan: plan.id,
          currency,
          walletAddress: activeWalletAddress,
        });
        if (activation.ok || (activation.status && activation.status !== 503 && activation.status < 500)) break;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }

      if (!activation?.ok) {
        // Money has moved — make that unmistakable and keep a record for support.
        try {
          const key = 'pending_writer_subscriptions';
          const list = JSON.parse((await AsyncStorage.getItem(key)) || '[]');
          list.push({ signature: paidSignature, novelId, plan: plan.id, currency, wallet: activeWalletAddress, at: Date.now(), error: activation?.error });
          await AsyncStorage.setItem(key, JSON.stringify(list));
        } catch {}
        setSuccessMessage('');
        setError(`Payment received ✓ — but we couldn't activate your ${tier.name} subscription (${activation?.error || 'unknown error'}). ` +
          `Please DON'T pay again — contact support with code ${shortSig(paidSignature)} and we'll activate it.`);
        toast.error('Paid — activation needs support', { duration: 6000 });
        setTimeout(() => setError(null), 30000);
        return;
      }

      // Success
      const benefactorData = await checkBenefactorAccess();
      setBenefactorAccess(benefactorData);
      setShowBenefactorOption(false);
      setShowBenefactorModal(false);

      setIsLocked(false);
      setRecentlyUnlocked(true);

      const accessMessage = tier.chapters === 999
        ? `${tier.name} writer subscription activated! Unlimited access for 30 days.`
        : `${tier.name} writer subscription activated! Early access to ${tier.chapters} chapters for 14 days.`;

      setSuccessMessage(accessMessage);
      setTimeout(() => setSuccessMessage(''), 6000);
      setTimeout(() => setRecentlyUnlocked(false), 10000);

    } catch (error) {
      // Only pre-payment problems reach here (balance checks, plan) — nothing was charged.
      console.error('[handleBenefactorUnlock] Error:', error);
      setSuccessMessage('');
      setError(friendlyPaymentError(error, plan?.selectedToken || selectedBenefactorToken, false));
      setTimeout(() => setError(null), 10000);
    } finally {
      setIsProcessing(false);
    }
  }, [activeWalletAddress, novelId, chapterId, isProcessing, checkBenefactorAccess, processBenefactorPayment, solPrice]);

  // Autopay functionality - temporarily disabled for testing
  const handleAutopayUnlock = useCallback(async () => {
    setError('Autopay is temporarily disabled for maintenance. Please unlock chapters manually.');
    setTimeout(() => setError(null), 5000);
  }, []);

  useEffect(() => {
    // Autopay disabled - no automatic payments
  }, [loading, novel, pricesAreLive, autopayPreferenceLoaded, isLocked, autopayEnabled, smpBalance, isProcessing, userId, isAdvanceChapter]);

  // Share: opens the share sheet (card preview · Post on X · Copy link · More)
  const [shareOpen, setShareOpen] = useState(false);
  const handleShare = useCallback(() => setShareOpen(true), []);

  // Rating functions
  const fetchRatings = useCallback(async () => {
    // Skip if offline
    if (isOnline === false || isOnline === null) {
      return;
    }

    if (!userId) return;
    const chapterNum = parseInt(chapterId, 10);

    if (userRating === null) {
      const { data: userRatingData, error: userError } = await supabase
        .from('chapter_ratings')
        .select('rating')
        .eq('user_id', userId)
        .eq('content_type', 'novel')
        .eq('content_id', novelId)
        .eq('chapter_number', chapterNum)
        .single();
      if (userError && userError.code !== 'PGRST116') {
        console.error('Error fetching user rating:', userError);
      } else {
        setUserRating(userRatingData?.rating || null);
      }
    }

    const { data: ratingsData, error: avgError } = await supabase
      .from('chapter_ratings')
      .select('rating')
      .eq('content_type', 'novel')
      .eq('content_id', novelId)
      .eq('chapter_number', chapterNum);
    if (avgError) {
      console.error('Error fetching average rating:', avgError);
    } else {
      const avg = ratingsData?.length
        ? ratingsData.reduce((sum, r) => sum + r.rating, 0) / ratingsData.length
        : null;
      setAverageRating(avg);
    }
  }, [userId, novelId, chapterId, userRating]);

  const handleRating = useCallback(async (rating) => {
    if (!userId || !isWalletConnected) return;
    setUserRating(rating);
    const chapterNum = parseInt(chapterId, 10);

    const { data, error } = await supabase
      .from('chapter_ratings')
      .upsert(
        {
          user_id: userId,
          content_type: 'novel',
          content_id: novelId,
          chapter_number: chapterNum,
          rating,
        },
        {
          onConflict: ['user_id', 'content_type', 'content_id', 'chapter_number'],
        }
      );

    if (error) {
      console.error('Error saving rating:', error);
      setError('Failed to save rating. Please try again.');
      setUserRating(null);
      return;
    }
    await fetchRatings();
  }, [userId, isWalletConnected, novelId, chapterId, fetchRatings]);

  // Text-to-speech functions
  const readText = useCallback(async () => {
    try {
      const text = plainText(novel?.chaptercontents?.[chapterId] || ''); // words only, no formatting tags
      if (!text) return;

      await Tts.speak(text);
      setIsSpeaking(true);
      setIsPaused(false);
    } catch (error) {
      console.error('[readText] Error:', error);
      setError('Text-to-speech not available.');
      setTimeout(() => setError(null), 5000);
    }
  }, [novel, chapterId]);

  const pauseText = useCallback(async () => {
    try {
      await Tts.pause();
      setIsPaused(true);
    } catch (error) {
      console.error('[pauseText] Error:', error);
    }
  }, []);

  const resumeText = useCallback(async () => {
    try {
      await Tts.resume();
      setIsPaused(false);
    } catch (error) {
      console.error('[resumeText] Error:', error);
    }
  }, []);

  const stopText = useCallback(async () => {
    try {
      await Tts.stop();
      setIsSpeaking(false);
      setIsPaused(false);
    } catch (error) {
      console.error('[stopText] Error:', error);
    }
  }, []);

  // Check has read chapter
  const checkHasReadChapter = useCallback(async (targetChapterId) => {
    // Skip if offline
    if (isOnline === false || isOnline === null) {
      return false;
    }

    if (!activeWalletAddress || !novel || !targetChapterId) return false;
    try {
      const eventDetails = `${activeWalletAddress}${novel.title || 'Untitled'}${targetChapterId}`
        .replace(/[^a-zA-Z0-9]/g, '')
        .substring(0, 255);
      const { data, error } = await supabase
        .from('wallet_events')
        .select('id')
        .eq('event_details', eventDetails)
        .eq('wallet_address', activeWalletAddress)
        .limit(1);
      if (error) throw new Error(error.message);
      const hasRead = !!data.length;
      if (targetChapterId === chapterId) setHasReadChapter(hasRead);
      return hasRead;
    } catch (error) {
      console.error('[checkHasReadChapter] Error:', error.message);
      setError('Failed to verify read status.');
      setTimeout(() => setError(null), 5000);
      return false;
    }
  }, [activeWalletAddress, novel, chapterId]);

  const checkChapterPayment = useCallback(async (chapterNum) => {
    if (!activeWalletAddress || !novelId) return false;
    if (chapterNum === undefined || chapterNum === null || isNaN(chapterNum)) {
      console.error('[checkChapterPayment] Invalid chapter number:', chapterNum);
      return false;
    }
    try {
      // Paid on-chain but not yet saved on the server? Still counts as paid.
      const pending = await readPendingUnlocks();
      if (pending.some((p) => p.walletAddress === activeWalletAddress &&
                              String(p.novelId) === String(novelId) &&
                              Number(p.chapterId) === Number(chapterNum))) {
        return true;
      }

      // limit(1), not single(): a reader who (sadly) paid twice has two rows,
      // and single() would call that "not paid" and ask for a third payment.
      const { data: rows, error } = await supabase
        .from('chapter_payments')
        .select('id')
        .eq('wallet_address', activeWalletAddress)
        .eq('novel_id', novelId)
        .eq('chapter_number', chapterNum)
        .limit(1);
      if (isErrorNetworkError(error)) {
        const cachedData = await getNovelForOffline(novelId, userId || 'guest');
        return !!cachedData?.chapters?.find(({ chapter_number }) => chapter_number == chapterNum);
      }
      if (error) throw new Error(error.message);
      return (rows || []).length > 0;
    } catch (error) {
      console.error('[checkChapterPayment] Error:', error.message);
      return false;
    }
  }, [activeWalletAddress, novelId]);

  const checkAccess = useCallback(async (walletAddress, novelData, chapterNum) => {
    // Skip if offline
    if (isOnline === false || isOnline === null) {
      return;
    }

    // Reset to locked state while checking access
    setIsLocked(true);

    // First FREE_CHAPTERS chapters (indices 0–9) are free for all users - no wallet required
    if (chapterNum >= 0 && chapterNum < FREE_CHAPTERS) {
      if (__DEV__) console.log('[checkAccess] First 10 chapters are free, unlocking:', chapterNum);
      setIsLocked(false);
      setCanUnlockNextThree(true);
      setIsAdvanceChapter(false);
      setIsUnlockedViaSubscription(false);
      return;
    }

    // Writers never pay to read their own work (the server's chapter-text gives the author every chapter).
    if (userId && novelData?.user_id && userId === novelData.user_id) {
      setIsLocked(false);
      setCanUnlockNextThree(true);
      setIsAdvanceChapter(false);
      setIsUnlockedViaSubscription(false);
      return;
    }

    if (!walletAddress || !novelData?.id || chapterNum === undefined) {
      setIsLocked(true);
      setCanUnlockNextThree(true);
      return;
    }

    // Guard against invalid novel_id (string "null" or invalid UUID)
    if (!novelData.id || novelData.id === 'null' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(novelData.id)) {
      console.error('[checkAccess] Invalid novel ID:', novelData.id);
      setIsLocked(true);
      setCanUnlockNextThree(true);
      return;
    }

    try {
      // First FREE_CHAPTERS chapters (indices 0–9) are free for all users - no wallet required
      if (chapterNum >= 0 && chapterNum < FREE_CHAPTERS) {
        if (__DEV__) console.log('[checkAccess] First 10 chapters are free, unlocking:', chapterNum);
        setIsLocked(false);
        setCanUnlockNextThree(true);
        setIsAdvanceChapter(false);
        setIsUnlockedViaSubscription(false);
        return;
      }

      const advanceRow = novelData.advance_chapters?.find((c) => c.index === chapterNum) || {
        is_advance: false,
        free_release_date: null,
      };
      // Once its release date passes, an advance chapter is an ordinary chapter (normal price).
      const released = !!advanceRow.free_release_date && new Date(advanceRow.free_release_date) <= new Date();
      const advanceInfo = { ...advanceRow, is_advance: !!advanceRow.is_advance && !released };
      setIsAdvanceChapter(advanceInfo.is_advance);
      setIsUnlockedViaSubscription(false);

      const isPaid = await checkChapterPayment(chapterNum);
      if (isPaid) {
        setIsLocked(false);
        setCanUnlockNextThree(true);
        return;
      }

      // Check for ad-based unlock
      if (userId) {
        const { data: adUnlock, error: adError } = await supabase
          .from('ad_based_unlocks')
          .select('id')
          .eq('user_id', userId)
          .eq('novel_id', novelData.id)
          .eq('chapter_number', chapterNum)
          .maybeSingle();

        if (!adError && adUnlock) {
          setIsLocked(false);
          return;
        }
      }

      // Check for writer badge access (benefactor)
      if (userId && novelData.user_id) {
        const { data: userBadges, error: badgeError } = await supabase
          .from('user_badges')
          .select('badge_id')
          .eq('user_id', userId)
          .maybeSingle();

        if (!badgeError && userBadges) {
          // Get the badge details to check if it's for this writer
          const { data: badge, error: badgeDetailError } = await supabase
            .from('badges')
            .select('writer_id')
            .eq('id', userBadges.badge_id)
            .single();

          if (!badgeDetailError && badge && badge.writer_id === novelData.user_id) {
            // User has the writer's badge, grant access
            setIsLocked(false);
            setCanUnlockNextThree(true);
            setIsUnlockedViaSubscription(true);
            return;
          }
        }
      }

      // Writer subscription (benefactor): the server checks it, logs the chapter
      // and counts it against the plan — once per chapter.
      const subscriptionData = await checkBenefactorAccess();
      if (subscriptionData && walletAddress) {
        const res = await readerAction('subscription_access', {
          novelId: novelData.id,
          chapterNumber: chapterNum,
          walletAddress,
        });
        if (res.ok && res.access) {
          setIsLocked(false);
          if (res.subscription) setBenefactorAccess(res.subscription);
          return;
        }
      }

      // Check unlocked_story_chapters for all chapters (not just advance)
      if (userId) {
        const { data, error } = await supabase
          .from('unlocked_story_chapters')
          .select('chapter_unlocked_till, expires_at')
          .eq('user_id', userId)
          .eq('story_id', novelData.id)
          .single();
        if (error && error.code !== 'PGRST116') throw new Error(error.message);
        if (data && (!data.expires_at || new Date(data.expires_at) > new Date())) {
          const totalChapters = chapterKeysOf(novelData).length || Infinity;
          if (data.chapter_unlocked_till === -1 || (data.chapter_unlocked_till >= chapterNum && chapterNum <= totalChapters)) {
            setIsLocked(false);
            setCanUnlockNextThree(true);
            setIsUnlockedViaSubscription(true);
            return;
          }
        }
      }

      if (advanceInfo.is_advance) {
        const { data, error } = await supabase
          .from('unlocked_story_chapters')
          .select('chapter_unlocked_till, expires_at')
          .eq('user_id', userId)
          .eq('story_id', novelData.id)
          .single();
        if (error && error.code !== 'PGRST116') throw new Error(error.message);
        if (data && (!data.expires_at || new Date(data.expires_at) > new Date())) {
          const totalChapters = chapterKeysOf(novelData).length || Infinity;
          if (data.chapter_unlocked_till === -1 || (data.chapter_unlocked_till >= chapterNum && chapterNum <= totalChapters)) {
            setIsLocked(false);
            setCanUnlockNextThree(true);
            setIsUnlockedViaSubscription(true);
            return;
          }
        }
      }
      setIsLocked(true);
      setCanUnlockNextThree(true);
    } catch (error) {
      console.error('[checkAccess] Error:', error.message);
      setError('Failed to verify chapter access.');
      setTimeout(() => setError(null), 5000);
      setIsLocked(true);
      setCanUnlockNextThree(false);
    }
  }, [userId, checkChapterPayment, checkBenefactorAccess]);

  const shouldShowContent = useMemo(() => {
    const chapterNum = parseInt(chapterId, 10);
    // First 10 chapters are free for all users
    if (chapterNum >= 0 && chapterNum < FREE_CHAPTERS) return true;
    if (!isWalletConnected) return false;
    if (isUnlockedViaSubscription) return true;
    // Don't show content if still loading or locked
    if (loading) return false;
    return !isLocked;
  }, [isWalletConnected, isUnlockedViaSubscription, isLocked, chapterId, loading]);

  // The chapter just became readable (paid, ad, subscription…) but its text wasn't sent with the
  // page because it was locked then: ask the server for it now. 'locked' = the server hasn't seen
  // the unlock yet (e.g. a payment still being saved) — the reader can retry.
  const [textStatus, setTextStatus] = useState('idle'); // idle | loading | locked | error
  const [textRetry, setTextRetry] = useState(0);
  const textTriedRef = useRef('');
  const hasChapterText = novel?.chaptercontents?.[chapterId] != null;
  useEffect(() => {
    if (!novel?.id || chapterId == null || !shouldShowContent || isOnline !== true || hasChapterText) return;
    const key = `${novel.id}:${chapterId}:${userId || ''}:${activeWalletAddress || ''}:${textRetry}`;
    if (textTriedRef.current === key) return;
    textTriedRef.current = key;
    const forNovel = novel.id;
    let alive = true;
    let done = false;
    setTextStatus('loading');
    fetchChapterTexts(forNovel, [chapterId]).then((t) => {
      done = true;
      if (!alive) return;
      if (t.contents?.[chapterId] != null) {
        setNovel((n) => (n && n.id === forNovel
          ? { ...n, chaptercontents: { ...(n.chaptercontents || {}), ...t.contents }, chapter_keys: t.chapters || n.chapter_keys }
          : n));
        setTextStatus('idle');
      } else {
        setTextStatus(t.ok ? 'locked' : 'error');
      }
    });
    return () => { alive = false; if (!done) textTriedRef.current = ''; }; // interrupted: allow another try
  }, [novel?.id, chapterId, shouldShowContent, isOnline, hasChapterText, userId, activeWalletAddress, textRetry]);

  // Reading progress ("continue reading"): remember the last chapter + scroll
  // position per novel so the user can resume where they left off.
  const contentScrollRef = useRef(null);
  const progressLayoutRef = useRef({ viewH: 0, contentH: 0 });
  const pendingProgressRef = useRef(null);
  const lastProgressSaveRef = useRef(0);
  const resumePctRef = useRef(null);
  const resumeAppliedRef = useRef(false);

  const flushReadingProgress = useCallback((force = false) => {
    const pending = pendingProgressRef.current;
    if (!pending || !userId || !novelId) return;
    const now = Date.now();
    if (!force && now - lastProgressSaveRef.current < 2000) return;
    lastProgressSaveRef.current = now;
    pendingProgressRef.current = null;
    saveReadingProgress({
      userId,
      contentType: 'novel',
      contentId: novelId,
      chapterKey: pending.chapterKey,
      chapterNumber: parseInt(pending.chapterKey, 10),
      scrollPct: pending.pct,
    });
  }, [userId, novelId]);

  const handleContentScroll = useCallback((e) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent || {};
    if (!contentSize || !layoutMeasurement) return;
    const scrollable = contentSize.height - layoutMeasurement.height;
    const pct = scrollable > 0 ? (contentOffset.y / scrollable) * 100 : 100;
    pendingProgressRef.current = { pct, chapterKey: chapterId };
    flushReadingProgress();
    proofTouch(pct / 100);
  }, [chapterId, flushReadingProgress, proofTouch]);

  const tryApplyResume = useCallback(() => {
    const { viewH, contentH } = progressLayoutRef.current;
    if (resumeAppliedRef.current || resumePctRef.current == null || !viewH || !contentH) return;
    const max = contentH - viewH;
    if (max <= 0) return;
    resumeAppliedRef.current = true;
    contentScrollRef.current?.scrollTo({ y: (resumePctRef.current / 100) * max, animated: false });
  }, []);

  const handleContentViewLayout = useCallback((e) => {
    progressLayoutRef.current.viewH = e?.nativeEvent?.layout?.height || 0;
    tryApplyResume();
  }, [tryApplyResume]);

  const handleContentSizeChange = useCallback((w, h) => {
    progressLayoutRef.current.contentH = h || 0;
    tryApplyResume();
    // a short chapter that fits on one screen is "at the end" already
    const { viewH } = progressLayoutRef.current;
    if (viewH && h && h <= viewH + 8) proofTouch(1);
  }, [tryApplyResume, proofTouch]);

  // Load the saved position once the chapter content is actually readable.
  useEffect(() => {
    resumeAppliedRef.current = false;
    resumePctRef.current = null;
    progressLayoutRef.current = { viewH: 0, contentH: 0 };
    if (!shouldShowContent || !userId || !novelId || !chapterId || !novel?.chaptercontents?.[chapterId]) return;
    let alive = true;
    getContentReadingProgress(userId, 'novel', novelId).then((row) => {
      if (!alive) return;
      const pct = row ? Number(row.scroll_pct) || 0 : 0;
      if (row && String(row.chapter_key) === String(chapterId)) {
        if (pct > 0 && pct < 100) resumePctRef.current = pct;
      } else {
        // Different chapter (or first read ever): mark this one as current so
        // "continue reading" points here even if the user never scrolls.
        saveReadingProgress({
          userId,
          contentType: 'novel',
          contentId: novelId,
          chapterKey: chapterId,
          chapterNumber: parseInt(chapterId, 10),
          scrollPct: 0,
        });
      }
      tryApplyResume();
    });
    return () => { alive = false; };
  }, [shouldShowContent, userId, novelId, chapterId, novel, tryApplyResume]);

  // Flush the final scroll position when leaving the chapter or switching chapters.
  useEffect(() => () => flushReadingProgress(true), [flushReadingProgress, chapterId]);

  const processChapterPayment = useCallback(
    async (targetChapterId, paymentType = 'SINGLE', currency = 'SMP', opts = {}) => {
      // Prevent multiple simultaneous payments
      if (paymentInProgressRef.current) {
        if (__DEV__) console.log('[processChapterPayment] Payment already in progress, ignoring duplicate call');
        return false;
      }
      paymentInProgressRef.current = true;

      if (__DEV__) console.log('[processChapterPayment] Active Wallet Address:', activeWalletAddress);
      if (__DEV__) console.log('[processChapterPayment] Target Chapter ID:', targetChapterId);

      if (!activeWalletAddress || !novelId || !targetChapterId || !activePublicKey || !wallet || !signAndSendTransaction) {
        setError('Please connect your wallet and try again.');
        paymentInProgressRef.current = false;
        return false;
      }

      // Validate chapterId is a valid number
      const parsedChapterId = parseInt(targetChapterId, 10);
      if (isNaN(parsedChapterId)) {
        console.error('[processChapterPayment] Invalid chapter ID:', targetChapterId);
        setError('Invalid chapter ID.');
        paymentInProgressRef.current = false;
        return false;
      }

      setIsProcessing(true);
      setShowPaymentAnimation(true);
      setError(null);
      setSuccessMessage('');
      setWarningMessage('');

      // Set once the transaction is submitted — from then on we must never
      // tell the reader to "try again" (that's how people pay twice).
      let signature = null;

      try {
        // Check if already paid
        const isPaid = await checkChapterPayment(parsedChapterId);
        if (isPaid && paymentType === 'SINGLE') {
          if (__DEV__) console.log('[processChapterPayment] Chapter already paid');
          setIsLocked(false);
          return true;
        }

        // The unlock is saved to the reader's account, so they must be signed
        // in BEFORE paying — otherwise the payment could never be recorded.
        const { data: preSession } = await supabase.auth.getSession();
        if (!preSession?.session?.access_token) throw new Error(SIGN_IN_REQUIRED);

        // Fetch author data for payment
        const { data: novelData, error: novelError } = await supabase
          .from('novels')
          .select('user_id')
          .eq('id', novelId)
          .single();

        if (novelError || !novelData) {
          throw new Error('Could not fetch novel data');
        }

        const { data: authorData, error: authorError } = await supabase
          .from('users')
          .select('wallet_address, name')
          .eq('id', novelData.user_id)
          .single();

        if (authorError || !authorData?.wallet_address) {
          throw new Error('Could not fetch author wallet');
        }

        const authorPublicKey = new PublicKey(authorData.wallet_address);

        // The writer has no account for this coin yet (new writer, or moved to a new wallet). Ask the
        // reader: open it (~0.002 SOL, Pioneer badge) or pay without it (the writer's share is held by
        // SempaiHQ for them). Asked once — the choice comes back in opts.writerAccount.
        const tokenMintForWriter = currency === 'SMP' ? SMP_MINT_ADDRESS : currency === 'USDC' ? USDC_MINT_ADDRESS : null;
        let writerAccount = opts.writerAccount;
        if (tokenMintForWriter && !writerAccount && authorData.wallet_address !== activeWalletAddress) {
          const hasAta = await checkWriterAta(authorData.wallet_address, tokenMintForWriter);
          setWriterHasAta(hasAta);
          if (!hasAta) {
            const solLamports = await connection.getBalance(activePublicKey).catch(() => 0);
            const canOpen = solLamports >= 2039280 + 5000 + PAYER_RESERVE_LAMPORTS;
            if (canOpen) {
              setAtaFundingCost(0.00203928);
              setWriterAtaAddress(getAssociatedTokenAddressSync(new PublicKey(tokenMintForWriter), authorPublicKey).toBase58());
              setPendingPaymentDetails({ targetChapterId, paymentType, currency });
              setPendingAuthorData(authorData);
              setShowAtaFundingModal(true);
              setIsProcessing(false);
              setShowPaymentAnimation(false);
              paymentInProgressRef.current = false;
              return false;
            }
            // Can't afford to open it: pay anyway; the writer's share is held for them.
            writerAccount = 'held';
            toast.info("This writer's share is held by SempaiHQ for them until their account is open.");
          }
        }

        // Calculate payment amount
        const usdAmount = chapterUsdCost(); // $0.025, or $0.0025 for test-pricing accounts
        let paymentAmount = 0;
        let paymentMint = null;

        if (currency === 'USDC') {
          paymentMint = new PublicKey(USDC_MINT_ADDRESS);
          paymentAmount = Math.floor(usdAmount * 1e6);
        } else if (currency === 'SOL') {
          paymentAmount = Math.floor(usdAmount * solPrice * 1e9);
        } else if (currency === 'SMP') {
          paymentMint = new PublicKey(SMP_MINT_ADDRESS);
          // Calculate SMP amount: USD amount / SMP price in USD, then adjust for decimals
          paymentAmount = Math.ceil((usdAmount / smpPrice) * 10 ** SMP_DECIMALS);
        } else {
          throw new Error(`Invalid currency: ${currency}`);
        }

        if (__DEV__) console.log('[processChapterPayment] Payment amount:', paymentAmount, currency);

        // Build transaction client-side
        if (__DEV__) console.log('[processChapterPayment] Building transaction...');
        const transaction = await createPaymentTransactionClient({
          paymentMint,
          paymentAmount,
          userPublicKey: activePublicKey,
          authorPublicKey,
          writerAccount,
        });

        // Get fresh blockhash
        const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
        transaction.recentBlockhash = blockhash;
        transaction.feePayer = activePublicKey;

        // Sign and send transaction
        if (__DEV__) console.log('[processChapterPayment] Signing and sending transaction...');
        signature = await signAndSendTransaction(transaction);
        console.log('[processChapterPayment] Transaction sent, signature:', signature);

        // Poll for confirmation — confirmTransaction's websocket subscription
        // can hang indefinitely in React Native.
        console.log('[processChapterPayment] Waiting for on-chain confirmation...');
        const landed = await waitForSignature(connection, signature, lastValidBlockHeight);
        console.log('[processChapterPayment] Confirmation result:', landed);
        if (!landed) {
          throw new Error('Transaction not confirmed yet. Check your wallet before trying again — do NOT pay twice.');
        }

        // Record payment in database via edge function
        const requestBody = {
          walletAddress: activeWalletAddress,
          novelId,
          chapterId: parsedChapterId,
          paymentType,
          currency,
          signature,
        };

        console.log('[processChapterPayment] Saving the unlock (unlock-chapter)...');
        const recorded = await recordChapterUnlock(requestBody);
        if (!recorded.ok && recorded.permanent) {
          // The server looked at this payment on Solana and refused it.
          throw new Error(`UNLOCK_REFUSED: ${recorded.error}`);
        }
        if (!recorded.ok) {
          // Paid, but the server didn't save it. Keep it on the phone (counts as
          // paid, retried automatically) and tell the reader plainly.
          console.warn('[processChapterPayment] Paid but not saved yet:', recorded.error);
          const pending = await readPendingUnlocks();
          if (!pending.some((p) => p.signature === signature)) {
            await writePendingUnlocks([...pending, { ...requestBody, savedAt: Date.now() }]);
          }
        }
        try {
          {
            const data = recorded.data || {};
            const response = { ok: recorded.ok };
            if (__DEV__) console.log('[processChapterPayment] unlock-chapter result:', JSON.stringify(recorded));

            if (response.ok && data?.isPioneer) {
              if (__DEV__) console.log('[processChapterPayment] Pioneer badge detected! Showing modal...');
              // First payment to this writer - show Pioneer badge modal
              // (badge is granted server-side by the edge function)
              const smpMint = new PublicKey(SMP_MINT_ADDRESS);
              const writerATA = getAssociatedTokenAddressSync(smpMint, authorPublicKey);
              setPioneerPayload({
                type: 'create_ata',
                mint: SMP_MINT_ADDRESS.toString(),
                owner: authorData.wallet_address,
                ata: writerATA.toBase58(),
                instructions: 'Use this payload to create an Associated Token Account for the writer'
              });
              setCurrentCreatorId(novelData.user_id);
              setShowPioneerModal(true);
            } else {
              if (__DEV__) console.log('[processChapterPayment] Not a pioneer payment or response not OK');
              // Fallback: Check if user should have Pioneer badge but doesn't
              // This handles cases where edge function might not be deployed
              try {
                const { data: pioneerBadge } = await supabase
                  .from('badges')
                  .select('id')
                  .eq('type', 'pioneer')
                  .limit(1)
                  .maybeSingle();

                if (pioneerBadge) {
                  const { data: userBadge } = await supabase
                    .from('user_badges')
                    .select('id')
                    .eq('user_id', userId)
                    .eq('badge_id', pioneerBadge.id)
                    .maybeSingle();

                  if (!userBadge) {
                    if (__DEV__) console.log('[processChapterPayment] User missing Pioneer badge, checking if first payment...');
                    // Check if this is actually the first payment to this writer
                    const { data: authorNovels } = await supabase
                      .from('novels')
                      .select('id')
                      .eq('user_id', novelData.user_id);

                    const authorNovelIds = (authorNovels || []).map(n => n.id);
                    const { data: priorPayments } = await supabase
                      .from('chapter_payments')
                      .select('id')
                      .eq('wallet_address', activeWalletAddress)
                      .in('novel_id', authorNovelIds)
                      .neq('transaction_id', signature)
                      .limit(1);

                    if (!priorPayments || priorPayments.length === 0) {
                      if (__DEV__) console.log('[processChapterPayment] This IS the first payment! Showing Pioneer modal...');
                      const smpMint = new PublicKey(SMP_MINT_ADDRESS);
                      const writerATA = getAssociatedTokenAddressSync(smpMint, authorPublicKey);
                      setPioneerPayload({
                        type: 'create_ata',
                        mint: SMP_MINT_ADDRESS.toString(),
                        owner: authorData.wallet_address,
                        ata: writerATA.toBase58(),
                        instructions: 'Use this payload to create an Associated Token Account for the writer'
                      });
                      setCurrentCreatorId(novelData.user_id);
                      setShowPioneerModal(true);
                    }
                  }
                }
              } catch (fallbackError) {
                console.error('[processChapterPayment] Fallback Pioneer check failed:', fallbackError);
              }
            }

            if (!response.ok) {
              console.error('[processChapterPayment] Edge function error:', data.error || 'Unknown error');
              console.warn('[processChapterPayment] Payment succeeded but database recording failed');
            } else if (data?.error) {
              console.error('[processChapterPayment] Edge function returned error:', data.error);
            }
          }
        } catch (dbError) {
          console.error('[processChapterPayment] Database recording error:', dbError.message);
          console.warn('[processChapterPayment] Payment succeeded but database recording failed');
        }

        if (recorded.ok) {
          setSuccessMessage('Payment successful! Chapter unlocked.');
          toast.success('Chapter unlocked');
          setTimeout(() => setSuccessMessage(''), 5000);
        } else {
          const note = `Payment received ✓ — but we couldn't save the unlock yet (${recorded.error}). ` +
            `It's kept on this phone and retried automatically, so you will NOT be charged again for this chapter. ` +
            `If it ever re-locks, contact support with code ${shortSig(signature)}.`;
          setWarningMessage(note);
          toast.info('Paid — saving your unlock…', { duration: 6000 });
          setTimeout(() => setWarningMessage(''), 15000);
        }
        fetchSmpBalanceOnChain().catch(() => {});
        setIsLocked(false);
        setCanUnlockNextThree(true);
        setRecentlyUnlocked(true);

        // Keep chapter unlocked for 30 seconds to prevent re-locking during DB replication
        setTimeout(() => setRecentlyUnlocked(false), 30000);
        return true;

      } catch (err) {
        console.error('[processChapterPayment] Error:', err?.message);
        const sent = !!signature;
        const message = friendlyPaymentError(err, currency, sent, signature);
        const lowBalance = !sent && /insufficient|not enough|don't hold/i.test(message) && !/SOL for the network fee/.test(message);
        if (lowBalance) {
          setWarningMessage(`${message} Taking you to Swap…`);
          setTimeout(() => setWarningMessage(''), 6000);
          setTimeout(() => {
            navigation.navigate('Swap', {
              returnScreen: 'Chapter',
              returnParams: { novelId, chapterId: targetChapterId },
            });
          }, 2500);
        } else {
          setError(message);
          toast.error(sent ? 'Payment sent — please don’t pay again' : 'Payment didn’t go through', { duration: 5000 });
          setTimeout(() => setError(null), sent ? 20000 : 10000);
        }
        return false;
      } finally {
        setIsProcessing(false);
        setShowPaymentAnimation(false);
        paymentInProgressRef.current = false;
      }
    },
    [activeWalletAddress, activePublicKey, novelId, smpBalance, smpPrice, solPrice, navigation, signAndSendTransaction, checkChapterPayment, wallet, fetchSmpBalanceOnChain]
  );

  const handleNextChapter = useCallback(
    async (nextChapterId) => {
      if (!nextChapterId) return;
      setIsProcessing(true);
      try {
        const success = await processChapterPayment(nextChapterId);
        if (success) {
          navigation.navigate('Chapter', { novelId, chapterId: nextChapterId });
        }
        // On failure processChapterPayment has already told the reader exactly
        // why — don't replace that with a vaguer message.
      } catch (err) {
        console.error('[handleNextChapter] Error:', err.message);
        setError('Failed to process next chapter.');
        setTimeout(() => setError(null), 5000);
      } finally {
        setIsProcessing(false);
      }
    },
    [processChapterPayment, navigation, novelId]
  );

  // Paid-but-unsaved unlocks from earlier: retry whenever we're online.
  useEffect(() => {
    if (isOnline) flushPendingUnlocks().catch(() => {});
  }, [isOnline]);

  useEffect(() => {
    if (!novelId || !chapterId) {
      setError('Invalid novel or chapter ID.');
      setUseInput(true);
      setLoading(false);
      return;
    }

    // Wait for the first connection reading (a beat) instead of treating
    // "unknown" as offline — that used to flash offline errors to online users.
    // Saved novels don't need a user id, so offline never waits for one.
    if (isOnline === null) return;

    const initialize = async () => {
      // Reset loading state when chapter changes
      setLoading(true);
      setIsLocked(true);

      const chapterNum = parseInt(chapterId, 10);
      if (__DEV__) console.log('[ChapterScreen] initialize - chapterId:', chapterId, 'chapterNum:', chapterNum, 'isWalletConnected:', isWalletConnected, 'isOnline:', isOnline);

      // Offline: only chapters saved on the device
      if (isOnline === false) {
        if (__DEV__) console.log('[ChapterScreen] Offline/status unknown mode, checking cache');
        const cachedData = await getNovelForOffline(novelId, userId || 'guest');
        if (cachedData) {
          if (__DEV__) console.log('[ChapterScreen] Cached novel found:', cachedData.novel.title);
          // Check if chapter is in the saved chapters
          const chapter = cachedData.chapters.find(c => String(c.chapter_number) === String(chapterId));
          if (chapter && chapter.content) {
            if (__DEV__) console.log('[ChapterScreen] Chapter available in offline cache, unlocking:', chapterNum);
            setIsLocked(false);
            setCanUnlockNextThree(true);
            setIsAdvanceChapter(false);
            setIsUnlockedViaSubscription(false);
            setReadingMode('free');
            // Set novel with chapter content
            // All saved chapters (merged by getNovelForOffline) so prev/next
            // and the chapter list work offline too.
            setNovel(cachedData.novel);
            setLoading(false);
            return;
          } else {
            if (__DEV__) console.log('[ChapterScreen] Chapter not in saved chapters');
            setError('This chapter is not available offline. Please save the novel while online to access this chapter.');
            setLoading(false);
            return;
          }
        } else {
          if (__DEV__) console.log('[ChapterScreen] Novel not in cache');
          setError('Novel not available offline. Please save it for offline reading first.');
          setLoading(false);
          return;
        }
      }
      
      // Online - fetch from network
      await Promise.all([
        fetchPrices(),
        isWalletConnected ? fetchUserData() : Promise.resolve(),
        fetchNovel(novelId, chapterId),
      ]);
    };
    initialize();
  }, [novelId, chapterId, fetchNovel, fetchUserData, fetchPrices, isWalletConnected, isOnline]);

  useEffect(() => {
    if (novel && chapterId && !recentlyUnlocked) {
      const chapterNum = parseInt(chapterId, 10);
      if (isNaN(chapterNum)) {
        setError('Invalid chapter number');
        return;
      }

      // If offline and chapter is in saved chapters, unlock immediately
      if ((isOnline === false || isOnline === null) && novel) {
        // Load from cache to check chapter availability
        (async () => {
          const cachedData = await getNovelForOffline(novelId, userId || 'guest');
          if (cachedData) {
            const chapter = cachedData.chapters.find(c => String(c.chapter_number) === String(chapterId));
            if (chapter && chapter.content) {
              if (__DEV__) console.log('[ChapterScreen] Chapter in offline cache, unlocking:', chapterNum);
              setIsLocked(false);
              setCanUnlockNextThree(true);
              setIsAdvanceChapter(false);
              setIsUnlockedViaSubscription(false);
              setReadingMode('free');
              // Set chapter content in novel object
              const novelWithChapter = { ...novel };
              novelWithChapter.chaptercontents = {};
              novelWithChapter.chaptercontents[chapterId] = chapter.content;
              setNovel(novelWithChapter);
              // Skip checkHasReadChapter when offline
              return;
            }
          }
        })();
      }

      // First 10 chapters (indices 0–9) are free - unlock immediately even without wallet
      if (chapterNum >= 0 && chapterNum < FREE_CHAPTERS) {
        if (__DEV__) console.log('[ChapterScreen] First 10 chapters are free, unlocking:', chapterNum);
        setIsLocked(false);
        setCanUnlockNextThree(true);
        setIsAdvanceChapter(false);
        setIsUnlockedViaSubscription(false);
        setReadingMode('free');
        // Skip checkHasReadChapter when offline
        if (isOnline === true) {
          checkHasReadChapter(chapterId);
        }
        return;
      }

      // Only check access for chapters beyond 2 if wallet is connected
      if (isWalletConnected && activeWalletAddress && isOnline === true) {
        checkAccess(activeWalletAddress, novel, chapterNum);
        checkHasReadChapter(chapterId);
      }
    }
  }, [novel, activeWalletAddress, chapterId, checkAccess, checkHasReadChapter, isWalletConnected, recentlyUnlocked, isOnline]);

  useEffect(() => {
    if (!loading && novel && !isLocked && readingMode === 'paid' && isWalletConnected && !hasReadChapter) {
      const chapterNum = parseInt(chapterId, 10);
      // Don't process payment for first 3 chapters (indices 0, 1, 2)
      if (chapterNum >= 0 && chapterNum < FREE_CHAPTERS) {
        if (__DEV__) console.log('[ChapterScreen] First 10 chapters are free, skipping payment');
        return;
      }
      // Don't process payment for offline chapters
      if (isOnline === false) {
        (async () => {
          try {
            const cachedData = await getNovelForOffline(novelId, userId || 'guest');
            if (cachedData && cachedData.chapters) {
              const offlineChapter = cachedData.chapters.find(c => String(c.chapter_number) === String(chapterId));
              if (offlineChapter && offlineChapter.content) {
                if (__DEV__) console.log('[ChapterScreen] Chapter in offline cache, skipping payment');
                return;
              }
            }
          } catch (e) {
            if (__DEV__) console.log('[ChapterScreen] Error checking offline cache:', e);
          }
        })();
      }
      processChapterPayment(chapterId);
    }
  }, [loading, novel, isLocked, readingMode, processChapterPayment, isWalletConnected, chapterId, hasReadChapter, isOnline, userId]);

  // Fetch ratings when chapter is unlocked
  useEffect(() => {
    if (!isLocked && isWalletConnected && userId) {
      fetchRatings();
    }
  }, [isLocked, isWalletConnected, userId, fetchRatings]);

  // Cleanup text-to-speech on unmount
  useEffect(() => {
    return () => {
      Tts.stop();
    };
  }, []);

  // Optimize Amethyst balance fetching
  useEffect(() => {
    if (!isWalletConnected || !activeWalletAddress) return;
    if (isOnline === false || isOnline === null) return; // Skip offline
    let intervalId;
    const fetchAndSchedule = async () => {
      await fetchAmethystBalance();
      intervalId = setInterval(fetchAmethystBalance, 300000); // Fetch every 5 minutes
    };
    fetchAndSchedule();
    return () => clearInterval(intervalId);
  }, [isWalletConnected, activeWalletAddress, fetchAmethystBalance, isOnline]);

  // Fetch token balances for benefactor payments
  useEffect(() => {
    if (isWalletConnected && activeWalletAddress && isOnline === true) {
      fetchTokenBalances();
    }
  }, [isWalletConnected, activeWalletAddress, fetchTokenBalances, isOnline]);

  // Refresh live prices periodically so long reading sessions don't drift
  // too far from the market (cache TTL above already avoids redundant calls)
  useEffect(() => {
    const intervalId = setInterval(fetchPrices, PRICE_CACHE_TTL_MS);
    return () => clearInterval(intervalId);
  }, [fetchPrices]);

  // Animate benefactor plans when modal opens
  useEffect(() => {
    if (showBenefactorModal) {
      planAnimations.forEach((anim, index) => {
        Animated.timing(anim, {
          toValue: 1,
          duration: 400,
          delay: index * 100,
          useNativeDriver: true,
        }).start();
      });
    } else {
      planAnimations.forEach(anim => anim.setValue(0));
    }
  }, [showBenefactorModal, planAnimations]);

  // Animate plan details modal
  useEffect(() => {
    if (showPlanDetailsModal) {
      Animated.timing(planDetailsAnimation, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }).start();
    } else {
      planDetailsAnimation.setValue(0);
    }
  }, [showPlanDetailsModal, planDetailsAnimation]);

  const handleManualFetch = useCallback(() => {
    if (!inputNovelId || !inputChapterId) {
      setError('Please enter both Novel ID and Chapter ID.');
      return;
    }
    setLoading(true);
    setError(null);
    setUseInput(false);
    fetchNovel(inputNovelId, inputChapterId);
  }, [inputNovelId, inputChapterId, fetchNovel]);

  const chapterContent = novel?.chaptercontents?.[chapterId] || '';
  // Formatted chapters (bold, headings, colours… from the Writing Studio) and plain ones alike.
  const blocks = useMemo(() => chapterBlocks(chapterContent), [chapterContent]);
  const paragraphs = useMemo(() => blocks.map((b) => b.runs.map((r) => r.text).join('')), [blocks]);

  /* ═════════════════════════════ reader presentation ═════════════════════════════ */
  const insets = useSafeAreaInsets();
  const walletModal = useContext(EmbeddedWalletContext)?.setShowModal;
  const rs = useMemo(() => makeReaderStyles(colors, isDark), [colors, isDark]);
  const kit = useMemo(() => makeDetailStyles(colors, isDark), [colors, isDark]);
  const readProgress = useRef(new Animated.Value(0)).current;
  const [fontScale, setFontScale] = useState(1);

  useEffect(() => {
    AsyncStorage.getItem('reader_font_scale')
      .then((v) => { const n = parseFloat(v); if (n >= 0.85 && n <= 1.45) setFontScale(n); })
      .catch(() => {});
  }, []);
  const changeFont = useCallback((delta) => {
    setFontScale((cur) => {
      const next = Math.round(Math.min(1.45, Math.max(0.85, cur + delta)) * 100) / 100;
      AsyncStorage.setItem('reader_font_scale', String(next)).catch(() => {});
      return next;
    });
  }, []);

  const onReaderScroll = useCallback((e) => {
    handleContentScroll(e);
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent || {};
    if (!contentSize || !layoutMeasurement) return;
    const max = contentSize.height - layoutMeasurement.height;
    readProgress.setValue(max > 0 ? Math.min(1, Math.max(0, contentOffset.y / max)) : 0);
  }, [handleContentScroll, readProgress]);

  const goChapter = useCallback(
    (ch) => navigation.replace('Chapter', { novelId, chapterId: String(ch) }),
    [navigation, novelId]
  );

  if (loading) {
    return <ScreenSkeleton variant="reader" label="Loading chapter" />;
  }

  if (useInput || (error && (!isWalletConnected && parseInt(chapterId, 10) < 2))) {
    return (
      <Page scroll>
        <PageHeader eyebrow="Reader" title="Open a chapter" subtitle={error || 'This link is missing the novel or chapter.'} />
        <Card tint>
          <Field label="Novel ID" style={{ marginTop: 0 }}>
            <TextField value={inputNovelId} onChangeText={setInputNovelId} placeholder="Novel ID (UUID)" autoCapitalize="none" />
          </Field>
          <Field label="Chapter number">
            <TextField value={inputChapterId} onChangeText={setInputChapterId} placeholder="e.g. 1" keyboardType="numeric" />
          </Field>
          <View style={kit.actions}>
            <ActionButton lit icon="book-open" label="Open chapter" onPress={handleManualFetch} styles={kit} colors={colors} isDark={isDark} />
            <ActionButton icon="home" label="Home" onPress={() => navigation.navigate('Home')} styles={kit} colors={colors} isDark={isDark} />
          </View>
        </Card>
      </Page>
    );
  }

  // "Not found" only when the chapter really doesn't exist — a chapter whose text isn't loaded yet
  // because it's locked / the wallet isn't connected still exists and gets the unlock panel below.
  const chapterExists = !!novel && (novel.chaptercontents?.[chapterId] != null || chapterKeysOf(novel).includes(String(chapterId)));
  if (!novel || !chapterExists) {
    return (
      <Page>
        <View style={rs.center}>
          <EmptyState
            icon={isOnline === false ? 'cloud-download-alt' : 'book-dead'}
            title={isOnline === false ? 'Not saved on this device' : 'Chapter not found'}
            subtitle={
              isOnline === false
                ? 'This chapter isn’t in your offline library yet. Save the novel while online to read it anywhere.'
                : 'It may have been moved or removed by the author.'
            }
            action={novelId ? 'Back to the novel' : 'Back to Home'}
            onAction={() => (novelId ? navigation.navigate('NovelDetail', { id: novelId }) : navigation.navigate('Home'))}
          />
        </View>
      </Page>
    );
  }

  const chapterNumber = parseInt(chapterId, 10) + 1;
  const chapterTitle = novel.chaptertitles?.[chapterId] || `Chapter ${chapterNumber}`;
  const chapterKeys = chapterKeysOf(novel);
  const currentIndex = chapterKeys.findIndex((key) => String(key) === String(chapterId));
  const prevChapter = currentIndex > 0 ? chapterKeys[currentIndex - 1] : null;
  const nextChapter = currentIndex >= 0 && currentIndex < chapterKeys.length - 1 ? chapterKeys[currentIndex + 1] : null;
  const offlineMode = isOnline === false || isOnline === null;
  const words = paragraphs.reduce((n, p) => n + p.split(/\s+/).length, 0);
  const minutes = Math.max(1, Math.round(words / 230));
  const smpCost = (SMP_READ_COST / 10 ** SMP_DECIMALS).toLocaleString();
  const lockedMessage =
    advanceInfo?.is_advance && advanceInfo?.free_release_date
      ? `It opens to everyone on ${new Date(advanceInfo.free_release_date).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}.`
      : 'Unlock it once and it’s yours to read anytime.';
  const pSize = 18 * fontScale;

  // Each block: paragraph / heading / subheading / quote, with its alignment; inside, styled runs.
  const runStyle = (r) => {
    const st = {};
    if (r.b) st.fontWeight = '800';
    if (r.i) st.fontStyle = 'italic';
    const deco = [r.u && 'underline', r.s && 'line-through'].filter(Boolean).join(' ');
    if (deco) st.textDecorationLine = deco;
    if (r.color) st.color = r.color;
    if (r.mark) { st.backgroundColor = '#FFE58A'; st.color = r.color || '#1b1b1b'; }
    if (r.bg) { st.backgroundColor = r.bg; if (!r.color) st.color = '#1b1b1b'; }
    if (r.size && r.size !== 1) st.fontSize = Math.round(pSize * r.size);
    if (r.sup || r.sub) st.fontSize = Math.round((st.fontSize || pSize) * 0.68);
    return st;
  };
  const renderParagraphs = () => {
    if (!hasChapterText && !offlineMode) {
      // Unlocked, text on its way (or the server hasn't seen the unlock yet).
      const waiting = textStatus === 'loading' || textStatus === 'idle';
      return (
        <View style={{ alignItems: 'center', paddingVertical: 40, gap: 14 }}>
          {waiting ? <ActivityIndicator color={colors.textMuted} /> : null}
          <Text style={[rs.metaText, { textAlign: 'center', fontSize: 14 }]}>
            {waiting
              ? 'Loading chapter…'
              : textStatus === 'locked'
                ? 'Your unlock is still being confirmed. This usually takes a few seconds.'
                : 'Couldn’t load this chapter. Check your connection.'}
          </Text>
          {waiting ? null : (
            <TouchableOpacity
              onPress={() => setTextRetry((n) => n + 1)}
              style={[rs.metaChip, { paddingHorizontal: 18, paddingVertical: 9 }]}
              accessibilityRole="button"
            >
              <Text style={[rs.metaText, { fontSize: 14 }]}>Try again</Text>
            </TouchableOpacity>
          )}
        </View>
      );
    }
    return blocks.map((b, i) => {
      const size = b.type === 'h2' ? pSize * 1.45 : b.type === 'h3' ? pSize * 1.2 : pSize;
      const base = [
        rs.paragraph,
        { fontSize: size, lineHeight: Math.round(size * (b.type === 'p' || b.type === 'quote' ? 1.7 : 1.3)) },
        b.type === 'h2' || b.type === 'h3' ? rs.richHeading : null,
        b.type === 'quote' ? rs.richQuote : null,
        b.align !== 'left' ? { textAlign: b.align } : null,
      ];
      return (
        <Text key={`p-${i}`} style={base} selectable>
          {b.runs.map((r, j) => {
            const st = runStyle(r);
            return Object.keys(st).length ? <Text key={j} style={st}>{r.text}</Text> : r.text;
          })}
        </Text>
      );
    });
  };

  const chapterHead = (
    <View style={rs.chapterHead}>
      <Text style={rs.eyebrow}>CHAPTER {chapterNumber}{chapterKeys.length ? ` OF ${chapterKeys.length}` : ''}</Text>
      <Text style={rs.chapterTitle}>{chapterTitle}</Text>
      <View style={rs.metaRow}>
        <View style={rs.metaChip}>
          <FontAwesome5 name="clock" size={10} color={colors.textMuted} />
          <Text style={rs.metaText}>{minutes} min read</Text>
        </View>
        {offlineMode ? (
          <View style={[rs.metaChip, { borderColor: `${colors.warning}66` }]}>
            <FontAwesome5 name="wifi" size={10} color={colors.warning} />
            <Text style={[rs.metaText, { color: colors.warning }]}>Offline copy</Text>
          </View>
        ) : null}
        {proof.ticket && !offlineMode ? (
          <ReadProofChip proof={proof} alreadyEarned={hasReadChapter} style={rs.metaChip} textStyle={{ fontSize: 12 }} />
        ) : hasReadChapter ? (
          <View style={[rs.metaChip, { borderColor: `${colors.gold}66` }]}>
            <FontAwesome5 name="star" size={10} color={colors.gold} solid />
            <Text style={[rs.metaText, { color: colors.gold }]}>Points earned</Text>
          </View>
        ) : null}
      </View>
    </View>
  );

  /* ─────────────── immersive fullscreen ─────────────── */
  if (isFullscreen) {
    const canRead = offlineMode || shouldShowContent;
    return (
      <View style={[rs.page, { paddingTop: Platform.OS === 'ios' ? insets.top : 0 }]}>
        <StatusBar hidden />
        <View style={[rs.floatClose, { top: (Platform.OS === 'ios' ? insets.top : 0) + 10 }]}>
          <GelOrb icon="compress" size={40} onPress={() => setIsFullscreen(false)} label="Exit full screen" breathe={false} />
        </View>
        {canRead ? (
          <ScrollView contentContainerStyle={rs.fullscreenContent} scrollEventThrottle={64} onScroll={offlineMode ? undefined : handleContentScroll}>
            {chapterHead}
            {renderParagraphs()}
          </ScrollView>
        ) : (
          <View style={rs.center}>
            <EmptyState icon="lock" title="This chapter is locked" subtitle="Unlock it to read in full screen." action="Exit full screen" onAction={() => setIsFullscreen(false)} />
          </View>
        )}
      </View>
    );
  }

  /* ─────────────── top bar ─────────────── */
  const readerBar = (
    <View style={[rs.bar, { paddingTop: (Platform.OS === 'ios' ? insets.top : 0) + 8 }]}>
      <GelOrb icon="arrow-left" size={38} onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('NovelDetail', { id: novelId }))} label="Back" breathe={false} />
      <View style={rs.barText}>
        <Text style={rs.barNovel} numberOfLines={1}>{novel.title}</Text>
        <View style={rs.barRow}>
          <Text style={rs.barChapter} numberOfLines={1}>Ch. {chapterNumber} · {chapterTitle}</Text>
          {!offlineMode ? <ReadingClock proof={proof} style={rs.timer} /> : null}
        </View>
      </View>
      <GelOrb icon="list-ul" size={38} onPress={() => setShowChapterSelector(true)} label="All chapters" breathe={false} />
      <GelOrb icon="expand" size={38} onPress={() => setIsFullscreen(true)} label="Full screen" breathe={false} />
    </View>
  );

  const progressLine = (
    <View style={rs.progressTrack}>
      <Animated.View
        style={[
          rs.progressFill,
          { transform: [{ translateX: readProgress.interpolate({ inputRange: [0, 1], outputRange: [-SCREEN_WIDTH, 0] }) }] },
        ]}
      >
        <LinearGradient colors={[colors.gold, colors.accent]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={StyleSheet.absoluteFill} />
      </Animated.View>
    </View>
  );

  const banner = successMessage || error || warningMessage ? (
    <View
      style={[
        rs.banner,
        { borderColor: error ? colors.danger : warningMessage ? colors.warning : colors.success },
      ]}
    >
      <FontAwesome5
        name={error ? 'exclamation-circle' : warningMessage ? 'exclamation-triangle' : 'check-circle'}
        size={14}
        color={error ? colors.danger : warningMessage ? colors.warning : colors.success}
        solid
      />
      <Text style={rs.bannerText}>{successMessage || error || warningMessage}</Text>
    </View>
  ) : null;

  const balances = isWalletConnected ? (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={rs.balances}>
      {[
        { icon: 'coins', label: 'SMP', value: smpBalance, tone: colors.accent },
        { icon: 'gem', label: 'Amethyst', value: amethystBalance, tone: colors.electric },
        { icon: 'gem', label: 'SKR', value: skrBalance, tone: colors.info },
        { icon: 'star', label: 'Points', value: weeklyPoints, tone: colors.gold },
      ].map((b) => (
        <View key={b.label} style={rs.balanceChip}>
          <FontAwesome5 name={b.icon} size={10} color={b.tone} solid />
          <Text style={rs.balanceValue}>{formatNumber(b.value)}</Text>
          <Text style={rs.balanceLabel}>{b.label}</Text>
        </View>
      ))}
    </ScrollView>
  ) : null;

  /* ─────────────── locked / connect panels ─────────────── */
  const needsWallet = !offlineMode && !isWalletConnected && parseInt(chapterId, 10) > 2;

  const lockedPanel = (
    <ScrollView contentContainerStyle={[rs.panelScroll, { paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>
      {chapterHead}
      <View style={rs.lockCard}>
        <LinearGradient
          colors={[`rgba(${colors.accentRgb},${isDark ? 0.22 : 0.12})`, 'rgba(0,0,0,0)']}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          style={StyleSheet.absoluteFill}
        />
        <View pointerEvents="none" style={{ alignItems: 'center' }}>
          <GelOrb icon={needsWallet ? 'wallet' : isAdvanceChapter ? 'crown' : 'lock'} size={64} lit breathe />
        </View>
        <Text style={rs.lockTitle}>
          {needsWallet ? 'Connect to keep reading' : isAdvanceChapter ? 'Advance chapter' : 'Unlock this chapter'}
        </Text>
        <Text style={rs.lockSub}>
          {needsWallet
            ? 'The first ten chapters are free. Connect your wallet to read the rest and earn points as you go.'
            : isAdvanceChapter
            ? `Read it before anyone else. ${lockedMessage}`
            : lockedMessage}
        </Text>

        {needsWallet ? (
          <View style={kit.actions}>
            <ActionButton
              lit
              icon="wallet"
              label="Connect wallet"
              onPress={() => (walletModal ? walletModal(true) : navigation.navigate('WalletImport'))}
              styles={kit}
              colors={colors}
              isDark={isDark}
            />
          </View>
        ) : isAdvanceChapter ? (
          <>
            {showBenefactorOption && !hasWriterBadge && !benefactorAccess ? (
              <View style={kit.actions}>
                <ActionButton
                  lit
                  icon="crown"
                  label="Get the writer's badge"
                  onPress={() => navigation.navigate('Badges', { writerId: novel?.user_id })}
                  disabled={isProcessing}
                  styles={kit}
                  colors={colors}
                  isDark={isDark}
                />
              </View>
            ) : null}
            {hasWriterBadge ? (
              <View style={[rs.statusPill, { borderColor: `${colors.gold}88` }]}>
                <FontAwesome5 name="crown" size={12} color={colors.gold} solid />
                <Text style={[rs.statusPillText, { color: colors.gold }]}>Writer's badge holder</Text>
              </View>
            ) : null}
            {benefactorAccess ? (
              <View style={rs.subCard}>
                <Text style={rs.subTitle}>{String(benefactorAccess.plan_type || '').toUpperCase()} subscription</Text>
                {benefactorAccess.plan_type !== 'gold' ? (
                  <Text style={rs.subLine}>
                    {benefactorAccess.chapters_remaining}/{benefactorAccess.chapters_unlocked} chapters remaining
                  </Text>
                ) : null}
                <Text style={rs.subLine}>Renews {new Date(benefactorAccess.expires_at).toLocaleDateString()}</Text>
              </View>
            ) : null}
          </>
        ) : (
          <>
            {balances}
            <View style={kit.actions}>
              <ActionButton
                lit
                icon={isProcessing ? 'spinner' : 'gem'}
                label={isProcessing ? 'Unlocking…' : `Read for ${smpCost} SMP`}
                onPress={isProcessing ? undefined : () => processChapterPayment(chapterId, 'SINGLE', 'SMP')}
                disabled={isProcessing}
                styles={kit}
                colors={colors}
                isDark={isDark}
              />
            </View>
            <Text style={rs.lockFoot}>You earn points for every chapter you unlock.</Text>
            <View style={kit.actions}>
              <ActionButton
                icon="shopping-cart"
                label="Get SMP"
                onPress={() => {
                  const rampUrl = `https://buy.ramp.network/?hostApiKey=${WEB_API_BASE_URL}&defaultAsset=SOL`;
                  Linking.openURL(rampUrl).catch((err) => console.error('Failed to open URL:', err));
                }}
                styles={kit}
                colors={colors}
                isDark={isDark}
              />
            </View>
          </>
        )}
      </View>

      {!needsWallet && !isAdvanceChapter && showAdOption ? (
        <Card tint style={{ marginTop: space.md }}>
          <View style={rs.optionRow}>
            <View pointerEvents="none">
              <GelOrb icon="video" size={42} lit={!hasUsedAdUnlockToday} breathe={false} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={rs.optionTitle}>Watch an ad, read free</Text>
              <Text style={rs.optionSub}>One free chapter per day when you're low on SMP.</Text>
            </View>
          </View>
          <View style={kit.actions}>
            <ActionButton
              lit={!hasUsedAdUnlockToday}
              icon="play"
              label={hasUsedAdUnlockToday ? 'Used today' : 'Watch ad'}
              onPress={hasUsedAdUnlockToday || isProcessing ? undefined : handleAdBasedUnlock}
              disabled={isProcessing || hasUsedAdUnlockToday}
              styles={kit}
              colors={colors}
              isDark={isDark}
            />
          </View>
        </Card>
      ) : null}

      {!needsWallet && !isAdvanceChapter && hasInsufficientSmp && !showAdOption ? (
        <Card style={{ marginTop: space.md }}>
          <Text style={rs.optionTitle}>Low on SMP</Text>
          <Text style={[rs.optionSub, { marginBottom: space.sm }]}>Turn on autopay to unlock chapters automatically as you read.</Text>
          <AutopaySettings onAutopayToggle={(enabled) => setAutopayEnabled(enabled)} />
        </Card>
      ) : null}

      <View style={[kit.actions, { marginTop: space.xl }]}>
        {prevChapter !== null ? (
          <ActionButton icon="chevron-left" label="Previous" onPress={() => goChapter(prevChapter)} styles={kit} colors={colors} isDark={isDark} />
        ) : null}
        <ActionButton icon="list-ul" label="All chapters" onPress={() => setShowChapterSelector(true)} styles={kit} colors={colors} isDark={isDark} />
      </View>
    </ScrollView>
  );

  /* ─────────────── reading view ─────────────── */
  const readingView = (
    <ScrollView
      ref={contentScrollRef}
      contentContainerStyle={[rs.readScroll, { paddingBottom: insets.bottom + 40 }]}
      scrollEventThrottle={32}
      onScroll={offlineMode ? undefined : onReaderScroll}
      onLayout={handleContentViewLayout}
      onContentSizeChange={handleContentSizeChange}
      showsVerticalScrollIndicator={false}
    >
      {chapterHead}

      {/* reader toolbar */}
      <View style={rs.toolbar}>
        <Pressable
          onPress={isSpeaking ? (isPaused ? resumeText : pauseText) : readText}
          style={[rs.toolBtn, isSpeaking && !isPaused && { backgroundColor: colors.accentSoft, borderColor: colors.accent }]}
          accessibilityRole="button"
          accessibilityLabel={isSpeaking ? (isPaused ? 'Resume reading aloud' : 'Pause reading aloud') : 'Read aloud'}
        >
          <FontAwesome5 name={isSpeaking && !isPaused ? 'pause' : 'headphones'} size={13} color={colors.accent} solid />
          <Text style={rs.toolText}>{isSpeaking ? (isPaused ? 'Resume' : 'Pause') : 'Listen'}</Text>
        </Pressable>
        {isSpeaking ? (
          <Pressable onPress={stopText} style={rs.toolIcon} accessibilityRole="button" accessibilityLabel="Stop reading aloud">
            <FontAwesome5 name="stop" size={12} color={colors.textSecondary} solid />
          </Pressable>
        ) : null}
        <View style={{ flex: 1 }} />
        <Pressable onPress={() => changeFont(-0.1)} style={rs.toolIcon} accessibilityRole="button" accessibilityLabel="Smaller text">
          <Text style={[rs.fontGlyph, { fontSize: 12 }]}>A</Text>
        </Pressable>
        <Pressable onPress={() => changeFont(0.1)} style={rs.toolIcon} accessibilityRole="button" accessibilityLabel="Larger text">
          <Text style={[rs.fontGlyph, { fontSize: 17 }]}>A</Text>
        </Pressable>
        <Pressable onPress={handleShare} style={rs.toolIcon} accessibilityRole="button" accessibilityLabel="Share chapter">
          <FontAwesome5 name="share-alt" size={13} color={colors.textSecondary} />
        </Pressable>
      </View>

      <View style={rs.body}>{renderParagraphs()}</View>

      {/* end of chapter */}
      <View style={rs.endMark}>
        <View style={rs.endLine} />
        <FontAwesome5 name="feather-alt" size={12} color={colors.accent} />
        <View style={rs.endLine} />
      </View>
      <Text style={rs.endText}>End of chapter {chapterNumber}</Text>

      {!offlineMode && novel?.user_id ? (
        <ChapterTipJar writerId={novel.user_id} chapterKey={`novel:${novelId}:${chapterId}`} chapterLabel={`${novel?.title || 'Novel'} · Chapter ${chapterNumber}`} />
      ) : null}

      <View style={kit.actions}>
        {prevChapter !== null ? (
          <ActionButton icon="chevron-left" label="Previous" onPress={() => goChapter(prevChapter)} styles={kit} colors={colors} isDark={isDark} />
        ) : null}
        {nextChapter !== null ? (
          <ActionButton lit icon="chevron-right" label="Next chapter" onPress={() => goChapter(nextChapter)} styles={kit} colors={colors} isDark={isDark} />
        ) : (
          <ActionButton icon="book" label="Back to novel" onPress={() => navigation.navigate('NovelDetail', { id: novelId })} styles={kit} colors={colors} isDark={isDark} />
        )}
      </View>

      {!offlineMode && isWalletConnected ? (
        <Card tint style={{ marginTop: space.xl }}>
          <Text style={rs.cardTitle}>Rate this chapter</Text>
          <View style={rs.starsRow}>
            {[1, 2, 3, 4, 5].map((star) => (
              <Pressable key={star} onPress={() => handleRating(star)} hitSlop={6} accessibilityRole="button" accessibilityLabel={`Rate ${star} star${star > 1 ? 's' : ''}`}>
                <FontAwesome5 name="star" size={28} color={star <= (userRating || 0) ? colors.gold : colors.border} solid />
              </Pressable>
            ))}
          </View>
          <Text style={rs.optionSub}>
            {averageRating ? `Readers rate it ${averageRating.toFixed(1)} / 5` : 'Be the first to rate it.'}
          </Text>
        </Card>
      ) : null}

      {!offlineMode && isWalletConnected && (authorNote || isAuthor) ? (
        <Card style={{ marginTop: space.md }}>
          <View style={rs.noteHead}>
            <FontAwesome5 name="feather-alt" size={12} color={colors.accent} />
            <Text style={rs.cardTitle}>Author's note</Text>
            {isAuthor && !isEditingAuthorNote ? (
              <Pressable onPress={() => setIsEditingAuthorNote(true)} hitSlop={8} style={{ marginLeft: 'auto' }} accessibilityRole="button">
                <Text style={rs.link}>{authorNote ? 'Edit' : 'Add'}</Text>
              </Pressable>
            ) : null}
          </View>
          {isAuthor && isEditingAuthorNote ? (
            <>
              <TextField multiline value={authorNote} onChangeText={setAuthorNote} placeholder="Say something to your readers…" minHeight={100} style={{ marginTop: space.sm }} />
              <View style={kit.actions}>
                <ActionButton lit icon="check" label="Save note" onPress={handleSaveAuthorNote} styles={kit} colors={colors} isDark={isDark} />
                <ActionButton icon="times" label="Cancel" onPress={() => setIsEditingAuthorNote(false)} styles={kit} colors={colors} isDark={isDark} />
              </View>
            </>
          ) : (
            <Text style={rs.noteText}>{authorNote || 'No note for this chapter yet.'}</Text>
          )}
        </Card>
      ) : null}

      {!offlineMode ? (
        <View style={{ marginTop: space.xl }}>
          <CommentSection novelId={novelId} chapter={chapterNumber} />
        </View>
      ) : null}
    </ScrollView>
  );

  return (
    <View style={rs.page}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.bg} />
      {readerBar}
      {progressLine}
      {banner}
      {offlineMode || (!needsWallet && !isLocked) ? readingView : lockedPanel}

      <Sheet visible={showChapterSelector} onClose={() => setShowChapterSelector(false)} title="Chapters" tall>
        <FlatList
          data={chapterKeys}
          keyExtractor={(k) => String(k)}
          initialScrollIndex={currentIndex > 4 ? currentIndex - 2 : undefined}
          getItemLayout={(_, i) => ({ length: 60, offset: 60 * i, index: i })}
          style={{ maxHeight: 520 }}
          renderItem={({ item: ch }) => {
            const current = String(ch) === String(chapterId);
            const n = parseInt(ch, 10) + 1;
            return (
              <Pressable
                onPress={() => {
                  setShowChapterSelector(false);
                  if (!current) goChapter(ch);
                }}
                style={[rs.selRow, current && { backgroundColor: colors.accentSoft }]}
                accessibilityRole="button"
                accessibilityState={{ selected: current }}
              >
                <View style={[rs.selDisc, current && { backgroundColor: colors.accent, borderColor: colors.accent }]}>
                  <Text style={[rs.selNum, current && { color: '#FFFFFF' }]}>{n}</Text>
                </View>
                <Text style={[rs.selTitle, current && { color: colors.accent }]} numberOfLines={1}>
                  {novel?.chaptertitles?.[ch] || `Chapter ${n}`}
                </Text>
                {current ? <Text style={rs.selNow}>Reading</Text> : null}
              </Pressable>
            );
          }}
        />
      </Sheet>

      <GelModal
        visible={showTransactionPopup}
        onClose={() => setShowTransactionPopup(false)}
        icon="lock-open"
        title="Confirm payment"
        subtitle={`Unlock ${transactionDetails?.subscriptionType === '3CHAPTERS' ? '3 chapters' : 'all chapters'}`}
        actions={[
          { label: 'Cancel', variant: 'secondary', onPress: () => setShowTransactionPopup(false) },
          {
            label: 'Pay now',
            icon: 'check',
            onPress: () => {
              setShowTransactionPopup(false);
              processChapterPayment(chapterId, transactionDetails.subscriptionType, transactionDetails.currency);
            },
          },
        ]}
      >
        <GelInset>
          <GelRow label="Amount" value={`${transactionDetails?.displayAmount ?? '—'} ${transactionDetails?.currency ?? ''}`} strong />
          <GelRow label="Value" value={`$${transactionDetails?.usd ?? '—'}`} />
          <GelRow label="From wallet" value={activeWalletAddress ? `${activeWalletAddress.slice(0, 6)}…${activeWalletAddress.slice(-4)}` : '—'} />
        </GelInset>
      </GelModal>

      {/* Payment in progress */}
      <GelModal
        visible={showPaymentAnimation}
        dismissable={false}
        icon="gem"
        title="Unlocking your chapter"
        subtitle="Sending your SMP — this takes a few seconds."
      >
        <View style={[styles.paymentProgressBar, { marginTop: 18, alignSelf: 'stretch', width: 'auto' }]}>
          <Animated.View
            style={[
              styles.paymentProgressFill,
              { width: paymentAnimationProgress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) },
            ]}
          />
        </View>
      </GelModal>

      {/* Video Ad Modal */}
      <Modal
        visible={showVideoAd}
        animationType="fade"
        onRequestClose={() => setShowVideoAd(false)}
      >
        <View style={styles.fullScreenVideoContainer}>
          <View style={styles.fullScreenCloseButton}>
            <GelOrb icon="times" size={40} onPress={() => setShowVideoAd(false)} label="Close ad" breathe={false} />
          </View>
          <View style={styles.videoProgressContainer}>
            <Text style={styles.videoProgressText}>
              {Math.min(Math.floor(watchDuration), 30)} / 30s
            </Text>
            <View style={styles.progressBar}>
              <View style={[styles.progressFill, { width: `${Math.min((watchDuration / 30) * 100, 100)}%` }]} />
            </View>
          </View>
          <Video
            ref={videoRef}
            source={AD_VIDEO_URI}
            style={styles.fullScreenVideo}
            useNativeControls
            resizeMode={ResizeMode.CONTAIN}
            isLooping={false}
            onPlaybackStatusUpdate={status => {
              setStatus(() => status);
              // Track watch duration
              if (status.isPlaying && !adWatched) {
                const currentDuration = status.positionMillis / 1000; // Convert to seconds
                setWatchDuration(currentDuration);

                // Check if 30 seconds reached
                if (currentDuration >= 30 && !adWatched) {
                  setAdWatched(true);
                  if (__DEV__) console.log('[Video Ad] 30 seconds watched, unlocking chapter');
                  handleVideoAdEnd();
                }
              }
            }}
            onEnd={handleVideoAdEnd}
            onError={(error) => {
              console.error('[Video Ad] Error:', error);
              setError('Failed to load video ad');
              setShowVideoAd(false);
            }}
          />
        </View>
      </Modal>

      {/* Benefactor Subscription Modal */}
      <GelModal
        visible={showBenefactorModal}
        onClose={() => setShowBenefactorModal(false)}
        variant="sheet"
        title="Become a benefactor"
        subtitle="Read new chapters early and back this writer. Pick how you'll pay, then a plan."
      >
            {/* Scrollable body: keeps everything on-screen on short devices
                instead of overflowing/clipping the plan grid below it. */}
            <ScrollView
              style={{ width: '100%', maxHeight: 460, marginTop: 14 }}
              contentContainerStyle={styles.benefactorScrollBody}
              showsVerticalScrollIndicator={false}
              nestedScrollEnabled
            >
              {/* Token Selector - 3 equal flex columns, can never wrap to
                  a 2nd row regardless of screen width */}
              <View style={styles.tokenSelectorRow}>
                <TouchableOpacity
                  style={[styles.tokenOptionFlex, selectedBenefactorToken === 'USDC' && styles.tokenOptionSelected]}
                  onPress={() => setSelectedBenefactorToken('USDC')}
                >
                  <FontAwesome5 name="dollar-sign" size={16} color={selectedBenefactorToken === 'USDC' ? colors.gold : colors.textSecondary} />
                  <Text style={[styles.tokenOptionText, selectedBenefactorToken === 'USDC' && styles.tokenOptionTextSelected]} numberOfLines={1}>USDC</Text>
                  <Text style={styles.tokenBalance} numberOfLines={1}>{usdcBalance.toFixed(2)}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.tokenOptionFlex, selectedBenefactorToken === 'SOL' && styles.tokenOptionSelected]}
                  onPress={() => setSelectedBenefactorToken('SOL')}
                >
                  <FontAwesome5 name="coins" size={16} color={selectedBenefactorToken === 'SOL' ? colors.gold : colors.textSecondary} />
                  <Text style={[styles.tokenOptionText, selectedBenefactorToken === 'SOL' && styles.tokenOptionTextSelected]} numberOfLines={1}>SOL</Text>
                  <Text style={styles.tokenBalance} numberOfLines={1}>{solBalance.toFixed(4)}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.tokenOptionFlex, selectedBenefactorToken === 'SKR' && styles.tokenOptionSelected]}
                  onPress={() => setSelectedBenefactorToken('SKR')}
                >
                  <FontAwesome5 name="gem" size={16} color={selectedBenefactorToken === 'SKR' ? colors.gold : colors.textSecondary} />
                  <Text style={[styles.tokenOptionText, selectedBenefactorToken === 'SKR' && styles.tokenOptionTextSelected]} numberOfLines={1}>SKR</Text>
                  <Text style={styles.tokenBalance} numberOfLines={1}>{skrBalance.toFixed(2)}</Text>
                </TouchableOpacity>
              </View>

              {/* Plan grid - fixed 2-column pairing on every device.
                  Each slot is 48% of the grid width with space-between,
                  so exactly 2 cards sit per row every time (4 plans = 2 rows). */}
              <View style={styles.benefactorPlansGrid}>
                {[
                  {
                    id: 'blue',
                    price: 1,
                    chapters: 3,
                    name: 'Blue',
                    color: colors.textSecondary,
                    image: require('../assets/plan-image/Blue.png'),
                    features: [
                      'Early access to 3 advance chapters',
                      'Support your favorite creators',
                      'Exclusive benefactor badge',
                    ],
                    duration: '14 days',
                  },
                  {
                    id: 'iron',
                    price: 2,
                    chapters: 6,
                    name: 'Iron',
                    color: '#808080',
                    image: require('../assets/plan-image/Black.png'),
                    features: [
                      'Early access to 6 advance chapters',
                      'Support your favorite creators',
                      'Exclusive benefactor badge',
                      'Priority support',
                    ],
                    duration: '14 days',
                  },
                  {
                    id: 'silver',
                    price: 3,
                    chapters: 10,
                    name: 'Silver',
                    color: '#C0C0C0',
                    image: require('../assets/plan-image/Sliver.png'),
                    features: [
                      'Early access to 10 advance chapters',
                      'Support your favorite creators',
                      'Exclusive benefactor badge',
                      'Priority support',
                      'Creator recognition',
                    ],
                    duration: '14 days',
                  },
                  {
                    id: 'gold',
                    price: 5,
                    chapters: 999,
                    name: 'Gold',
                    color: colors.gold,
                    image: require('../assets/plan-image/Gold.png'),
                    featured: true,
                    features: [
                      'Unlimited access to all advance chapters',
                      'Support your favorite creators',
                      'Exclusive benefactor badge',
                      'Priority support',
                      'Creator recognition',
                      'Voting rights',
                    ],
                    duration: '30 days',
                  },
                ].map((plan, index) => {
                  const canAfford = selectedBenefactorToken === 'USDC'
                    ? usdcBalance >= plan.price
                    : solBalance >= plan.price * (solPrice || 100);

                  return (
                    <View key={plan.id} style={styles.benefactorPlanSlot}>
                      <Animated.View
                        style={{
                          opacity: planAnimations[index],
                          transform: [
                            {
                              translateY: planAnimations[index].interpolate({
                                inputRange: [0, 1],
                                outputRange: [50, 0],
                              }),
                            },
                          ],
                        }}
                      >
                        <TouchableOpacity
                          style={[
                            styles.benefactorPlan,
                            { borderColor: plan.color },
                            !canAfford && styles.benefactorPlanDisabled,
                          ]}
                          onPress={() => {
                            setSelectedPlanDetails(plan);
                            setShowPlanDetailsModal(true);
                          }}
                          disabled={isProcessing}
                          activeOpacity={0.8}
                        >
                          {plan.featured && (
                            <View style={styles.featuredBadge}>
                              <Text style={styles.featuredBadgeText}>RECOMMENDED</Text>
                            </View>
                          )}
                          <Image source={plan.image} style={styles.benefactorPlanBadge} resizeMode="contain" />
                          <Text style={[styles.benefactorPlanName, { color: plan.color }]} numberOfLines={1}>
                            {plan.name}
                          </Text>
                          <Text style={styles.benefactorPlanPrice} numberOfLines={1}>${plan.price}</Text>
                          <Text style={styles.benefactorPlanChapters} numberOfLines={1}>
                            {plan.chapters === 999 ? 'Unlimited' : `${plan.chapters} chapters`}
                          </Text>
                          <Text style={styles.benefactorPlanDuration} numberOfLines={1}>{plan.duration}</Text>
                          {!canAfford && (
                            <Text style={styles.insufficientBalanceText} numberOfLines={1}>
                              Insufficient balance
                            </Text>
                          )}
                        </TouchableOpacity>
                      </Animated.View>
                    </View>
                  );
                })}
              </View>
            </ScrollView>
      </GelModal>

      {/* Plan details */}
      <GelModal
        visible={showPlanDetailsModal && !!selectedPlanDetails}
        onClose={() => setShowPlanDetailsModal(false)}
        actions={selectedPlanDetails ? [
          {
            label: `Subscribe · $${selectedPlanDetails.price}`,
            icon: 'crown',
            loading: isProcessing,
            onPress: () => {
              setShowPlanDetailsModal(false);
              handleBenefactorUnlock({ ...selectedPlanDetails, selectedToken: selectedBenefactorToken });
            },
          },
        ] : []}
      >
        {selectedPlanDetails ? (
          <View style={{ alignItems: 'center' }}>
            <Image source={selectedPlanDetails.image} style={styles.planDetailsBadge} resizeMode="contain" />
            <Text style={[styles.planDetailsName, { color: selectedPlanDetails.color }]}>{selectedPlanDetails.name} plan</Text>
            <Text style={styles.planDetailsPrice}>${selectedPlanDetails.price}</Text>
            <Text style={styles.planDetailsDuration}>{selectedPlanDetails.duration}</Text>
            <GelInset style={{ alignSelf: 'stretch' }}>
              {selectedPlanDetails.features.map((feature, index) => (
                <View key={index} style={styles.planFeatureItem}>
                  <FontAwesome5 name="check" size={13} color={colors.gold} style={styles.featureCheckIcon} />
                  <Text style={styles.planFeatureText}>{feature}</Text>
                </View>
              ))}
            </GelInset>
          </View>
        ) : null}
      </GelModal>

      {/* Pioneer Badge Modal */}
      <GelModal
        visible={showPioneerModal}
        onClose={() => !isClaimingPioneer && setShowPioneerModal(false)}
        dismissable={!isClaimingPioneer}
        actions={[
          { label: 'Maybe later', variant: 'ghost', disabled: isClaimingPioneer, onPress: () => setShowPioneerModal(false) },
          {
            label: 'Claim badge',
            icon: 'award',
            loading: isClaimingPioneer,
            onPress: () => {
              // The badge was granted on the server when the payment was
              // verified (unlock-chapter) — nothing to write from the phone.
              toast.success('Congratulations — you earned the Pioneer badge!');
              setShowPioneerModal(false);
            },
          },
        ]}
      >
          <View>
            {/* Hero */}
            <View style={styles.pioneerHero}>
              <View style={styles.pioneerBadgeRing}>
                <Image source={pioneerBadge} style={styles.pioneerBadgeImage} />
              </View>
              <Text style={styles.pioneerTitle}>You're a Pioneer</Text>
              <Text style={styles.pioneerSubtitle}>
                First reader to support this writer
              </Text>
            </View>

            {/* Perks */}
            <View style={styles.pioneerPerks}>
              <View style={styles.pioneerPerkRow}>
                <FontAwesome5 name="medal" size={13} color="#FFC857" style={styles.pioneerPerkIcon} />
                <Text style={styles.pioneerPerkText}>Exclusive Pioneer badge on your profile</Text>
              </View>
              <View style={styles.pioneerPerkRow}>
                <FontAwesome5 name="star" size={13} color="#FFC857" style={styles.pioneerPerkIcon} />
                <Text style={styles.pioneerPerkText}>Recognized as this writer's first supporter</Text>
              </View>
              <View style={styles.pioneerPerkRow}>
                <FontAwesome5 name="crown" size={13} color="#FFC857" style={styles.pioneerPerkIcon} />
                <Text style={styles.pioneerPerkText}>Rare badge — cannot be earned again</Text>
              </View>
            </View>

          </View>
      </GelModal>

      {/* The writer has no SMP account yet */}
      <GelModal
        visible={showAtaFundingModal}
        onClose={() => setShowAtaFundingModal(false)}
        icon="user-plus"
        tone={colors.gold}
        title="Be this writer's Pioneer?"
        subtitle={`This writer has no ${pendingPaymentDetails?.currency || 'SMP'} account yet (new writer, or a new wallet). Open it for them in this payment (~0.002 SOL) and earn their Pioneer badge — or pay without it and SempaiHQ holds their share for them.`}
        stackActions
        actions={[
          { label: 'Cancel', variant: 'ghost', onPress: () => setShowAtaFundingModal(false) },
          {
            label: 'Pay without it',
            variant: 'secondary',
            onPress: async () => {
              setShowAtaFundingModal(false);
              // the writer's share goes to the treasury, recorded for them (held earnings)
              if (pendingPaymentDetails) {
                await processChapterPayment(pendingPaymentDetails.targetChapterId, pendingPaymentDetails.paymentType, pendingPaymentDetails.currency, { writerAccount: 'held' });
              }
            },
          },
          {
            label: 'Open it & pay (Pioneer)',
            icon: 'check-circle',
            onPress: async () => {
              try {
                setShowAtaFundingModal(false);
                // one transaction: open the writer's account + pay the chapter
                if (pendingPaymentDetails) {
                  await processChapterPayment(pendingPaymentDetails.targetChapterId, pendingPaymentDetails.paymentType, pendingPaymentDetails.currency, { writerAccount: 'open' });
                }
              } catch (error) {
                console.error('[ATA Funding] Error:', error);
                setError(`Couldn't open the writer's account: ${error.message}`);
                setTimeout(() => setError(null), 5000);
              }
            },
          },
        ]}
      >
        <GelInset>
          <GelRow label="Writer" value={publicName(pendingAuthorData, 'The writer')} />
          <GelRow label="Cost" value="~0.002 SOL" strong />
        </GelInset>
      </GelModal>
      <ShareSheet
        visible={shareOpen}
        onClose={() => setShareOpen(false)}
        kind="novel"
        id={novelId}
        chapter={chapterId}
        title={novel?.title}
        chapterLabel={chapterId != null && /^d+$/.test(String(chapterId)) ? `Chapter ${Number(chapterId) + 1}` : null}
        chapterTitle={novel?.chaptertitles?.[chapterId]}
      />
    </View>
  );
};

/* Reader styles — geometry mirrors <ScreenSkeleton variant="reader" />. */
const READ_GUTTER = 22;
const makeReaderStyles = (c, isDark) =>
  StyleSheet.create({
    page: { flex: 1, backgroundColor: c.bg, ...(Platform.OS === 'web' ? StyleSheet.absoluteFillObject : null) }, // web: pin to the screen so the reader scrolls
    center: { flex: 1, justifyContent: 'center' },

    // top bar
    bar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: 8,
      paddingBottom: 8,
      backgroundColor: c.bgElevated,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    barText: { flex: 1, paddingHorizontal: 4 },
    barNovel: { fontSize: 11, fontWeight: '800', letterSpacing: 1.2, textTransform: 'uppercase', color: c.accent },
    barRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 1 },
    barChapter: { flex: 1, fontSize: 15, fontWeight: '700', color: c.textPrimary },
    timer: { fontSize: 11, fontWeight: '700', color: c.gold, fontVariant: ['tabular-nums'] },
    progressTrack: { height: 2, backgroundColor: c.border, overflow: 'hidden' },
    progressFill: { ...StyleSheet.absoluteFillObject },

    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      marginHorizontal: space.lg,
      marginTop: space.md,
      padding: 12,
      borderRadius: radius.md,
      borderWidth: 1,
      borderLeftWidth: 4,
      backgroundColor: c.bgCard,
    },
    bannerText: { flex: 1, fontSize: 14, lineHeight: 20, color: c.textPrimary },

    // chapter heading
    chapterHead: { paddingTop: space.xl, paddingBottom: space.md },
    eyebrow: { fontSize: 11, fontWeight: '800', letterSpacing: 2, color: c.accent },
    chapterTitle: { fontFamily: 'Yoruka', fontSize: 30, lineHeight: 36, color: c.textPrimary, marginTop: 6 },
    metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: space.md },
    metaChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 26,
      paddingHorizontal: 10,
      borderRadius: 13,
      borderWidth: 1,
      borderColor: c.borderStrong,
    },
    metaText: { fontSize: 12, fontWeight: '700', color: c.textMuted },

    // reading
    readScroll: { paddingHorizontal: READ_GUTTER },
    fullscreenContent: { paddingHorizontal: READ_GUTTER, paddingTop: 56, paddingBottom: 80 },
    floatClose: { position: 'absolute', right: 10, zIndex: 10 },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      padding: 5,
      borderRadius: 24,
      backgroundColor: c.bgCard,
      borderWidth: 1,
      borderColor: c.border,
    },
    toolBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      height: 36,
      paddingHorizontal: 14,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: c.borderAccent,
    },
    toolText: { fontSize: 13, fontWeight: '800', color: c.accent },
    toolIcon: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
    fontGlyph: { fontWeight: '800', color: c.textSecondary },
    body: { paddingTop: space.lg },
    paragraph: { color: isDark ? '#E9E7F0' : c.textPrimary, marginBottom: 18, letterSpacing: 0.15 },
    richHeading: { fontWeight: '800', marginTop: 8, marginBottom: 14, letterSpacing: 0 },
    richQuote: { fontStyle: 'italic', paddingLeft: 14, borderLeftWidth: 3, borderLeftColor: c.accent, opacity: 0.92 },

    endMark: { flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: space.lg },
    endLine: { flex: 1, height: 1, backgroundColor: c.border },
    endText: { textAlign: 'center', fontSize: 12, fontWeight: '700', letterSpacing: 1, color: c.textMuted, marginTop: 8 },

    cardTitle: { fontFamily: 'Yoruka', fontSize: 18, color: c.textPrimary },
    starsRow: { flexDirection: 'row', gap: 14, marginVertical: space.md },
    noteHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    noteText: { fontSize: 15, lineHeight: 23, color: c.textSecondary, marginTop: space.sm },
    link: { fontSize: 13, fontWeight: '800', color: c.accent },

    // locked
    panelScroll: { paddingHorizontal: space.lg },
    lockCard: {
      borderRadius: radius.xl,
      borderWidth: 1,
      borderColor: c.borderAccent,
      backgroundColor: c.bgCard,
      padding: space.xl,
      overflow: 'hidden',
    },
    lockTitle: { fontFamily: 'Yoruka', fontSize: 24, textAlign: 'center', color: c.textPrimary, marginTop: space.md },
    lockSub: { fontSize: 14, lineHeight: 21, textAlign: 'center', color: c.textSecondary, marginTop: 6 },
    lockFoot: { fontSize: 12, textAlign: 'center', color: c.textMuted, marginTop: 8 },
    balances: { gap: 8, paddingTop: space.lg },
    balanceChip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      height: 30,
      paddingHorizontal: 11,
      borderRadius: 15,
      backgroundColor: c.bgCardAlt,
      borderWidth: 1,
      borderColor: c.border,
    },
    balanceValue: { fontSize: 13, fontWeight: '800', color: c.textPrimary },
    balanceLabel: { fontSize: 11, fontWeight: '600', color: c.textMuted },
    statusPill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 8,
      alignSelf: 'center',
      height: 34,
      paddingHorizontal: 14,
      borderRadius: 17,
      borderWidth: 1,
      marginTop: space.lg,
    },
    statusPillText: { fontSize: 13, fontWeight: '800' },
    subCard: { marginTop: space.lg, padding: space.md, borderRadius: radius.md, backgroundColor: c.bgCardAlt, alignItems: 'center', gap: 2 },
    subTitle: { fontSize: 14, fontWeight: '800', color: c.gold },
    subLine: { fontSize: 13, color: c.textSecondary },
    optionRow: { flexDirection: 'row', alignItems: 'center', gap: space.md },
    optionTitle: { fontSize: 16, fontWeight: '800', color: c.textPrimary },
    optionSub: { fontSize: 13, lineHeight: 19, color: c.textSecondary, marginTop: 2 },

    // chapter sheet
    selRow: { height: 60, flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: 8, borderRadius: radius.md },
    selDisc: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.borderStrong },
    selNum: { fontSize: 13, fontWeight: '800', color: c.textSecondary },
    selTitle: { flex: 1, fontSize: 15, fontWeight: '600', color: c.textPrimary },
    selNow: { fontSize: 11, fontWeight: '800', color: c.accent, letterSpacing: 0.5 },
  });

// Set navigation options to avoid overlay issues
ChapterScreen.navigationOptions = {
  cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS,
  cardOverlayEnabled: false,
  gestureEnabled: true,
};

export default React.memo(ChapterScreen);