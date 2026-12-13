import { supabase } from './supabaseClient';

/**
 * Kaiji leaderboard: [{ rank, wallet, name, image, wins, losses, draws, matches, win_rate }].
 * Comes from the kaiji server function (counts wins, losses and draws from every finished match).
 * Falls back to the old database function (wins only) until the new server function is deployed.
 */
export async function getKaijiLeaderboard() {
  try {
    const { data, error } = await supabase.functions.invoke('kaiji', { body: { action: 'leaderboard' } });
    if (!error && Array.isArray(data?.players)) return data.players;
  } catch (e) {
    // fall through to the old source
  }
  try {
    const { data, error } = await supabase.rpc('kaiji_leaderboard_data');
    if (error) {
      console.error('[kaijiLeaderboard] Error fetching leaderboard:', error);
      return [];
    }
    return (data || []).map((r) => ({ ...r, losses: Math.max(0, (r.matches || 0) - (r.wins || 0)), draws: 0 }));
  } catch (e) {
    console.error('[kaijiLeaderboard] Exception:', e);
    return [];
  }
}
