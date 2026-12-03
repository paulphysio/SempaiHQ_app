/*
 * The wallet connection log, readable on the phone: every step of the last wallet-app attempts
 * (services/walletLog). Opened from the wallet sheet or after a failed connect; Copy / Share it to
 * send to support. Mounted once in App.js.
 */
import React, { useEffect, useState } from 'react';
import { Text, View, Share, Platform } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../context/ThemeContext';
import { GelModal } from './gel/GelKit';
import { toast } from './Toast';
import { formatWalletLog, getWalletLog, clearWalletLog, subscribeWalletLog, onOpenWalletLog, loadWalletLog } from '../services/walletLog';

export default function WalletLogViewer() {
  const { colors } = useTheme();
  const [visible, setVisible] = useState(false);
  const [, setTick] = useState(0);

  useEffect(() => onOpenWalletLog(() => { loadWalletLog().then(() => setTick((n) => n + 1)); setVisible(true); }), []);
  useEffect(() => subscribeWalletLog(() => setTick((n) => n + 1)), []);

  const entries = getWalletLog();
  const recent = entries.slice(-120);
  const text = formatWalletLog();

  return (
    <GelModal
      visible={visible}
      onClose={() => setVisible(false)}
      icon="clipboard-list"
      title="Wallet connection log"
      subtitle={entries.length ? `${entries.length} steps recorded on this phone. No keys or passwords are stored here.` : 'Nothing recorded yet. Try connecting your wallet, then open this again.'}
      scroll
      actions={[
        { label: 'Copy', icon: 'copy', variant: 'secondary', onPress: async () => { try { await Clipboard.setStringAsync(text); toast.success('Log copied'); } catch {} } },
        { label: 'Share', icon: 'share-alt', onPress: () => Share.share({ message: text }).catch(() => {}) },
      ]}
    >
      <View style={{ marginTop: 6 }}>
        {recent.map((e, i) => {
          const bad = /✗|failed|error|refused/i.test(e.step);
          const good = /✓/.test(e.step);
          const t = new Date(e.t);
          return (
            <View key={`${e.t}-${i}`} style={{ paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ color: bad ? (colors.danger || '#E5484D') : good ? (colors.success || '#22A06B') : colors.textPrimary, fontSize: 12.5, fontWeight: '700' }}>
                {t.toLocaleTimeString()} · {e.step}
                <Text style={{ color: colors.textMuted, fontWeight: '400' }}>{e.app && e.app !== 'active' ? `  (app ${e.app})` : ''}</Text>
              </Text>
              {e.data !== undefined ? (
                <Text selectable style={{ color: colors.textSecondary, fontSize: 11, marginTop: 2, fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }}>
                  {JSON.stringify(e.data)}
                </Text>
              ) : null}
            </View>
          );
        })}
        {entries.length ? (
          <Text onPress={() => { clearWalletLog(); toast.success('Log cleared'); }} style={{ color: colors.textMuted, fontSize: 13, textAlign: 'center', marginTop: 14 }}>
            Clear log
          </Text>
        ) : null}
      </View>
    </GelModal>
  );
}
