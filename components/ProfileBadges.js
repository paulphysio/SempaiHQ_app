// components/ProfileBadges.js
// The badges panel on a profile: the (up to 5) badges the person picked show first, the rest behind
// "See all". On your own profile, "Choose 5" opens a picker. Badges come from the server
// (reader-actions → profile_badges), which also counts badges bought as writer subscriptions and
// pioneer badges; if it can't be reached (signed out, offline), the profile's own list is shown.
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, Image, Pressable, StyleSheet } from 'react-native';
import { FontAwesome5 } from '@expo/vector-icons';
import { readerAction } from '../services/readerActions';
import { GelModal } from './gel/GelKit';
import { toast } from './Toast';
import { StaggerIn } from './MangaUI';
import pioneerBadgeImg from '../assets/badges/pioneer.webp';
import seekerBadgeImg from '../assets/badges/seeker.webp';

const MAX = 5;
const TIER_IMG = {
  gold: require('../assets/plan-image/Gold.png'),
  silver: require('../assets/plan-image/Sliver.png'),
  iron: require('../assets/plan-image/Black.png'),
  blue: require('../assets/plan-image/Blue.png'),
};

const imageOf = (b) => {
  const t = String(b.type || '').toLowerCase();
  if (t === 'pioneer') return pioneerBadgeImg;
  if (t === 'seeker') return seekerBadgeImg;
  if (b.image_url && b.image_url !== 'local') return { uri: b.image_url };
  return TIER_IMG[t] || null;
};

// server rows → { key, name, type, image_url, writer, expired }
const fromServer = (res) =>
  (res.badges || []).map((b) => ({
    key: String(b.id),
    name: b.badges?.name || 'Badge',
    type: b.badges?.type || null,
    image_url: b.badges?.image_url || null,
    writer: b.badges?.writer_id && String(b.badges?.type || '') !== 'pioneer' ? res.writers?.[b.badges.writer_id] || null : null,
    expired: !!(b.expires_at && new Date(b.expires_at) < new Date()),
  }));

function BadgeCell({ b, i, styles, palette, reduceMotion, selected, onPress }) {
  const img = imageOf(b);
  const body = (
    <>
      <View style={[styles.badgeFrame, { transform: [{ rotate: i % 2 ? '4deg' : '-4deg' }] }, selected && { borderColor: palette.accent, borderWidth: 3 }]}>
        {img ? <Image source={img} style={styles.badgeImg} /> : <FontAwesome5 name="medal" size={26} color={palette.gold} />}
        {selected ? (
          <View style={[x.check, { backgroundColor: palette.accent }]}>
            <FontAwesome5 name="check" size={9} color="#fff" />
          </View>
        ) : null}
      </View>
      <Text style={styles.badgeName} numberOfLines={2}>{b.name}</Text>
      {b.writer ? <Text style={[styles.badgeName, x.sub]} numberOfLines={1}>{b.writer}</Text> : null}
      {b.expired ? <Text style={[styles.badgeName, x.sub]}>Expired</Text> : null}
    </>
  );
  return (
    <StaggerIn index={i} base={300} step={60} from={14} reduceMotion={reduceMotion} style={styles.badgeCell}>
      {onPress ? (
        <Pressable onPress={onPress} accessibilityRole="checkbox" accessibilityState={{ checked: !!selected }} accessibilityLabel={b.name} style={{ alignItems: 'center' }}>
          {body}
        </Pressable>
      ) : body}
    </StaggerIn>
  );
}

/**
 * props: userId, isOwn, fallback (the profile's own badge list: { id, name, type, image_url }),
 *        styles (profile styles: badgeGrid, badgeCell, badgeFrame, badgeImg, badgeName, placeholder), palette, reduceMotion
 */
export default function ProfileBadges({ userId, isOwn, fallback, styles, palette, reduceMotion }) {
  const [all, setAll] = useState(null); // null = not loaded from the server
  const [featured, setFeatured] = useState([]);
  const [showAll, setShowAll] = useState(false);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState([]);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    if (!userId) return;
    const res = await readerAction('profile_badges', { userId });
    if (res.ok && Array.isArray(res.badges)) {
      setAll(fromServer(res));
      setFeatured(Array.isArray(res.featured) ? res.featured.map(String) : []);
    }
  }, [userId]);

  useEffect(() => { setAll(null); setFeatured([]); load(); }, [load]);

  const list = useMemo(
    () => all || (fallback || []).map((b) => ({ key: String(b.id), name: b.name, type: b.type, image_url: b.image_url, writer: null, expired: false })),
    [all, fallback],
  );
  const byKey = useMemo(() => Object.fromEntries(list.map((b) => [b.key, b])), [list]);

  // the picked ones in their chosen order, topped up with the newest if fewer than 5 were picked
  const top = useMemo(() => {
    const picked = featured.map((k) => byKey[k]).filter(Boolean);
    if (picked.length) return picked;
    return list.slice(0, MAX);
  }, [featured, byKey, list]);
  const rest = useMemo(() => list.filter((b) => !top.includes(b)), [list, top]);

  const openPicker = () => { setDraft(featured.filter((k) => byKey[k])); setPicking(true); };
  const toggle = (k) => setDraft((d) => (d.includes(k) ? d.filter((x2) => x2 !== k) : d.length >= MAX ? (toast.info(`Pick up to ${MAX} — tap one to remove it first.`), d) : [...d, k]));
  const save = async () => {
    setSaving(true);
    const res = await readerAction('set_featured_badges', { keys: draft });
    setSaving(false);
    if (!res.ok) { toast.error(res.error || "Couldn't save your badges."); return; }
    setFeatured(res.featured || draft);
    setPicking(false);
    toast.success('Profile badges updated');
  };

  if (!list.length) return <Text style={styles.placeholder}>No badges earned yet.</Text>;

  return (
    <View>
      {isOwn && all ? (
        <Pressable onPress={openPicker} style={[x.pickBtn, { borderColor: palette.accent }]} accessibilityRole="button" accessibilityLabel={`Choose up to ${MAX} badges to show first`}>
          <FontAwesome5 name="star" size={11} color={palette.accent} solid />
          <Text style={[x.pickText, { color: palette.accent }]}>{featured.length ? 'Change my top 5' : `Choose ${MAX} to show`}</Text>
        </Pressable>
      ) : null}

      <View style={styles.badgeGrid}>
        {top.map((b, i) => <BadgeCell key={b.key} b={b} i={i} styles={styles} palette={palette} reduceMotion={reduceMotion} />)}
      </View>

      {rest.length ? (
        <>
          {showAll ? (
            <View style={styles.badgeGrid}>
              {rest.map((b, i) => <BadgeCell key={b.key} b={b} i={i + top.length} styles={styles} palette={palette} reduceMotion />)}
            </View>
          ) : null}
          <Pressable onPress={() => setShowAll((v) => !v)} style={x.more} accessibilityRole="button">
            <Text style={[x.moreText, { color: palette.accent }]}>{showAll ? 'Show less' : `See all ${list.length} badges`}</Text>
            <FontAwesome5 name={showAll ? 'chevron-up' : 'chevron-down'} size={10} color={palette.accent} />
          </Pressable>
        </>
      ) : null}

      <GelModal
        visible={picking}
        onClose={() => !saving && setPicking(false)}
        dismissable={!saving}
        variant="sheet"
        icon="star"
        title={`Your top ${MAX}`}
        subtitle={`Tap up to ${MAX} badges to show first on your profile (${draft.length}/${MAX}).`}
        scroll
        actions={[{ label: 'Save', icon: 'check', loading: saving, onPress: save }]}
      >
        <View style={styles.badgeGrid}>
          {list.map((b, i) => (
            <BadgeCell key={b.key} b={b} i={i} styles={styles} palette={palette} reduceMotion selected={draft.includes(b.key)} onPress={() => toggle(b.key)} />
          ))}
        </View>
      </GelModal>
    </View>
  );
}

const x = StyleSheet.create({
  check: { position: 'absolute', top: -4, right: -4, width: 18, height: 18, borderRadius: 9, alignItems: 'center', justifyContent: 'center' },
  sub: { opacity: 0.7, fontSize: 10, marginTop: 1 },
  pickBtn: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 2, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 6, marginBottom: 10 },
  pickText: { fontWeight: '900', fontSize: 12 },
  more: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10 },
  moreText: { fontWeight: '800', fontSize: 13 },
});
