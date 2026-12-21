// Screen mode: Portrait (default), Landscape, or Rotate with the device. Mostly for Android
// tablets, and for wide screen grabs of the app. Saved on the phone; games that force
// landscape (Kaiji, Kaito) hand back to this mode when you leave them.
// Phones only: browsers follow the window.
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY = 'screen_mode_v1';
export const SCREEN_MODES = [
  { key: 'portrait', label: 'Portrait', icon: 'mobile-alt', desc: 'Upright, as always' },
  { key: 'landscape', label: 'Landscape', icon: 'tablet-alt', desc: 'Sideways — wide screen grabs, tablets' },
  { key: 'auto', label: 'Rotate with device', icon: 'sync-alt', desc: 'Turns when you turn the phone' },
];
export const SCREEN_MODE_SUPPORTED = Platform.OS !== 'web';

let current = 'portrait';
let lib;
function orientation() {
  if (lib !== undefined) return lib;
  try {
    lib = require('react-native-orientation-locker').default || null;
  } catch {
    lib = null;
  }
  return lib;
}

function apply(mode) {
  const o = orientation();
  if (!o) return;
  try {
    if (mode === 'landscape') o.lockToLandscape();
    else if (mode === 'auto') o.unlockAllOrientations();
    else o.lockToPortrait();
  } catch { /* module missing on this build */ }
}

export const getScreenMode = () => current;

/** Load the saved mode at startup and apply it. */
export async function initScreenMode() {
  if (!SCREEN_MODE_SUPPORTED) return;
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved && SCREEN_MODES.some((m) => m.key === saved)) current = saved;
  } catch { /* keep portrait */ }
  if (current !== 'portrait') apply(current);
}

export async function setScreenMode(mode) {
  if (!SCREEN_MODES.some((m) => m.key === mode)) return;
  current = mode;
  apply(mode);
  try { await AsyncStorage.setItem(KEY, mode); } catch { /* still applied for this session */ }
}

/** Back to the chosen mode (after a screen that forced its own). */
export function restoreScreenMode() {
  apply(current);
}
