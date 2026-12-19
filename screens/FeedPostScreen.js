import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, TextInput, Pressable, ScrollView, ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet,
} from 'react-native';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import {
  POST_MAX, fetchPost, fetchReplies, addReply, deleteReply, findUserByName, postImages, displayName, countQuotes, compactCount,
  reportContent, REPORT_REASONS,
} from '../services/feed';
import {
  useFeed, useLivePost, usePostState, startFeed, cachedPost, rememberPosts, loadMarks, loadReplyMarks, bumpReplies, requireSignIn,
  toggleMute, toggleBlock,
} from '../services/feedStore';
import {
  useFeedColors, Avatar, CreatorMark, RichText, MediaGrid, ActionBar, ReplyRow, FollowPill, QuoteCard, DANGER_RED,
} from '../components/feed/FeedKit';
import { Composer, Viewer, Sheet, SheetItem, usePostMenu } from '../components/feed/FeedUI';
import { toast } from '../components/Toast';

/*
 * One post with its replies, like a post's page on X: the post large, its
 * time, the actions, then the conversation (answers to answers hang under
 * them on a thread line). Reply from the bar at the bottom.
 */
export default function FeedPostScreen() {
  const navigation = useNavigation();
  const route = useRoute();
  const insets = useSafeAreaInsets();
  const c = useFeedColors();
  const top = Platform.OS === 'web' ? 0 : insets.top;
  const postId = route.params?.postId;

  const me = useFeed((s) => s.me);
  const removedHere = useFeed((s) => !!s.removed[postId]);
  const [basePost, setPost] = useState(() => cachedPost(postId));
  const post = useLivePost(basePost); // the newest copy (e.g. right after an edit)
  const [missing, setMissing] = useState(false);
  const [replies, setReplies] = useState(null);
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [replyTo, setReplyTo] = useState(null); // { post, reply } for answering a reply
  const [viewer, setViewer] = useState(null);
  const [replyMenu, setReplyMenu] = useState(null);
  const [quote, setQuote] = useState(null);
  const [quotes, setQuotes] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => { startFeed(); }, []);

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Feed'));
  const openProfile = useCallback((u) => u?.id && navigation.push('FeedProfile', { userId: u.id }), [navigation]);
  const openMention = useCallback(async (name) => {
    const u = await findUserByName(name).catch(() => null);
    if (u) openProfile(u);
    else toast.info(`No one goes by @${name} here.`);
  }, [openProfile]);

  // ── load the post and its replies ───────────────────────────────────────
  useEffect(() => {
    if (!postId) return undefined;
    let alive = true;
    fetchPost(postId)
      .then((p) => {
        if (!alive) return;
        if (!p) { setMissing(true); return; }
        rememberPosts([p]);
        setPost(p);
      })
      .catch(() => alive && !post && setMissing(true));
    countQuotes(postId).then((n) => alive && setQuotes(n)).catch(() => {});
    fetchReplies(postId)
      .then((r) => { if (alive) { setReplies(r); loadReplyMarks(r); } })
      .catch(() => alive && setReplies([]));
    return () => { alive = false; };
  }, [postId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (me?.id && postId) loadMarks([postId]);
  }, [me?.id, postId]);
  useEffect(() => {
    if (me?.id && replies?.length) loadReplyMarks(replies);
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (removedHere) back();
  }, [removedHere]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── replies arranged as conversations: each answer hangs under the reply it answers
  const muted = useFeed((s) => s.muted);
  const blocked = useFeed((s) => s.blocked);
  const rows = useMemo(() => {
    if (!replies) return [];
    // Replies from people I muted or blocked are left out, as on X.
    const replies2 = replies.filter((r) => !muted[r.user_id] && !blocked[r.user_id]);
    const byId = Object.fromEntries(replies2.map((r) => [r.id, r]));
    const rootOf = (r) => {
      let cur = r;
      for (let i = 0; i < 20 && cur.parent_comment_id && byId[cur.parent_comment_id]; i++) cur = byId[cur.parent_comment_id];
      return cur;
    };
    const kids = {};
    for (const r of replies2) if (r.parent_comment_id) kids[r.parent_comment_id] = (kids[r.parent_comment_id] || 0) + 1;
    const groups = new Map();
    for (const r of replies2) {
      const root = rootOf(r);
      if (!groups.has(root.id)) groups.set(root.id, []);
      groups.get(root.id).push(r);
    }
    const out = [];
    for (const list of groups.values()) {
      list.sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
      list.forEach((r, i) => {
        const parent = r.parent_comment_id && byId[r.parent_comment_id];
        out.push({
          reply: r,
          replyingTo: parent ? parent.author : null,
          lineAbove: i > 0,
          lineBelow: i < list.length - 1,
          childCount: kids[r.id] || 0,
        });
      });
    }
    return out;
  }, [replies, muted, blocked]);

  // ── reply from the bottom bar ───────────────────────────────────────────
  const send = async () => {
    if (!requireSignIn('reply') || !text.trim() || sending || !post) return;
    if (text.length > POST_MAX) { toast.info(`Replies can be up to ${POST_MAX} characters.`); return; }
    setSending(true);
    try {
      const r = await addReply(me.id, post.id, text);
      setReplies((cur) => [...(cur || []), { ...r, author: r.author || me }]);
      loadReplyMarks([r]);
      bumpReplies(post, 1);
      setText('');
      inputRef.current?.blur();
      toast.success('Your reply was sent');
    } catch (e) {
      toast.error(e?.message && !/fetch|network/i.test(e.message) ? e.message : "Couldn't send your reply.");
    }
    setSending(false);
  };

  const removeReply = async (r) => {
    setReplyMenu(null);
    try {
      await deleteReply(r.id);
      setReplies((cur) => cur.filter((x) => x.id !== r.id));
      bumpReplies(post, -1);
      toast.success('Your reply was deleted');
    } catch {
      toast.error("Couldn't delete the reply.");
    }
  };

  // Deleting this post sets `removedHere`, which takes us back (see above).
  const [menuEl, openMenu] = usePostMenu(c, { onQuote: (p) => requireSignIn('quote posts') && setQuote(p) });

  const when = post ? new Date(post.created_at) : null;
  const stamp = when
    ? `${when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · ${when.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })}`
    : '';

  return (
    <KeyboardAvoidingView style={[s.page, { backgroundColor: c.bg }]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={s.column}>
        <View style={[s.bar, { paddingTop: top, borderBottomColor: c.border, backgroundColor: c.bg }]}>
          <Pressable onPress={back} hitSlop={8} accessibilityRole="button" accessibilityLabel="Back" style={({ pressed, hovered }) => [s.backBtn, (pressed || hovered) && { backgroundColor: c.raised }]}>
            <Ionicons name="arrow-back" size={22} color={c.text} />
          </Pressable>
          <Text style={[s.barTitle, { color: c.text }]}>Post</Text>
        </View>

        {!post ? (
          <View style={s.center}>
            {missing ? (
              <>
                <Text style={[s.goneTitle, { color: c.text }]}>This post is gone</Text>
                <Text style={{ color: c.muted, fontSize: 15, textAlign: 'center' }}>It may have been deleted by the person who posted it.</Text>
              </>
            ) : <ActivityIndicator color={c.accent} size="large" />}
          </View>
        ) : (
          <>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 40 }}>
              <View style={s.focal}>
                <View style={s.focalHead}>
                  <Avatar user={post.author} size={40} onPress={() => openProfile(post.author)} />
                  <Pressable onPress={() => openProfile(post.author)} style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' }}>
                    <Text style={[s.focalName, { color: c.text }]} numberOfLines={1}>{displayName(post.author)}</Text>
                    <CreatorMark user={post.author} c={c} />
                  </Pressable>
                  <FollowPill user={post.author} c={c} small />
                  <Pressable onPress={() => openMenu(post, 'more')} hitSlop={8} accessibilityRole="button" accessibilityLabel="More options" style={s.moreBtn}>
                    <Ionicons name="ellipsis-horizontal" size={18} color={c.muted} />
                  </Pressable>
                </View>
                {post.content ? <RichText text={post.content} c={c} onMention={openMention} style={[s.bigText, { color: c.text }]} /> : null}
                <MediaGrid urls={postImages(post)} c={c} tall onOpen={(i) => setViewer({ urls: postImages(post), index: i })} />
                {post.quoted_post_id ? (
                  <QuoteCard quoted={post.quoted} missing={!post.quoted} c={c} onPress={post.quoted ? () => navigation.push('FeedPost', { postId: post.quoted.id }) : undefined} />
                ) : null}
                {post.edited_at ? (
                  <View style={s.editedRow}>
                    <Ionicons name="pencil" size={13} color={c.muted} />
                    <Text style={{ color: c.muted, fontSize: 14 }}>
                      Last edited {new Date(post.edited_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </Text>
                  </View>
                ) : null}
                <Text style={[s.stamp, { color: c.muted }]}>
                  {stamp}
                  {post.views_count ? (
                    <Text> · <Text style={{ color: c.text, fontWeight: '700' }}>{compactCount(post.views_count)}</Text> {post.views_count === 1 ? 'View' : 'Views'}</Text>
                  ) : null}
                </Text>
                <Engagements post={post} quotes={quotes} c={c} onOpen={(kind) => navigation.push('FeedList', { kind, postId: post.id })} />
                <View style={[s.focalActions, { borderColor: c.border }]}>
                  <ActionBar post={post} c={c} spread onReply={() => inputRef.current?.focus()} onShare={() => openMenu(post, 'share')} onRepost={(p) => openMenu(p, 'repost')} />
                </View>
                {post.reply_policy && post.reply_policy !== 'everyone' ? (
                  <View style={[s.policy, { borderBottomColor: c.border }]}>
                    <View style={[s.policyIcon, { backgroundColor: c.accent }]}>
                      <Ionicons name={post.reply_policy === 'following' ? 'people' : 'at'} size={14} color="#fff" />
                    </View>
                    <Text style={{ color: c.text, fontSize: 15, flex: 1 }}>
                      {post.reply_policy === 'following'
                        ? `Accounts @${displayName(post.author)} follows or mentioned can reply`
                        : `Only accounts @${displayName(post.author)} mentioned can reply`}
                    </Text>
                  </View>
                ) : null}
              </View>

              {replies == null ? (
                <ActivityIndicator style={{ marginTop: 28 }} color={c.accent} />
              ) : rows.length === 0 ? (
                <Text style={[s.noReplies, { color: c.muted }]}>No replies yet. Start the conversation.</Text>
              ) : (
                rows.map((row) => (
                  <ReplyRow
                    key={row.reply.id}
                    reply={row.reply}
                    c={c}
                    replyingTo={row.replyingTo}
                    childCount={row.childCount}
                    lineAbove={row.lineAbove}
                    lineBelow={row.lineBelow}
                    onAuthor={() => openProfile(row.reply.author)}
                    onMention={openMention}
                    onReply={() => requireSignIn('reply') && setReplyTo({ post, reply: row.reply })}
                    onMore={() => setReplyMenu({ reply: row.reply, step: 'menu' })}
                  />
                ))
              )}
            </ScrollView>

            <View style={[s.replyBar, { borderTopColor: c.border, paddingBottom: Math.max(insets.bottom, 8), backgroundColor: c.bg }]}>
              {focused ? (
                <Text style={[s.replyingTo, { color: c.muted }]} numberOfLines={1}>
                  Replying to <Text style={{ color: c.accent }}>@{displayName(post.author)}</Text>
                </Text>
              ) : null}
              <View style={s.replyRow}>
                {me ? <Avatar user={me} size={32} /> : null}
                <TextInput
                  ref={inputRef}
                  value={text}
                  onChangeText={setText}
                  onFocus={() => setFocused(true)}
                  onBlur={() => setFocused(false)}
                  placeholder={me ? 'Post your reply' : 'Sign in to reply'}
                  editable={!!me}
                  placeholderTextColor={c.muted}
                  multiline
                  maxLength={POST_MAX + 40}
                  style={[s.replyInput, { color: c.text }]}
                />
                {focused || text.trim() ? (
                  <Pressable
                    onPress={send}
                    disabled={!text.trim() || sending}
                    accessibilityRole="button"
                    style={[s.pill, { backgroundColor: c.accent, opacity: text.trim() && !sending ? 1 : 0.5 }]}
                  >
                    {sending ? <ActivityIndicator color="#fff" size="small" /> : <Text style={s.pillText}>Reply</Text>}
                  </Pressable>
                ) : null}
              </View>
            </View>
          </>
        )}
      </View>

      {replyTo ? (
        <Composer
          me={me}
          c={c}
          replyTo={replyTo}
          onClose={() => setReplyTo(null)}
          onPosted={(r) => {
            setReplyTo(null);
            setReplies((cur) => [...(cur || []), r]);
            loadReplyMarks([r]);
          }}
        />
      ) : null}
      {quote ? <Composer me={me} c={c} quote={quote} onClose={() => setQuote(null)} onPosted={() => { setQuote(null); setQuotes((n) => n + 1); }} /> : null}
      {viewer && post ? (
        <Viewer
          {...viewer}
          post={post}
          c={c}
          onClose={() => setViewer(null)}
          onReply={() => setTimeout(() => inputRef.current?.focus(), 250)}
          onShare={() => openMenu(post, 'share')}
        />
      ) : null}
      {replyMenu ? (
        <Sheet c={c} onClose={() => setReplyMenu(null)}>
          {replyMenu.step === 'report' ? (
            <>
              <Text style={{ color: c.text, fontSize: 20, fontWeight: '800', paddingHorizontal: 16, paddingBottom: 8 }}>What's wrong with this reply?</Text>
              {REPORT_REASONS.map((r) => (
                <SheetItem key={r} c={c} icon={<Ionicons name="flag-outline" size={21} color={c.text} />} label={r} onPress={async () => {
                  const target = replyMenu.reply;
                  setReplyMenu(null);
                  try { await reportContent(me.id, { reply: target, reason: r }); toast.success('Thanks — the team will look at this reply.'); } catch { toast.error("Couldn't send the report."); }
                }} />
              ))}
            </>
          ) : replyMenu.reply.user_id === me?.id ? (
            <SheetItem c={c} danger icon={<Ionicons name="trash-outline" size={21} color={DANGER_RED} />} label="Delete" onPress={() => removeReply(replyMenu.reply)} />
          ) : (
            <>
              <SheetItem c={c} icon={<Ionicons name="volume-mute-outline" size={21} color={c.text} />} label={`Mute @${displayName(replyMenu.reply.author)}`} onPress={() => { const a = replyMenu.reply.author || { id: replyMenu.reply.user_id }; setReplyMenu(null); toggleMute(a); }} />
              <SheetItem c={c} danger icon={<Ionicons name="ban-outline" size={21} color={DANGER_RED} />} label={`Block @${displayName(replyMenu.reply.author)}`} onPress={() => { const a = replyMenu.reply.author || { id: replyMenu.reply.user_id }; setReplyMenu(null); toggleBlock(a); }} />
              <SheetItem c={c} icon={<Ionicons name="flag-outline" size={21} color={c.text} />} label="Report reply" onPress={() => (requireSignIn('report replies') ? setReplyMenu({ ...replyMenu, step: 'report' }) : setReplyMenu(null))} />
            </>
          )}
        </Sheet>
      ) : null}
      {menuEl}
    </KeyboardAvoidingView>
  );
}

/** "12 Reposts · 3 Quotes · 40 Likes" — each opens who did it (X's post engagements). */
function Engagements({ post, quotes, c, onOpen }) {
  const st = usePostState(post);
  const items = [['reposts', st.reposts, 'Repost'], ['quotes', quotes, 'Quote'], ['likes', st.likes, 'Like']].filter(([, n]) => n > 0);
  if (!items.length) return null;
  return (
    <View style={[s.engage, { borderTopColor: c.border }]}>
      {items.map(([kind, n, word]) => (
        <Pressable key={kind} onPress={() => onOpen(kind)} hitSlop={6} accessibilityRole="button">
          <Text style={{ color: c.muted, fontSize: 15 }}><Text style={{ color: c.text, fontWeight: '700' }}>{compactCount(n)}</Text> {n === 1 ? word : `${word}s`}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const s = StyleSheet.create({
  page: Platform.OS === 'web' ? { ...StyleSheet.absoluteFillObject } : { flex: 1 },
  column: { flex: 1, width: '100%', maxWidth: 600, alignSelf: 'center' },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  backBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', marginVertical: 6 },
  barTitle: { fontSize: 20, fontWeight: '700', marginLeft: 20 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  goneTitle: { fontSize: 22, fontWeight: '800' },
  focal: { paddingHorizontal: 16, paddingTop: 12 },
  focalHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  focalName: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  moreBtn: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
  bigText: { fontSize: 17, lineHeight: 24, marginTop: 12 },
  stamp: { fontSize: 15, marginTop: 16, marginBottom: 14 },
  editedRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 12 },
  engage: { flexDirection: 'row', gap: 20, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 12 },
  policy: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  policyIcon: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  focalActions: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 2 },
  noReplies: { textAlign: 'center', marginTop: 32, fontSize: 15, paddingHorizontal: 32 },
  replyBar: { paddingHorizontal: 16, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  replyingTo: { fontSize: 14, marginLeft: 42, marginBottom: 4 },
  replyRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  replyInput: { flex: 1, minHeight: 40, maxHeight: 120, fontSize: 16, paddingVertical: 9, ...Platform.select({ web: { outlineStyle: 'none' } }) },
  pill: { height: 34, minWidth: 68, paddingHorizontal: 16, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  pillText: { color: '#fff', fontWeight: '700', fontSize: 15 },
});
