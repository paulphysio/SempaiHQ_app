import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { FontAwesome5 } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../../context/ThemeContext';
import GelOrb from '../nav/GelOrb';
import { toast } from '../Toast';
import { saveDraft, loadDraft, loadWriterPrefs, saveWriterPrefs, timeSince } from '../../services/drafts';
import { gelAlert } from '../gel/GelAlert';
import RichPage from './RichPage';
import { toEditorHtml, fromEditorLines, plainText, chapterBlocks, mapTextOutsideTags, isRichText } from '../../utils/richText';

/*
 * Writing Studio — a full-screen, offline-first chapter editor that formats like a word processor.
 *
 *  · what you see is what readers get: bold, italic, underline, strikethrough, superscript/subscript,
 *    headings, quotes, alignment, bullets/numbers, text colour, highlight, text size, scene breaks
 *  · a Word-style ribbon: tabs (Home · Paragraph · Insert · Style · Tools); the "Aa" button opens the
 *    full ribbon with every tool labelled, so nothing is squeezed — closed, a compact bar stays handy
 *  · undo / redo, find & replace, tidy (smart quotes, dashes, ellipses, spacing), paste, copy
 *  · live words / paragraphs / reading time + word goal, text size remembered
 *  · autosaves a draft to the device every ~1s — survives offline, crashes and closing the app
 *
 * Stored as one paragraph per line with simple formatting tags (utils/richText) — old plain chapters
 * open and save exactly as before until a format is used.
 */

const HISTORY_GOALS = [500, 1000, 2000, 3000, 5000];
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const countWords = (t) => (t.trim() ? t.trim().split(/\s+/).length : 0);

/** Smart typography + whitespace clean-up (plain chapters). */
export const tidyText = (text) =>
  text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]+/gm, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\.{3}/g, '…')
    .replace(/ ?-{2,} ?/g, ' — ')
    .replace(/(^|[\s([{—-])"/g, '$1“')
    .replace(/"/g, '”')
    .replace(/(^|[\s([{—-])'/g, '$1‘')
    .replace(/'/g, '’')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Typography only (formatted chapters: applied to the words, never to the tags or the spacing around them). */
const tidyWords = (s) =>
  s
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\.{3}/g, '…')
    .replace(/ ?-{2,} ?/g, ' — ')
    .replace(/(^|[\s([{—-])"/g, '$1“')
    .replace(/"/g, '”')
    .replace(/(^|[\s([{—-])'/g, '$1‘')
    .replace(/'/g, '’');

// Colours that read well on both the dark and the light reader.
const TEXT_COLORS = [
  { label: 'Default', value: '' },
  { label: 'Orange', value: '#F36316' },
  { label: 'Red', value: '#E5484D' },
  { label: 'Pink', value: '#E54D9A' },
  { label: 'Purple', value: '#8E5BE8' },
  { label: 'Blue', value: '#3B82F6' },
  { label: 'Teal', value: '#14A3A3' },
  { label: 'Green', value: '#22A06B' },
  { label: 'Gold', value: '#D4A017' },
  { label: 'Grey', value: '#8A8F98' },
];
const HIGHLIGHTS = [
  { label: 'None', value: '' },
  { label: 'Yellow', value: '#FFE58A' },
  { label: 'Green', value: '#B8F2C9' },
  { label: 'Blue', value: '#BFDBFE' },
  { label: 'Pink', value: '#FBCFE8' },
  { label: 'Orange', value: '#FED7AA' },
];
const SIZES = [
  { label: 'Small', value: 2 },
  { label: 'Normal', value: 3 },
  { label: 'Large', value: 4 },
  { label: 'Huge', value: 5 },
];
const TABS = ['Home', 'Paragraph', 'Insert', 'Style', 'Tools'];

/** A labelled ribbon button (icon or glyph + caption), Word-style. */
const RibbonButton = ({ icon, glyph, glyphStyle, label, onPress, active, disabled, colors, styles }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    style={({ pressed }) => [
      styles.rbtn,
      active && { backgroundColor: colors.accentSoft, borderColor: colors.accent },
      pressed && { transform: [{ scale: 0.94 }] },
      disabled && { opacity: 0.35 },
    ]}
    accessibilityRole="button"
    accessibilityState={{ selected: !!active, disabled: !!disabled }}
    accessibilityLabel={label}
  >
    {icon ? <FontAwesome5 name={icon} size={15} color={active ? colors.accent : colors.textPrimary} solid /> : null}
    {glyph ? <Text style={[styles.rglyph, { color: active ? colors.accent : colors.textPrimary }, glyphStyle]}>{glyph}</Text> : null}
    <Text style={[styles.rlabel, active && { color: colors.accent }]} numberOfLines={1}>{label}</Text>
  </Pressable>
);

/** A small round button for the compact bar. */
const BarButton = ({ icon, glyph, glyphStyle, label, onPress, active, disabled, colors, styles }) => (
  <Pressable
    onPress={onPress}
    disabled={disabled}
    hitSlop={4}
    style={({ pressed }) => [
      styles.tool,
      active && { backgroundColor: colors.accentSoft, borderColor: colors.accent },
      pressed && { transform: [{ scale: 0.92 }] },
      disabled && { opacity: 0.35 },
    ]}
    accessibilityRole="button"
    accessibilityLabel={label}
  >
    {icon ? <FontAwesome5 name={icon} size={14} color={active ? colors.accent : colors.textPrimary} solid /> : null}
    {glyph ? <Text style={[styles.toolGlyph, { color: active ? colors.accent : colors.textPrimary }, glyphStyle]}>{glyph}</Text> : null}
  </Pressable>
);

const Swatch = ({ color, label, onPress, colors, styles, none }) => (
  <Pressable onPress={onPress} style={styles.swatchWrap} accessibilityRole="button" accessibilityLabel={label}>
    <View style={[styles.swatch, { backgroundColor: none ? colors.bgCard : color, borderColor: colors.borderStrong }]}>
      {none ? <FontAwesome5 name="ban" size={12} color={colors.textMuted} /> : null}
    </View>
    <Text style={styles.swatchLabel} numberOfLines={1}>{label}</Text>
  </Pressable>
);

const ChapterEditor = ({
  visible,
  onClose,
  onDone,
  heading = 'New chapter',
  initialTitle = '',
  initialContent = '',
  draftKey,
}) => {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(colors, isDark), [colors, isDark]);

  const [title, setTitle] = useState(initialTitle);
  const [text, setText] = useState(initialContent); // the chapter, in the stored format
  const [prefs, setPrefs] = useState({ fontSize: 17, goal: 2000 });
  const [savedAt, setSavedAt] = useState(null);
  const [synced, setSynced] = useState(false); // the last save reached the writer's account
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [goalOpen, setGoalOpen] = useState(false);
  const [ribbonOpen, setRibbonOpen] = useState(false);
  const [tab, setTab] = useState('Home');
  const [fmt, setFmt] = useState({}); // formatting at the cursor (from the page)
  const [, forceTick] = useState(0);

  const pageRef = useRef(null);
  const saveTimer = useRef(null);
  const latest = useRef({ title: initialTitle, text: initialContent });
  latest.current = { title, text };
  const initialHtml = useMemo(() => toEditorHtml(initialContent), [initialContent, visible]);

  const loadIntoPage = useCallback((content) => {
    setText(content);
    pageRef.current?.setHtml(toEditorHtml(content));
  }, []);

  /* ── open: reset, then offer an unsaved draft if there is one ── */
  useEffect(() => {
    if (!visible) return undefined;
    let alive = true;
    setTitle(initialTitle);
    setText(initialContent);
    setFindOpen(false);
    setRibbonOpen(false);
    setSavedAt(null);
    setSynced(false);
    loadWriterPrefs().then((p) => alive && setPrefs(p));

    if (draftKey) {
      loadDraft(draftKey).then((draft) => {
        if (!alive || !draft) return;
        const same = draft.content === initialContent && draft.title === initialTitle;
        if (same) {
          setSavedAt(draft.updatedAt);
          setSynced(!!draft.fromAccount);
          return;
        }
        const restore = () => {
          setTitle(draft.title || initialTitle);
          loadIntoPage(draft.content || '');
          setSavedAt(draft.updatedAt);
          setSynced(!!draft.fromAccount);
          toast.success(`Draft restored — saved ${timeSince(draft.updatedAt)}${draft.fromAccount ? ' (from your account)' : ''}`);
        };
        if (!initialContent.trim() && !initialTitle.trim()) restore();
        else
          gelAlert('Unsaved draft found', `You have a newer draft ${draft.fromAccount ? 'saved to your account' : 'on this device'} (${timeSince(draft.updatedAt)}). Restore it?`, [
            { text: 'Keep current', style: 'cancel' },
            { text: 'Restore draft', onPress: restore },
          ]);
      });
    }
    const tick = setInterval(() => forceTick((n) => n + 1), 15000);
    return () => {
      alive = false;
      clearInterval(tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  /* ── autosave to the device ── */
  const flushSave = useCallback(async () => {
    clearTimeout(saveTimer.current);
    if (!draftKey) return;
    const d = await saveDraft(draftKey, { title: latest.current.title, content: latest.current.text });
    if (d) {
      setSavedAt(d.updatedAt);
      setSynced(!!d.synced);
    }
  }, [draftKey]);

  useEffect(() => {
    if (!visible || !draftKey) return undefined;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flushSave, 1000);
    return () => clearTimeout(saveTimer.current);
  }, [title, text, visible, draftKey, flushSave]);

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  /* ── formatting commands ── */
  const run = (cmd, value) => pageRef.current?.run(cmd, value);
  const insert = (snippet) => run('text', snippet);

  const paste = async () => {
    try {
      const clip = await Clipboard.getStringAsync();
      if (!clip) {
        toast.info('Clipboard is empty');
        return;
      }
      insert(clip.replace(/\r\n?/g, '\n'));
    } catch {
      toast.error('Could not read the clipboard');
    }
  };

  const copyAll = async () => {
    try {
      await Clipboard.setStringAsync(plainText(latest.current.text));
      toast.success('Chapter copied');
    } catch {
      toast.error('Could not copy');
    }
  };

  const tidy = () => {
    const cur = latest.current.text;
    const next = isRichText(cur) ? mapTextOutsideTags(cur, tidyWords) : tidyText(cur);
    if (next === cur) {
      toast.info('Already tidy ✨');
      return;
    }
    loadIntoPage(next);
    toast.success('Tidied — smart quotes, dashes and spacing fixed');
  };

  /* ── find & replace ── */
  const plain = useMemo(() => plainText(text), [text]);
  const matches = useMemo(() => {
    if (!findQuery) return 0;
    const m = plain.match(new RegExp(escapeRe(findQuery), 'gi'));
    return m ? m.length : 0;
  }, [plain, findQuery]);
  const findNext = () => { if (findQuery && matches) pageRef.current?.find(findQuery); };
  const replaceOne = () => {
    if (!findQuery || !matches) return;
    pageRef.current?.replaceSelection(findQuery, replaceWith);
    setTimeout(findNext, 120);
  };
  const replaceAll = () => {
    if (!findQuery || !matches) return;
    const n = matches;
    const re = new RegExp(escapeRe(findQuery), 'gi');
    loadIntoPage(mapTextOutsideTags(latest.current.text, (s) => s.replace(re, replaceWith)));
    toast.success(`Replaced ${n} match${n === 1 ? '' : 'es'}`);
  };

  /* ── prefs ── */
  const setFont = (delta) => {
    const next = { ...prefs, fontSize: Math.max(13, Math.min(26, prefs.fontSize + delta)) };
    setPrefs(next);
    saveWriterPrefs(next);
  };
  const setGoal = (goal) => {
    const next = { ...prefs, goal };
    setPrefs(next);
    saveWriterPrefs(next);
    setGoalOpen(false);
  };

  /* ── close / done ── */
  const done = async () => {
    if (!plainText(latest.current.text).trim()) {
      toast.error('Write something first');
      return;
    }
    await flushSave();
    onDone?.({ title: latest.current.title.trim(), content: latest.current.text.replace(/\s+$/, '') });
  };
  const close = async () => {
    await flushSave();
    onClose?.();
  };

  /* ── stats ── */
  const words = countWords(plain);
  const paragraphs = useMemo(() => chapterBlocks(text).length, [text]);
  const minutes = Math.max(1, Math.round(words / 230));
  const goalPct = Math.min(1, prefs.goal ? words / prefs.goal : 0);

  const P = { colors, styles };
  const align = fmt.align || 'left';
  const block = fmt.block || 'p';

  const ribbon = {
    Home: (
      <>
        <RibbonButton {...P} glyph="B" glyphStyle={{ fontWeight: '900' }} label="Bold" active={fmt.b} onPress={() => run('bold')} />
        <RibbonButton {...P} glyph="I" glyphStyle={{ fontStyle: 'italic', fontWeight: '700' }} label="Italic" active={fmt.i} onPress={() => run('italic')} />
        <RibbonButton {...P} glyph="U" glyphStyle={{ textDecorationLine: 'underline', fontWeight: '700' }} label="Underline" active={fmt.u} onPress={() => run('underline')} />
        <RibbonButton {...P} glyph="S" glyphStyle={{ textDecorationLine: 'line-through', fontWeight: '700' }} label="Strike" active={fmt.s} onPress={() => run('strike')} />
        <RibbonButton {...P} glyph="x²" label="Superscript" active={fmt.sup} onPress={() => run('sup')} />
        <RibbonButton {...P} glyph="x₂" label="Subscript" active={fmt.sub} onPress={() => run('sub')} />
        <RibbonButton {...P} icon="remove-format" label="Clear" onPress={() => run('clear')} />
        <RibbonButton {...P} icon="undo" label="Undo" disabled={fmt.canUndo === false} onPress={() => run('undo')} />
        <RibbonButton {...P} icon="redo" label="Redo" disabled={fmt.canRedo === false} onPress={() => run('redo')} />
      </>
    ),
    Paragraph: (
      <>
        <RibbonButton {...P} icon="paragraph" label="Normal" active={block === 'p'} onPress={() => run('block', 'p')} />
        <RibbonButton {...P} glyph="H" glyphStyle={{ fontWeight: '900', fontSize: 18 }} label="Heading" active={block === 'h2'} onPress={() => run('block', 'h2')} />
        <RibbonButton {...P} glyph="H" glyphStyle={{ fontWeight: '800', fontSize: 14 }} label="Subheading" active={block === 'h3'} onPress={() => run('block', 'h3')} />
        <RibbonButton {...P} icon="quote-left" label="Quote" active={block === 'blockquote'} onPress={() => run('block', block === 'blockquote' ? 'p' : 'blockquote')} />
        <RibbonButton {...P} icon="align-left" label="Left" active={align === 'left'} onPress={() => run('align', 'left')} />
        <RibbonButton {...P} icon="align-center" label="Center" active={align === 'center'} onPress={() => run('align', 'center')} />
        <RibbonButton {...P} icon="align-right" label="Right" active={align === 'right'} onPress={() => run('align', 'right')} />
        <RibbonButton {...P} icon="align-justify" label="Justify" active={align === 'justify'} onPress={() => run('align', 'justify')} />
        <RibbonButton {...P} icon="list-ul" label="Bullet" onPress={() => run('bullet')} />
        <RibbonButton {...P} icon="list-ol" label="Number" onPress={() => run('number')} />
      </>
    ),
    Insert: (
      <>
        <RibbonButton {...P} glyph="✦" label="Scene break" onPress={() => run('sceneBreak')} />
        <RibbonButton {...P} glyph="“" label="Open quote" onPress={() => insert('“')} />
        <RibbonButton {...P} glyph="”" label="Close quote" onPress={() => insert('”')} />
        <RibbonButton {...P} glyph="‘" label="Open single" onPress={() => insert('‘')} />
        <RibbonButton {...P} glyph="’" label="Close single" onPress={() => insert('’')} />
        <RibbonButton {...P} glyph="—" label="Em dash" onPress={() => insert('—')} />
        <RibbonButton {...P} glyph="…" label="Ellipsis" onPress={() => insert('…')} />
        <RibbonButton {...P} glyph="•" label="Bullet dot" onPress={() => insert('• ')} />
        <RibbonButton {...P} icon="paste" label="Paste" onPress={paste} />
      </>
    ),
    Style: (
      <View style={{ width: '100%' }}>
        <Text style={styles.groupLabel}>TEXT COLOUR</Text>
        <View style={styles.swatchRow}>
          {TEXT_COLORS.map((c) => (
            <Swatch key={c.label} {...P} color={c.value} none={!c.value} label={c.label} onPress={() => run('color', c.value)} />
          ))}
        </View>
        <Text style={styles.groupLabel}>HIGHLIGHT</Text>
        <View style={styles.swatchRow}>
          {HIGHLIGHTS.map((c) => (
            <Swatch key={c.label} {...P} color={c.value} none={!c.value} label={c.label} onPress={() => run('highlight', c.value)} />
          ))}
        </View>
        <Text style={styles.groupLabel}>TEXT SIZE</Text>
        <View style={styles.ribbonGrid}>
          {SIZES.map((z) => (
            <RibbonButton key={z.label} {...P} glyph="A" glyphStyle={{ fontSize: 10 + z.value * 3, fontWeight: '800' }} label={z.label} onPress={() => run('size', z.value)} />
          ))}
        </View>
      </View>
    ),
    Tools: (
      <>
        <RibbonButton {...P} icon="search" label="Find" active={findOpen} onPress={() => setFindOpen((v) => !v)} />
        <RibbonButton {...P} icon="magic" label="Tidy" onPress={tidy} />
        <RibbonButton {...P} icon="copy" label="Copy all" onPress={copyAll} />
        <RibbonButton {...P} glyph="A−" label="View smaller" onPress={() => setFont(-1)} />
        <RibbonButton {...P} glyph="A+" label="View larger" onPress={() => setFont(1)} />
        <RibbonButton {...P} icon="bullseye" label="Word goal" active={goalOpen} onPress={() => setGoalOpen((v) => !v)} />
      </>
    ),
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={close} statusBarTranslucent>
      <View style={[styles.root, { paddingTop: insets.top }]}>
        <LinearGradient
          pointerEvents="none"
          colors={[`rgba(${colors.accentRgb},${isDark ? 0.12 : 0.06})`, 'rgba(0,0,0,0)']}
          style={styles.glow}
        />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          {/* top bar */}
          <View style={styles.bar}>
            <GelOrb icon="times" size={38} onPress={close} label="Close editor (your draft is kept)" breathe={false} />
            <View style={styles.barText}>
              <Text style={styles.barEyebrow}>WRITING STUDIO</Text>
              <View style={styles.savedRow}>
                <View style={[styles.savedDot, { backgroundColor: savedAt ? colors.success : colors.textFaint }]} />
                <Text style={styles.savedText} numberOfLines={1}>
                  {savedAt
                    ? `${synced ? 'Saved to your account' : 'Saved on this phone'} · ${timeSince(savedAt)}`
                    : 'Autosaves to your account'}
                </Text>
              </View>
            </View>
            <Pressable onPress={done} style={({ pressed }) => [styles.doneBtn, pressed && { transform: [{ scale: 0.96 }] }]} accessibilityRole="button" accessibilityLabel="Done, use this chapter">
              <LinearGradient colors={[colors.accentHi, colors.accent, colors.accentDeep]} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }} style={styles.doneFill}>
                <FontAwesome5 name="check" size={12} color="#FFFFFF" />
                <Text style={styles.doneText}>Done</Text>
              </LinearGradient>
            </Pressable>
          </View>

          {/* page */}
          <View style={styles.page}>
            <Text style={styles.heading}>{heading.toUpperCase()}</Text>
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder="Chapter title"
              placeholderTextColor={colors.textMuted}
              selectionColor={colors.accent}
              style={styles.titleInput}
              maxLength={150}
              returnKeyType="next"
              onSubmitEditing={() => pageRef.current?.focus()}
              blurOnSubmit={false}
            />
            <View style={styles.rule} />
            {visible ? (
              <RichPage
                ref={pageRef}
                initialHtml={initialHtml}
                colors={colors}
                fontSize={prefs.fontSize}
                placeholder={'Once upon a time…\n\nUse Aa for bold, headings, colours and more — readers see exactly this.'}
                onChange={(lines) => setText(fromEditorLines(lines))}
                onState={setFmt}
              />
            ) : null}
          </View>

          {/* stats + goal */}
          <View style={styles.stats}>
            <Text style={styles.statText}>
              <Text style={styles.statStrong}>{words.toLocaleString()}</Text> words · {plain.length.toLocaleString()} chars · {paragraphs} ¶ · {minutes} min
            </Text>
            <Pressable onPress={() => setGoalOpen((v) => !v)} hitSlop={8} style={styles.goal} accessibilityRole="button" accessibilityLabel={`Word goal ${prefs.goal}. Tap to change`}>
              <View style={[styles.goalTrack, { backgroundColor: colors.border }]}>
                <View style={[styles.goalFill, { width: `${goalPct * 100}%`, backgroundColor: goalPct >= 1 ? colors.success : colors.accent }]} />
              </View>
              <Text style={[styles.goalText, goalPct >= 1 && { color: colors.success }]}>
                {goalPct >= 1 ? 'Goal met' : `${prefs.goal.toLocaleString()} goal`}
              </Text>
            </Pressable>
          </View>
          {goalOpen ? (
            <View style={styles.goalRow}>
              {HISTORY_GOALS.map((g) => (
                <Pressable key={g} onPress={() => setGoal(g)} style={[styles.goalChip, prefs.goal === g && { borderColor: colors.accent, backgroundColor: colors.accentSoft }]}>
                  <Text style={[styles.goalChipText, prefs.goal === g && { color: colors.accent }]}>{g.toLocaleString()}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}

          {/* find & replace */}
          {findOpen ? (
            <View style={styles.findPanel}>
              <View style={styles.findRow}>
                <View style={styles.findField}>
                  <FontAwesome5 name="search" size={11} color={colors.textMuted} />
                  <TextInput
                    value={findQuery}
                    onChangeText={setFindQuery}
                    placeholder="Find"
                    placeholderTextColor={colors.textMuted}
                    style={styles.findInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                    returnKeyType="search"
                    onSubmitEditing={findNext}
                  />
                  <Text style={styles.findCount}>{findQuery ? matches : ''}</Text>
                </View>
                <Pressable onPress={findNext} disabled={!matches} style={[styles.findBtn, !matches && { opacity: 0.4 }]} accessibilityRole="button" accessibilityLabel="Next match">
                  <FontAwesome5 name="arrow-down" size={12} color={colors.textPrimary} />
                </Pressable>
              </View>
              <View style={styles.findRow}>
                <View style={styles.findField}>
                  <FontAwesome5 name="exchange-alt" size={11} color={colors.textMuted} />
                  <TextInput
                    value={replaceWith}
                    onChangeText={setReplaceWith}
                    placeholder="Replace with"
                    placeholderTextColor={colors.textMuted}
                    style={styles.findInput}
                    autoCapitalize="none"
                    autoCorrect={false}
                  />
                </View>
                <Pressable onPress={replaceOne} disabled={!matches} style={[styles.findTextBtn, !matches && { opacity: 0.4 }]}>
                  <Text style={styles.findTextBtnLabel}>Replace</Text>
                </Pressable>
                <Pressable onPress={replaceAll} disabled={!matches} style={[styles.findTextBtn, { backgroundColor: colors.accent, borderColor: colors.accent }, !matches && { opacity: 0.4 }]}>
                  <Text style={[styles.findTextBtnLabel, { color: '#FFFFFF' }]}>All</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {/* ribbon (rides above the keyboard) */}
          <View style={[styles.toolbarWrap, { paddingBottom: Math.max(insets.bottom, 8) }]}>
            {ribbonOpen ? (
              <View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.tabs}>
                  {TABS.map((t) => (
                    <Pressable key={t} onPress={() => setTab(t)} style={[styles.tabBtn, tab === t && styles.tabBtnOn]} accessibilityRole="tab" accessibilityState={{ selected: tab === t }}>
                      <Text style={[styles.tabText, tab === t && { color: colors.accent }]}>{t}</Text>
                    </Pressable>
                  ))}
                  <Pressable onPress={() => setRibbonOpen(false)} style={styles.tabClose} accessibilityRole="button" accessibilityLabel="Close the ribbon">
                    <FontAwesome5 name="chevron-down" size={12} color={colors.textMuted} />
                  </Pressable>
                </ScrollView>
                <ScrollView style={{ maxHeight: 230 }} keyboardShouldPersistTaps="always" contentContainerStyle={styles.ribbonGrid}>
                  {ribbon[tab]}
                </ScrollView>
              </View>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={styles.toolbar}>
                <Pressable onPress={() => setRibbonOpen(true)} style={[styles.tool, styles.aaBtn]} accessibilityRole="button" accessibilityLabel="Open all formatting tools">
                  <Text style={styles.aaText}>Aa</Text>
                  <FontAwesome5 name="chevron-up" size={10} color="#FFFFFF" />
                </Pressable>
                <BarButton {...P} icon="undo" label="Undo" disabled={fmt.canUndo === false} onPress={() => run('undo')} />
                <BarButton {...P} icon="redo" label="Redo" disabled={fmt.canRedo === false} onPress={() => run('redo')} />
                <View style={styles.sep} />
                <BarButton {...P} glyph="B" glyphStyle={{ fontWeight: '900' }} label="Bold" active={fmt.b} onPress={() => run('bold')} />
                <BarButton {...P} glyph="I" glyphStyle={{ fontStyle: 'italic' }} label="Italic" active={fmt.i} onPress={() => run('italic')} />
                <BarButton {...P} glyph="U" glyphStyle={{ textDecorationLine: 'underline' }} label="Underline" active={fmt.u} onPress={() => run('underline')} />
                <BarButton {...P} glyph="H" label="Heading" active={block === 'h2'} onPress={() => run('block', block === 'h2' ? 'p' : 'h2')} />
                <BarButton {...P} glyph="✦" label="Scene break" onPress={() => run('sceneBreak')} />
                <BarButton {...P} icon="search" label="Find and replace" active={findOpen} onPress={() => setFindOpen((v) => !v)} />
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
};

const makeStyles = (c, isDark) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: c.bg },
    glow: { position: 'absolute', top: 0, left: 0, right: 0, height: 260 },

    bar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
    barText: { flex: 1 },
    barEyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 2, color: c.accent },
    savedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 },
    savedDot: { width: 7, height: 7, borderRadius: 4 },
    savedText: { flex: 1, fontSize: 12, fontWeight: '600', color: c.textMuted },
    doneBtn: { height: 38, borderRadius: 19, overflow: 'hidden' },
    doneFill: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16 },
    doneText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800' },

    page: { flex: 1, paddingHorizontal: 22, paddingTop: 6 },
    heading: { fontSize: 11, fontWeight: '800', letterSpacing: 2, color: c.textMuted },
    titleInput: { fontFamily: 'Yoruka', fontSize: 26, color: c.textPrimary, paddingVertical: 6 },
    rule: { height: 2, width: 44, borderRadius: 1, backgroundColor: c.accent, marginTop: 4, marginBottom: 10 },

    stats: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 22, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border },
    statText: { flex: 1, fontSize: 12, color: c.textMuted },
    statStrong: { fontWeight: '800', color: c.textPrimary },
    goal: { alignItems: 'flex-end', gap: 4 },
    goalTrack: { width: 72, height: 4, borderRadius: 2, overflow: 'hidden' },
    goalFill: { height: '100%', borderRadius: 2 },
    goalText: { fontSize: 10, fontWeight: '800', color: c.textMuted },
    goalRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 22, paddingBottom: 8 },
    goalChip: { flex: 1, height: 30, borderRadius: 15, borderWidth: 1, borderColor: c.borderStrong, alignItems: 'center', justifyContent: 'center' },
    goalChipText: { fontSize: 12, fontWeight: '700', color: c.textSecondary },

    findPanel: { paddingHorizontal: 12, paddingTop: 8, gap: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, backgroundColor: c.bgElevated },
    findRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    findField: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingHorizontal: 12, borderRadius: 20, backgroundColor: c.bgCard, borderWidth: 1, borderColor: c.borderStrong },
    findInput: { flex: 1, fontSize: 14, color: c.textPrimary, paddingVertical: 0 },
    findCount: { fontSize: 12, fontWeight: '800', color: c.accent },
    findBtn: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: c.bgCard, borderWidth: 1, borderColor: c.borderStrong },
    findTextBtn: { height: 40, paddingHorizontal: 14, borderRadius: 20, justifyContent: 'center', borderWidth: 1, borderColor: c.borderStrong, backgroundColor: c.bgCard },
    findTextBtnLabel: { fontSize: 13, fontWeight: '800', color: c.textPrimary },

    toolbarWrap: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border, backgroundColor: c.bgElevated, paddingTop: 8 },
    toolbar: { alignItems: 'center', gap: 6, paddingHorizontal: 10 },
    tool: { minWidth: 42, height: 42, paddingHorizontal: 10, borderRadius: 21, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: c.border, backgroundColor: c.bgCard },
    toolGlyph: { fontSize: 16, fontWeight: '800' },
    sep: { width: 1, height: 24, backgroundColor: c.border, marginHorizontal: 2 },
    aaBtn: { flexDirection: 'row', gap: 6, backgroundColor: c.accent, borderColor: c.accent, paddingHorizontal: 14 },
    aaText: { color: '#FFFFFF', fontSize: 15, fontWeight: '900' },

    tabs: { alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingBottom: 6 },
    tabBtn: { paddingHorizontal: 14, height: 32, borderRadius: 16, justifyContent: 'center' },
    tabBtnOn: { backgroundColor: c.accentSoft },
    tabText: { fontSize: 13, fontWeight: '800', color: c.textSecondary },
    tabClose: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginLeft: 4 },
    ribbonGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 10, paddingBottom: 4 },
    rbtn: { width: 74, height: 62, borderRadius: 16, alignItems: 'center', justifyContent: 'center', gap: 4, borderWidth: 1, borderColor: c.border, backgroundColor: c.bgCard },
    rglyph: { fontSize: 17, fontWeight: '800' },
    rlabel: { fontSize: 10.5, fontWeight: '700', color: c.textSecondary },
    groupLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 1.5, color: c.textMuted, marginTop: 4, marginBottom: 6 },
    swatchRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 8 },
    swatchWrap: { alignItems: 'center', width: 52 },
    swatch: { width: 32, height: 32, borderRadius: 16, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
    swatchLabel: { fontSize: 10, color: c.textMuted, marginTop: 3 },
  });

export default ChapterEditor;
