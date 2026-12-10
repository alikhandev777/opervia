'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeOrigin, sameOrigin } = require('../src/origin.cjs');
test('canonical HTTPS endpoint and strict origin matching', () => {
  assert.equal(normalizeOrigin(' https://erp.example.com:8443/ '), 'https://erp.example.com:8443');
  assert.equal(sameOrigin('https://erp.example.com:8443/api/v1', 'https://erp.example.com:8443'), true);
  for (const value of ['http://localhost', 'file:///tmp/app', 'https://u:p@example.com', 'https://example.com/api', 'https://example.com/?x=1', 'https://example.com/#x']) assert.throws(() => normalizeOrigin(value));
  assert.equal(sameOrigin('https://erp.example.com.evil.test/', 'https://erp.example.com'), false);
});
