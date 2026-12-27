// Rich text: bold, italic, underline, colour and size on part of a text, which Excalidraw can't do.
// Organised top to bottom: model → font tags → layout → drawing → the text editor → whole-text shortcuts.
//
// A formatted text element is still an ordinary Excalidraw one, with its plain text in place, plus
//   customData.rich = { base, runs: [{ t: 'some text', b, i, u, c: '#e03131', s: 1.4 }] }
// so formatting syncs, undoes, copies and exports along with the element. `s` multiplies the
// element's font size, so resizing the element scales everything in it. `base` is the element's
// colour when the runs were written: recolouring the whole element afterwards makes the two differ,
// and then the runs' own colours no longer count.
//
// The page's import map loads this file as '@excalidraw/common', Excalidraw's helper package. It
// passes everything through except getFontString and getFontFamilyString, which learn which text
// they were asked about. server.js patches '@excalidraw/element' to call the rich* functions here.
import { applyDarkModeFilter, getFontFamilyString as plainFamily, getFontString as plainFont, getVerticalOffset, isRTL } from '@excalidraw/common/index';
export * from '@excalidraw/common/index';

/* ---------- model: a text and one style object per character ---------- */

const NONE = Object.freeze({});
const KEYS = ['b', 'i', 'u', 'c', 's'];
const same = (a, b) => a === b || KEYS.every((k) => a[k] === b[k]);
const styled = (st) => KEYS.some((k) => st[k]);
const sizeOf = (st) => st.s || 1;
const richOf = (el) => el?.customData?.rich;

const exploded = new WeakMap(); // rich -> { text, st }
export function richExplode(rich) {
  if (!exploded.has(rich)) {
    const st = [];
    for (const { t, ...style } of rich.runs) for (let i = 0; i < t.length; i++) st.push(style);
    exploded.set(rich, { text: rich.runs.map((r) => r.t).join(''), st });
  }
  return exploded.get(rich);
}
// Runs of equal style within [a, b).
export function richRuns(text, st, a = 0, b = text.length) {
  const runs = [];
  for (let i = a; i < b; i++) {
    if (i > a && same(st[i], st[i - 1])) runs[runs.length - 1].t += text[i];
    else runs.push({ ...st[i], t: text[i] });
  }
  return runs;
}

// Styles for `next`, an edited version of `text`: what's unchanged at both ends keeps its style and
// what was typed in between takes `typed`, or else the style it replaced or follows.
export function richRestyle(text, st, next, typed) {
  let a = 0, z = 0;
  const max = Math.min(text.length, next.length);
  while (a < max && text[a] === next[a]) a++;
  while (z < max - a && text[text.length - 1 - z] === next[next.length - 1 - z]) z++;
  const fill = typed || (text.length - z > a ? st[a] : st[a - 1] || st[0]) || NONE;
  return [...st.slice(0, a), ...Array(next.length - a - z).fill(fill), ...st.slice(text.length - z)];
}

// Styles for `t`, which is the rich text itself, the same text wrapped to lines (Excalidraw swaps
// spaces for newlines there), or text edited somewhere that doesn't know about formatting.
export function richStyles(rich, t) {
  let { text, st } = richExplode(rich);
  if (t === text) return st;
  if (t.replace(/\s/g, '') !== text.replace(/\s/g, '')) return richRestyle(text, st, t);
  const out = [];
  let i = 0;
  for (const ch of t.split('')) {
    let k = i;
    while (k < text.length && text[k] !== ch && /[^\S\n]/.test(text[k])) k++; // spaces dropped at a wrap
    if (text[k] === ch) out.push(st[(i = k + 1) - 1]);
    else out.push(out[out.length - 1] || st[0] || NONE); // the newline added there
  }
  return out;
}

/* ---------- font tags ---------- */

// Excalidraw measures and wraps text knowing only a font string, not which element it is for. So a
// rich element's font string carries a number that leads back to its runs, in the line-height slot
// of the CSS shorthand ("20px/7 Excalifont"), which canvas ignores and Excalidraw always overrides.
const ids = new WeakMap();
const specs = new Map();
let lastId = 0;
export function getFontString(el) {
  const rich = richOf(el);
  if (!rich) return plainFont(el);
  if (!ids.has(rich)) {
    ids.set(rich, ++lastId);
    specs.set(lastId, new WeakRef(rich));
    if (specs.size > 2000) for (const [id, ref] of specs) if (!ref.deref()) specs.delete(id);
  }
  return plainFont(el).replace('px ', `px/${ids.get(rich)} `);
}
function untag(font) {
  const m = /^([\d.]+)px\/(\d+) (.*)$/.exec(font);
  const rich = m && specs.get(+m[2])?.deref();
  return rich && { rich, px: +m[1], family: m[3] };
}

/* ---------- layout ---------- */

let ctx;
let measure = (font, t) => {
  ctx ||= document.createElement('canvas').getContext('2d');
  ctx.font = font;
  return ctx.measureText(t).width;
};
export const richMeasureWith = (fn) => (measure = fn); // for tests, which have no canvas

const cssFont = (r, px, family) => `${r.i ? 'italic ' : ''}${r.b ? 'bold ' : ''}${px * sizeOf(r)}px ${family}`;
const widthOf = (t, st, a, b, px, family) => richRuns(t, st, a, b).reduce((w, r) => w + measure(cssFont(r, px, family), r.t), 0);
// A line is as tall as its largest text, and never shorter than the element's own size. That is
// also how the browser lays out the editor, so nothing moves when editing starts or ends.
const tallest = (st, a, b) => st.slice(a, b).reduce((m, s) => Math.max(m, sizeOf(s)), 1);

// The three questions Excalidraw asks. Each returns undefined for a font without a tag, and
// Excalidraw then does what it always did.
export function richSize(text, font, lineHeight) {
  const f = untag(font);
  if (!f) return;
  const st = richStyles(f.rich, text);
  let a = 0, width = 0, height = 0;
  for (const line of text.split('\n')) {
    const b = a + line.length;
    width = Math.max(width, line ? widthOf(text, st, a, b, f.px, f.family) : measure(cssFont(NONE, f.px, f.family), ' '));
    height += f.px * tallest(st, a, b + 1) * lineHeight;
    a = b + 1;
  }
  return { width, height };
}
export const richWidth = (text, font) => (untag(font) && text ? richSize(text, font, 1).width : untag(font) ? 0 : undefined);
// Wraps like Excalidraw's own code (whose word splitter is `split`), with each run's real width.
export function richWrap(text, font, maxWidth, split) {
  const f = untag(font);
  if (!f) return;
  const st = richStyles(f.rich, text);
  const w = (a, b) => widthOf(text, st, a, b, f.px, f.family);
  const lines = [];
  const push = (start, end) => lines.push({ text: text.slice(start, end), start, end });
  let at = 0;
  for (const line of text.split('\n')) {
    const stop = at + line.length;
    if (w(at, stop) <= maxWidth) push(at, stop);
    else {
      const trim = (a, b) => a + text.slice(a, b).trimEnd().length;
      let start = at, end = at;
      for (const word of split(line)) {
        const next = end + word.length;
        if (!/^\s+$/.test(word) && w(start, next) > maxWidth) {
          if (end > start) push(start, trim(start, end)), (start = end);
          let c = start;
          if (w(start, next) > maxWidth) for (const ch of word) { // wider than a whole line: split it
            if (c > start && w(start, c + ch.length) > maxWidth) push(start, c), (start = c);
            c += ch.length;
          }
        }
        end = next;
      }
      push(start, w(start, stop) > maxWidth ? trim(start, stop) : stop);
    }
    at = stop + 1;
  }
  return lines;
}

/* ---------- drawing ---------- */

// Excalidraw's fonts have no bold, and the one browsers make up is barely heavier than plain text.
// So bold also gets an outline in its own colour, this wide relative to the text's size. It doesn't
// change how wide the text is.
// ponytail: one width for every font, so Helvetica (a real bold) and Lilita One (heavy already) come
// out very dark. In exports, see-through bold is a little darker and SVG underlines it thicker.
const BOLD = 0.04;

// Every line of a rich element: its baseline, and where each run on it starts.
// ponytail: runs are placed whole, right to left when the text starts that way. A line mixing
// both directions inside differently styled runs would need the full Unicode bidi algorithm.
function lay(el) {
  const rich = richOf(el);
  const text = el.text.replace(/\r\n?/g, '\n');
  const st = richStyles(rich, text);
  const family = plainFamily(el);
  let a = 0, top = 0;
  return text.split('\n').map((line) => {
    const b = a + line.length;
    const size = el.fontSize * tallest(st, a, b + 1);
    const height = size * el.lineHeight;
    const y = top + getVerticalOffset(el.fontFamily, size, height);
    const runs = richRuns(text, st, a, b).map((r) => {
      const font = cssFont(r, el.fontSize, family);
      return { ...r, font, px: el.fontSize * sizeOf(r), w: measure(font, r.t), c: (rich.base === el.strokeColor && r.c) || el.strokeColor };
    });
    let x = (el.width - runs.reduce((w, r) => w + r.w, 0)) * ({ center: 0.5, right: 1 }[el.textAlign] || 0);
    for (const r of isRTL(text) ? [...runs].reverse() : runs) (r.x = x), (x += r.w);
    a = b + 1;
    top += height;
    return { y, runs };
  });
}
// Draws the element if it is rich; returns false to let Excalidraw draw it.
export function richDraw(c, el, dark) {
  if (!richOf(el)) return false;
  c.save();
  c.textAlign = 'left';
  for (const { y, runs } of lay(el)) {
    for (const r of runs) {
      c.font = r.font;
      c.fillStyle = applyDarkModeFilter(r.c, dark);
      c.fillText(r.t, r.x, y);
      if (r.b) {
        c.strokeStyle = c.fillStyle;
        c.lineWidth = r.px * BOLD;
        c.lineJoin = 'round';
        c.strokeText(r.t, r.x, y);
      }
      if (r.u) c.fillRect(r.x, y + r.px * 0.12, r.w, Math.max(1, r.px * 0.06));
    }
  }
  c.restore();
  return true;
}

// SVG export lives in Excalidraw's main package, which isn't patched. It asks for the font family
// just before writing each line's <text>, and sets dominant-baseline last; at that point the line
// is swapped for one <tspan> per run.
let svgOf = null;
export function getFontFamilyString(el) {
  svgOf = richOf(el) && el.text ? el : null;
  return plainFamily(el);
}
if (globalThis.SVGTextElement) {
  SVGTextElement.prototype.setAttribute = function (k, v) {
    Element.prototype.setAttribute.call(this, k, v);
    if (k !== 'dominant-baseline' || !svgOf) return;
    const el = svgOf;
    const height = el.fontSize * el.lineHeight;
    const line = lay(el)[Math.round((this.getAttribute('y') - getVerticalOffset(el.fontFamily, el.fontSize, height)) / height)];
    if (!line) return;
    const dark = this.getAttribute('fill') !== el.strokeColor;
    this.setAttribute('y', line.y);
    this.replaceChildren(...line.runs.map((r) => {
      const span = document.createElementNS(this.namespaceURI, 'tspan');
      span.textContent = r.t;
      span.setAttribute('font-size', r.px + 'px');
      const fill = applyDarkModeFilter(r.c, dark);
      span.setAttribute('fill', fill);
      if (r.b) {
        const bold = { 'font-weight': 'bold', stroke: fill, 'stroke-width': r.px * BOLD, 'stroke-linejoin': 'round' };
        for (const k in bold) span.setAttribute(k, bold[k]);
      }
      if (r.i) span.setAttribute('font-style', 'italic');
      if (r.u) span.setAttribute('text-decoration', 'underline');
      return span;
    }));
  };
}

/* ---------- the text editor ---------- */

const MAC = /Mac|iP(hone|ad|od)/.test(globalThis.navigator?.platform || '');
const SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36, 42, 48, 60, 72, 96, 128, 200];
const shortcut = (e) => ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey && { KeyB: 'b', KeyI: 'i', KeyU: 'u' }[e.code]) || null;
const setStyle = (st, k, v) => {
  const { [k]: _, ...rest } = st;
  return v ? { ...rest, [k]: v } : rest;
};
// The element's customData with these styles written into it, or without any if all is plain.
function withRich(el, text, st, base) {
  const { rich, ...rest } = el.customData || {};
  return st.some(styled) ? { ...rest, rich: { base, runs: richRuns(text, st) } } : rest;
}
// An element's styles as they show now: colours set before the whole text was recoloured are gone.
function stylesOf(el, text) {
  const rich = richOf(el);
  if (!rich) return Array(text.length).fill(NONE);
  const st = richStyles(rich, text);
  return rich.base === el.strokeColor ? st : st.map((s) => setStyle(s, 'c'));
}

// Excalidraw edits text in a <textarea>, which can only show one style. This puts an editable
// <div> over each one it opens and keeps the textarea, now hidden, as the go-between: text typed
// here is written to it, and Excalidraw goes on placing, saving and closing it as before.
// getApi: the open editor's API. E: '@excalidraw/element'. bar: the formatting toolbar.
export function richEditor({ getApi, E, CaptureUpdateAction, host, bar }) {
  let ed = null; // the open text editor's own handlers
  let press = null; // the last pointer press, to put the caret where a double-click landed

  const update = (change, captureUpdate) => getApi().updateScene({
    elements: getApi().getSceneElementsIncludingDeleted().map((e) => (change.has(e.id) ? E.newElementWith(e, change.get(e.id)) : e)),
    captureUpdate,
  });

  function open(ta) {
    const div = document.createElement('div');
    Object.assign(div, { className: 'rich-editor', contentEditable: 'true', dir: 'auto', role: 'textbox', ariaMultiLine: 'true', ariaLabel: 'Text' });
    div.dataset.type = 'wysiwyg'; // how Excalidraw recognises a field whose keys it must leave alone
    let id = null, text = '', st = [], last = null; // last: the element as of the previous sync
    let sel = { a: 0, b: 0 }, next = null; // next: the style for whatever is typed next
    let composing = false, busy = false, closed = false;
    const undone = [], done = [];
    let typing = 0; // when the last plain keystroke was, to undo typing in bursts
    const find = () => getApi()?.getSceneElementsIncludingDeleted().find((e) => e.id === id);
    const pxOf = (el) => el.baseFontSize ?? el.fontSize; // a sticky note shrinks fontSize by itself to fit

    /* the selection, as offsets into the text */
    function offset(node, off) {
      const r = document.createRange();
      r.setStart(div, 0);
      r.setEnd(node, off);
      return Math.min(r.toString().length, text.length);
    }
    function readSel() {
      const s = getSelection();
      if (composing || !s.rangeCount || !div.contains(s.anchorNode) || !div.contains(s.focusNode)) return;
      const a = offset(s.anchorNode, s.anchorOffset), b = offset(s.focusNode, s.focusOffset);
      if (Math.min(a, b) !== sel.a || Math.max(a, b) !== sel.b) next = null;
      sel = { a: Math.min(a, b), b: Math.max(a, b) };
      tools();
    }
    function point(at) {
      const walk = document.createTreeWalker(div, NodeFilter.SHOW_TEXT);
      let n, node = null;
      while ((n = walk.nextNode())) {
        node = n;
        if (at <= n.length) return [n, at];
        at -= n.length;
      }
      return node ? [node, node.length] : [div, 0];
    }
    function writeSel() {
      if (document.activeElement === div) getSelection().setBaseAndExtent(...point(sel.a), ...point(sel.b));
    }

    /* showing */
    function render() {
      const el = find();
      const dark = getApi().getAppState().theme === 'dark';
      div.replaceChildren(...richRuns(text, st).map((r) => {
        const span = document.createElement('span');
        span.textContent = r.t;
        Object.assign(span.style, {
          fontWeight: r.b ? 'bold' : '', webkitTextStroke: r.b ? BOLD + 'em' : '', fontStyle: r.i ? 'italic' : '', textDecoration: r.u ? 'underline' : '',
          color: r.c ? applyDarkModeFilter(r.c, dark) : '', fontSize: r.s ? r.s + 'em' : '',
        });
        return span;
      }));
      if (!text || text.endsWith('\n')) div.append(document.createElement('br')); // else the last line can't hold the caret
      if (el) writeSel();
      tools();
    }
    function place() {
      if (closed) return;
      const { font, lineHeight, width, transform, textAlign, color, opacity, whiteSpace, wordBreak, zIndex } = ta.style;
      Object.assign(div.style, { font, lineHeight, transform, textAlign, color, opacity, whiteSpace, wordBreak, zIndex, width });
      const r = div.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = bar;
      const box = host.getBoundingClientRect();
      const above = r.top - h - 10;
      bar.style.top = Math.min(above > box.top + 64 ? above : r.bottom + 10, box.bottom - h - 8) + 'px';
      bar.style.left = Math.max(box.left + 8, Math.min(r.left + r.width / 2 - w / 2, box.right - w - 8)) + 'px';
    }
    // The styles the toolbar's buttons would act on.
    const target = () => {
      if (sel.a !== sel.b) return [sel.a, sel.b];
      const word = /[\p{L}\p{M}\p{N}_'’]/u;
      let { a, b } = sel;
      if (next || !word.test(text[a - 1] || '') || !word.test(text[a] || '')) return null;
      while (word.test(text[a - 1] || '')) a--;
      while (word.test(text[b] || '')) b++;
      return [a, b]; // the caret is inside a word: format that word
    };
    const caretStyle = () => next || st[sel.a - 1] || st[sel.a] || NONE;
    const shown = () => (target() ? st.slice(...target()) : [caretStyle()]);
    function tools() {
      const el = find();
      if (!el) return;
      bar.hidden = sel.a === sel.b; // only in the way while just writing
      const now = shown();
      const dark = getApi().getAppState().theme === 'dark';
      for (const b of bar.querySelectorAll('button')) {
        const [k, v] = b.dataset.f.split(':');
        if (k === 'c') b.style.setProperty('--dot', applyDarkModeFilter(v, dark));
        if (k !== 's') b.ariaPressed = String(now.every((s) => (k === 'c' ? (s.c || el.strokeColor) === v : s[k])));
      }
      bar.querySelector('output').textContent = Math.round(pxOf(el) * sizeOf(now[0]));
      place();
    }

    /* changing */
    const state = () => ({ text, st, sel });
    function remember(burst) {
      if (!burst || Date.now() - typing > 1000) done.push(state());
      typing = burst ? Date.now() : 0;
      undone.length = 0;
    }
    function restore(from, to) {
      if (!from.length) return;
      to.push(state());
      ({ text, st, sel } = from.pop());
      next = null;
      typing = 0;
      commit();
    }
    // Hands the text and its styles to Excalidraw, which measures, wraps and saves them.
    function commit(extra) {
      const el = find();
      if (!el || closed) return;
      busy = true;
      try {
        const customData = withRich(el, text, st, extra?.strokeColor ?? el.strokeColor);
        if (extra || richOf(el) || customData.rich) update(new Map([[id, { customData, ...extra }]]), CaptureUpdateAction.EVENTUALLY);
        ta.value = text;
        ta.dispatchEvent(new Event('input'));
        last = find();
      } finally {
        busy = false;
      }
      if (!composing) render();
      place();
    }
    function replace(a, b, str) {
      str = str.replace(/\r\n?/g, '\n').replace(/\t/g, '        '); // as Excalidraw does
      const fill = next || (b > a ? st[a] : st[a - 1] || st[0]) || NONE;
      text = text.slice(0, a) + str + text.slice(b);
      st = [...st.slice(0, a), ...Array(str.length).fill(fill), ...st.slice(b)];
      sel = { a: a + str.length, b: a + str.length };
      if (str) next = null;
      commit();
    }
    // Takes over text that changed outside replace(): composed by an input method, or indented.
    function adopt(value) {
      if (value === text) return;
      remember(composing);
      st = richRestyle(text, st, value, next);
      text = value;
    }
    function format(k, v) {
      const range = target();
      if (!range) {
        next = setStyle(caretStyle(), k, v);
        return tools();
      }
      remember();
      st = st.map((s, i) => (i >= range[0] && i < range[1] ? setStyle(s, k, v) : s));
      commit();
    }
    function press1(k, v) {
      readSel(); // the browser announces a new selection a moment late
      const el = find();
      if (!el) return;
      if (k === 'c') return format('c', v === el.strokeColor ? '' : v);
      if (k === 's') {
        const px = Math.round(pxOf(el) * sizeOf(shown()[0]));
        const to = v === '+' ? SIZES.find((n) => n > px) : SIZES.findLast((n) => n < px);
        return to && format('s', to === pxOf(el) ? 0 : to / pxOf(el));
      }
      format(k, shown().every((s) => s[k]) ? 0 : 1);
    }

    // Excalidraw's own panel (and its font-size shortcuts) change the whole element. With part of
    // the text selected, that part is what was meant: put the element back and format the part.
    // With nothing or everything selected the whole text changes, as before.
    function sync() {
      place();
      const el = find();
      if (busy || !el || !last || el === last) return;
      const recoloured = el.strokeColor !== last.strokeColor, resized = pxOf(el) !== pxOf(last);
      const part = sel.b > sel.a && sel.b - sel.a < text.length;
      if (recoloured || (resized && part)) {
        remember();
        const inSel = (i) => part && i >= sel.a && i < sel.b;
        if (recoloured) st = st.map((s, i) => (inSel(i) ? setStyle(s, 'c', el.strokeColor) : part ? s : setStyle(s, 'c')));
        if (resized && part) st = st.map((s, i) => (inSel(i) ? setStyle(s, 's', pxOf(el) / pxOf(last)) : s));
        const { strokeColor, fontSize, baseFontSize, x, y } = last;
        return commit(part ? { strokeColor, fontSize, baseFontSize, x, y } : {});
      }
      last = el;
    }

    /* opening and closing */
    function mount() {
      id = getApi()?.getAppState().editingTextElement?.id;
      const el = id && find();
      if (!el) return void (id = null);
      last = el;
      text = ta.value;
      st = stylesOf(el, text);
      ta.after(div);
      place();
      render();
    }
    // Where Excalidraw put the caret. It works that out from the size of plain text, so for text
    // that already has formatting, look at what is really under the pointer instead.
    function takeSel() {
      if (!id || closed) return;
      sel = { a: ta.selectionStart, b: ta.selectionEnd };
      const hit = richOf(find()) && press && Date.now() - press.t < 700 && document.caretRangeFromPoint?.(press.x, press.y);
      if (hit && div.contains(hit.startContainer)) sel.a = sel.b = offset(hit.startContainer, hit.startOffset);
      writeSel();
      tools();
    }
    ta.setSelectionRange = (a, b) => {
      HTMLTextAreaElement.prototype.setSelectionRange.call(ta, a, b);
      takeSel();
    };
    ta.focus = () => {
      const { onblur } = ta;
      ta.onblur = null; // the textarea may have the focus already, and losing it means "done editing"
      const opening = !id;
      if (opening) mount();
      if (id && !closed && document.activeElement !== div) {
        div.focus({ preventScroll: true });
        ta.style.visibility = 'hidden'; // after the focus has moved, or the browser reports a blur later
        opening ? takeSel() : writeSel();
      }
      ta.onblur = onblur;
    };
    ta.remove = () => {
      closed = true;
      ed = null;
      bar.hidden = true;
      watch.disconnect();
      document.removeEventListener('selectionchange', readSel);
      div.remove();
      Element.prototype.remove.call(ta);
    };
    const watch = new MutationObserver(sync); // Excalidraw restyles the textarea on every change to the scene
    watch.observe(ta, { attributes: true, attributeFilter: ['style'] });
    document.addEventListener('selectionchange', readSel);

    div.addEventListener('beforeinput', (e) => {
      if (e.isComposing || e.inputType === 'insertCompositionText') return; // can't be cancelled; read back below
      e.preventDefault();
      if (e.inputType === 'historyUndo') return restore(done, undone);
      if (e.inputType === 'historyRedo') return restore(undone, done);
      if (e.inputType.startsWith('format')) return;
      const r = e.getTargetRanges()[0];
      const a = r ? offset(r.startContainer, r.startOffset) : sel.a;
      const b = r ? offset(r.endContainer, r.endOffset) : sel.b;
      const str = e.inputType.startsWith('delete') ? ''
        : /Line|Paragraph/.test(e.inputType) ? '\n'
        : e.data ?? e.dataTransfer?.getData('text/plain') ?? '';
      if (a === b && !str) return;
      remember(str.length < 2 && a === b);
      replace(a, b, str);
    });
    div.addEventListener('compositionstart', () => (composing = true));
    div.addEventListener('input', () => {
      if (!composing) return;
      adopt(div.textContent);
      commit();
    });
    div.addEventListener('compositionend', () => {
      adopt(div.textContent);
      composing = false;
      readSel();
      commit();
    });
    div.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const mod = MAC ? e.metaKey : e.ctrlKey;
      const k = shortcut(e);
      const undo = mod && !e.altKey && e.code === 'KeyZ', redo = mod && !MAC && e.code === 'KeyY';
      if (k || undo || redo) {
        e.preventDefault();
        e.stopPropagation();
        if (k) press1(k);
        else if (redo || e.shiftKey) restore(undone, done);
        else restore(done, undone);
        return;
      }
      readSel();
      HTMLTextAreaElement.prototype.setSelectionRange.call(ta, sel.a, sel.b); // the rest is Excalidraw's: closing, zooming, indenting
      ta.onkeydown?.(e);
      if (closed || ta.value === text) return;
      adopt(ta.value);
      sel = { a: ta.selectionStart, b: ta.selectionEnd };
      commit();
    });
    div.addEventListener('paste', (e) => {
      e.stopPropagation(); // else Excalidraw also pastes onto the canvas
      const str = e.clipboardData.getData('text/plain');
      if (!str.includes('"excalidraw/clipboard"')) return;
      e.preventDefault(); // copied shapes: paste the text in them, as Excalidraw does
      try {
        const t = JSON.parse(str).elements.filter((x) => x.type === 'text').map((x) => x.originalText).join('\n\n');
        if (t) remember(), replace(sel.a, sel.b, t);
      } catch {}
    });
    for (const type of ['copy', 'cut', 'pointerdown']) div.addEventListener(type, (e) => e.stopPropagation());
    div.addEventListener('pointerenter', (e) => ta.onpointerenter?.(e));
    div.addEventListener('blur', (e) => closed || ta.onblur?.(e)); // Excalidraw clears onblur while its panel is in use
    ed = { press: press1, ta };
  }

  new MutationObserver((records) => {
    if (ed && !ed.ta.isConnected) ed.ta.remove(); // the whole editor was replaced mid-edit
    for (const r of records) for (const n of r.addedNodes) if (n.matches?.('textarea.excalidraw-wysiwyg')) open(n);
  }).observe(host, { childList: true, subtree: true });
  addEventListener('pointerdown', (e) => (press = { x: e.clientX, y: e.clientY, t: Date.now() }), true);
  bar.onpointerdown = (e) => e.preventDefault(); // keeps the text focused and selected
  bar.onclick = (e) => {
    const f = e.target.closest('button')?.dataset.f;
    if (f) ed?.press(...f.split(':'));
  };

  /* ---------- whole-text shortcuts ---------- */

  // Cmd/Ctrl+B, I or U with text (or shapes with text in them) selected but not being edited.
  addEventListener('keydown', (e) => {
    const k = shortcut(e);
    const api = getApi();
    if (!k || !api || ed || e.target.closest?.('input, textarea, dialog, [contenteditable]')) return;
    const { selectedElementIds: picked } = api.getAppState();
    const all = api.getSceneElements();
    const texts = all.filter((t) => t.type === 'text' && (picked[t.id] || picked[t.containerId]));
    if (!texts.length) return;
    e.preventDefault();
    e.stopPropagation();
    const map = new Map(all.map((x) => [x.id, x]));
    const on = !texts.every((t) => stylesOf(t, t.originalText).every((s) => s[k]));
    const change = new Map();
    for (const t of texts) {
      const st = stylesOf(t, t.originalText).map((s) => setStyle(s, k, on ? 1 : 0));
      const customData = withRich(t, t.originalText, st, t.strokeColor);
      const next = { ...t, customData };
      const box = t.containerId && map.get(t.containerId);
      if (box?.type === 'stickynote') {
        const fit = E.getStickyNoteLayout(box, next);
        change.set(box.id, fit.container);
        change.set(t.id, { ...fit.text, customData });
        continue;
      }
      const size = E.refreshTextDimensions(next, box || null, map, t.originalText);
      if (box && box.type !== 'arrow') { // taller now? the shape grows with it
        const grown = size.height > E.getBoundTextMaxHeight(box, next) ? { height: E.computeContainerDimensionForBoundText(size.height, box.type) } : null;
        if (grown) change.set(box.id, grown);
        Object.assign(size, E.computeBoundTextPosition({ ...box, ...grown }, { ...next, ...size }, map));
      }
      change.set(t.id, { ...size, customData });
    }
    update(change, CaptureUpdateAction.IMMEDIATELY);
  }, true);
}
