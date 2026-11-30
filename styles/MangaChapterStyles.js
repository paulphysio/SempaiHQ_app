import { StyleSheet, Platform } from 'react-native';
import { space, radius, layout } from '../theme/theme';

// Light or dark from the theme's own background (#rrggbb)
const isDarkBg = (hex) => {
  const h = String(hex || '').replace('#', '');
  if (h.length < 6) return true;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
};

export const getStyles = ({ colors, type }) => { const dark = isDarkBg(colors.bg); const glass = dark ? 'rgba(21,22,31,0.92)' : 'rgba(255,255,255,0.94)'; return StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg, ...(Platform.OS === 'web' ? StyleSheet.absoluteFillObject : null) }, // web: pin to the screen so the reader scrolls
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },

  /* reader chrome */
  topBar: {
    position: 'absolute',
    top: 8,
    left: 10,
    right: 10,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 7,
    borderRadius: 999,
    backgroundColor: glass,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    shadowColor: colors.primary,
    shadowOpacity: 0.25,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  progressTrack: { position: 'absolute', top: 66, left: 28, right: 28, height: 3, borderRadius: 2, overflow: 'hidden', backgroundColor: dark ? 'rgba(255,255,255,0.08)' : 'rgba(30,41,59,0.10)' },
  fsBar: {
    position: 'absolute',
    top: 12,
    right: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 4,
    paddingRight: 14,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: glass,
    borderWidth: 1,
    borderColor: colors.lineStrong,
  },
  fsCount: { flexDirection: 'row', alignItems: 'baseline' },
  barTitle: { ...type.h3 },
  miniStat: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: radius.pill,
    backgroundColor: colors.surfaceHi,
    borderWidth: 1,
    borderColor: colors.line,
  },
  miniStatText: { ...type.caption, color: colors.text, fontWeight: '700' },
  bottomBar: {
    position: 'absolute',
    bottom: space.lg,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.pill,
    backgroundColor: glass,
    borderWidth: 1,
    borderColor: colors.lineStrong,
    shadowColor: colors.primary,
    shadowOpacity: 0.5,
    shadowRadius: 14,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  pageIndicator: { flexDirection: 'row', alignItems: 'baseline', minWidth: 70, justifyContent: 'center' },
  pageText: { ...type.h1, fontSize: 18 },
  pageTotal: { ...type.caption },
  toastWrap: { position: 'absolute', top: 70, left: 0, right: 0, zIndex: 20 },

  /* read-to-earn */
  earnWrap: { paddingHorizontal: space.lg, paddingBottom: space.md },
  earnIcon: {
    width: 38,
    height: 38,
    borderRadius: 12,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: space.md,
  },
  earnDone: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.mint + '18',
    borderWidth: 1,
    borderColor: colors.mint + '55',
  },
  earnDoneText: { ...type.bodyStrong, color: colors.mint },

  /* end card */
  endCard: { padding: space.xl, margin: space.lg, alignItems: 'stretch', backgroundColor: colors.surface, borderRadius: 28, borderWidth: 1, borderColor: colors.lineStrong },
  endKicker: { ...type.label, color: colors.primaryHi, textAlign: 'center' },
  endTitle: { ...type.h1, textAlign: 'center', marginTop: 4 },

  /* balance strip */
  balanceStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-around',
    paddingVertical: space.md,
    borderRadius: radius.md,
    borderRadius: 22,
    backgroundColor: glass,
    borderWidth: 1,
    borderColor: colors.line,
  },
  balanceItem: { alignItems: 'center', gap: 3 },
  balanceText: { ...type.h3 },
  balanceLabel: { ...type.label, fontSize: 9 },
  balanceDivider: { width: 1, height: 28, backgroundColor: colors.line },

  /* paywall */
  paywallBackdrop: { ...StyleSheet.absoluteFillObject, opacity: 0.5 },
  paywallScroll: { padding: space.lg, paddingBottom: space.huge },
  paywallTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  paywallManga: { ...type.h3, flex: 1, textAlign: 'center', paddingHorizontal: space.md },
  lockBadge: { width: 76, height: 76, borderRadius: 38, alignItems: 'center', justifyContent: 'center' },
  paywallTitle: { ...type.hero, fontSize: 24, textAlign: 'center', marginTop: space.lg },

  payRow: { flexDirection: 'row', gap: space.sm },
  payTile: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: space.lg,
    paddingHorizontal: space.sm,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.lineStrong,
  },
  payIcon: { width: 34, height: 34, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginBottom: 8 },
  payTitle: { ...type.label, color: colors.textDim },
  payAmount: { ...type.h2, marginVertical: 3 },

  bundle: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderRadius: radius.lg, overflow: 'hidden' },
  bundleIcon: { width: 42, height: 42, borderRadius: 14, backgroundColor: 'rgba(0,0,0,0.25)', alignItems: 'center', justifyContent: 'center' },
  bundleTitle: { ...type.h2 },
  bundleDesc: { ...type.caption, color: 'rgba(255,255,255,0.85)', marginTop: 2 },
  bundleUsd: { ...type.h1, fontSize: 20 },
  bundleSmp: { ...type.caption, color: 'rgba(255,255,255,0.85)' },
  ribbon: {
    position: 'absolute',
    top: 0,
    right: 0,
    backgroundColor: 'rgba(255,255,255,0.92)',
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderBottomLeftRadius: radius.md,
  },
  ribbonText: { color: colors.primary, fontSize: 9, fontWeight: '900', letterSpacing: 0.8 },

  planPayBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: radius.md,
    backgroundColor: 'rgba(255,255,255,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.25)',
  },
  planPayText: { color: '#fff', fontSize: 12, fontWeight: '700' },

  /* transaction sheet */
  txHero: { alignItems: 'center', paddingVertical: space.lg },
  txAmount: { ...type.hero, fontSize: 34, marginVertical: 4 },
  txCurrency: { ...type.h1, color: colors.primaryHi },
  txRows: { borderRadius: radius.md, backgroundColor: colors.surfaceHi, borderWidth: 1, borderColor: colors.line, marginBottom: space.md },
  txRow: { flexDirection: 'row', justifyContent: 'space-between', padding: space.md },
  txValue: { ...type.bodyStrong },
  modalNote: { ...type.caption, textAlign: 'center', marginTop: space.md },
}); };
