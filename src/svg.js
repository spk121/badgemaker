// SVG generation for badgemaker.
//
// python/badgemaker.py contains a port of this file. The two must produce
// byte-identical output; tests/fixtures/cases.json is checked by both test
// suites. If you change the output here, change it there too.

'use strict';

const BADGE_HEIGHT = 24;
const BADGE_PADDING = 10;
const BADGE_FONT_SIZE = 12;

const PANEL_LINE_HEIGHT = 16;
const PANEL_PADDING = 8;
const PANEL_CHAR_WIDTH = 8;
const PANEL_FONT_SIZE = 13;
const TAB_WIDTH = 4;

// Status keywords that pick a color when none is given.
const STATUS_COLORS = {
  success: '#2ea043',
  passing: '#2ea043',
  passed: '#2ea043',
  pass: '#2ea043',
  ok: '#2ea043',
  failure: '#cf222e',
  failing: '#cf222e',
  failed: '#cf222e',
  fail: '#cf222e',
  error: '#cf222e',
  warning: '#d4a72c',
  unstable: '#d4a72c',
  cancelled: '#6e7781',
  canceled: '#6e7781',
  skipped: '#6e7781',
  unknown: '#6e7781',
};
const DEFAULT_COLOR = '#0969da';

// Approximate advance widths, in px, of a 12px sans-serif font. They only
// need to be roughly right: the text is drawn with textLength, so it always
// fills exactly the width computed here. All values are multiples of 0.5 so
// the sums are exact in floating point in every language.
const NARROW = new Set("!'.:;Iijl|");
const MEDIUM = new Set(" (),/[]`frt-");
const WIDE = new Set('mwMW@%');
const UPPER = 8.5;
const LOWER = 7;
const DIGIT = 7;
const OTHER = 7.5;

function charWidth(ch) {
  if (NARROW.has(ch)) return 3.5;
  if (MEDIUM.has(ch)) return 5;
  if (WIDE.has(ch)) return 11;
  if (ch >= 'A' && ch <= 'Z') return UPPER;
  if (ch >= 'a' && ch <= 'z') return LOWER;
  if (ch >= '0' && ch <= '9') return DIGIT;
  return OTHER;
}

function textWidth(text) {
  let w = 0;
  for (const ch of text) w += charWidth(ch);
  return Math.ceil(w);
}

// Characters that may not appear in XML 1.0 at all.
const INVALID_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F￾￿]/g;

function escapeXml(text) {
  return String(text)
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const COLOR_RE = /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,30}|(rgb|hsl)a?\([0-9.,%\s]{1,60}\))$/;

function resolveColor(status, color) {
  if (color !== undefined && color !== null && String(color).trim() !== '') {
    const c = String(color).trim();
    if (!COLOR_RE.test(c)) {
      throw new Error(`Invalid color: ${JSON.stringify(c)} (use a name, #hex, rgb() or hsl())`);
    }
    return c;
  }
  const key = String(status || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(STATUS_COLORS, key) ? STATUS_COLORS[key] : DEFAULT_COLOR;
}

function textElement(x, width, text) {
  return (
    `  <text x="${x}" y="17" textLength="${width}" lengthAdjust="spacingAndGlyphs"` +
    ` font-family="Verdana,DejaVu Sans,sans-serif" font-size="${BADGE_FONT_SIZE}" fill="#fff"` +
    ` style="filter: drop-shadow(1px 1px 1px rgba(0,0,0,0.3));">${escapeXml(text)}</text>\n`
  );
}

// A two-part badge: white-on-black label, white-on-color status.
// With an empty label, only the status part is drawn.
function makeBadge({ label = '', status, color } = {}) {
  label = String(label ?? '').replace(INVALID_XML, '');
  status = String(status ?? '').replace(INVALID_XML, '');
  if (status === '') throw new Error('status must not be empty');
  const fill = resolveColor(status, color);

  const labelText = label === '' ? 0 : textWidth(label);
  const statusText = textWidth(status);
  const labelWidth = label === '' ? 0 : labelText + 2 * BADGE_PADDING;
  const statusWidth = statusText + 2 * BADGE_PADDING;
  const total = labelWidth + statusWidth;
  const title = label === '' ? status : `${label}: ${status}`;

  let svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${BADGE_HEIGHT}"` +
    ` role="img" aria-label="${escapeXml(title)}">\n` +
    `  <title>${escapeXml(title)}</title>\n` +
    '  <defs>\n' +
    '    <linearGradient id="labelGradient" x1="0" y1="0" x2="0" y2="1">\n' +
    '      <stop offset="0%" stop-color="#444"/>\n' +
    '      <stop offset="100%" stop-color="#000"/>\n' +
    '    </linearGradient>\n' +
    '    <linearGradient id="statusGradient" x1="0" y1="0" x2="0" y2="1">\n' +
    `      <stop offset="0%" stop-color="${escapeXml(fill)}" stop-opacity="0.8"/>\n` +
    `      <stop offset="100%" stop-color="${escapeXml(fill)}"/>\n` +
    '    </linearGradient>\n' +
    '  </defs>\n';
  if (label !== '') {
    svg +=
      `  <rect x="0" y="0" width="${labelWidth}" height="${BADGE_HEIGHT}" fill="url(#labelGradient)"/>\n` +
      textElement(BADGE_PADDING, labelText, label);
  }
  svg +=
    `  <rect x="${labelWidth}" y="0" width="${statusWidth}" height="${BADGE_HEIGHT}" fill="url(#statusGradient)"/>\n` +
    textElement(labelWidth + BADGE_PADDING, statusText, status) +
    '</svg>\n';
  return svg;
}

function expandTabs(line) {
  let out = '';
  let col = 0;
  for (const ch of line) {
    if (ch === '\t') {
      const n = TAB_WIDTH - (col % TAB_WIDTH);
      out += ' '.repeat(n);
      col += n;
    } else {
      out += ch;
      col += 1;
    }
  }
  return out;
}

function splitLines(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
}

// Picks the part of a log worth showing. With a startPattern (a regular
// expression), the excerpt begins at the first or last matching line
// (startMatch: 'first' or 'last'); if nothing matches, returns null.
// maxLines > 0 caps the number of lines.
function excerpt(text, { startPattern = '', startMatch = 'last', maxLines = 0 } = {}) {
  if (startMatch !== 'first' && startMatch !== 'last') {
    throw new Error(`start-match must be "first" or "last", got ${JSON.stringify(startMatch)}`);
  }
  // NUL bytes turn up in logs from some Windows toolchains; drop them first.
  let lines = splitLines(String(text ?? '').replace(/\u0000/g, ''));
  if (startPattern) {
    const re = new RegExp(startPattern);
    let i = -1;
    for (let j = 0; j < lines.length; j++) {
      if (re.test(lines[j])) {
        i = j;
        if (startMatch === 'first') break;
      }
    }
    if (i < 0) return null;
    lines = lines.slice(i);
  }
  if (maxLines > 0) lines = lines.slice(0, maxLines);
  return lines.join('\n');
}

// Preformatted text, white-on-black, in a monospace font. Lines longer than
// maxColumns (if > 0) are cut short and end with an ellipsis, so that a
// runaway log line cannot produce an enormous image.
function makeTextPanel(text, { maxColumns = 200 } = {}) {
  let lines = splitLines(text).map((l) => {
    let line = expandTabs(l.replace(INVALID_XML, '')).replace(/ +$/, '');
    if (maxColumns > 0) {
      const chars = [...line];
      if (chars.length > maxColumns) line = chars.slice(0, Math.max(maxColumns - 1, 0)).join('') + '\u2026';
    }
    return line;
  });
  while (lines.length > 0 && lines[0] === '') lines.shift();
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) lines = [''];

  const longest = lines.reduce((m, l) => Math.max(m, [...l].length), 0);
  const width = longest * PANEL_CHAR_WIDTH + 2 * PANEL_PADDING;
  const height = lines.length * PANEL_LINE_HEIGHT + 2 * PANEL_PADDING;

  let svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">\n` +
    `  <rect width="${width}" height="${height}" rx="4" ry="4" fill="#000"/>\n` +
    `  <text font-family="DejaVu Sans Mono,Consolas,Menlo,monospace" font-size="${PANEL_FONT_SIZE}"` +
    ' fill="#fff">\n';
  lines.forEach((line, i) => {
    const y = PANEL_PADDING + (i + 1) * PANEL_LINE_HEIGHT;
    svg += `    <tspan x="${PANEL_PADDING}" y="${y}" xml:space="preserve" style="white-space: pre;">${escapeXml(line)}</tspan>\n`;
  });
  svg += '  </text>\n</svg>\n';
  return svg;
}

module.exports = {
  makeBadge,
  makeTextPanel,
  excerpt,
  resolveColor,
  textWidth,
  escapeXml,
  STATUS_COLORS,
  DEFAULT_COLOR,
};
