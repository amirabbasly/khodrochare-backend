'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { originAllowed } = require('../src/origin-policy');

test('browser origins are exact allowlist matches while native and bank callback requests remain supported', () => {
  const origins = ['https://khodrochare.ir', 'https://app.khodrochare.ir'];
  assert.equal(originAllowed('https://khodrochare.ir', '/api/v1/guest/vehicles/violations/checkout', origins), true);
  assert.equal(originAllowed('https://evil.example', '/api/v1/guest/vehicles/violations/checkout', origins), false);
  assert.equal(originAllowed('https://khodrochare.ir.evil.example', '/api/v1/guest/vehicles/violations/checkout', origins), false);
  assert.equal(originAllowed(null, '/api/v1/guest/vehicles/violations/checkout', origins), true);
  assert.equal(originAllowed('https://zarinpal.com', '/api/v1/payments/zarinpal/callback', origins), true);
});
