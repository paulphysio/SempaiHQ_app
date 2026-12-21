import React, { useState, useEffect, useCallback, useMemo, useContext } from 'react';
import { SITE_API } from '../constants';
import {
  View,
  Text,
  TouchableOpacity,
  SafeAreaView,
  StatusBar,
  FlatList,
  Image,
  TextInput,
  ActivityIndicator,
  Platform,
  KeyboardAvoidingView,
  TouchableWithoutFeedback,
  Keyboard,
  ScrollView,
  StyleSheet,
} from 'react-native';
import Modal from 'react-native-modal';
import { Picker } from '@react-native-picker/picker';
import Icon from 'react-native-vector-icons/FontAwesome5';
import { useNavigation, useFocusEffect } from '@react-navigation/native';
import { debounce } from 'lodash';
import _ from 'lodash';
import { supabase } from '../services/supabaseClient';
import { EmbeddedWalletContext } from '../components/ConnectButtonEnhanced';
import { useGoogleAuth } from '../components/GoogleAuthProvider';
import { getKaitoStyles } from '../styles/KaitoStyles';
import Orientation from 'react-native-orientation-locker';
import { restoreScreenMode } from '../services/screenMode';
// Import new React Native components
import Navbar from '../components/KaitoAdventure/Navbar';
import PlayerStats from '../components/KaitoAdventure/PlayerStats';
import InventoryList from '../components/KaitoAdventure/InventoryList';
import TownInfo from '../components/KaitoAdventure/TownInfo';
import ActionBar from '../components/KaitoAdventure/ActionBar';
import GameMessage from '../components/KaitoAdventure/GameMessage';
import ModalWrapper from '../components/KaitoAdventure/ModalWrapper';
import CraftModal from '../components/KaitoAdventure/modals/CraftModal';
import HealingModal from '../components/KaitoAdventure/modals/HealingModal';
import GatherModal from '../components/KaitoAdventure/modals/GatherModal';
import MarketModal from '../components/KaitoAdventure/modals/MarketModal';
import NpcModal from '../components/KaitoAdventure/modals/NpcModal';
import QuestsModal from '../components/KaitoAdventure/modals/QuestsModal';
import DailyModal from '../components/KaitoAdventure/modals/DailyModal';
import StatsModal from '../components/KaitoAdventure/modals/StatsModal';
import CommunityModal from '../components/KaitoAdventure/modals/CommunityModal';
import CustomizeModal from '../components/KaitoAdventure/modals/CustomizeModal';
import GuildModal from '../components/KaitoAdventure/modals/GuildModal';
import SkillsModal from '../components/KaitoAdventure/modals/SkillsModal';
import EventsModal from '../components/KaitoAdventure/modals/EventsModal';
import TravelModal from '../components/KaitoAdventure/modals/TravelModal';
import GuideModal from '../components/KaitoAdventure/modals/GuideModal';
import LeaderboardModal from '../components/KaitoAdventure/modals/LeaderboardModal';
import CombatModal from '../components/KaitoAdventure/modals/CombatModal';
import WaveModal from '../components/KaitoAdventure/modals/WaveModal';
import NexusTransitionModal from '../components/KaitoAdventure/modals/NexusTransitionModal';
import { useTheme } from '../context/ThemeContext';

// ---- Constants Section ----
const avatarImages = {
  default: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/avatars/default.jpg',
  warrior: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/avatars/warrior.jpg',
  herbalist: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/avatars/herbalist.jpg',
  explorer: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/avatars/explorer.jpg',
};

const itemImages = {
  water: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/water.png',
  herbs: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/herbs.png',
  pepper: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/pepper.png',
  sugar: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/sugar.png',
  'mist-essence': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/mist-essence.png',
  'shadow-root': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/shadow-root.png',
  'iron-ore': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/iron-ore.png',
  wood: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/wood.png',
  'golden-herb': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/golden-herb.png',
  'iron-shard': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/iron-shard.png',
  'mist-crystal': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/mist-crystal.png',
  'herbal-tea': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/herbal-tea.png',
  'spicy-sake': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/spicy-sake.png',
  'mist-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/mist-potion.png',
  'golden-elixir': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/golden-elixir.png',
  'weak-healing-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/weak-healing-potion.jpeg',
  'medium-healing-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/medium-healing-potion.png',
  'strong-healing-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/strong-healing-potion.jpeg',
  'lucky-gather-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/lucky-gather-potion.png',
  'swift-gather-potion': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/swift-gather-potion.png',
  'combat-blade': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/combat-blade.jpeg',
  'steel-axe': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/steel-axe.png',
  'shadow-dagger': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/shadow-dagger.png',
  'leather-armor': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/leather-armor.png',
  chainmail: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/chainmail.png',
  'plate-armor': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/plate-armor.png',
  default: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/items/default.png',
};

const enemyImages = {
  bandit: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/enemies/bandit.png',
  'shadow-ninja': 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/enemies/shadow-ninja.png',
  golem: 'https://xqeimsncmnqsiowftdmz.supabase.co/storage/v1/object/public/kaito-adventure/enemies/golem.png',
};

const defaultPlayer = {
  name: "Kaito Brewmaster",
  gold: 5,
  health: 100,
  max_health: 100,
  xp: 0,
  level: 1,
  inventory: [
    { name: "Water", quantity: 2 },
    { name: "Herbs", quantity: 1 },
  ],
  inventory_slots: 10,
  rare_items: [],
  recipes: [
    { name: "Herbal Tea", ingredients: ["Water", "Herbs"], type: "sell", baseGold: 20 },
    { name: "Spicy Sake", ingredients: ["Water", "Pepper"], type: "sell", baseGold: 20 },
    { name: "Mist Potion", ingredients: ["Mist Essence", "Herbs"], type: "sell", baseGold: 20 },
    { name: "Golden Elixir", ingredients: ["Golden Herb", "Mist Essence"], type: "sell", baseGold: 50 },
    { name: "Weak Healing Potion", ingredients: ["Water", "Shadow Root"], type: "heal", healPercent: 0.3, sellValue: 15 },
    { name: "Medium Healing Potion", ingredients: ["Water", "Mist Essence"], type: "heal", healPercent: 0.4, sellValue: 25 },
    { name: "Strong Healing Potion", ingredients: ["Mist Essence", "Shadow Root"], type: "heal", healPercent: 0.5, sellValue: 40 },
    { name: "Lucky Gather Potion", ingredients: ["Herbs", "Golden Herb"], type: "gather", effect: { rareChanceBoost: 0.1, duration: 300000 } },
    { name: "Swift Gather Potion", ingredients: ["Pepper", "Mist Essence"], type: "gather", effect: { cooldownReduction: 0.2, duration: 300000 } },
    { name: "Combat Blade", ingredients: ["Iron Ore", "Wood"], type: "equip", bonus: { damage: 5 } },
    { name: "Steel Axe", ingredients: ["Iron Ore", "Iron Ore"], type: "equip", bonus: { damage: 8 } },
    { name: "Shadow Dagger", ingredients: ["Shadow Root", "Iron Ore"], type: "equip", bonus: { damage: 6 } },
    { name: "Leather Armor", ingredients: ["Herbs", "Wood"], type: "armor", bonus: { defense: 5 }, unlockLevel: 10 },
    { name: "Chainmail", ingredients: ["Iron Ore", "Shadow Root"], type: "armor", bonus: { defense: 10 }, unlockLevel: 10 },
    { name: "Plate Armor", ingredients: ["Iron Ore", "Mist Crystal"], type: "armor", bonus: { defense: 15 }, unlockLevel: 10 },
  ],
  equipment: { weapon: null, armor: null },
  quests: [],
  skills: [
    { name: "Basic Attack", uses: 0, level: 1, effect: { damage: 10 }, tree: "Warrior" },
  ],
  stats: { enemiesDefeated: 0, potionsCrafted: 0, itemsSold: 0, gathers: 0 },
  last_login: null,
  daily_tasks: [],
  weekly_tasks: [],
  guild: null,
  avatar: "default",
  trait: null,
};

const towns = [
  {
    name: "Sakura Village",
    ingredients: ["Water", "Herbs", "Wood"],
    rareIngredients: [{ name: "Golden Herb", chance: 0.1 }],
    gatherCooldown: 0.5,
    rewardMultiplier: 1,
    demand: { "Herbal Tea": 1.0, "Spicy Sake": 0.8, "Mist Potion": 0.5, "Golden Elixir": 1.5 },
    npcOffers: [{ ingredient: "Water", price: 3 }, { ingredient: "Pepper", price: 5 }, { ingredient: "Mist Essence", price: 7 }],
    npcs: [
      {
        name: "Hana the Herbalist",
        dialogue: "Greetings! I need Herbs for my remedies. Can you gather 5 for me?",
        quest: { id: "herbQuest", description: "Gather 5 Herbs for Hana", progress: 0, target: 5, reward: { gold: 60, xp: 60 } },
      },
    ],
  },
  {
    name: "Iron Port",
    ingredients: ["Pepper", "Sugar", "Iron Ore"],
    rareIngredients: [{ name: "Iron Shard", chance: 0.1 }],
    gatherCooldown: 1,
    rewardMultiplier: 2,
    demand: { "Herbal Tea": 0.7, "Spicy Sake": 1.2, "Mist Potion": 0.9, "Golden Elixir": 1.2 },
    npcOffers: [{ ingredient: "Water", price: 5 }, { ingredient: "Shadow Root", price: 8 }],
    npcs: [
      {
        name: "Captain Toru",
        dialogue: "Ahoy! We need a sturdy Combat Blade for our next voyage. Craft one for us!",
        quest: { id: "bladeQuest", description: "Craft a Combat Blade for Toru", progress: 0, target: 1, reward: { gold: 80, xp: 80 } },
      },
    ],
  },
  {
    name: "Mist Hollow",
    ingredients: ["Mist Essence", "Shadow Root"],
    rareIngredients: [{ name: "Mist Crystal", chance: 0.2 }],
    gatherCooldown: 2,
    rewardMultiplier: 4,
    demand: { "Herbal Tea": 0.6, "Spicy Sake": 0.9, "Mist Potion": 1.5, "Golden Elixir": 1.8 },
    npcOffers: [{ ingredient: "Water", price: 3 }, { ingredient: "Herbs", price: 6 }, { ingredient: "Sugar", price: 5 }],
    npcs: [
      {
        name: "Mystic Rei",
        dialogue: "The shadows grow restless. Defeat 3 Bandits to restore peace.",
        quest: { id: "banditQuest", description: "Defeat 3 Bandits for Rei", progress: 0, target: 3, reward: { gold: 100, xp: 100 } },
      },
    ],
  },
];

const allIngredients = ["Water", "Herbs", "Pepper", "Sugar", "Mist Essence", "Shadow Root", "Iron Ore", "Wood", "Golden Herb", "Iron Shard", "Mist Crystal"];
const rare_items = ["Golden Herb", "Iron Shard", "Mist Crystal"];

const weatherTypes = [
  { type: "sunny", gatherBonus: null, combatModifier: 1.0, demandBonus: { "Spicy Sake": 1.1 } },
  { type: "rainy", gatherBonus: { ingredient: "Water", chance: 0.5 }, combatModifier: 0.9, demandBonus: { "Herbal Tea": 1.2 } },
  { type: "foggy", gatherBonus: { ingredient: "Mist Essence", chance: 0.3 }, combatModifier: 0.8, demandBonus: { "Mist Potion": 1.3 } },
];

const enemies = [
  { name: "Bandit", health: 80, damage: 10, gold: 10, drop: "Shadow Root", dropChance: 0.2 },
  { name: "Shadow Ninja", health: 60, damage: 15, gold: 15, drop: "Mist Essence", dropChance: 0.3 },
  { name: "Golem", health: 120, damage: 8, gold: 20, drop: "Iron Ore", dropChance: 0.25 },
];

const skillTrees = {
  Warrior: [
    { name: "Double Strike", uses: 0, level: 0, effect: { damage: 10 }, cost: { gold: 50 } },
    { name: "Stun", uses: 0, level: 0, effect: { damage: 5, stunChance: 0.2 }, cost: { gold: 75 } },
  ],
  Herbalist: [
    { name: "Efficient Brewing", uses: 0, level: 0, effect: { costReduction: 0.2 }, cost: { gold: 50 } },
    { name: "Potent Mix", uses: 0, level: 0, effect: { healBonus: 10 }, cost: { gold: 75 } },
  ],
  Explorer: [
    { name: "Quick Gather", uses: 0, level: 0, effect: { cooldownReduction: 0.1 }, cost: { gold: 50 } },
    { name: "Lucky Find", uses: 0, level: 0, effect: { rareChance: 0.05 }, cost: { gold: 75 } },
  ],
};

// How low (as a fraction of max HP) the player's health needs to be before
// we interrupt the "Combat" button press with a heal-first prompt.
const LOW_HEALTH_WARNING_THRESHOLD = 0.3;

// ---- KaitoAdventure Component ----
const KaitoAdventureScreen = () => {
  const { isDark, colors } = useTheme();
  const styles = useMemo(() => getKaitoStyles(colors), [isDark]);
  const navigation = useNavigation();
  const { wallet, connected, isConnected, isWalletConnected } = useContext(EmbeddedWalletContext);
  const defaultPlayerMemo = useMemo(
    () => ({
      ...defaultPlayer,
      wallet_address: wallet ? wallet.address : null,
    }),
    [wallet]
  );
  const [player, setPlayer] = useState(defaultPlayerMemo);
  const [currentTown, setCurrentTown] = useState("Sakura Village");
  const [gameMessage, setGameMessage] = useState("Welcome to Kaito's Adventure!");
  const [modals, setModals] = useState({
    craft: false,
    healing: false,
    market: false,
    gather: false,
    combat: false,
    wave: false,
    leaderboard: false,
    quests: false,
    daily: false,
    stats: false,
    community: false,
    customize: false,
    npc: false,
    travel: false,
    skills: false,
    events: false,
    guild: false,
    guide: false,
  });
  // New flag to prevent repeated combat modal
  const [combatHandled, setCombatHandled] = useState(false);
  const [selectedIngredients, setSelectedIngredients] = useState([]);
  const [lastGatherTimes, setLastGatherTimes] = useState({});
  const [lastQueuedGatherTime, setLastQueuedGatherTime] = useState(null);
  const [countdown, setCountdown] = useState(null);
  const [queuedCountdown, setQueuedCountdown] = useState(null);
  const [combatState, setCombatState] = useState(null);
  const [combatResult, setCombatResult] = useState(null);
  const [waveState, setWaveState] = useState(null);
  const [waveResult, setWaveResult] = useState(null);
  const [waveCount, setWaveCount] = useState(0);
  const [waveEnemies, setWaveEnemies] = useState([]);
  const [currentWaveEnemy, setCurrentWaveEnemy] = useState(null);
  const [leaderboardData, setLeaderboardData] = useState([]);
  const [leaderboardTab, setLeaderboardTab] = useState('level'); // 'level' or 'gold'
  const [leaderboardLastFetch, setLeaderboardLastFetch] = useState(null); // Track last fetch to prevent overwrites
  const [townLevels, setTownLevels] = useState({ "Sakura Village": 1, "Iron Port": 1, "Mist Hollow": 1 });
  const [activeTab, setActiveTab] = useState("drinks");
  const [weather, setWeather] = useState(weatherTypes[0]);
  const [currentEvent, setCurrentEvent] = useState(null);
  const [eventTimer, setEventTimer] = useState(null);
  const [selectedNPC, setSelectedNPC] = useState(null);
  const [travelDestination, setTravelDestination] = useState(null);
  const [gatherBuff, setGatherBuff] = useState(null);
  const [menuOpen, setMenuOpen] = useState(false);
  // Pre-combat "your health is low" confirmation
  const [lowHealthWarning, setLowHealthWarning] = useState(false);
  // Light/dark mode toggle
  const [isDarkMode, setIsDarkMode] = useState(true);
  // Nexus transition state
  const [showNexusTransition, setShowNexusTransition] = useState(false);
  const [nexusMode, setNexusMode] = useState('combat');
  const { session } = useGoogleAuth();

  const toggleMenu = () => setMenuOpen((prev) => !prev);
  const toggleTheme = () => setIsDarkMode((prev) => !prev);


  // ---- Persistence and Supabase Sync ----
  useEffect(() => {
    const loadPlayer = async () => {
      // Log context state for debugging
      console.log('EmbeddedWalletContext state:', { isConnected, wallet });
  
      // Check for wallet.publicKey
      const walletAddress = wallet?.publicKey;
      if (!walletAddress) {
        console.warn('Cannot load player: No publicKey found in wallet', {
          isConnected,
          wallet,
        });
        setPlayer(defaultPlayerMemo);
        setModals((prev) => ({ ...prev, guide: true }));
        return;
      }
  
      try {
        const normalizedWalletAddress = String(walletAddress).toLowerCase();
        console.log(`Fetching player data for wallet: ${walletAddress}`);
  
        // Fetch player from Supabase
        const { data, error } = await supabase
          .from('players')
          .select('*')
          .eq('wallet_address', walletAddress)
          .single();
  
        if (error) {
          if (error.code === 'PGRST116') {
            console.log('No player found, creating new player');
            const newPlayer = {
              wallet_address: walletAddress,
              name: 'Kaito',
              level: 1,
              gold: 5,
              xp: 0,
              health: 100,
              max_health: 100,
              inventory: [],
              inventory_slots: 10,
              rare_items: [],
              recipes: [],
              equipment: { armor: null, weapon: null },
              quests: [],
              skills: [],
              stats: { gathers: 0, itemsSold: 0, potionsCrafted: 0, enemiesDefeated: 0 },
              daily_tasks: [],
              weekly_tasks: [],
              guild: null,
              avatar: 'default',
              trait: null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
  
            const { error: insertError } = await supabase
              .from('players')
              .insert([newPlayer]);
  
            if (insertError) {
              console.error('Error inserting new player:', insertError);
              setGameMessage('Failed to create player profile.');
              setPlayer(defaultPlayerMemo);
              return;
            }
  
            console.log('New player created:', newPlayer);
            setPlayer(newPlayer);
            setModals((prev) => ({ ...prev, guide: true }));
            return;
          }
          console.error('Error fetching player data:', error);
          setGameMessage('Failed to load player data.');
          setPlayer(defaultPlayerMemo);
          return;
        }
  
        console.log('Player data fetched:', data);
        const mergedPlayer = {
          ...defaultPlayerMemo,
          ...data,
          wallet_address: normalizedWalletAddress,
          name: data.name || defaultPlayerMemo.name,
          level: data.level ?? defaultPlayerMemo.level,
          gold: data.gold ?? defaultPlayerMemo.gold,
          xp: data.xp ?? defaultPlayerMemo.xp,
          health: data.health ?? defaultPlayerMemo.health,
          max_health: data.max_health ?? defaultPlayerMemo.max_health,
          inventory: Array.isArray(data.inventory) ? data.inventory : defaultPlayerMemo.inventory,
          inventory_slots: data.inventory_slots ?? defaultPlayerMemo.inventory_slots,
          rare_items: Array.isArray(data.rare_items) ? data.rare_items : defaultPlayerMemo.rare_items,
          recipes: Array.isArray(data.recipes) ? data.recipes : defaultPlayerMemo.recipes,
          equipment: data.equipment && typeof data.equipment === 'object' ? data.equipment : defaultPlayerMemo.equipment,
          quests: Array.isArray(data.quests) ? data.quests : defaultPlayerMemo.quests,
          skills: Array.isArray(data.skills) ? data.skills : defaultPlayerMemo.skills,
          stats: data.stats && typeof data.stats === 'object' ? data.stats : defaultPlayerMemo.stats,
          last_login: data.last_login || null,
          daily_tasks: Array.isArray(data.daily_tasks) ? data.daily_tasks : defaultPlayerMemo.daily_tasks,
          weekly_tasks: Array.isArray(data.weekly_tasks) ? data.weekly_tasks : defaultPlayerMemo.weekly_tasks,
          guild: data.guild && typeof data.guild === 'object' ? data.guild : defaultPlayerMemo.guild,
          avatar: data.avatar || defaultPlayerMemo.avatar,
          trait: data.trait || defaultPlayerMemo.trait,
        };
  
        setPlayer(mergedPlayer);
        setCurrentTown('Sakura Village');
        setLastGatherTimes({});
        setLastQueuedGatherTime(null);
        setTownLevels({ 'Sakura Village': 1, 'Iron Port': 1, 'Mist Hollow': 1 });
        setGameMessage(`Welcome back, ${mergedPlayer.name}!`);
      } catch (e) {
        console.error('Unexpected error loading player:', e);
        setGameMessage('An error occurred while loading your progress.');
        setPlayer(defaultPlayerMemo);
      }
    };
  
    // Run immediately and retry if wallet is not available
    console.log('Running loadPlayer effect');
    loadPlayer();
  
    // Retry mechanism for delayed wallet state
    const interval = setInterval(() => {
      if (wallet?.publicKey) {
        console.log('Retrying loadPlayer with wallet:', wallet.publicKey);
        loadPlayer();
        clearInterval(interval);
      }
    }, 1000);
  
    return () => clearInterval(interval);
  }, [wallet, defaultPlayerMemo]);

  const saveToLocalStorage = useCallback(
    debounce(() => {
      // Local storage not typically used in React Native; skipping for now
    }, 500),
    [currentTown, lastGatherTimes, lastQueuedGatherTime, townLevels]
  );

  const syncPlayerToSupabase = useCallback(
    debounce(async () => {
      if (!connected || !wallet || !wallet.publicKey) {
        console.warn("Cannot sync to Supabase: Wallet not connected or wallet_address is null");
        return;
      }

      try {
        const walletAddress = wallet.publicKey.toString();
        const { error } = await supabase.from('players').upsert(
          {
            wallet_address: walletAddress,
            name: player.name,
            level: player.level,
            gold: player.gold,
            xp: player.xp,
            health: player.health,
            max_health: player.max_health,
            inventory: player.inventory,
            inventory_slots: player.inventory_slots,
            rare_items: player.rare_items,
            recipes: player.recipes,
            equipment: player.equipment,
            quests: player.quests,
            skills: player.skills,
            stats: player.stats,
            last_login: new Date().toISOString(),
            daily_tasks: player.daily_tasks,
            weekly_tasks: player.weekly_tasks,
            guild: player.guild,
            avatar: player.avatar,
            trait: player.trait,
            updated_at: new Date().toISOString(),
          },
          { onConflict: ['wallet_address'] }
        );

        if (error) throw error;
      } catch (error) {
        console.error("Error syncing to Supabase:", error);
      }
    }, 1000),
    [player, connected, wallet]
  );

  useEffect(() => {
    if (connected && wallet && wallet.publicKey) {
      syncPlayerToSupabase();
      saveToLocalStorage();
    }
    return () => {
      syncPlayerToSupabase.cancel();
      saveToLocalStorage.cancel();
    };
  }, [syncPlayerToSupabase, saveToLocalStorage, player, connected, wallet]);

  // ---- Screen Orientation (Landscape for Kaito Adventure) ----
  useFocusEffect(
    useCallback(() => {
      Orientation.lockToLandscape();

      return () => {
        restoreScreenMode(); // back to the reader's chosen screen mode
      };
    }, [])
  );

  // ---- Weather System ----
  useEffect(() => {
    const changeWeather = () => {
      const newWeather = weatherTypes[Math.floor(Math.random() * weatherTypes.length)];
      setWeather(newWeather);
      setGameMessage(`The weather changes to ${newWeather.type}!`);
    };
    changeWeather();
    const interval = setInterval(changeWeather, 300000);
    return () => clearInterval(interval);
  }, []);

  // ---- Dynamic Events ----
  useEffect(() => {
    const triggerEvent = () => {
      if (Math.random() < 0.3) {
        const events = [
          {
            type: "festival",
            description: "A festival boosts demand for 24 hours!",
            effect: () =>
              setTownLevels((prev) => ({ ...prev, [currentTown]: prev[currentTown] + 0.5 })),
            duration: 24 * 60 * 60 * 1000,
          },
          {
            type: "raid",
            description: "Bandits raid the town for 1 hour!",
            effect: () => {
              setGameMessage('Heads up! Bandits are raiding the town.');
            },
            duration: 60 * 60 * 1000,
          },
          {
            type: "storm",
            description: "A storm reduces gathering for 12 hours!",
            effect: () => {},
            duration: 12 * 60 * 60 * 1000,
          },
        ];
        const event = events[Math.floor(Math.random() * events.length)];
        setCurrentEvent(event);
        setGameMessage(event.description);
        event.effect();
        setEventTimer(Date.now() + event.duration);
      }
    };
    const interval = setInterval(triggerEvent, 300000);
    return () => clearInterval(interval);
  }, [currentTown]);

  useEffect(() => {
    if (eventTimer && Date.now() >= eventTimer) {
      setCurrentEvent(null);
      setEventTimer(null);
      setGameMessage("The event has ended!");
      setCombatHandled(false); // Reset when event ends
    }
  }, [eventTimer]);

  // Reset combatHandled when a new event starts
  useEffect(() => {
    setCombatHandled(false);
  }, [currentEvent]);

  // ---- XP and Leveling ----
  const updateXP = useCallback((xpGain) => {
    setPlayer((prev) => {
      const newXP = prev.xp + xpGain;
      const newLevel = Math.floor(newXP / 150) + 1;
      let updatedPlayer = { ...prev, xp: newXP, level: newLevel };
      if (newLevel > prev.level) {
        updatedPlayer.max_health = 100 + (newLevel - 1) * 10;
        updatedPlayer.health = updatedPlayer.max_health;
        setGameMessage(`Level up! Reached Level ${newLevel}. Max Health increased to ${updatedPlayer.max_health}!`);
      }
      return updatedPlayer;
    });
  }, []);

  const xpProgress = useMemo(() => {
    const xpForNext = player.level * 150;
    const xpForCurrent = (player.level - 1) * 150;
    return Math.min(((player.xp - xpForCurrent) / (xpForNext - xpForCurrent)) * 100, 100);
  }, [player.xp, player.level]);

  // ---- Quests ----
  const addQuest = useCallback((quest) => {
    setPlayer((prev) => ({
      ...prev,
      quests: prev.quests.length < 3 ? [...prev.quests, quest] : prev.quests,
    }));
  }, []);

  const completeQuest = useCallback((questId) => {
    setPlayer((prev) => {
      const quest = prev.quests.find((q) => q.id === questId);
      if (!quest || quest.progress < quest.target) return prev;
      setGameMessage(`Quest "${quest.description}" completed!`);
      return {
        ...prev,
        gold: prev.gold + quest.reward.gold,
        xp: prev.xp + quest.reward.xp,
        level: Math.floor((prev.xp + quest.reward.xp) / 150) + 1,
        quests: prev.quests.filter((q) => q.id !== questId),
      };
    });
  }, []);

  // ---- Daily and Weekly Tasks ----
  const completeDailyTask = useCallback((taskId) => {
    setPlayer((prev) => {
      const task = prev.daily_tasks.find((t) => t.id === taskId);
      if (!task || task.progress < task.target) return prev;
      setGameMessage(`${task.description} completed!`);
      return {
        ...prev,
        gold: prev.gold + (task.reward.gold || 0),
        xp: prev.xp + (task.reward.xp || 0),
        level: Math.floor((prev.xp + (task.reward.xp || 0)) / 150) + 1,
        daily_tasks: prev.daily_tasks.map((t) =>
          t.id === taskId ? { ...t, completed: true } : t
        ),
      };
    });
  }, []);

  const completeWeeklyTask = useCallback((taskId) => {
    setPlayer((prev) => {
      const task = prev.weekly_tasks.find((t) => t.id === taskId);
      if (!task || task.progress < task.target) return prev;
      setGameMessage(`${task.description} completed!`);
      return {
        ...prev,
        gold: prev.gold + (task.reward.gold || 0),
        xp: prev.xp + (task.reward.xp || 0),
        level: Math.floor((prev.xp + (task.reward.xp || 0)) / 150) + 1,
        weekly_tasks: prev.weekly_tasks.map((t) =>
          t.id === taskId ? { ...t, completed: true } : t
        ),
      };
    });
  }, []);

  // ---- Skills Progression ----
  const updateSkillLevel = useCallback((skillName) => {
    setPlayer((prev) => {
      const skills = prev.skills.map((skill) => {
        if (skill.name === skillName) {
          const newUses = skill.uses + 1;
          const newLevel = Math.min(Math.floor(newUses / 5) + 1, 5);
          return {
            ...skill,
            uses: newUses,
            level: newLevel,
            effect: {
              ...skill.effect,
              damage: skill.effect.damage
                ? skill.effect.damage * (1 + (newLevel - 1) * 0.05)
                : undefined,
              healBonus: skill.effect.healBonus
                ? skill.effect.healBonus + (newLevel - 1) * 2
                : undefined,
              costReduction: skill.effect.costReduction
                ? skill.effect.costReduction + (newLevel - 1) * 0.05
                : undefined,
              cooldownReduction: skill.effect.cooldownReduction
                ? skill.effect.cooldownReduction + (newLevel - 1) * 0.02
                : undefined,
              rareChance: skill.effect.rareChance
                ? skill.effect.rareChance + (newLevel - 1) * 0.01
                : undefined,
              stunChance: skill.effect.stunChance
                ? skill.effect.stunChance + (newLevel - 1) * 0.05
                : undefined,
            },
          };
        }
        return skill;
      });
      return { ...prev, skills };
    });
  }, []);

  const unlockSkill = useCallback((skillName, tree) => {
    setPlayer((prev) => {
      const skill = skillTrees[tree].find((s) => s.name === skillName);
      if (prev.gold < skill.cost.gold || prev.skills.some((s) => s.name === skillName)) {
        setGameMessage("Not enough gold or skill already unlocked!");
        return prev;
      }
      return {
        ...prev,
        gold: prev.gold - skill.cost.gold,
        skills: [...prev.skills, { ...skill, level: 1 }],
      };
    });
    setGameMessage(`${skillName} unlocked!`);
  }, []);

  const getAvailableIngredients = useMemo(() => {
    return allIngredients.map((name) => {
      const item = player.inventory.find((i) => i.name === name);
      // Water, sugar, and shadow root are always available with infinity quantity
      if (['Water', 'Sugar', 'Shadow Root'].includes(name)) {
        return {
          name,
          quantity: Infinity,
          owned: true,
        };
      }
      return {
        name,
        quantity: item?.quantity ?? 0,
        owned: !!item,
      };
    });
  }, [player.inventory]);

  // ---- Crafting ----
  const toggleIngredient = useCallback(
    (item) => {
      setSelectedIngredients((prev) => {
        const countInSelection = prev.filter((i) => i === item).length;
        const ownedItem = player.inventory.find((i) => i.name === item);
        const availableItem = getAvailableIngredients.find((i) => i.name === item);
        const maxAllowed = availableItem ? availableItem.quantity : (ownedItem ? ownedItem.quantity : 0);
        
        // Toggle behavior: if already selected, remove one; if not selected and under max, add one
        if (countInSelection > 0) {
          // Remove one instance
          return prev.filter((i, idx) => i !== item || prev.indexOf(i) !== idx);
        } else if (countInSelection < maxAllowed) {
          // Add one instance
          return [...prev, item];
        }
        return prev;
      });
    },
    [player.inventory, getAvailableIngredients]
  );


  const craftItem = useCallback(
    (type, onSuccess) => {
      const recipe = player.recipes.find(
        (r) =>
          r.type === type &&
          r.ingredients.every((ing) => selectedIngredients.includes(ing)) &&
          r.ingredients.length === selectedIngredients.length &&
          (!r.unlockLevel || player.level >= r.unlockLevel)
      );
      if (!recipe) {
        setGameMessage(
          `No matching ${
            type === "heal"
              ? "healing potion"
              : type === "gather"
              ? "gathering potion"
              : "item"
          } recipe for these ingredients${
            type !== "heal" && type !== "gather" && player.level < 10 ? " or level too low" : ""
          }!`
        );
        return;
      }

      const available = getAvailableIngredients;
      const hasEnough = recipe.ingredients.every((ing) => {
        const item = available.find((i) => i.name === ing);
        return item && item.owned && item.quantity > 0;
      });
      if (!hasEnough) {
        setGameMessage("You don't have enough of the required ingredients!");
        return;
      }

      setPlayer((prev) => {
        const costReduction = prev.skills.some((s) => s.name === "Efficient Brewing")
          ? prev.skills.find((s) => s.name === "Efficient Brewing").effect.costReduction
          : 0;
        const newInventory = prev.inventory
          .map((item) =>
            recipe.ingredients.includes(item.name)
              ? { ...item, quantity: item.quantity - (Math.random() < costReduction ? 0 : 1) }
              : item
          )
          .filter((item) => item.quantity > 0);

        const task = prev.daily_tasks.find((t) => t.description === "Craft 3 potions");
        const updatedTasks = task
          ? prev.daily_tasks.map((t) =>
              t.description === "Craft 3 potions"
                ? { ...t, progress: Math.min(t.progress + 1, t.target) }
                : t
            )
          : prev.daily_tasks;
        if (task && task.progress + 1 >= task.target) completeDailyTask("craftPotions");

        const traitBonus = player.trait === "craftsman" ? 0.1 : 0;
        const successChance = 0.8 + traitBonus;
        const isSuccess = Math.random() < successChance;

        if (isSuccess) {
          const existingItem = prev.inventory.find((item) => item.name === recipe.name);
          const updatedInventory = existingItem
            ? newInventory.map((item) =>
                item.name === recipe.name
                  ? { ...item, quantity: Math.min(item.quantity + 1, prev.inventory_slots) }
                  : item
              )
            : [...newInventory, { name: recipe.name, quantity: 1 }];
          const bladeQuest = prev.quests.find(
            (q) => q.id === "bladeQuest" && recipe.name === "Combat Blade"
          );
          const updatedQuests = bladeQuest
            ? prev.quests.map((q) =>
                q.id === "bladeQuest" ? { ...q, progress: Math.min(q.progress + 1, q.target) } : q
              )
            : prev.quests;

          if (recipe.type === "gather") {
            setGatherBuff({
              type: recipe.effect.rareChanceBoost ? "rareChanceBoost" : "cooldownReduction",
              value: recipe.effect.rareChanceBoost || recipe.effect.cooldownReduction,
              expires: Date.now() + recipe.effect.duration,
            });
            setGameMessage(
              `You crafted ${recipe.name}! It's in your inventory and boosts gathering for ${
                recipe.effect.duration / 60000
              } minutes!`
            );
          }

          return {
            ...prev,
            inventory: updatedInventory,
            stats: { ...prev.stats, potionsCrafted: prev.stats.potionsCrafted + 1 },
            daily_tasks: updatedTasks,
            quests: updatedQuests,
          };
        }
        return { ...prev, inventory: newInventory };
      });

      const isSuccess = Math.random() < (0.8 + (player.trait === "craftsman" ? 0.1 : 0));
      if (isSuccess) {
        updateXP(type === "heal" || type === "gather" ? 10 : 20);
        if (recipe.type !== "gather") {
          setGameMessage(
            `You crafted ${recipe.name}! It is now in your inventory. (+${
              type === "heal" || type === "gather" ? 10 : 20
            } XP)`
          );
        }
      } else {
        setGameMessage(`Crafting ${recipe.name} failed! Ingredients lost.`);
      }

      setSelectedIngredients([]);
      setModals((prev) => ({ ...prev, [type === "heal" || type === "gather" ? "craft" : "craft"]: false }));
      if (onSuccess && type !== "heal" && type !== "gather") onSuccess(recipe);
    },
    [
      player.recipes,
      player.trait,
      player.skills,
      player.inventory_slots,
      player.level,
      selectedIngredients,
      getAvailableIngredients,
      updateXP,
      completeDailyTask,
      completeQuest,
    ]
  );

  const useGatherPotion = useCallback(
    (potionName) => {
      const potion = player.inventory.find((item) => item.name === potionName);
      if (!potion || potion.quantity === 0) {
        setGameMessage("You don't have this potion!");
        return;
      }
      const recipe = player.recipes.find((r) => r.name === potionName && r.type === "gather");
      if (!recipe) {
        setGameMessage("This isn't a gathering potion!");
        return;
      }
      setPlayer((prev) => ({
        ...prev,
        inventory: prev.inventory
          .map((item) =>
            item.name === potionName ? { ...item, quantity: item.quantity - 1 } : item
          )
          .filter((item) => item.quantity > 0),
      }));
      setGatherBuff({
        type: recipe.effect.rareChanceBoost ? "rareChanceBoost" : "cooldownReduction",
        value: recipe.effect.rareChanceBoost || recipe.effect.cooldownReduction,
        expires: Date.now() + recipe.effect.duration,
      });
      setGameMessage(
        `Used ${potionName}! Gathering boosted for ${recipe.effect.duration / 60000} minutes.`
      );
    },
    [player.inventory, player.recipes]
  );

  // ---- Combat ----
  const startCombat = useCallback(() => {
    if (player.health <= 0) {
      setGameMessage("You're at 0 health! Craft a healing potion in combat to survive.");
    }
    const enemy = enemies[Math.floor(Math.random() * enemies.length)];
    const levelScaleHealth = 1 + (player.level - 1) * 0.15;
    const levelScaleDamage = 1 + (player.level - 1) * 0.05;
    const weatherMod = weather.combatModifier;

    // NOTE (fix): this scaled value is the enemy's FULL health at the start
    // of the fight. It needs to be stored separately from the *current*
    // enemyHealth so the health bar has a stable denominator to divide by.
    // Previously nothing set `enemy.max_health` / `combatState.enemyMaxHealth`,
    // so CombatModal fell back to `?? 1`, making the enemy bar's percentage
    // absurdly large (e.g. 85/1) and causing it to render as permanently
    // "full" no matter how much damage landed.
    const scaledEnemyHealth = Math.round(enemy.health * levelScaleHealth * weatherMod);

    setCombatState({
      playerHealth: player.health > player.max_health ? player.max_health : player.health,
      enemy: {
        ...enemy,
        health: scaledEnemyHealth,
        max_health: scaledEnemyHealth,
        damage: Math.round(enemy.damage * levelScaleDamage * weatherMod),
        gold: Math.round(enemy.gold * levelScaleHealth),
      },
      enemyHealth: scaledEnemyHealth,
      enemyMaxHealth: scaledEnemyHealth,
      isAttacking: false,
      log: player.health <= 0 ? ["You're at 0 health! Craft a potion quickly!"] : [],
    });
    setCombatResult(null);
    setModals((prev) => ({ ...prev, combat: true }));
    if (player.health > 0) {
      setGameMessage(
        `Combat started against ${enemy.name} (HP: ${scaledEnemyHealth}, Damage: ${Math.round(
          enemy.damage * levelScaleDamage * weatherMod
        )})`
      );
    }
  }, [player.health, player.level, player.max_health, weather]);

  // Finds the player's strongest available healing potion and uses it
  // immediately. Falls back to opening the crafting menu if they don't
  // have one yet.
  const attemptPreCombatHeal = useCallback(() => {
    const healingOptions = player.inventory
      .map((item) => ({
        item,
        recipe: player.recipes.find((r) => r.name === item.name && r.type === 'heal'),
      }))
      .filter((entry) => entry.recipe && entry.item.quantity > 0)
      .sort((a, b) => b.recipe.healPercent - a.recipe.healPercent);

    if (healingOptions.length === 0) {
      setLowHealthWarning(false);
      setGameMessage("You don't have any healing potions yet — opening the crafting menu.");
      setModals((prev) => ({ ...prev, craft: true }));
      return;
    }

    const { item, recipe } = healingOptions[0];
    setPlayer((prev) => {
      const healAmount = Math.round(prev.max_health * recipe.healPercent);
      return {
        ...prev,
        health: Math.min(prev.health + healAmount, prev.max_health),
        inventory: prev.inventory
          .map((i) => (i.name === item.name ? { ...i, quantity: i.quantity - 1 } : i))
          .filter((i) => i.quantity > 0),
      };
    });
    setGameMessage(`Used ${item.name} to heal up before the fight!`);
    setLowHealthWarning(false);
  }, [player.inventory, player.recipes]);

  // Gatekeeper for the "Combat" button: if the player's HP is below the
  // warning threshold, ask them to confirm/heal instead of throwing them
  // straight into a fight they're likely to lose.
  const handleCombatPress = useCallback(() => {
    const healthPct = player.max_health > 0 ? player.health / player.max_health : 1;
    if (player.health > 0 && healthPct <= LOW_HEALTH_WARNING_THRESHOLD) {
      setLowHealthWarning(true);
      return;
    }
    // Trigger nexus transition before combat
    setNexusMode('combat');
    setShowNexusTransition(true);
  }, [player.health, player.max_health]);

  const attackEnemy = useCallback(
    (skillName = "Basic Attack") => {
      if (!combatState || combatState.isAttacking) return;
      setCombatState((prev) => prev ? { ...prev, isAttacking: true } : prev);
      setTimeout(() => {
        setCombatState((prev) => {
          if (!prev) return null;
          const skill =
            player.skills.find((s) => s.name === skillName) || {
              name: "Basic Attack",
              effect: { damage: 10 },
              level: 1,
            };
          const weaponDamage = player.equipment?.weapon
            ? player.recipes.find((r) => r.name === player.equipment.weapon)?.bonus.damage || 0
            : 0;
          const armorDefense = player.equipment?.armor
            ? player.recipes.find((r) => r.name === player.equipment.armor)?.bonus.defense || 0
            : 0;
          const traitBonus = player.trait === "warrior" ? 5 : 0;
          const baseDamage = skill.effect.damage || 10;
          const doubledDamage = skill.name === "Double Strike" ? baseDamage * 2 : baseDamage;
          const scaledDamage = doubledDamage * (1 + (skill.level - 1) * 0.05);
          const cappedDamage = Math.min(scaledDamage, 50);
          const totalDamage = Math.round(cappedDamage + weaponDamage + traitBonus);
          const newEnemyHealth = Math.max(prev.enemyHealth - totalDamage, 0);
          const attackMessage = `Kaito uses ${skill.name} for ${totalDamage} damage (Base: ${baseDamage}, Doubled: ${doubledDamage}, Scaled: ${scaledDamage.toFixed(
            1
          )}, Capped: ${cappedDamage}, +Weapon: ${weaponDamage}, +Trait: ${traitBonus})`;
          let newLog = [...prev.log, attackMessage];

          if (skill.effect.stunChance && Math.random() < skill.effect.stunChance) {
            newLog.push(`${prev.enemy.name} is stunned!`);
          }

          if (newEnemyHealth <= 0) {
            const dropChance =
              Math.random() <
              prev.enemy.dropChance *
                (player.skills.some((s) => s.name === "Lucky Find")
                  ? 1 + player.skills.find((s) => s.name === "Lucky Find").effect.rareChance
                  : 1);
            const drop = dropChance ? prev.enemy.drop : null;
            const baseXP = prev.enemy.name === "Bandit" ? 20 : prev.enemy.name === "Shadow Ninja" ? 25 : 30;
            const xpGain = baseXP + (player.level - 1) * 2;
            setPlayer((p) => {
              let newInventory = [...p.inventory];
              let newrare_items = [...p.rare_items];
              if (drop) {
                const existingItem = newInventory.find((item) => item.name === drop);
                newInventory = existingItem
                  ? newInventory.map((item) =>
                      item.name === drop
                        ? { ...item, quantity: Math.min(item.quantity + 1, p.inventory_slots) }
                        : item
                    )
                  : [...newInventory, { name: drop, quantity: 1 }];
                if (rare_items.includes(drop)) newrare_items.push(drop);
              }
              const enemyTask = p.daily_tasks.find((t) => t.id === "defeatEnemies");
              const updatedTasks = enemyTask
                ? p.daily_tasks.map((t) =>
                    t.id === "defeatEnemies"
                      ? { ...t, progress: Math.min(t.progress + 1, t.target) }
                      : t
                  )
                : p.daily_tasks;
              if (enemyTask && enemyTask.progress + 1 >= enemyTask.target)
                completeDailyTask("defeatEnemies");
              return {
                ...p,
                gold: p.gold + prev.enemy.gold,
                inventory: newInventory,
                rare_items: newrare_items,
                stats: { ...p.stats, enemiesDefeated: p.stats.enemiesDefeated + 1 },
                daily_tasks: updatedTasks,
              };
            });
            updateXP(xpGain);
            setGameMessage(
              `You defeated ${prev.enemy.name} and earned ${prev.enemy.gold} gold!${
                drop ? " Dropped: " + drop : ""
              } (+${xpGain} XP)`
            );
            setCombatResult({
              type: "win",
              message: `Victory! You defeated ${prev.enemy.name}!`,
            });
            setTimeout(() => setModals((m) => ({ ...m, combat: false })), 1500);
            return null;
          }

          const rawDamage =
            skill.effect.stunChance && Math.random() < skill.effect.stunChance
              ? 0
              : prev.enemy.damage;
          const reducedDamage = Math.max(rawDamage - armorDefense, 0);
          const newPlayerHealth = Math.max(prev.playerHealth - reducedDamage, 0);
          newLog.push(`${prev.enemy.name} deals ${reducedDamage} damage to Kaito!`);

          if (newPlayerHealth <= 0) {
            setPlayer((p) => ({ ...p, health: newPlayerHealth }));
            setGameMessage("You were defeated!");
            setCombatResult({
              type: "fail",
              message: `Defeat! ${prev.enemy.name} overpowered you!`,
            });
            setTimeout(() => setModals((m) => ({ ...m, combat: false })), 1500);
            return null;
          }

          setPlayer((p) => ({ ...p, health: newPlayerHealth }));
          updateXP(15);
          updateSkillLevel(skillName);
          return {
            ...prev,
            playerHealth: newPlayerHealth,
            enemyHealth: newEnemyHealth,
            log: newLog,
            isAttacking: false,
          };
        });
      }, 1000);
    },
    [
      combatState,
      player.equipment,
      player.recipes,
      player.trait,
      player.skills,
      player.inventory,
      player.max_health,
      updateXP,
      updateSkillLevel,
      completeDailyTask,
    ]
  );

  const craftPotionInCombat = useCallback(
    (potionName) => {
      if (!combatState || combatState.isAttacking) return;
      setCombatState((prev) => prev ? { ...prev, isAttacking: true } : prev);
      setTimeout(() => {
        setPlayer((prev) => {
          const recipe = prev.recipes.find((r) => r.name === potionName && r.type === "heal");
          if (!recipe) {
            setGameMessage("No such healing potion recipe!");
            setCombatState((prevState) => prevState ? { ...prevState, isAttacking: false } : prevState);
            return prev;
          }
          const available = getAvailableIngredients;
          const hasEnough = recipe.ingredients.every((ing) => {
            const item = available.find((i) => i.name === ing);
            return item && item.owned && item.quantity > 0;
          });
          if (!hasEnough) {
            setGameMessage("Not enough ingredients to craft this potion!");
            setCombatState((prevState) => prevState ? { ...prevState, isAttacking: false } : prevState);
            return prev;
          }
          const costReduction = prev.skills.some((s) => s.name === "Efficient Brewing")
            ? prev.skills.find((s) => s.name === "Efficient Brewing").effect.costReduction
            : 0;
          const healBonus = prev.skills.some((s) => s.name === "Potent Mix")
            ? prev.skills.find((s) => s.name === "Potent Mix").effect.healBonus
            : 0;
          const newInventory = prev.inventory
            .map((item) =>
              recipe.ingredients.includes(item.name)
                ? { ...item, quantity: item.quantity - (Math.random() < costReduction ? 0 : 1) }
                : item
            )
            .filter((item) => item.quantity > 0);
          const healAmount = Math.round(prev.max_health * recipe.healPercent) + healBonus;
          const newHealth = Math.min(prev.health + healAmount, prev.max_health);
          setGameMessage(`Crafted and used ${potionName} to heal ${healAmount} HP!`);
          setCombatState((prevState) => prevState ? {
            ...prevState,
            playerHealth: newHealth,
            log: [...prevState.log, `Kaito crafts and uses ${potionName} to heal ${healAmount} HP`],
            isAttacking: false,
          } : prevState);
          return { ...prev, health: newHealth, inventory: newInventory };
        });
      }, 1000);
    },
    [combatState, player.recipes, player.skills, player.inventory, player.max_health, getAvailableIngredients]
  );

  // Wave mode functions
  const startWave = useCallback(() => {
    const healthPct = player.max_health > 0 ? player.health / player.max_health : 1;
    if (player.health > 0 && healthPct <= LOW_HEALTH_WARNING_THRESHOLD) {
      setLowHealthWarning(true);
      return;
    }

    // Trigger nexus transition before wave
    setNexusMode('wave');
    setShowNexusTransition(true);
  }, [player.health, player.max_health]);

  const waveAttack = useCallback(
    (skillName = "Basic Attack") => {
      if (!waveState || waveState.isAttacking) return;
      setWaveState((prev) => prev ? { ...prev, isAttacking: true } : prev);
      setTimeout(() => {
        setWaveState((prev) => {
          if (!prev) return null;
          const skill =
            player.skills.find((s) => s.name === skillName) || {
              name: "Basic Attack",
              effect: { damage: 10 },
              level: 1,
            };
          const weaponDamage = player.equipment?.weapon
            ? player.recipes.find((r) => r.name === player.equipment.weapon)?.bonus.damage || 0
            : 0;
          const traitBonus = player.trait === "warrior" ? 5 : 0;
          const baseDamage = skill.effect.damage || 10;
          const scaledDamage = baseDamage * (1 + (skill.level - 1) * 0.05);
          const cappedDamage = Math.min(scaledDamage, 50);
          const totalDamage = Math.round(cappedDamage + weaponDamage + traitBonus);
          const newEnemyHealth = Math.max(prev.enemyHealth - totalDamage, 0);
          const attackMessage = `Kaito uses ${skill.name} for ${totalDamage} damage!`;

          if (newEnemyHealth <= 0) {
            const baseXP = prev.enemy.name === "Bandit" ? 20 : prev.enemy.name === "Shadow Ninja" ? 25 : 30;
            const xpGain = baseXP + (player.level - 1) * 2;
            setPlayer((p) => ({
              ...p,
              gold: p.gold + prev.enemy.gold,
              stats: { ...p.stats, enemiesDefeated: p.stats.enemiesDefeated + 1 },
            }));
            updateXP(xpGain);
            setGameMessage(`Wave enemy defeated! +${prev.enemy.gold} gold (+${xpGain} XP)`);
            setWaveResult({
              type: "win",
              message: `Defeated ${prev.enemy.name}!`,
            });
            return null;
          }

          return {
            ...prev,
            enemyHealth: newEnemyHealth,
            log: [...prev.log, attackMessage],
            isAttacking: false,
          };
        });
      }, 1000);
    },
    [waveState, player.skills, player.equipment, player.recipes, player.trait, updateXP]
  );

  const craftWavePotion = useCallback(
    (potionName) => {
      if (!waveState || waveState.isAttacking) return;
      setWaveState((prev) => prev ? { ...prev, isAttacking: true } : prev);
      setTimeout(() => {
        setPlayer((prev) => {
          const recipe = prev.recipes.find((r) => r.name === potionName && r.type === "heal");
          if (!recipe) {
            setGameMessage("No such healing potion recipe!");
            setWaveState((prevState) => prevState ? { ...prevState, isAttacking: false } : prevState);
            return prev;
          }
          const available = getAvailableIngredients;
          const hasEnough = recipe.ingredients.every((ing) => {
            const item = available.find((i) => i.name === ing);
            return item && item.owned && item.quantity > 0;
          });
          if (!hasEnough) {
            setGameMessage("Not enough ingredients to craft this potion!");
            setWaveState((prevState) => prevState ? { ...prevState, isAttacking: false } : prevState);
            return prev;
          }
          const healBonus = prev.skills.some((s) => s.name === "Potent Mix")
            ? prev.skills.find((s) => s.name === "Potent Mix").effect.healBonus
            : 0;
          const newInventory = prev.inventory
            .map((item) =>
              recipe.ingredients.includes(item.name)
                ? { ...item, quantity: item.quantity - 1 }
                : item
            )
            .filter((item) => item.quantity > 0);
          const healAmount = Math.round(prev.max_health * recipe.healPercent) + healBonus;
          const newHealth = Math.min(prev.health + healAmount, prev.max_health);
          setGameMessage(`Crafted and used ${potionName} to heal ${healAmount} HP!`);
          setWaveState((prevState) => prevState ? {
            ...prevState,
            playerHealth: newHealth,
            log: [...prevState.log, `Kaito crafts and uses ${potionName} to heal ${healAmount} HP`],
            isAttacking: false,
          } : prevState);
          return { ...prev, health: newHealth, inventory: newInventory };
        });
      }, 1000);
    },
    [waveState, player.recipes, player.skills, player.inventory, player.max_health, getAvailableIngredients]
  );

  const generateWaveEnemy = useCallback((waveNumber) => {
    const enemyTypes = [
      { name: "Bandit", health: 80, damage: 10, gold: 10, drop: "Shadow Root", dropChance: 0.2 },
      { name: "Shadow Ninja", health: 60, damage: 15, gold: 15, drop: "Mist Essence", dropChance: 0.3 },
      { name: "Golem", health: 120, damage: 8, gold: 20, drop: "Iron Ore", dropChance: 0.25 },
    ];
    
    const baseEnemy = enemyTypes[Math.floor(Math.random() * enemyTypes.length)];
    const healthScale = 1 + (waveNumber - 1) * 0.15;
    const damageScale = 1 + (waveNumber - 1) * 0.1;
    
    return {
      ...baseEnemy,
      health: Math.round(baseEnemy.health * healthScale),
      max_health: Math.round(baseEnemy.health * healthScale),
      damage: Math.round(baseEnemy.damage * damageScale),
      gold: Math.round(baseEnemy.gold * (1 + waveNumber * 0.1)),
    };
  }, []);

  // (defined after startCombat and generateWaveEnemy: browsers refuse to read them before they exist)
  // Handle nexus transition completion
  const handleNexusComplete = useCallback(() => {
    setShowNexusTransition(false);
    
    if (nexusMode === 'combat') {
      startCombat();
    } else if (nexusMode === 'wave') {
      const firstEnemy = generateWaveEnemy(1);
      setCurrentWaveEnemy(firstEnemy);
      setWaveCount(1);
      setWaveResult(null);

      const levelScaleHealth = 1 + (player.level - 1) * 0.08;
      const levelScaleDamage = 1 + (player.level - 1) * 0.05;
      const weatherMod = weather.effect === 'rain' ? 0.9 : weather.effect === 'storm' ? 0.8 : 1;

      const scaledEnemyHealth = Math.round(firstEnemy.health * levelScaleHealth * weatherMod);

      setWaveState({
        playerHealth: player.health > player.max_health ? player.max_health : player.health,
        enemy: {
          ...firstEnemy,
          health: scaledEnemyHealth,
          max_health: scaledEnemyHealth,
          damage: Math.round(firstEnemy.damage * levelScaleDamage * weatherMod),
          gold: Math.round(firstEnemy.gold * levelScaleHealth),
        },
        enemyHealth: scaledEnemyHealth,
        enemyMaxHealth: scaledEnemyHealth,
        isAttacking: false,
        log: player.health <= 0 ? ["You're at 0 health! Craft a potion quickly!"] : [],
      });
      setModals((prev) => ({ ...prev, wave: true }));
      setGameMessage(`Wave 1 started against ${firstEnemy.name}!`);
    }
  }, [nexusMode, startCombat, player, weather, generateWaveEnemy]);

  useEffect(() => {
    const checkBuffExpiration = () => {
      if (gatherBuff && Date.now() >= gatherBuff.expires) {
        setGatherBuff(null);
        setGameMessage("Your gathering potion effect has worn off!");
      }
    };
    const interval = setInterval(checkBuffExpiration, 1000);
    return () => clearInterval(interval);
  }, [gatherBuff]);

  // ---- Leaderboard ---- 
  // Removed duplicate fetchLeaderboardData function that was missing XP field
  // and overwriting our enhanced leaderboard data. The enhanced fetchLeaderboardRankings
  // function above handles all leaderboard data fetching with proper XP inclusion.

  // ---- Equipment ----
  const equipItem = useCallback((itemName) => {
    setPlayer((prev) => {
      const item = prev.recipes.find((r) => r.name === itemName && (r.type === "equip" || r.type === "armor"));
      if (!item) return prev;
      return {
        ...prev,
        equipment: {
          ...(prev.equipment || { weapon: null, armor: null }),
          [item.type === "equip" ? "weapon" : "armor"]: itemName,
        },
      };
    });
  }, []);

  // ---- Town Upgrades ----
  const upgradeTown = useCallback(
    (townName, salesCount) => {
      if (salesCount >= 10) {
        setTownLevels((prev) => ({
          ...prev,
          [townName]: Math.min(prev[townName] + 1, 3),
        }));
      }
    },
    []
  );

  // ---- Market ----
  const buyIngredient = useCallback(
    (ingredient, price) => {
      const cost = Math.floor(price / townLevels[currentTown]);
      setPlayer((prev) => {
        if (prev.gold < cost) {
          setGameMessage("Not enough gold!");
          return prev;
        }
        const newInventory = [...prev.inventory];
        const existingItem = newInventory.find((item) => item.name === ingredient);
        if (existingItem) {
          existingItem.quantity += 1;
        } else {
          newInventory.push({ name: ingredient, quantity: 1 });
        }
        return {
          ...prev,
          gold: prev.gold - cost,
          inventory: newInventory,
        };
      });
      setGameMessage(`Bought ${ingredient} for ${cost} gold!`);
    },
    [currentTown, townLevels]
  );

  const sellDrink = useCallback(
    (itemName) => {
      const recipe = player.recipes.find((r) => r.name === itemName);
      const itemInInventory = player.inventory.find((item) => item.name === itemName);

      if (!itemInInventory || itemInInventory.quantity === 0) {
        setGameMessage("You don't have any of this item to sell!");
        return;
      }
      if (!recipe || (!recipe.sellValue && !recipe.baseGold)) {
        setGameMessage("This item cannot be sold!");
        return;
      }

      const currentTownData = towns.find((t) => t.name === currentTown);
      const demandMultiplier =
        (currentTownData.demand[itemName] || 1.0) *
        (currentEvent?.type === "festival" ? 1.5 : 1) *
        (weather.demandBonus[itemName] || 1);
      const reward = Math.floor(
        (recipe.sellValue || recipe.baseGold) * currentTownData.rewardMultiplier * demandMultiplier
      );

      setPlayer((prev) => {
        const sellTask = prev.weekly_tasks.find(
          (t) => t.description === "Sell 10 Spicy Sakes" && itemName === "Spicy Sake"
        );
        const updatedWeeklyTasks = sellTask
          ? prev.weekly_tasks.map((t) =>
              t.description === "Sell 10 Spicy Sakes"
                ? { ...t, progress: Math.min(t.progress + 1, t.target) }
                : t
            )
          : prev.weekly_tasks;
        if (sellTask && sellTask.progress + 1 >= sellTask.target)
          completeWeeklyTask("sellDrinks");

        return {
          ...prev,
          inventory: prev.inventory
            .map((item) =>
              item.name === itemName ? { ...item, quantity: item.quantity - 1 } : item
            )
            .filter((item) => item.quantity > 0),
          gold: prev.gold + reward,
          stats: { ...prev.stats, itemsSold: prev.stats.itemsSold + 1 },
          weekly_tasks: updatedWeeklyTasks,
        };
      });
      updateXP(reward * 2);
      upgradeTown(currentTown, player.stats.itemsSold + 1);
      setGameMessage(`You sold ${itemName} for ${reward} gold! (+${reward * 2} XP)`);
    },
    [
      player.inventory,
      player.recipes,
      currentTown,
      currentEvent,
      weather,
      updateXP,
      upgradeTown,
      player.stats.itemsSold,
      completeWeeklyTask,
    ]
  );

  // ---- Inventory Upgrades ----
  const upgradeInventory = useCallback(() => {
    setPlayer((prev) => {
      if (prev.gold < 50) {
        setGameMessage("Not enough gold to upgrade inventory!");
        return prev;
      }
      return { ...prev, gold: prev.gold - 50, inventory_slots: prev.inventory_slots + 5 };
    });
    setGameMessage("Inventory upgraded! +5 slots.");
  }, []);

  // ---- Guild ----
  const joinGuild = useCallback((guildName) => {
    setPlayer((prev) => {
      if (prev.guild) {
        setGameMessage("You're already in a guild!");
        return prev;
      }
      return { ...prev, guild: { name: guildName, progress: 0, target: 100 } };
    });
    setGameMessage(`Joined ${guildName}! Contribute gold to guild goals.`);
  }, []);

  const contributeToGuild = useCallback(() => {
    setPlayer((prev) => {
      if (!prev.guild || prev.gold < 10) {
        setGameMessage("Not enough gold or no guild!");
        return prev;
      }
      const newProgress = prev.guild.progress + 10;
      if (newProgress >= prev.guild.target) {
        setGameMessage(`${prev.guild.name} goal completed! Earned 50 gold!`);
        return { ...prev, guild: { ...prev.guild, progress: 0 }, gold: prev.gold + 40 };
      }
      return { ...prev, guild: { ...prev.guild, progress: newProgress }, gold: prev.gold - 10 };
    });
  }, []);

  // ---- Gathering ----
  const gatherSingle = useCallback(() => {
    const town = towns.find((t) => t.name === currentTown);
    const now = Date.now();
    const cooldownReduction =
      (player.skills.some((s) => s.name === "Quick Gather")
        ? player.skills.find((s) => s.name === "Quick Gather").effect.cooldownReduction
        : 0) +
      (gatherBuff && gatherBuff.type === "cooldownReduction" && now < gatherBuff.expires
        ? gatherBuff.value
        : 0);
    if (
      lastGatherTimes[currentTown] &&
      now - lastGatherTimes[currentTown] < town.gatherCooldown * 60 * 1000 * (1 - cooldownReduction)
    ) {
      setGameMessage("Gather cooldown active!");
      return;
    }
    const ingredient =
      currentEvent?.type === "storm"
        ? null
        : town.ingredients[Math.floor(Math.random() * town.ingredients.length)];
    if (!ingredient) {
      setGameMessage("Gathering halted by the storm!");
      return;
    }
    setPlayer((prev) => {
      let newInventory = prev.inventory.find((i) => i.name === ingredient)
        ? prev.inventory.map((i) =>
            i.name === ingredient
              ? { ...i, quantity: Math.min(i.quantity + 1, prev.inventory_slots) }
              : i
          )
        : [...prev.inventory, { name: ingredient, quantity: 1 }];
      let newrare_items = [...prev.rare_items];
      const rareChanceBoost =
        gatherBuff && gatherBuff.type === "rareChanceBoost" && now < gatherBuff.expires
          ? gatherBuff.value
          : 0;
      const rareDrop = town.rareIngredients.find(
        (r) =>
          Math.random() <
          r.chance *
            (prev.skills.some((s) => s.name === "Lucky Find")
              ? 1 + prev.skills.find((s) => s.name === "Lucky Find").effect.rareChance
              : 1) +
            rareChanceBoost
      );
      if (rareDrop) {
        newInventory = newInventory.find((i) => i.name === rareDrop.name)
          ? newInventory.map((i) =>
              i.name === rareDrop.name
                ? { ...i, quantity: Math.min(i.quantity + 1, prev.inventory_slots) }
                : i
            )
          : [...newInventory, { name: rareDrop.name, quantity: 1 }];
        newrare_items.push(rareDrop.name);
        setGameMessage(`Rare find! You gathered a ${rareDrop.name}!`);
      }
      if (weather.gatherBonus && Math.random() < weather.gatherBonus.chance) {
        const bonusItem = newInventory.find((i) => i.name === weather.gatherBonus.ingredient);
        newInventory = bonusItem
          ? newInventory.map((i) =>
              i.name === weather.gatherBonus.ingredient
                ? { ...i, quantity: Math.min(i.quantity + 1, prev.inventory_slots) }
                : i
            )
          : [...newInventory, { name: weather.gatherBonus.ingredient, quantity: 1 }];
        setGameMessage(`Weather bonus! You gathered an extra ${weather.gatherBonus.ingredient}!`);
      }
      const herbQuest = prev.quests.find((q) => q.id === "herbQuest" && ingredient === "Herbs");
      const updatedQuests = herbQuest
        ? prev.quests.map((q) =>
            q.id === herbQuest.id ? { ...q, progress: Math.min(q.progress + 1, q.target) } : q
          )
        : prev.quests;
      if (herbQuest && herbQuest.progress + 1 >= herbQuest.target) completeQuest("herbQuest");
      return {
        ...prev,
        inventory: newInventory,
        rare_items: newrare_items,
        quests: updatedQuests,
        stats: { ...prev.stats, gathers: prev.stats.gathers + 1 },
      };
    });
    setLastGatherTimes((prev) => ({ ...prev, [currentTown]: now }));
    if (!gameMessage.includes("Rare find") && !gameMessage.includes("Weather bonus"))
      setGameMessage(`You gathered ${ingredient}!`);
  }, [
    currentTown,
    lastGatherTimes,
    weather,
    completeQuest,
    player.skills,
    player.inventory_slots,
    currentEvent,
    gatherBuff,
  ]);

  const queueGathers = useCallback(
    (count) => {
      const town = towns.find((t) => t.name === currentTown);
      const now = Date.now();
      if (player.gold < count) {
        setGameMessage("Not enough gold!");
        return;
      }
      if (lastQueuedGatherTime && now - lastQueuedGatherTime < 3 * 60 * 1000) {
        setGameMessage("Queued gather cooldown active!");
        return;
      }
      setPlayer((prev) => {
        let newInventory = [...prev.inventory];
        let newrare_items = [...prev.rare_items];
        const rareChanceBoost =
          gatherBuff && gatherBuff.type === "rareChanceBoost" && now < gatherBuff.expires
            ? gatherBuff.value
            : 0;
        for (let i = 0; i < count; i++) {
          const ingredient =
            currentEvent?.type === "storm"
              ? null
              : town.ingredients[Math.floor(Math.random() * town.ingredients.length)];
          if (!ingredient) continue;
          const existingItem = newInventory.find((item) => item.name === ingredient);
          newInventory = existingItem
            ? newInventory.map((item) =>
                item.name === ingredient
                  ? { ...item, quantity: Math.min(item.quantity + 1, prev.inventory_slots) }
                  : item
              )
            : [...newInventory, { name: ingredient, quantity: 1 }];
          if (weather.gatherBonus && Math.random() < weather.gatherBonus.chance) {
            const bonusItem = newInventory.find((i) => i.name === weather.gatherBonus.ingredient);
            newInventory = bonusItem
              ? newInventory.map((i) =>
                  i.name === weather.gatherBonus.ingredient
                    ? { ...i, quantity: Math.min(i.quantity + 1, prev.inventory_slots) }
                    : i
                )
              : [...newInventory, { name: weather.gatherBonus.ingredient, quantity: 1 }];
          }
          const rareDrop = town.rareIngredients.find(
            (r) =>
              Math.random() <
              r.chance *
                (prev.skills.some((s) => s.name === "Lucky Find")
                  ? 1 + prev.skills.find((s) => s.name === "Lucky Find").effect.rareChance
                  : 1) +
                rareChanceBoost
          );
          if (rareDrop) {
            newInventory = newInventory.find((i) => i.name === rareDrop.name)
              ? newInventory.map((i) =>
                  i.name === rareDrop.name
                    ? { ...i, quantity: Math.min(i.quantity + 1, prev.inventory_slots) }
                    : i
                )
              : [...newInventory, { name: rareDrop.name, quantity: 1 }];
            newrare_items.push(rareDrop.name);
          }
        }
        const herbQuest = prev.quests.find((q) => q.id === "herbQuest");
        const updatedQuests = herbQuest
          ? prev.quests.map((q) =>
              q.id === herbQuest.id ? { ...q, progress: Math.min(q.progress + count, q.target) } : q
            )
          : prev.quests;
        if (herbQuest && herbQuest.progress + count >= herbQuest.target)
          completeQuest("herbQuest");
        return {
          ...prev,
          inventory: newInventory,
          rare_items: newrare_items,
          gold: prev.gold - count,
          quests: updatedQuests,
          stats: { ...prev.stats, gathers: prev.stats.gathers + count },
        };
      });
      setLastQueuedGatherTime(now);
      setGameMessage(`You queued ${count} gathers!`);
    },
    [player.gold, player.inventory_slots, lastQueuedGatherTime, currentTown, weather, completeQuest, currentEvent, gatherBuff]
  );

  // ---- Countdowns ----
  const formatCountdown = useCallback((seconds) => {
    const days = Math.floor(seconds / (24 * 3600));
    const hours = Math.floor((seconds % (24 * 3600)) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return days > 0
      ? `${days}d ${hours}h`
      : hours > 0
      ? `${hours}h ${minutes}m`
      : `${minutes}m ${secs}s`;
  }, []);

  useEffect(() => {
    const updateCountdowns = () => {
      const now = Date.now();
      const lastNormalTime = lastGatherTimes[currentTown];
      if (lastNormalTime) {
        const townData = towns.find((t) => t.name === currentTown);
        const cooldownReduction = player.skills.some((s) => s.name === "Quick Gather")
          ? player.skills.find((s) => s.name === "Quick Gather").effect.cooldownReduction
          : 0;
        const cooldownSeconds = townData.gatherCooldown * 60 * (1 - cooldownReduction);
        const remainingSeconds = Math.max(
          cooldownSeconds - Math.floor((now - lastNormalTime) / 1000),
          0
        );
        setCountdown(remainingSeconds);
        if (remainingSeconds === 0 && lastNormalTime)
          setGameMessage(`You can gather in ${currentTown} again!`);
      } else {
        setCountdown(null);
      }

      if (lastQueuedGatherTime) {
        const remainingSeconds = Math.max(
          3 * 60 - Math.floor((now - lastQueuedGatherTime) / 1000),
          0
        );
        setQueuedCountdown(remainingSeconds);
        if (remainingSeconds === 0 && lastQueuedGatherTime)
          setGameMessage("You can queue gathers for gold again!");
      } else {
        setQueuedCountdown(null);
      }
    };

    updateCountdowns();
    const interval = setInterval(updateCountdowns, 1000);
    return () => clearInterval(interval);
  }, [lastGatherTimes, lastQueuedGatherTime, currentTown, player.skills]);

  // ---- Inventory ----
  const sortInventory = useCallback(() => {
    setPlayer((prev) => ({
      ...prev,
      inventory: [...prev.inventory].sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }, []);

  // ---- Community Event ----
  const mockCommunityEvent = useCallback(
    () => ({
      description:
        "Community Goal: Contribute 500 gold total! Current: " +
        Math.min(500, Math.floor(Math.random() * 600)) +
        "/500",
      action: () => {
        setPlayer((prev) => {
          if (prev.gold < 50) {
            setGameMessage("Need 50 gold to contribute!");
            return prev;
          }
          const contribution = 50;
          setGameMessage("You contributed 50 gold to the community goal!");
          if (Math.random() < 0.2) {
            setGameMessage("Community goal completed! Earned 100 gold!");
            return { ...prev, gold: prev.gold - contribution + 100 };
          }
          return { ...prev, gold: prev.gold - contribution };
        });
        setModals((prev) => ({ ...prev, community: false }));
      },
    }),
    []
  );

  // ---- Travel ----
  const travel = useCallback(
    (town) => {
      setTravelDestination(town);
      setModals((prev) => ({ ...prev, travel: true }));
      setTimeout(() => {
        setCurrentTown(town);
        updateXP(2);
        setGameMessage(`You arrived at ${town}! (+2 XP)`);
        setModals((prev) => ({ ...prev, travel: false }));
        setTravelDestination(null);
      }, 5000);
    },
    [updateXP]
  );

  // ---- Character Customization ----
  const [customName, setCustomName] = useState(player.name);
  const [customAvatar, setCustomAvatar] = useState(player.avatar);
  const [customTrait, setCustomTrait] = useState(player.trait);

  const customizeCharacter = useCallback(() => {
    setPlayer((prev) => ({
      ...prev,
      name: customName || prev.name,
      avatar: customAvatar || prev.avatar,
      trait: customTrait || prev.trait,
    }));
    setModals((prev) => ({ ...prev, customize: false }));
    setGameMessage(`Character customized! Welcome, ${customName || player.name}!`);
  }, [customName, customAvatar, customTrait, player.name]);

  // ---- Leaderboard Data Fetching ----
  const fetchLeaderboardRankings = useCallback(async () => {
    try {
      const fetchTime = Date.now();
      console.log('🔍 Fetching leaderboard data from API at:', new Date(fetchTime).toLocaleTimeString());
      
      const res = await fetch(`${SITE_API}/porp/leaderboard?limit=50`, {
        method: 'GET',
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch leaderboard');

      if (data && data.length > 0) {
        // Transform data to match expected format
        const cleanedPlayers = data.map(player => ({
          wallet_address: player.walletAddress,
          name: player.name,
          level: player.level || 0,
          gold: player.score || 0,
          xp: 0,
          tier: player.tier || 'player',
        }));
        
        console.log('✅ Leaderboard data fetched:', cleanedPlayers.length, 'players');
        console.log('📊 Sample cleaned data:', cleanedPlayers.slice(0, 3));
        
        // Update data with timestamp to prevent overwrites
        setLeaderboardData(cleanedPlayers);
        setLeaderboardLastFetch(fetchTime);
        
        console.log('💾 Leaderboard data updated and protected from overwrites');
      } else {
        console.log('⚠️ No players found in database');
        setLeaderboardData([]);
      }
    } catch (error) {
      console.error('🔥 Unexpected error fetching leaderboard:', error);
    }
  }, []);

  // Calculate combined score for Gold+XP ranking (same as edge function)
  // Gold gets more weight (0.5) since it resets weekly, XP gets less (0.1) since it accumulates
  const calculatePlayerScore = (gold, xp) => {
    return (gold * 0.5) + (xp * 0.1);
  };

  // ---- Modal Toggle ----
  const toggleModal = useCallback((modal) => {
    setModals((prev) => ({ ...prev, [modal]: !prev[modal] }));
    if (modal === 'combat') {
      setCombatHandled(false); // Allow retrigger after manual close
    }
    // Fetch leaderboard data when opening leaderboard modal
    if (modal === 'leaderboard' && !modals.leaderboard) {
      // First ensure current player data is synced, then fetch leaderboard
      console.log('🔄 Syncing current player data before fetching leaderboard...');
      console.log('Current player state:', { 
        name: player.name, 
        level: player.level, 
        gold: player.gold, 
        xp: player.xp,
        wallet_address: player.wallet_address 
      });
      
      // Trigger sync and then fetch leaderboard
      setTimeout(() => {
        fetchLeaderboardRankings();
      }, 1000); // Give time for sync to complete
    }
  }, [fetchLeaderboardRankings, modals.leaderboard]);

  // ---- Render Data for FlatList ----
  const renderData = [
    { type: 'navbar' },
    { type: 'leaderboardButton' },
    { type: 'playerInfo' },
    { type: 'inventoryHeader' },
    { type: 'inventoryButtons' },
    { type: 'inventoryList', data: player.inventory },
    { type: 'rareItems' },
    { type: 'equipment' },
    { type: 'ingredientsHeader' },
    { type: 'ingredientsList', data: getAvailableIngredients },
    { type: 'actionButtons' },
    { type: 'countdown' },
  ];

  // ---- Render Item for FlatList ----
  const renderItem = ({ item }) => {
    switch (item.type) {
      case 'navbar':
        return (
          <Navbar
            menuOpen={menuOpen}
            toggleMenu={toggleMenu}
            onNavigate={(screen) => navigation.navigate(screen)}
            isDarkMode={isDarkMode}
            toggleTheme={toggleTheme}
          />
        );
      case 'leaderboardButton':
        return (
          <TouchableOpacity
            style={styles.leaderboardButton}
            onPress={() => toggleModal('leaderboard')}
          >
            <Icon name="star" size={20} color={colors.accent} style={styles.iconPulse} />
            <Text style={styles.buttonText}>Leaderboard</Text>
          </TouchableOpacity>
        );
      case 'playerInfo':
        return (
          <View style={styles.card}>
            <View style={styles.cardBody}>
              <View style={styles.cardTitleContainer}>
                <Image
                  source={{ uri: avatarImages[player.avatar] || avatarImages.default }}
                  style={styles.avatar}
                  resizeMode="cover"
                />
                <View style={styles.cardTitleText}>
                  <Text style={styles.cardTitle}>{player.name}</Text>
                  <Text style={styles.cardSubtitle}>Level {player.level} | {currentTown}</Text>
                </View>
              </View>
              <View style={styles.statsContainer}>
                <View style={styles.stat}>
                  <Icon name="heart" size={16} color="#ff4444" />
                  <Text style={styles.statText}>
                    {player.health}/{player.max_health} HP
                  </Text>
                </View>
                <View style={styles.stat}>
                  <Icon name="coins" size={16} color="#FFC857" />
                  <Text style={styles.statText}>{player.gold} Gold</Text>
                </View>
                <View style={styles.stat}>
                  <Icon name="star" size={16} color="#00ccff" />
                  <Text style={styles.statText}>{player.xp} XP</Text>
                </View>
              </View>
              <View style={styles.progressBarContainer}>
                <View style={[styles.progressBar, { width: `${xpProgress}%` }]} />
              </View>
              {player.trait && (
                <Text style={styles.traitText}>Trait: {player.trait}</Text>
              )}
            </View>
          </View>
        );
      case 'inventoryHeader':
        return (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Inventory ({player.inventory.length}/{player.inventory_slots})</Text>
          </View>
        );
      case 'inventoryButtons':
        return (
          <View style={styles.buttonGroup}>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('market')}
            >
              <Text style={styles.buttonText}>Market</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={sortInventory}
            >
              <Text style={styles.buttonText}>Sort</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={upgradeInventory}
            >
              <Text style={styles.buttonText}>Upgrade (50g)</Text>
            </TouchableOpacity>
          </View>
        );
      case 'inventoryList':
        return (
          <View style={styles.inventoryContainer}>
            {item.data.length === 0 ? (
              <Text style={styles.emptyText}>Your inventory is empty!</Text>
            ) : (
              item.data.map((invItem, index) => (
                <View key={index} style={styles.inventoryItem}>
                  <Image
                    source={{ uri: itemImages[invItem.name.toLowerCase()] || itemImages.default }}
                    style={styles.itemImage}
                    resizeMode="contain"
                  />
                  <View style={styles.itemDetails}>
                    <Text style={styles.itemName}>{invItem.name}</Text>
                    <Text style={styles.itemQuantity}>x{invItem.quantity}</Text>
                    {player.recipes.some((r) => r.name === invItem.name && (r.type === 'sell' || r.sellValue)) && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={() => sellDrink(invItem.name)}
                      >
                        <Text style={styles.actionButtonText}>Sell</Text>
                      </TouchableOpacity>
                    )}
                    {player.recipes.some((r) => r.name === invItem.name && r.type === 'heal') && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={() => {
                          const recipe = player.recipes.find((r) => r.name === invItem.name);
                          setPlayer((prev) => ({
                            ...prev,
                            health: Math.min(
                              prev.health + Math.round(prev.max_health * recipe.healPercent),
                              prev.max_health
                            ),
                            inventory: prev.inventory
                              .map((i) =>
                                i.name === invItem.name ? { ...i, quantity: i.quantity - 1 } : i
                              )
                              .filter((i) => i.quantity > 0),
                          }));
                          setGameMessage(`Used ${invItem.name} to heal!`);                        }}
                      >
                        <Text style={styles.actionButtonText}>Use</Text>
                      </TouchableOpacity>
                    )}
                    {player.recipes.some((r) => r.name === invItem.name && r.type === 'gather') && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={() => useGatherPotion(invItem.name)}
                      >
                        <Text style={styles.actionButtonText}>Use</Text>
                      </TouchableOpacity>
                    )}
                    {player.recipes.some((r) => r.name === invItem.name && (r.type === 'equip' || r.type === 'armor')) && (
                      <TouchableOpacity
                        style={styles.actionButton}
                        onPress={() => equipItem(invItem.name)}
                      >
                        <Text style={styles.actionButtonText}>Equip</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                </View>
              ))
            )}
          </View>
        );
      case 'rareItems':
        return (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Rare Items</Text>
            {player.rare_items.length === 0 ? (
              <Text style={styles.emptyText}>No rare items collected!</Text>
            ) : (
              <View style={styles.rareItemsContainer}>
                {player.rare_items.map((rareItem, index) => (
                  <View key={index} style={styles.rareItem}>
                    <Image
                      source={{ uri: itemImages[rareItem.toLowerCase()] || itemImages.default }}
                      style={styles.rareItemImage}
                      resizeMode="contain"
                    />
                    <Text style={styles.rareItemText}>{rareItem}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>
        );
      case 'equipment':
        return (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Equipment</Text>
            <View style={styles.equipmentContainer}>
              <View style={styles.equipmentSlot}>
                <Text style={styles.equipmentLabel}>Weapon:</Text>
                {player.equipment?.weapon ? (
                  <View style={styles.equipmentItem}>
                    <Image
                      source={{ uri: itemImages[player.equipment.weapon.toLowerCase()] || itemImages.default }}
                      style={styles.equipmentImage}
                      resizeMode="contain"
                    />
                    <Text style={styles.equipmentText}>{player.equipment.weapon}</Text>
                  </View>
                ) : (
                  <Text style={styles.emptyText}>None</Text>
                )}
              </View>
              <View style={styles.equipmentSlot}>
                <Text style={styles.equipmentLabel}>Armor:</Text>
                {player.equipment?.armor ? (
                  <View style={styles.equipmentItem}>
                    <Image
                      source={{ uri: itemImages[player.equipment.armor.toLowerCase()] || itemImages.default }}
                      style={styles.equipmentImage}
                      resizeMode="contain"
                    />
                    <Text style={styles.equipmentText}>{player.equipment.armor}</Text>
                  </View>
                ) : (
                  <Text style={styles.emptyText}>None</Text>
                )}
              </View>
            </View>
          </View>
        );
      case 'ingredientsHeader':
        return (
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Available Ingredients</Text>
          </View>
        );
      case 'ingredientsList':
        return (
          <View style={styles.ingredientsContainer}>
            {item.data.map((ing, index) => (
              <View key={index} style={styles.ingredientItem}>
                <Image
                  source={{ uri: itemImages[ing.name.toLowerCase()] || itemImages.default }}
                  style={styles.ingredientImage}
                  resizeMode="contain"
                />
                <Text style={styles.ingredientText}>
                  {ing.name}: {ing.quantity}
                </Text>
              </View>
            ))}
          </View>
        );
      case 'actionButtons':
        return (
          <View style={styles.buttonGroup}>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('craft')}
            >
              <Text style={styles.buttonText}>Craft</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={gatherSingle}
            >
              <Text style={styles.buttonText}>Gather</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('gather')}
            >
              <Text style={styles.buttonText}>Queue Gather</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={handleCombatPress}
            >
              <Text style={styles.buttonText}>Combat</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('quests')}
            >
              <Text style={styles.buttonText}>Quests</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('travel')}
            >
              <Text style={styles.buttonText}>Travel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('skills')}
            >
              <Text style={styles.buttonText}>Skills</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('guild')}
            >
              <Text style={styles.buttonText}>Guild</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('customize')}
            >
              <Text style={styles.buttonText}>Customize</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.button}
              onPress={() => toggleModal('npc')}
            >
              <Text style={styles.buttonText}>Talk to NPC</Text>
            </TouchableOpacity>
          </View>
        );
      case 'countdown':
        return (
          <View style={styles.countdownContainer}>
            {countdown !== null && countdown > 0 && (
              <Text style={styles.countdownText}>
                Gather Cooldown: {formatCountdown(countdown)}
              </Text>
            )}
            {queuedCountdown !== null && queuedCountdown > 0 && (
              <Text style={styles.countdownText}>
                Queue Cooldown: {formatCountdown(queuedCountdown)}
              </Text>
            )}
            {gatherBuff && Date.now() < gatherBuff.expires && (
              <Text style={styles.countdownText}>
                Gather Buff: {formatCountdown(Math.floor((gatherBuff.expires - Date.now()) / 1000))}
              </Text>
            )}
            {currentEvent && eventTimer && (
              <Text style={styles.countdownText}>
                Event: {currentEvent.type} ends in{' '}
                {formatCountdown(Math.floor((eventTimer - Date.now()) / 1000))}
              </Text>
            )}
          </View>
        );
      default:
        return null;
    }
  };
  // ---- Render Modals ----
  const renderCraftModal = () => (
    <ModalWrapper
      show={modals.craft}
      onHide={() => toggleModal('craft')}
      title="Craft Item"
      fullscreen
    >
      <CraftModal
        player={player}
        selectedIngredients={selectedIngredients}
        setSelectedIngredients={setSelectedIngredients}
        toggleIngredient={toggleIngredient}
        getAvailableIngredients={getAvailableIngredients}
        craftItem={craftItem}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderHealingModal = () => (
    <ModalWrapper
      show={modals.healing}
      onHide={() => toggleModal('healing')}
      title="Use Healing Potion"
      fullscreen
    >
      <HealingModal toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderMarketModal = () => (
    <ModalWrapper
      show={modals.market}
      onHide={() => toggleModal('market')}
      title="Market"
      fullscreen
    >
      <MarketModal
        currentTown={currentTown}
        towns={towns}
        player={player}
        sellDrink={sellDrink}
        buyIngredient={buyIngredient}
        townLevels={townLevels}
        currentEvent={currentEvent}
        weather={weather}
        setSelectedNPC={setSelectedNPC}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderGatherModal = () => (
    <ModalWrapper
      show={modals.gather}
      onHide={() => toggleModal('gather')}
      title="Gather"
      fullscreen
    >
      <GatherModal
        currentTown={currentTown}
        towns={towns}
        player={player}
        gatherSingle={gatherSingle}
        queueGathers={queueGathers}
        weather={weather}
        countdown={countdown}
        queuedCountdown={queuedCountdown}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderCombatModal = () => (
    <ModalWrapper
      show={modals.combat}
      onHide={() => toggleModal('combat')}
      title="Combat"
      fullscreen
    >
      <CombatModal
        combat={combatState}
        combatResult={combatResult}
        player={player}
        enemy={combatState?.enemy}
        combatMessage={combatState?.log?.slice(-1)?.[0] || ''}
        combatTurn={combatState?.log?.length || 0}
        craftCombatPotion={craftPotionInCombat}
        combatAttack={attackEnemy}
        combatDefend={() => {}}
        combatUseSkill={attackEnemy}
        combatFlee={() => toggleModal('combat')}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderWaveModal = () => (
    <ModalWrapper
      show={modals.wave}
      onHide={() => toggleModal('wave')}
      title="Wave Mode"
      fullscreen
    >
      <WaveModal
        waveState={waveState}
        waveResult={waveResult}
        player={player}
        waveAttack={waveAttack}
        craftWavePotion={craftWavePotion}
        toggleModal={toggleModal}
        waveCount={waveCount}
        setWaveCount={setWaveCount}
        setCurrentWaveEnemy={setCurrentWaveEnemy}
      />
    </ModalWrapper>
  );
  const renderLeaderboardModal = () => (
    <ModalWrapper
      show={modals.leaderboard}
      onHide={() => toggleModal('leaderboard')}
      title="Leaderboard"
      fullscreen
    >
      <LeaderboardModal
        connected={connected}
        leaderboardData={leaderboardData}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderQuestsModal = () => (
    <ModalWrapper
      show={modals.quests}
      onHide={() => toggleModal('quests')}
      title="Quests"
      fullscreen
    >
      <QuestsModal
        player={player}
        currentTown={currentTown}
        towns={towns}
        addQuest={addQuest}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderDailyModal = () => (
    <ModalWrapper
      show={modals.daily}
      onHide={() => toggleModal('daily')}
      title="Daily Tasks"
      fullscreen
    >
      <DailyModal
        player={player}
        formatCountdown={formatCountdown}
        toggleModal={toggleModal}
      />
    </ModalWrapper>
  );
  const renderStatsModal = () => (
    <ModalWrapper
      show={modals.stats}
      onHide={() => toggleModal('stats')}
      title="Player Stats"
      fullscreen
    >
      <StatsModal player={player} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderCommunityModal = () => (
    <ModalWrapper
      show={modals.community}
      onHide={() => toggleModal('community')}
      title="Community"
      fullscreen
    >
      <CommunityModal mockCommunityEvent={mockCommunityEvent} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderCustomizeModal = () => (
    <ModalWrapper
      show={modals.customize}
      onHide={() => toggleModal('customize')}
      title="Customize Character"
      fullscreen
    >
      <CustomizeModal player={player} customizeCharacter={customizeCharacter} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderNPCModal = () => (
    <ModalWrapper
      show={modals.npc}
      onHide={() => {
        setSelectedNPC(null);
        toggleModal('npc');
      }}
      title="Talk to NPC"
      fullscreen
    >
      <NpcModal selectedNPC={selectedNPC} player={player} addQuest={addQuest} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderTravelModal = () => (
    <TravelModal show={modals.travel} travelDestination={travelDestination} />
  );
  const renderSkillsModal = () => (
    <ModalWrapper
      show={modals.skills}
      onHide={() => toggleModal('skills')}
      title="Skills"
      fullscreen
    >
      <SkillsModal player={player} skillTrees={skillTrees} unlockSkill={unlockSkill} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderEventsModal = () => (
    <ModalWrapper
      show={modals.events}
      onHide={() => toggleModal('events')}
      title="Events"
      fullscreen
    >
      <EventsModal currentEvent={currentEvent} eventTimer={eventTimer} formatCountdown={formatCountdown} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderGuildModal = () => (
    <ModalWrapper
      show={modals.guild}
      onHide={() => toggleModal('guild')}
      title="Guild"
      fullscreen
    >
      <GuildModal player={player} joinGuild={joinGuild} contributeToGuild={contributeToGuild} toggleModal={toggleModal} />
    </ModalWrapper>
  );
  const renderGuideModal = () => (
    <ModalWrapper
      show={modals.guide}
      onHide={() => toggleModal('guide')}
      title="Welcome to Kaito's Adventure!"
      fullscreen
    >
      <GuideModal toggleModal={toggleModal} />
    </ModalWrapper>
  );

  // ---- Low Health pre-combat confirmation ----
  const renderLowHealthWarning = () => (
    <Modal
      isVisible={lowHealthWarning}
      onBackdropPress={() => setLowHealthWarning(false)}
      onBackButtonPress={() => setLowHealthWarning(false)}
      animationIn="zoomIn"
      animationOut="zoomOut"
      useNativeDriver
      hideModalContentWhileAnimating
    >
      <View style={lowHealthStyles.card}>
        <Icon name="heartbeat" size={26} color="#ff4444" style={lowHealthStyles.icon} />
        <Text style={lowHealthStyles.title}>Health Low!</Text>
        <Text style={lowHealthStyles.body}>
          You're at {player.health}/{player.max_health} HP. Heal up before you fight?
        </Text>
        <View style={lowHealthStyles.buttonRow}>
          <TouchableOpacity
            style={[lowHealthStyles.button, lowHealthStyles.healButton]}
            onPress={attemptPreCombatHeal}
          >
            <Text style={lowHealthStyles.buttonText}>Heal Now</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[lowHealthStyles.button, lowHealthStyles.fightButton]}
            onPress={() => {
              setLowHealthWarning(false);
              startCombat();
            }}
          >
            <Text style={lowHealthStyles.buttonText}>Fight Anyway</Text>
          </TouchableOpacity>
        </View>
        <TouchableOpacity
          style={lowHealthStyles.cancelButton}
          onPress={() => setLowHealthWarning(false)}
        >
          <Text style={lowHealthStyles.cancelText}>Cancel</Text>
        </TouchableOpacity>
      </View>
    </Modal>
  );

  // ---- Main Render ----
  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#1a1a1a" />
      <ScrollView style={styles.scrollView} contentContainerStyle={[styles.scrollViewContent, { paddingBottom: 50 }]}>
        <TouchableOpacity
          style={styles.leaderboardButton}
          onPress={() => toggleModal('leaderboard')}
        >
          <Icon name="star" size={20} color={colors.accent} style={styles.iconPulse} />
          <Text style={styles.buttonText}>Leaderboard</Text>
        </TouchableOpacity>
        <PlayerStats player={player} xpProgress={xpProgress} />
        <TownInfo
          currentTown={currentTown}
          townLevels={townLevels}
          weather={weather}
          currentEvent={currentEvent}
          eventTimer={eventTimer}
          formatCountdown={formatCountdown}
        />
        <GameMessage message={gameMessage} />
        <InventoryList
          player={player}
          setPlayer={setPlayer}
          equipItem={equipItem}
          useGatherPotion={useGatherPotion}
          sortInventory={sortInventory}
          upgradeInventory={upgradeInventory}
          rareItems={rare_items}
        />
      </ScrollView>
      <ActionBar
        toggleModal={toggleModal}
        startCombat={handleCombatPress}
        startWave={startWave}
        travel={travel}
        currentTown={currentTown}
        towns={towns}
        player={player}
        countdown={countdown}
        queuedCountdown={queuedCountdown}
        formatCountdown={formatCountdown}
      />
      {renderCraftModal()}
      {renderHealingModal()}
      {renderMarketModal()}
      {renderGatherModal()}
      {renderCombatModal()}
      {renderWaveModal()}
      {renderLeaderboardModal()}
      {renderQuestsModal()}
      {renderDailyModal()}
      {renderStatsModal()}
      {renderCommunityModal()}
      {renderCustomizeModal()}
      {renderNPCModal()}
      {renderTravelModal()}
      {renderSkillsModal()}
      {renderEventsModal()}
      {renderGuildModal()}
      {renderGuideModal()}
      {renderLowHealthWarning()}
      <NexusTransitionModal
        visible={showNexusTransition}
        mode={nexusMode}
        onComplete={handleNexusComplete}
      />
    </SafeAreaView>
  );
};

const lowHealthStyles = StyleSheet.create({
  card: {
    backgroundColor: '#141210',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2d2418',
    padding: 20,
    alignItems: 'center',
  },
  icon: {
    marginBottom: 8,
  },
  title: {
    fontSize: 16,
     
    color: '#f5e6d3',
    marginBottom: 6,
  },
  body: {
    fontSize: 13,
    color: '#a09080',
    textAlign: 'center',
    marginBottom: 16,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  button: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 4,
  },
  healButton: {
    backgroundColor: '#4a7c59',
  },
  fightButton: {
    backgroundColor: '#c41e3a',
  },
  buttonText: {
    color: '#f5e6d3',
     
    fontSize: 13,
  },
  cancelButton: {
    paddingVertical: 6,
  },
  cancelText: {
    color: '#6b5d4f',
    fontSize: 12,
  },
});

export default KaitoAdventureScreen;