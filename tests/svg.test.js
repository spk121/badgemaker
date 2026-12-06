// Run with: node --test tests/
// Set UPDATE_FIXTURES=1 to rewrite tests/fixtures/*.svg from this implementation.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { makeBadge, makeTextPanel, excerpt, resolveColor, textWidth } = require('../src/svg');

const FIXTURES = path.join(__dirname, 'fixtures');
const cases = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'cases.json'), 'utf8'));

function render(c) {
  if (c.type === 'badge') return makeBadge({ label: c.label, status: c.status, color: c.color });
  let text = c.textFile ? fs.readFileSync(path.join(FIXTURES, c.textFile), 'utf8') : c.text;
  const shown = excerpt(text, {
    startPattern: c.startPattern || '',
    startMatch: c.startMatch || 'last',
    maxLines: c.maxLines || 0,
  });
  const fallback = c.noMatchText || c.missingText || 'No output';
  return makeTextPanel(shown === null ? fallback : shown, { maxColumns: c.maxColumns ?? 200 });
}

for (const c of cases) {
  test(`fixture ${c.name}`, () => {
    const file = path.join(FIXTURES, `${c.name}.svg`);
    const svg = render(c);
    if (process.env.UPDATE_FIXTURES) fs.writeFileSync(file, svg);
    assert.equal(svg, fs.readFileSync(file, 'utf8'));
  });
}

test('status keywords pick colors, case-insensitively', () => {
  assert.equal(resolveColor('success'), '#2ea043');
  assert.equal(resolveColor(' Failure '), '#cf222e');
  assert.equal(resolveColor('whatever'), '#0969da');
  assert.equal(resolveColor('failure', 'blue'), 'blue');
});

test('warning colors keep white badge text readable across the gradient', () => {
  const color = resolveColor('warning');
  assert.equal(resolveColor('unstable'), color);
  assert.equal(color, '#6b4f00');
  const linear = (channel) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (rgb) =>
    rgb.map((channel) => linear(channel)).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
  const top = color.match(/[0-9a-f]{2}/gi).map((hex) => parseInt(hex, 16) * 0.8 + 255 * 0.2);
  assert.ok((1.05 / (luminance(top) + 0.05)) >= 4.5);
});

test('rejects colors that could break out of the attribute', () => {
  assert.throws(() => resolveColor('x', 'red" onload="alert(1)'), /Invalid color/);
  assert.throws(() => resolveColor('x', 'url(#evil)'), /Invalid color/);
});

test('empty status is an error', () => {
  assert.throws(() => makeBadge({ label: 'x', status: '' }), /status/);
});

test('text width is monotonic and whole', () => {
  assert.ok(textWidth('MMMM') > textWidth('iiii'));
  assert.equal(textWidth('abc') % 1, 0);
});

test('excerpt', () => {
  assert.equal(excerpt('a\nb\nc', { startPattern: 'b' }), 'b\nc');
  assert.equal(excerpt('T 1\nx\nT 2\ny', { startPattern: '^T' }), 'T 2\ny');
  assert.equal(excerpt('T 1\nx\nT 2\ny', { startPattern: '^T', startMatch: 'first', maxLines: 2 }), 'T 1\nx');
  assert.equal(excerpt('a\u0000b\nc'), 'ab\nc');
  assert.throws(() => excerpt('x', { startMatch: 'middle' }), /start-match/);
  assert.equal(excerpt('a\nb\nc', { startPattern: 'z' }), null);
  assert.equal(excerpt('a\nb\nc', { maxLines: 2 }), 'a\nb');
});

test('output is well-formed enough to have no raw control characters', () => {
  const svg = makeTextPanel('a\u0001b\u001bc');
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(svg));
});

test('a whole log on one line cannot make a giant image', () => {
  const svg = makeTextPanel('x'.repeat(1_000_000));
  assert.ok(svg.length < 2000);
  assert.match(svg, /width="1616"/); // 200 columns * 8px + 16px padding
  assert.match(svg, /\u2026<\/tspan>/);
  assert.match(makeTextPanel('x'.repeat(300), { maxColumns: 0 }), /width="2416"/);
});
