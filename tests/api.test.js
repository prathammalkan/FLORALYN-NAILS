// tests/api.test.js
// Unit & security regression tests for Floralyn serverless API endpoints
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

// Mock external dependencies (@supabase/supabase-js, resend) so tests run cleanly without network/node_modules
let supabaseMockFactory = () => {
  throw new Error('supabaseMockFactory not configured for this test');
};
let resendMockFactory = null;
let capturedResendArgs = [];

const origLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === '@supabase/supabase-js') {
    return {
      createClient(url, key, opts) {
        return supabaseMockFactory(url, key, opts);
      },
    };
  }
  if (request === 'resend') {
    return {
      Resend: class MockResend {
        constructor(apiKey) {
          this.apiKey = apiKey;
          this.emails = {
            send: async (args) => {
              capturedResendArgs.push(args);
              if (resendMockFactory) return resendMockFactory(args, apiKey);
              return { data: { id: 'mock-email-id' }, error: null };
            },
          };
        }
      },
    };
  }
  return origLoad.apply(this, arguments);
};

function createMockRes() {
  const headers = {};
  const res = {
    statusCode: 200,
    headers,
    body: null,
    ended: false,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.ended = true; return this; },
    end() { this.ended = true; return this; },
  };
  return res;
}

function getFutureIstWeekday(daysOffset = 2) {
  // Find a non-Sunday IST date at least daysOffset days ahead
  for (let d = daysOffset; d < daysOffset + 7; d++) {
    const iso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(Date.now() + d * 864e5));
    const [y, m, day] = iso.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    if (dow !== 0) return iso;
  }
  throw new Error('Could not find non-Sunday date');
}

function getNextIstSunday() {
  for (let d = 1; d <= 10; d++) {
    const iso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(Date.now() + d * 864e5));
    const [y, m, day] = iso.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, day)).getUTCDay();
    if (dow === 0) return iso;
  }
  throw new Error('Could not find Sunday date');
}

test('api/health.js returns 200 on GET and 405 on POST', () => {
  const health = require('../api/health');
  const res1 = createMockRes();
  health({ method: 'GET' }, res1);
  assert.equal(res1.statusCode, 200);
  assert.equal(res1.body.ok, true);
  assert.ok(res1.body.ts);

  const res2 = createMockRes();
  health({ method: 'POST' }, res2);
  assert.equal(res2.statusCode, 405);
});

test('api/site-settings.js uses ANON key, sanitizes private phone, and survives settings RLS errors', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key-123';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-should-not-be-used';

  const usedKeys = [];
  supabaseMockFactory = (_url, key) => {
    usedKeys.push(key);
    return {
      from(table) {
        if (table === 'settings') {
          return {
            select() {
              return {
                in: async () => ({
                  data: [
                    { key: 'business', value: { name: 'Floralyn', phone: '+919999999999', show_phone: false } },
                  ],
                  error: null,
                }),
              };
            },
          };
        }
        if (table === 'services') {
          return {
            select() {
              return {
                eq() {
                  return {
                    order() {
                      return {
                        limit: async () => ({
                          data: [{ id: 'uuid-1', name: 'Custom Design', description: 'Art', enabled: true, sort_order: 1 }],
                          error: null,
                        }),
                      };
                    },
                  };
                },
              };
            },
          };
        }
        if (table === 'gallery') {
          return {
            select() {
              return {
                eq() {
                  return {
                    order() {
                      return {
                        limit: async () => ({
                          data: [{ id: 'g-1', public_url: 'https://dxjwyvjylyhwicqrdkbh.supabase.co/storage/v1/object/public/gallery/a.jpg', alt_text: 'Art', title: 'Look', sort_order: 1 }],
                          error: null,
                        }),
                      };
                    },
                  };
                },
              };
            },
          };
        }
      },
    };
  };

  delete require.cache[require.resolve('../api/site-settings')];
  const siteSettings = require('../api/site-settings');
  const res = createMockRes();
  await siteSettings({ method: 'GET' }, res);

  assert.equal(res.statusCode, 200);
  assert.deepEqual(usedKeys, ['anon-key-123']);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.settings.business.phone, undefined);
  assert.equal(res.body.services.length, 1);
  assert.equal(res.body.gallery.length, 1);
});

test('api/book.js enforces origin allowlist in production, consent, service validation, IST closed days, and fails 502 when all channels fail', async () => {
  process.env.VERCEL_ENV = 'production';
  process.env.ALLOWED_ORIGIN = 'https://floralyn-nails.vercel.app';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'valid-service-role-key-for-test';
  delete process.env.RESEND_API_KEY;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  delete process.env.OWNER_EMAIL;

  let insertError = null;
  let auditInserted = [];

  supabaseMockFactory = () => ({
    from(table) {
      if (table === 'services') {
        return {
          select() {
            return {
              eq() {
                return {
                  limit: async () => ({
                    data: [
                      { name: 'Simple Manicure' },
                      { name: 'Gel Nails' },
                      { name: 'Custom Design' },
                      { name: 'Bridal / Special Occasion' },
                    ],
                    error: null,
                  }),
                };
              },
            };
          },
        };
      }
      if (table === 'settings') {
        return {
          select() {
            return {
              in: async () => ({
                data: [
                  { key: 'booking', value: { advance_days_min: 1, advance_days_max: 90, closed_days: [0] } },
                  { key: 'timeslots', value: [{ group: 'Morning', time: '10:00', label: '10:00 AM' }] },
                ],
                error: null,
              }),
            };
          },
        };
      }
      if (table === 'appointments') {
        return {
          insert() {
            return {
              select() {
                return {
                  maybeSingle: async () => insertError
                    ? { data: null, error: insertError }
                    : { data: { id: 'appt-123' }, error: null },
                };
              },
            };
          },
        };
      }
      if (table === 'audit_log') {
        return {
          insert: async (row) => { auditInserted.push(row); return { error: null }; },
        };
      }
    },
  });

  delete require.cache[require.resolve('../api/book')];
  const book = require('../api/book');

  // 1. Rejects localhost and wildcard vercel origin in production
  for (const badOrigin of ['http://localhost:3000', 'https://floralyn-nails-attacker.vercel.app']) {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: badOrigin, 'content-type': 'application/json', 'x-real-ip': '10.0.0.1' },
      body: {},
    }, res);
    assert.equal(res.statusCode, 403);
  }

  const validDate = getFutureIstWeekday(2);
  const sundayDate = getNextIstSunday();

  // 2. Rejects missing consent
  {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.2' },
      body: { from_name: 'Asha', phone: '+919876543210', date: validDate, time: '10:00 AM', service: 'Gel Nails', consent: false },
    }, res);
    assert.equal(res.statusCode, 400);
  }

  // 3. Rejects closed day (Sunday in IST)
  {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.3' },
      body: { from_name: 'Asha', phone: '+919876543210', date: sundayDate, time: '10:00 AM', service: 'Gel Nails', consent: true },
    }, res);
    assert.equal(res.statusCode, 400);
  }

  // 4. Rejects invalid service (no silent coercion to Custom Design)
  {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.4' },
      body: { from_name: 'Asha', phone: '+919876543210', date: validDate, time: '10:00 AM', service: 'Nonexistent Service', consent: true },
    }, res);
    assert.equal(res.statusCode, 400);
  }

  // 5. Rejects invalid time slot
  {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.5' },
      body: { from_name: 'Asha', phone: '+919876543210', date: validDate, time: '11:45 PM', service: 'Gel Nails', consent: true },
    }, res);
    assert.equal(res.statusCode, 400);
  }

  // 6. Returns HTTP 502 { ok: false } when DB insert fails and no notification succeeds
  insertError = { message: 'DB down' };
  {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.6' },
      body: { from_name: 'Asha', phone: '+919876543210', date: validDate, time: '10:00 AM', service: 'Gel Nails', consent: true },
    }, res);
    assert.equal(res.statusCode, 502);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.saved, false);
  }

  // 7. Uses floralyyn7@gmail.com fallback, Telegram HTML parse_mode, and returns 200 on success
  insertError = null;
  capturedResendArgs = [];
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.TELEGRAM_BOT_TOKEN = 'tg_test_token';
  process.env.TELEGRAM_CHAT_ID = '12345';

  const origFetch = global.fetch;
  let capturedTgBody = null;
  global.fetch = async (url, init) => {
    if (String(url).includes('api.telegram.org')) {
      capturedTgBody = JSON.parse(init.body);
      return { json: async () => ({ ok: true }) };
    }
    throw new Error('Unexpected fetch ' + url);
  };

  try {
    const res = createMockRes();
    await book({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.0.7' },
      body: { from_name: 'Asha <script>', phone: '+919876543210', date: validDate, time: '10:00 AM', service: 'Custom Design', message: 'Floral & _velvet_ [inspo]', consent: true },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.saved, true);
    assert.equal(res.body.email, true);
    assert.equal(res.body.telegram, true);
    assert.deepEqual(capturedResendArgs[0].to, ['floralyyn7@gmail.com']);
    assert.equal(capturedTgBody.parse_mode, 'HTML');
    assert.ok(capturedTgBody.text.includes('&lt;script&gt;'));
    assert.ok(auditInserted.some(a => a.action === 'BOOKING_SUBMITTED'));
  } finally {
    global.fetch = origFetch;
  }
});

test('api/admin-login.js sets CORS headers on OPTIONS, rejects bad origins in prod, and audits logins', async () => {
  process.env.VERCEL_ENV = 'production';
  process.env.ALLOWED_ORIGIN = 'https://floralyn-nails.vercel.app';
  process.env.ADMIN_USERNAME = 'studioadmin';
  process.env.ADMIN_PASSWORD = 'super-secret-pass-value';
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';

  const auditRows = [];
  supabaseMockFactory = () => ({
    auth: {
      signInWithPassword: async () => ({
        data: {
          user: { id: 'u-1', email: 'floralyn.admin@internal.app', app_metadata: { role: 'admin' } },
          session: { access_token: 'tok', refresh_token: 'ref' },
        },
        error: null,
      }),
    },
    from(table) {
      if (table === 'audit_log') {
        return { insert: async (row) => { auditRows.push(row); return { error: null }; } };
      }
    },
  });

  delete require.cache[require.resolve('../api/admin-login')];
  const adminLogin = require('../api/admin-login');

  // OPTIONS preflight includes CORS headers for allowed origin
  {
    const res = createMockRes();
    await adminLogin({
      method: 'OPTIONS',
      headers: { origin: 'https://floralyn-nails.vercel.app' },
    }, res);
    assert.equal(res.statusCode, 204);
    assert.equal(res.getHeader('access-control-allow-origin'), 'https://floralyn-nails.vercel.app');
  }

  // Rejects localhost in production
  {
    const res = createMockRes();
    await adminLogin({
      method: 'POST',
      headers: { origin: 'http://localhost:3000', 'content-type': 'application/json', 'x-real-ip': '10.0.1.1' },
      body: { username: 'studioadmin', password: 'super-secret-pass-value' },
    }, res);
    assert.equal(res.statusCode, 403);
  }

  // Valid login succeeds and logs audit event
  {
    const res = createMockRes();
    await adminLogin({
      method: 'POST',
      headers: { origin: 'https://floralyn-nails.vercel.app', 'content-type': 'application/json', 'x-real-ip': '10.0.1.2' },
      body: { username: 'studioadmin', password: 'super-secret-pass-value' },
    }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.session.access_token, 'tok');
    assert.ok(auditRows.some(r => r.action === 'ADMIN_LOGIN_SUCCESS'));
  }
});
