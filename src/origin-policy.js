'use strict';

function originAllowed(origin, pathname, allowlist) {
  return !origin || pathname === '/api/v1/payments/zarinpal/callback' || allowlist.includes(origin);
}

module.exports = { originAllowed };
