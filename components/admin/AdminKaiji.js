/*
 * Admin → Kaiji: every SKR Kaiji paid out (prizes, fees, refunds) this week and this month, the
 * latest payouts with a Solscan link each, and anything stuck or failed so nobody goes unpaid.
 * Data: reader-actions → kaiji_admin (admins only). Failed payouts retry on their own (Kaiji's
 * sweeper); this screen is for seeing it, not for moving money.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, ActivityIndicator, Pressable, Linking } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useTheme } from '../../context/ThemeContext';
import { GelGlass, GelButton, GelChips, GelInset, GelRow } from '../gel/GelKit';
import { readerAction } from '../../services/readerActions';

const SKR_DECIMALS = 6;
const skr = (n) => `${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })} SKR`;
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');
const ago = (iso) => {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
const STUCK_LABEL = {
  settling: 'Paying now',
  settle_failed: 'Payout failed — retrying',
  paying: 'Paying now',
  pay_failed: 'Prize payout failed — retrying',
  finished: 'Finished, prizes queued',
};

export default function AdminKaiji() {
  const { colors } = useTheme();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [range, setRange] = useState('week');
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await readerAction('kaiji_admin'));
      setErr('');
    } catch (e) {
      setErr(e.message || 'Could not load Kaiji payouts');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!data) {
    return (
      <View style={{ padding: 30, alignItems: 'center' }}>
        {err ? <Text style={{ color: colors.error || '#E5484D', textAlign: 'center' }}>{err}</Text> : <ActivityIndicator color={colors.accent} />}
        {err ? <GelButton small label="Try again" icon="sync" onPress={load} style={{ marginTop: 12 }} /> : null}
      </View>
    );
  }

  const t = data[range] || {};
  const stuck = data.stuck || [];
  const late = stuck.filter((s) => s.status.endsWith('failed') || Date.now() - new Date(s.updated_at).getTime() > 10 * 60_000);

  return (
    <View style={{ paddingBottom: 30 }}>
      <GelChips
        options={[{ value: 'week', label: 'Last 7 days' }, { value: 'month', label: 'Last 30 days' }]}
        value={range}
        onChange={setRange}
        style={{ marginTop: 0, marginBottom: 12 }}
      />

      <GelGlass radius={24} glow padding={16}>
        <Text style={{ color: colors.textMuted, fontSize: 12, fontWeight: '800', letterSpacing: 1 }}>PRIZES PAID TO PLAYERS</Text>
        <Text style={{ color: colors.textPrimary, fontSize: 30, fontWeight: '900', marginTop: 4 }}>{skr(t.prizes)}</Text>
        <Text style={{ color: colors.textSecondary, fontSize: 13 }}>{(t.payouts || 0).toLocaleString()} payouts</Text>
        <GelInset style={{ marginTop: 12 }}>
          <GelRow label="Entries & wagers in" value={skr(t.entries)} />
          <GelRow label="Fees to the fee wallet" value={skr(t.fees)} />
          <GelRow label="Refunds (draws, cancels)" value={skr(t.refunds)} />
        </GelInset>
      </GelGlass>

      <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 20, marginBottom: 8 }}>
        <FontAwesome5 name={late.length ? 'exclamation-triangle' : 'check-circle'} size={14} color={late.length ? (colors.warning || '#F59E0B') : (colors.success || '#22A06B')} solid />
        <Text style={{ color: colors.textPrimary, fontSize: 16, fontWeight: '900', marginLeft: 8 }}>
          {late.length ? `${late.length} payout${late.length > 1 ? 's' : ''} need a look` : 'No stuck payouts'}
        </Text>
      </View>
      {stuck.map((s) => {
        const bad = s.status.endsWith('failed');
        return (
          <GelInset key={`${s.kind}-${s.id}`} style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '800' }}>
                {s.kind === 'tourney' ? `Tournament (${s.size} players)` : `Match · ${s.outcome || 'in play'}`}
              </Text>
              <Text style={{ color: bad ? (colors.warning || '#F59E0B') : colors.textMuted, fontSize: 12, fontWeight: '700' }}>{STUCK_LABEL[s.status] || s.status}</Text>
            </View>
            <Text style={{ color: colors.textSecondary, fontSize: 12, marginTop: 3 }}>
              {s.kind === 'tourney' ? 'Entry' : 'Wager'} {skr(Number(s.raw || 0) / 10 ** SKR_DECIMALS)} · {s.id.slice(0, 8)} · updated {ago(s.updated_at)}
            </Text>
            {s.error ? <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 3 }} numberOfLines={3}>{s.error}</Text> : null}
          </GelInset>
        );
      })}

      <Text style={{ color: colors.textPrimary, fontSize: 16, fontWeight: '900', marginTop: 20, marginBottom: 8 }}>Latest payouts</Text>
      {(data.recent || []).length === 0 ? <Text style={{ color: colors.textMuted }}>No payouts yet.</Text> : null}
      {(data.recent || []).map((r, i) => (
        <Pressable
          key={`${r.tx_sig}-${i}`}
          onPress={() => r.tx_sig && Linking.openURL(`https://solscan.io/tx/${r.tx_sig}`)}
          accessibilityRole="link"
          accessibilityLabel={`${r.title}, ${skr(r.amount)}, open on Solscan`}
        >
          <GelInset style={{ marginBottom: 8 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <Text style={{ color: colors.textPrimary, fontWeight: '800', flex: 1 }} numberOfLines={1}>{r.title}</Text>
              <Text style={{ color: colors.accent, fontWeight: '900' }}>{skr(r.amount)}</Text>
            </View>
            <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 3 }}>
              {r.wallet ? `to ${short(r.wallet)} · ` : ''}{ago(r.created_at)}{r.tx_sig ? ' · view on Solscan ↗' : ''}
            </Text>
          </GelInset>
        </Pressable>
      ))}

      <GelButton small variant="secondary" icon="sync" label={loading ? 'Refreshing…' : 'Refresh'} loading={loading} onPress={load} style={{ marginTop: 10 }} />
    </View>
  );
}
