// 10-day reward cycles: midnight to midnight Lagos time, first one starts 1 Dec 2026 00:00 WAT.
// Must match reward_cycle_epoch() in migrations/20261211_reward_cycles.sql.
export const REWARD_EPOCH_MS = Date.UTC(2026, 10, 30, 23, 0, 0); // 2026-12-01 00:00 WAT
export const REWARD_CYCLE_MS = 10 * 24 * 60 * 60 * 1000;

/** When the current cycle pays out (or when the first one opens, before 1 Dec). */
export function nextRewardPayout(now = Date.now()) {
  if (now < REWARD_EPOCH_MS) return new Date(REWARD_EPOCH_MS);
  const n = Math.floor((now - REWARD_EPOCH_MS) / REWARD_CYCLE_MS) + 1;
  return new Date(REWARD_EPOCH_MS + n * REWARD_CYCLE_MS);
}
