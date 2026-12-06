'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { markdownImage } = require('../src/main');

test('Markdown escapes alt text and wraps URLs in angle brackets', () => {
  assert.equal(
    markdownImage('status\\ [x]', 'https://example.test/check).svg'),
    '![status\\\\ \\[x\\]](<https://example.test/check).svg>)',
  );
});
