// Share a profile as a card: the picture (rendered by the website, /api/profile-card) plus
// Save image · Post on X · Copy link · More. The link (app.sempaihq.com/profile/<id>) shows the
// wide card when posted on X, WhatsApp, Telegram…
import React, { useEffect, useState } from 'react';
import { View, Text, Image, Share, Linking, Platform, ActivityIndicator } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as FileSystem from 'expo-file-system';
import { GelModal, GelButton } from './gel/GelKit';
import { useTheme } from '../context/ThemeContext';
import { toast } from './Toast';
import { canSaveToGallery, saveToGallery } from '../services/chatNative';

const APP = 'https://app.sempaihq.com';
const CARD = 'https://www.sempaihq.com/api/profile-card';

/** Link + card image for a profile. `creator` uses the creator page address. */
export function profileShareTarget(userId, { creator = false } = {}) {
  return {
    url: `${APP}/${creator ? 'creator' : 'profile'}/${userId}`,
    card: `${CARD}?id=${userId}`,
  };
}

export default function ProfileCardSheet({ visible, onClose, userId, name, own = false, creator = false }) {
  const { colors, isDark } = useTheme();
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // A fresh card each time the sheet opens (names and counts change).
  const [stamp, setStamp] = useState(() => Date.now());
  useEffect(() => {
    if (visible) {
      setStamp(Date.now());
      setLoaded(false);
      setFailed(false);
    }
  }, [visible]);

  if (!userId) return null;
  const { url, card } = profileShareTarget(userId, { creator });
  const cardUrl = `${card}&t=${Math.floor(stamp / 600000)}`; // changes at most every 10 minutes
  const who = name || 'this profile';
  const text = own ? 'Find me on @HomeforSempai 📚' : `Check out ${who} on @HomeforSempai 📚`;

  const save = async () => {
    if (saving) return;
    if (Platform.OS === 'web') {
      try {
        window.open(cardUrl, '_blank', 'noopener');
      } catch {
        toast.error('Could not open the image');
      }
      return;
    }
    if (!canSaveToGallery()) {
      toast.info('Saving images needs the latest app from sempaihq.com/download — you can still share the link.');
      return;
    }
    setSaving(true);
    try {
      const file = `${FileSystem.cacheDirectory}sempai-card-${userId}.png`;
      const res = await FileSystem.downloadAsync(cardUrl, file);
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      if (await saveToGallery(res.uri)) toast.success('Card saved to your gallery');
      else toast.error('Allow photo access to save the card');
    } catch (e) {
      toast.error(`Could not save the card — ${e.message}`);
    } finally {
      setSaving(false);
    }
  };
  const postX = async () => {
    const intent = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
    try {
      if (Platform.OS === 'web') window.open(intent, '_blank', 'noopener');
      else await Linking.openURL(intent);
      onClose?.();
    } catch {
      toast.error('Could not open X');
    }
  };
  const copy = async () => {
    try {
      await Clipboard.setStringAsync(url);
      toast.success('Link copied');
    } catch { /* ignore */ }
  };
  const more = async () => {
    try {
      if (Platform.OS === 'web' && navigator.share) await navigator.share({ title: who, text, url });
      else await Share.share({ message: `${text}\n${url}`, url, title: who });
    } catch { /* cancelled */ }
  };

  return (
    <GelModal visible={visible} onClose={onClose} variant="sheet" title={own ? 'Your profile card' : 'Profile card'} subtitle={who}>
      <View style={{ alignItems: 'center', marginTop: 12 }}>
        <View
          style={{
            width: '72%', maxWidth: 320, aspectRatio: 1080 / 1350, borderRadius: 20, overflow: 'hidden',
            backgroundColor: isDark ? 'rgba(255,255,255,0.05)' : `rgba(${colors.accentRgb},0.06)`,
            borderWidth: 1, borderColor: isDark ? 'rgba(255,255,255,0.1)' : `rgba(${colors.accentRgb},0.15)`,
            alignItems: 'center', justifyContent: 'center',
          }}
        >
          {!failed ? (
            <Image
              source={{ uri: cardUrl }}
              style={{ position: 'absolute', width: '100%', height: '100%' }}
              resizeMode="cover"
              onLoad={() => setLoaded(true)}
              onError={() => setFailed(true)}
              accessibilityLabel={`Profile card for ${who}`}
            />
          ) : null}
          {!loaded && !failed ? <ActivityIndicator color={colors.accent} /> : null}
          {failed ? (
            <Text style={{ color: colors.textMuted, fontSize: 13, textAlign: 'center', paddingHorizontal: 16 }}>
              Couldn’t load the card. You can still share the link.
            </Text>
          ) : null}
        </View>
      </View>
      <Text style={{ color: colors.textMuted, fontSize: 12, marginTop: 8, textAlign: 'center' }} numberOfLines={1}>
        {url.replace('https://', '')}
      </Text>
      <GelButton
        label={saving ? 'Saving…' : Platform.OS === 'web' ? 'Open image' : 'Save image'}
        icon="download"
        onPress={save}
        disabled={saving || failed}
        style={{ marginTop: 14 }}
      />
      <GelButton label="Post on X" icon="twitter" variant="secondary" onPress={postX} style={{ marginTop: 10 }} />
      <View style={{ flexDirection: 'row', gap: 10, marginTop: 10 }}>
        <GelButton label="Copy link" icon="link" variant="secondary" onPress={copy} style={{ flex: 1 }} small />
        <GelButton label="More…" icon="share-alt" variant="secondary" onPress={more} style={{ flex: 1 }} small />
      </View>
    </GelModal>
  );
}
