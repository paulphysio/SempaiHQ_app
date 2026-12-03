/*
 * Chapter formatting — shared by the Writing Studio (editor) and the reader (ChapterScreen).
 *
 * Stored format: still ONE PARAGRAPH PER LINE (so every old chapter keeps working, and the website,
 * which turns each line into a <p> after cleaning it with DOMPurify, shows the formats too). A line may
 * carry simple tags:
 *
 *   block (wraps the whole line):  <h2>…</h2>  <h3>…</h3>  <blockquote>…</blockquote>
 *                                  <p style="text-align:center|right|justify">…</p>  (also on h2/h3/blockquote)
 *   inline:  <b> <i> <u> <s> <sup> <sub> <mark>
 *            <span style="color:#rrggbb">  <span style="background-color:#rrggbb">
 *            <span style="font-size:0.85em|1.25em|1.5em">
 *   lists are plain text lines: "• item" / "1. item"; scene break "✦ ✦ ✦"
 *
 * Plain chapters (no tags) are left exactly as they are — no entity decoding, so "<3" or "&" stay.
 * Only the tags above are ever turned into formatting; anything else is ignored, never run.
 */

const BLOCK_TAGS = { h2: 'h2', h3: 'h3', blockquote: 'quote', p: 'p', div: 'p' };
const INLINE_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 's', 'strike', 'del', 'sup', 'sub', 'mark', 'span', 'small', 'font']);
const RICH_RE = /<\/?(b|strong|i|em|u|s|strike|del|sup|sub|mark|small|span|h2|h3|blockquote|p|div)(\s[^>]*)?>/i;
const TAG_RE = /<(\/?)([a-zA-Z0-9]+)((?:\s[^<>]*)?)>/g;
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", nbsp: ' ' };

export const isRichText = (content) => typeof content === 'string' && RICH_RE.test(content);

export const decodeEntities = (s) =>
  s.replace(/&(amp|lt|gt|quot|apos|#39|nbsp|#(\d+)|#x([0-9a-f]+));/gi, (m, name, dec, hex) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return ENTITIES[name.toLowerCase()] ?? m;
  });

export const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const styleOf = (attrs) => {
  const m = /style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/i.exec(attrs || '');
  const out = {};
  for (const part of String((m && (m[1] || m[2])) || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().toLowerCase();
  }
  return out;
};
const alignOf = (attrs) => {
  const a = styleOf(attrs)['text-align'] || (/align\s*=\s*"?(\w+)/i.exec(attrs || '') || [])[1];
  return ['center', 'right', 'justify'].includes(a) ? a : 'left';
};
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i;
const SIZE_OF = (v) => {
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return null;
  if (/px$/.test(v)) return Math.max(0.7, Math.min(2, n / 16));
  if (/%$/.test(v)) return Math.max(0.7, Math.min(2, n / 100));
  return Math.max(0.7, Math.min(2, n)); // em
};
// <font size="1-7"> from the browser's fontSize command
const FONT_SIZE = { 1: 0.75, 2: 0.85, 3: 1, 4: 1.25, 5: 1.5, 6: 1.75, 7: 2 };

/** One stored line → { type: 'p'|'h2'|'h3'|'quote', align, runs: [{ text, b,i,u,s,sup,sub,mark,color,bg,size }] } */
export function parseLine(line, rich = true) {
  if (!rich) return { type: 'p', align: 'left', runs: [{ text: line }] };
  let type = 'p';
  let align = 'left';
  let body = line.trim();
  // a whole-line block wrapper
  const blk = /^<(h2|h3|blockquote|p|div)(\s[^>]*)?>([\s\S]*)<\/\1>$/i.exec(body);
  if (blk) {
    type = BLOCK_TAGS[blk[1].toLowerCase()];
    align = alignOf(blk[2]);
    body = blk[3];
  }
  const runs = [];
  const stack = [];
  const cur = () => Object.assign({}, ...stack.map((s) => s.fmt));
  let last = 0;
  const pushText = (raw) => {
    if (!raw) return;
    const text = decodeEntities(raw);
    if (text) runs.push({ text, ...cur() });
  };
  TAG_RE.lastIndex = 0;
  let m;
  while ((m = TAG_RE.exec(body))) {
    pushText(body.slice(last, m.index));
    last = TAG_RE.lastIndex;
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    if (tag === 'br') { runs.push({ text: '\n', ...cur() }); continue; }
    if (!INLINE_TAGS.has(tag)) continue; // unknown/nested block tags: ignore the tag, keep the text
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === tag) { stack.splice(i, 1); break; }
      continue;
    }
    const fmt = {};
    if (tag === 'b' || tag === 'strong') fmt.b = true;
    if (tag === 'i' || tag === 'em') fmt.i = true;
    if (tag === 'u') fmt.u = true;
    if (tag === 's' || tag === 'strike' || tag === 'del') fmt.s = true;
    if (tag === 'sup') fmt.sup = true;
    if (tag === 'sub') fmt.sub = true;
    if (tag === 'mark') fmt.mark = true;
    if (tag === 'small') fmt.size = 0.85;
    if (tag === 'font') {
      const size = FONT_SIZE[(/size\s*=\s*"?(\d)/i.exec(m[3]) || [])[1]];
      if (size) fmt.size = size;
      const color = (/color\s*=\s*"?([#\w(),.\s%]+?)"?(\s|$)/i.exec(m[3]) || [])[1];
      if (color && SAFE_COLOR.test(color.trim())) fmt.color = color.trim();
    }
    const st = styleOf(m[3]);
    if (st.color && SAFE_COLOR.test(st.color)) fmt.color = st.color;
    if (st['background-color'] && SAFE_COLOR.test(st['background-color'])) fmt.bg = st['background-color'];
    if (st['font-size']) { const z = SIZE_OF(st['font-size']); if (z) fmt.size = z; }
    if (/bold|[6-9]00/.test(st['font-weight'] || '')) fmt.b = true;
    if (/italic/.test(st['font-style'] || '')) fmt.i = true;
    const deco = st['text-decoration'] || st['text-decoration-line'] || '';
    if (/underline/.test(deco)) fmt.u = true;
    if (/line-through/.test(deco)) fmt.s = true;
    stack.push({ tag, fmt });
  }
  pushText(body.slice(last));
  return { type, align, runs: runs.length ? runs : [{ text: '' }] };
}

/** Whole chapter → blocks for the reader (empty lines dropped, like before). */
export function chapterBlocks(content) {
  if (!content) return [];
  const rich = isRichText(content);
  return content
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => parseLine(rich ? l.trim() : l.trim(), rich))
    .filter((b) => b.runs.some((r) => r.text.trim()));
}

/** Plain words only — for read-aloud, word counts, search and previews. */
export function plainText(content) {
  if (!content) return '';
  if (!isRichText(content)) return content;
  return content
    .split('\n')
    .map((l) => parseLine(l, true).runs.map((r) => r.text).join(''))
    .join('\n');
}

/** Stored chapter → HTML for the editor page (one block element per line). */
export function toEditorHtml(content) {
  if (!content) return '<p><br></p>';
  const rich = isRichText(content);
  const out = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    if (!rich) { out.push(`<p>${escapeHtml(line.trim())}</p>`); continue; }
    const b = parseLine(line, true);
    const tag = b.type === 'h2' ? 'h2' : b.type === 'h3' ? 'h3' : b.type === 'quote' ? 'blockquote' : 'p';
    const style = b.align !== 'left' ? ` style="text-align:${b.align}"` : '';
    out.push(`<${tag}${style}>${runsToHtml(b.runs) || '<br>'}</${tag}>`);
  }
  return out.join('') || '<p><br></p>';
}

/** Runs → the stored inline tags (clean, minimal). */
export function runsToHtml(runs) {
  return runs.map((r) => {
    if (r.text === '\n') return '<br>';
    let h = escapeHtml(r.text);
    if (r.sub) h = `<sub>${h}</sub>`;
    if (r.sup) h = `<sup>${h}</sup>`;
    if (r.s) h = `<s>${h}</s>`;
    if (r.u) h = `<u>${h}</u>`;
    if (r.i) h = `<i>${h}</i>`;
    if (r.b) h = `<b>${h}</b>`;
    if (r.mark) h = `<mark>${h}</mark>`;
    if (r.size && r.size !== 1) h = `<span style="font-size:${r.size}em">${h}</span>`;
    if (r.bg) h = `<span style="background-color:${r.bg}">${h}</span>`;
    if (r.color) h = `<span style="color:${r.color}">${h}</span>`;
    return h;
  }).join('');
}

/**
 * Lines coming back from the editor page (each already "<tag…>inline…</tag>" or inline only) →
 * stored chapter. Re-parsed and re-written so only the allowed tags survive; a chapter with no
 * formatting at all is stored as plain text, exactly like before.
 */
export function fromEditorLines(lines) {
  const blocks = lines.map((l) => parseLine(l, true));
  const anyFormat = blocks.some((b) => b.type !== 'p' || b.align !== 'left'
    || b.runs.some((r) => r.b || r.i || r.u || r.s || r.sup || r.sub || r.mark || r.color || r.bg || (r.size && r.size !== 1)));
  if (!anyFormat) {
    return blocks.map((b) => b.runs.map((r) => r.text).join('').replace(/\n/g, ' ').trim()).filter(Boolean).join('\n\n');
  }
  return blocks.map((b) => {
    const inner = runsToHtml(b.runs).trim();
    if (!inner) return '';
    const tag = b.type === 'h2' ? 'h2' : b.type === 'h3' ? 'h3' : b.type === 'quote' ? 'blockquote' : b.align !== 'left' ? 'p' : '';
    if (!tag) return inner;
    const style = b.align !== 'left' ? ` style="text-align:${b.align}"` : '';
    return `<${tag}${style}>${inner}</${tag}>`;
  }).filter(Boolean).join('\n\n');
}

/** Apply a text-only change (tidy, replace) without touching the tags. */
export function mapTextOutsideTags(content, fn) {
  if (!isRichText(content)) return fn(content);
  return content.split(/(<[^>]+>)/).map((part) => (part.startsWith('<') ? part : escapeHtml(fn(decodeEntities(part))))).join('');
}
