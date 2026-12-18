import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, Modal, Image, ScrollView, ActivityIndicator, Animated, PanResponder,
  KeyboardAvoidingView, Platform, Linking, Share, StyleSheet, useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons, FontAwesome6 } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as Clipboard from 'expo-clipboard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Circle } from 'react-native-svg';
import {
  POST_MAX, MAX_IMAGES, createPost, addReply, deletePost, xShareUrl, postUrl, displayName,
} from '../../services/feed';
import { useFeed, toggleFollow, markRemoved, bumpReplies, rememberPosts } from '../../services/feedStore';
import { shrinkImage } from '../../utils/imageUpload';
import { toast } from '../Toast';
import { Avatar, Byline, RichText, ActionBar, DANGER_RED } from './FeedKit';

const ALSO_X_KEY = 'feed:alsoPostToX';

/* ── X's bottom sheet ─────────────────────────────────────────────────────── */
export function Sheet({ c, onClose, children }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const y = useRef(new Animated.Value(400)).current;
  useEffect(() => {
    Animated.timing(y, { toValue: 0, duration: 220, useNativeDriver: true }).start();
  }, [y]);
  const wide = width >= 700;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} onPress={onClose} accessibilityLabel="Close" />
      <View style={[u.sheetWrap, wide && { justifyContent: 'center', alignItems: 'center' }]} pointerEvents="box-none">
        <Animated.View
          style={[
            u.sheet,
            { backgroundColor: c.bg, paddingBottom: Math.max(insets.bottom, 12) + 8, transform: [{ translateY: wide ? 0 : y }] },
            wide && { width: 360, borderRadius: 16 },
            !c.isDark && { shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 12, elevation: 8 },
          ]}
        >
          {!wide ? <View style={[u.grab, { backgroundColor: c.isDark ? '#5B7083' : '#CFD9DE' }]} /> : null}
          {children}
          <Pressable onPress={onClose} style={({ pressed }) => [u.cancel, { borderColor: c.border, backgroundColor: pressed ? c.raised : 'transparent' }]} accessibilityRole="button">
            <Text style={{ color: c.text, fontSize: 16, fontWeight: '700' }}>Cancel</Text>
          </Pressable>
        </Animated.View>
      </View>
    </Modal>
  );
}

export function SheetItem({ c, icon, label, onPress, danger }) {
  return (
    <Pressable onPress={onPress} style={({ pressed, hovered }) => [u.sheetItem, (pressed || hovered) && { backgroundColor: c.raised }]} accessibilityRole="button">
      <View style={{ width: 24, alignItems: 'center' }}>{icon}</View>
      <Text style={{ color: danger ? DANGER_RED : c.text, fontSize: 16, fontWeight: '700', flexShrink: 1 }} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

/*
 * The ··· and share menus for a post. Returns [element, open(post, kind)].
 * onDeleted(post) lets the screen drop the post from its list.
 */
export function usePostMenu(c, { onDeleted } = {}) {
  const [menu, setMenu] = useState(null);
  const me = useFeed((s) => s.me?.id);
  const following = useFeed((s) => s.following);
  const close = () => setMenu(null);

  const remove = async (post) => {
    close();
    try {
      await deletePost(post.id);
      markRemoved(post.id);
      onDeleted?.(post);
      toast.success('Your post was deleted');
    } catch {
      toast.error("Couldn't delete the post.");
    }
  };
  const copyLink = async (post) => {
    close();
    try {
      await Clipboard.setStringAsync(postUrl(post.id));
      toast.success('Copied to clipboard');
    } catch {
      toast.error("Couldn't copy the link.");
    }
  };
  const toX = (post) => {
    close();
    Linking.openURL(xShareUrl(post.content || 'On Crazy Corner', postUrl(post.id))).catch(() => toast.error("Couldn't open X."));
  };
  const elsewhere = async (post) => {
    close();
    try {
      await Share.share({ message: `${post.content ? `${post.content}\n\n` : ''}${postUrl(post.id)}` });
    } catch {}
  };

  let element = null;
  if (menu) {
    const { post, kind } = menu;
    const author = post.author || { id: post.user_id };
    const isFollowing = !!following[post.user_id];
    element = (
      <Sheet c={c} onClose={close}>
        {kind === 'share' ? (
          <>
            <SheetItem c={c} icon={<Ionicons name="link-outline" size={21} color={c.text} />} label="Copy link" onPress={() => copyLink(post)} />
            <SheetItem c={c} icon={<FontAwesome6 name="x-twitter" brand size={18} color={c.text} />} label="Post to X" onPress={() => toX(post)} />
            <SheetItem c={c} icon={<Ionicons name="share-social-outline" size={21} color={c.text} />} label="Share via…" onPress={() => elsewhere(post)} />
          </>
        ) : (
          <>
            {post.user_id === me ? (
              <SheetItem c={c} danger icon={<Ionicons name="trash-outline" size={21} color={DANGER_RED} />} label="Delete" onPress={() => remove(post)} />
            ) : (
              <SheetItem
                c={c}
                icon={<Ionicons name={isFollowing ? 'person-remove-outline' : 'person-add-outline'} size={21} color={c.text} />}
                label={`${isFollowing ? 'Unfollow' : 'Follow'} @${displayName(author)}`}
                onPress={() => { close(); toggleFollow(author); }}
              />
            )}
            <SheetItem c={c} icon={<Ionicons name="link-outline" size={21} color={c.text} />} label="Copy link to post" onPress={() => copyLink(post)} />
          </>
        )}
      </Sheet>
    );
  }
  return [element, (post, kind = 'more') => setMenu({ post, kind })];
}

/* ── composer: new post, or a reply (replyTo = { post, reply? }) ─────────── */
export function Composer({ me, c, replyTo, onClose, onPosted }) {
  const insets = useSafeAreaInsets();
  const replying0 = replyTo?.reply?.author;
  const handle = replying0 ? displayName(replying0) : '';
  // Answering a reply: start with @their name so they know it is for them.
  const [text, setText] = useState(/^[A-Za-z0-9_]{2,30}$/.test(handle) && replying0.id !== me?.id ? `@${handle} ` : '');
  const [images, setImages] = useState([]);
  const [alsoX, setAlsoX] = useState(false);
  const [posting, setPosting] = useState(false);
  const replying = !!replyTo;
  const target = replyTo?.reply || replyTo?.post;

  useEffect(() => {
    if (!replying) AsyncStorage.getItem(ALSO_X_KEY).then((v) => setAlsoX(v === '1')).catch(() => {});
  }, [replying]);
  const flipX = () => {
    setAlsoX((v) => {
      AsyncStorage.setItem(ALSO_X_KEY, v ? '0' : '1').catch(() => {});
      return !v;
    });
  };

  const pick = async () => {
    if (images.length >= MAX_IMAGES) return;
    try {
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') { toast.info('Allow photo access to add pictures.'); return; }
      }
      const r = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        selectionLimit: MAX_IMAGES - images.length,
        quality: 1,
      });
      if (r.canceled || !r.assets?.length) return;
      const shrunk = [];
      for (const a of r.assets.slice(0, MAX_IMAGES - images.length)) shrunk.push(await shrinkImage(a));
      setImages((cur) => [...cur, ...shrunk].slice(0, MAX_IMAGES));
    } catch {
      toast.error("Couldn't add that picture.");
    }
  };

  const canPost = (text.trim().length > 0 || (!replying && images.length > 0)) && !posting && text.length <= POST_MAX;
  const submit = async () => {
    if (!canPost || !me?.id) return;
    setPosting(true);
    try {
      if (replying) {
        const r = await addReply(me.id, replyTo.post.id, text);
        bumpReplies(replyTo.post, 1);
        onPosted?.({ ...r, author: r.author || me });
        toast.success('Your reply was sent');
      } else {
        const post = await createPost(me.id, { content: text, images });
        const full = { ...post, author: post.author || me };
        rememberPosts([full]);
        onPosted?.(full);
        toast.success('Your post was sent');
        if (alsoX) Linking.openURL(xShareUrl(text.trim() || 'New on Crazy Corner', postUrl(post.id))).catch(() => {});
      }
    } catch (e) {
      toast.error(`Couldn't send — ${e?.message || 'check your connection.'}`);
      setPosting(false);
    }
  };

  const left = POST_MAX - text.length;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView style={{ flex: 1, backgroundColor: c.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[u.composeWrap]}>
          <View style={[u.composeBar, { paddingTop: (Platform.OS === 'web' ? 0 : insets.top) + 6 }]}>
            <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button"><Text style={{ color: c.text, fontSize: 16 }}>Cancel</Text></Pressable>
            <Pressable onPress={submit} disabled={!canPost} accessibilityRole="button" style={[u.pill, { backgroundColor: c.accent, opacity: canPost ? 1 : 0.5 }]}>
              {posting ? <ActivityIndicator color="#fff" size="small" /> : <Text style={u.pillText}>{replying ? 'Reply' : 'Post'}</Text>}
            </Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 16 }}>
            {replying ? (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ width: 40, alignItems: 'center' }}>
                  <Avatar user={target.author} size={40} />
                  <View style={{ width: 2, flex: 1, marginTop: 4, backgroundColor: c.border, minHeight: 16 }} />
                </View>
                <View style={{ flex: 1, minWidth: 0, paddingBottom: 14 }}>
                  <Byline user={target.author} time={target.created_at} c={c} />
                  <RichText text={target.content} c={c} numberOfLines={6} style={{ color: c.text, fontSize: 15, lineHeight: 20, marginTop: 1 }} />
                  <Text style={{ color: c.muted, fontSize: 15, marginTop: 12 }}>
                    Replying to <Text style={{ color: c.accent }}>@{displayName(target.author)}</Text>
                  </Text>
                </View>
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Avatar user={me} size={40} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <TextInput
                  value={text}
                  onChangeText={setText}
                  placeholder={replying ? 'Post your reply' : "What's happening?"}
                  placeholderTextColor={c.muted}
                  multiline
                  autoFocus
                  maxLength={POST_MAX + 40}
                  style={[u.composeInput, { color: c.text }]}
                />
                {images.length ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 8 }}>
                    {images.map((im, i) => (
                      <View key={im.uri}>
                        <Image source={{ uri: im.uri }} style={[u.thumb, { borderColor: c.border }]} />
                        <Pressable onPress={() => setImages((cur) => cur.filter((_, j) => j !== i))} style={u.thumbX} accessibilityRole="button" accessibilityLabel="Remove picture">
                          <Ionicons name="close" size={16} color="#fff" />
                        </Pressable>
                      </View>
                    ))}
                  </ScrollView>
                ) : null}
              </View>
            </View>
          </ScrollView>
          {!replying ? (
            <View style={[u.everyone, { borderBottomColor: c.border }]}>
              <Ionicons name="earth" size={15} color={c.accent} />
              <Text style={{ color: c.accent, fontSize: 14, fontWeight: '700' }}>Everyone can reply</Text>
            </View>
          ) : null}
          <View style={[u.toolbar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
            {!replying ? (
              <>
                <Pressable onPress={pick} disabled={images.length >= MAX_IMAGES} hitSlop={8} accessibilityRole="button" accessibilityLabel="Add pictures" style={{ opacity: images.length >= MAX_IMAGES ? 0.4 : 1 }}>
                  <Ionicons name="image-outline" size={22} color={c.accent} />
                </Pressable>
                <Pressable onPress={flipX} accessibilityRole="switch" accessibilityState={{ checked: alsoX }} style={[u.xChip, { borderColor: alsoX ? c.accent : c.border, backgroundColor: alsoX ? c.accentSoft : 'transparent' }]}>
                  <FontAwesome6 name="x-twitter" brand size={13} color={alsoX ? c.accent : c.muted} />
                  <Text style={{ color: alsoX ? c.accent : c.muted, fontSize: 13, fontWeight: '700' }}>{alsoX ? 'Also on X' : 'Post on X too'}</Text>
                </Pressable>
              </>
            ) : null}
            <View style={{ flex: 1 }} />
            {text.length ? <CharRing used={text.length} left={left} c={c} /> : null}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function CharRing({ used, left, c }) {
  const r = left <= 20 ? 13 : 10;
  const box = 30;
  const len = 2 * Math.PI * r;
  const pct = Math.min(1, used / POST_MAX);
  const color = left < 0 ? DANGER_RED : left <= 20 ? '#FFD400' : c.accent;
  return (
    <View style={{ width: box, height: box, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} style={StyleSheet.absoluteFill}>
        <Circle cx={box / 2} cy={box / 2} r={r} stroke={c.border} strokeWidth={2} fill="none" />
        {left > -10 ? (
          <Circle cx={box / 2} cy={box / 2} r={r} stroke={color} strokeWidth={2} fill="none" strokeDasharray={`${len} ${len}`} strokeDashoffset={len * (1 - pct)} strokeLinecap="round" transform={`rotate(-90 ${box / 2} ${box / 2})`} />
        ) : null}
      </Svg>
      {left <= 20 ? <Text style={{ color: left < 0 ? DANGER_RED : c.muted, fontSize: 12 }}>{left}</Text> : null}
    </View>
  );
}

/* ── full-screen pictures: swipe sideways, swipe down to close ─────────── */
export function Viewer({ urls, index, post, c, onClose, onReply, onShare }) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [at, setAt] = useState(index);
  const [chrome, setChrome] = useState(true);
  const dy = useRef(new Animated.Value(0)).current;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 12 && Math.abs(g.dy) > Math.abs(g.dx) * 1.5,
      onPanResponderMove: Animated.event([null, { dy }], { useNativeDriver: false }),
      onPanResponderRelease: (_, g) => {
        if (Math.abs(g.dy) > 120 || Math.abs(g.vy) > 1.2) {
          Animated.timing(dy, { toValue: g.dy > 0 ? height : -height, duration: 180, useNativeDriver: false }).start(onClose);
        } else {
          Animated.spring(dy, { toValue: 0, useNativeDriver: false }).start();
        }
      },
    }),
  ).current;
  const fade = dy.interpolate({ inputRange: [-300, 0, 300], outputRange: [0.2, 1, 0.2], extrapolate: 'clamp' });
  const dark = { ...c, isDark: true, bg: '#000', text: '#E7E9EA', muted: '#E7E9EA', border: '#2F3336', raised: '#16181C' };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: '#000', opacity: fade }]} />
      <Animated.View style={{ flex: 1, transform: [{ translateY: dy }] }} {...pan.panHandlers}>
        <ScrollView
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          contentOffset={{ x: index * width, y: 0 }}
          onMomentumScrollEnd={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / width))}
        >
          {urls.map((u2) => (
            <Pressable key={u2} onPress={() => setChrome((v) => !v)} style={{ width, height }}>
              <Image source={{ uri: u2 }} style={{ width, height }} resizeMode="contain" />
            </Pressable>
          ))}
        </ScrollView>
      </Animated.View>
      {chrome ? (
        <>
          <Pressable onPress={onClose} style={[u.viewerClose, { top: (Platform.OS === 'web' ? 0 : insets.top) + 10 }]} accessibilityRole="button" accessibilityLabel="Close">
            <Ionicons name="close" size={22} color="#fff" />
          </Pressable>
          {urls.length > 1 ? <Text style={[u.viewerCount, { top: (Platform.OS === 'web' ? 0 : insets.top) + 18 }]}>{at + 1} / {urls.length}</Text> : null}
          {post ? (
            <View style={[u.viewerBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
              <ActionBar post={post} c={dark} onReply={() => { onClose(); onReply?.(); }} onShare={() => { onClose(); onShare?.(); }} />
            </View>
          ) : null}
        </>
      ) : null}
    </Modal>
  );
}

const u = StyleSheet.create({
  sheetWrap: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingTop: 8, paddingHorizontal: 4, overflow: 'hidden' },
  grab: { width: 36, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 10 },
  sheetItem: { flexDirection: 'row', alignItems: 'center', gap: 14, height: 52, paddingHorizontal: 16 },
  cancel: { height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginTop: 12, marginHorizontal: 16 },
  composeWrap: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center' },
  composeBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingBottom: 8 },
  pill: { height: 34, minWidth: 68, paddingHorizontal: 16, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  pillText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  composeInput: { fontSize: 20, lineHeight: 26, minHeight: 110, textAlignVertical: 'top', paddingTop: 7, ...Platform.select({ web: { outlineStyle: 'none' } }) },
  thumb: { width: 110, height: 140, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth },
  thumbX: { position: 'absolute', top: 6, right: 6, width: 28, height: 28, borderRadius: 14, backgroundColor: 'rgba(15,20,25,0.75)', alignItems: 'center', justifyContent: 'center' },
  everyone: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 16, paddingTop: 10, minHeight: 50 },
  xChip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 30, paddingHorizontal: 12, borderRadius: 15, borderWidth: 1 },
  viewerClose: { position: 'absolute', left: 14, width: 36, height: 36, borderRadius: 18, backgroundColor: 'rgba(15,20,25,0.75)', alignItems: 'center', justifyContent: 'center' },
  viewerCount: { position: 'absolute', alignSelf: 'center', color: '#fff', fontSize: 15, fontWeight: '700' },
  viewerBar: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 16, paddingTop: 6, backgroundColor: 'rgba(0,0,0,0.6)' },
});
