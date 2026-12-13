import { useMemo } from 'react';
import { useTheme } from '../../../context/ThemeContext';

/*
 * The chat's own flat, Telegram-clean palette (derived from the app accent:
 * blue in light mode, orange in dark mode). Every chat component reads from
 * here so the look stays consistent.
 */
export function useChatPalette() {
  const { colors, isDark } = useTheme();
  return useMemo(() => {
    const a = colors.accentRgb;
    return isDark
      ? {
          dark: true,
          accent: colors.accent,
          accentRgb: a,
          wall: '#0E0F17',
          wallDot: 'rgba(255,255,255,0.035)',
          bar: '#161722',
          barLine: 'rgba(255,255,255,0.06)',
          mine: colors.accentDeep || colors.accent,
          mineText: '#FFFFFF',
          mineMeta: 'rgba(255,255,255,0.72)',
          mineQuote: 'rgba(255,255,255,0.16)',
          theirs: '#21222F',
          theirsText: '#ECECF3',
          theirsMeta: 'rgba(236,236,243,0.5)',
          theirsQuote: `rgba(${a},0.14)`,
          read: '#7FE7FF',
          text: '#F1F1F6',
          sub: 'rgba(241,241,246,0.62)',
          faint: 'rgba(241,241,246,0.38)',
          field: '#222330',
          sheet: '#1A1B26',
          row: '#161722',
          rowPress: 'rgba(255,255,255,0.05)',
          line: 'rgba(255,255,255,0.07)',
          pill: 'rgba(0,0,0,0.38)',
          pillText: '#E8E8EF',
          select: `rgba(${a},0.18)`,
          danger: '#FF5C5C',
          scrim: 'rgba(0,0,0,0.55)',
        }
      : {
          dark: false,
          accent: colors.accent,
          accentRgb: a,
          wall: '#E7EBF0',
          wallDot: `rgba(${a},0.06)`,
          bar: '#FFFFFF',
          barLine: 'rgba(0,0,0,0.07)',
          mine: colors.accent,
          mineText: '#FFFFFF',
          mineMeta: 'rgba(255,255,255,0.78)',
          mineQuote: 'rgba(255,255,255,0.2)',
          theirs: '#FFFFFF',
          theirsText: '#111318',
          theirsMeta: 'rgba(17,19,24,0.45)',
          theirsQuote: `rgba(${a},0.09)`,
          read: '#BDF2FF',
          text: '#111318',
          sub: 'rgba(17,19,24,0.58)',
          faint: 'rgba(17,19,24,0.36)',
          field: '#F1F3F6',
          sheet: '#FFFFFF',
          row: '#FFFFFF',
          rowPress: 'rgba(0,0,0,0.04)',
          line: 'rgba(0,0,0,0.07)',
          pill: 'rgba(30,40,55,0.32)',
          pillText: '#FFFFFF',
          select: `rgba(${a},0.13)`,
          danger: '#E5484D',
          scrim: 'rgba(0,0,0,0.42)',
        };
  }, [colors, isDark]);
}
