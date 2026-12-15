import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { useTheme } from '../context/ThemeContext';
import { formatClock } from '../services/readProof';

// Re-renders itself once a second; the reader screen around it doesn't.
function useSeconds(proof) {
  const [sec, setSec] = useState(() => proof.getSeconds());
  useEffect(() => {
    setSec(proof.getSeconds());
    const i = setInterval(() => setSec(proof.getSeconds()), 1000);
    return () => clearInterval(i);
  }, [proof.getSeconds, proof.ticket]);
  return sec;
}

/** Verified reading time on this chapter (only counts while actively reading). */
export function ReadingClock({ proof, style }) {
  const sec = useSeconds(proof);
  if (!proof.ticket) return null;
  return <Text style={style} accessibilityLabel={`Reading time ${formatClock(sec)}`}>{formatClock(sec)}</Text>;
}

/** "Read 2:10 more and reach the end — 100 pts" → "Points earned". */
export function ReadProofChip({ proof, alreadyEarned, style, textStyle }) {
  const { colors } = useTheme();
  const sec = useSeconds(proof);
  if (!proof.ticket) return null;
  const earned = alreadyEarned || proof.points > 0 || proof.alreadyRead || (proof.proven && proof.earns);
  if (earned) {
    return (
      <View style={[st.chip, { borderColor: `${colors.gold}66` }, style]}>
        <FontAwesome5 name="star" size={10} color={colors.gold} solid />
        <Text style={[st.text, { color: colors.gold }, textStyle]}>Points earned</Text>
      </View>
    );
  }
  if (!proof.earns) return null; // your own work
  const need = Math.max(0, proof.minSeconds - sec);
  return (
    <View style={[st.chip, { borderColor: `${colors.gold}44` }, style]} accessibilityLabel={need > 0 ? `Read ${formatClock(need)} more and reach the end to earn 100 points` : 'Reach the end to earn 100 points'}>
      <FontAwesome5 name="star" size={10} color={colors.gold} />
      <Text style={[st.text, { color: colors.textMuted }, textStyle]}>
        {need > 0 ? `Read ${formatClock(need)} more · reach the end · 100 pts` : 'Reach the end · 100 pts'}
      </Text>
    </View>
  );
}

const st = StyleSheet.create({
  chip: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4 },
  text: { fontSize: 11, fontWeight: '700' },
});
