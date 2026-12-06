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
  text = excerpt(text, { startPattern: c.startPattern || '', maxLines: c.maxLines || 0 });
  return makeTextPanel(text === null ? c.missingText || 'No output' : text);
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
  assert.equal(excerpt('a\nb\nc', { startPattern: 'z' }), null);
  assert.equal(excerpt('a\nb\nc', { maxLines: 2 }), 'a\nb');
});

test('output is well-formed enough to have no raw control characters', () => {
  const svg = makeTextPanel('a\u0001b\u001bc');
  assert.ok(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(svg));
});
