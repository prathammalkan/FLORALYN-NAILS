// api/admin-login.js
// Secure server-side admin authentication — credentials never touch the browser
'use strict';

const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');
const { isOriginAllowed } = require('../lib/cors');

// ── In-memory rate limiter (5 attempts / 15 min per IP) ───────
const _rl = new Map();
function rateLimited(ip) {
  const now   = Date.now();
  const WIN   = 15 * 60 * 1000;   // 15 min window
  const LIMIT = 5;
  const hits  = (_rl.get(ip) || []).filter(t => now - t < WIN);
  if (hits.length >= LIMIT) return true;
  hits.push(now);
  _rl.set(ip, hits);
  if (_rl.size > 1000) _rl.delete(_rl.keys().next().value); // evict oldest
  return false;
}

function getClientIp(req) {
  const raw = req.headers['x-vercel-forwarded-for']
    || req.headers['x-real-ip']
    || req.headers['x-forwarded-for']
    || req.socket?.remoteAddress
    || 'unknown';
  return String(raw).split(',')[0].trim();
}

// ── Constant-time string compare via SHA-256 + timingSafeEqual ─
function safeEq(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

async function recordAuthAudit(supabaseUrl, serviceKey, action, details) {
  if (!supabaseUrl || !serviceKey || serviceKey === 'YOUR_SERVICE_ROLE_KEY_HERE') return;
  try {
    const sbAdmin = createClient(supabaseUrl, serviceKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
    await sbAdmin.from('audit_log').insert({
      action,
      entity_type: 'auth',
      entity_id: 'admin',
      details,
    });
  } catch (_) {}
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // Same-origin / CSRF guard
  const origin   = req.headers.origin || '';
  const originOk = isOriginAllowed(origin);
  if (origin && originOk) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST')   return res.status(405).json({ error: 'Method not allowed.' });
  if (origin && !originOk)     return res.status(403).json({ error: 'Origin not allowed.' });

  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  if (!ctype.includes('application/json')) {
    return res.status(415).json({ error: 'Content-Type must be application/json.' });
  }

  // Rate limit by IP
  const ip = getClientIp(req);
  if (rateLimited(ip)) {
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  }

  // Parse body
  let body;
  try {
    if (req.body) {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } else {
      const raw = await new Promise((resolve, reject) => {
        let s = '';
        req.on('data', c => { s += c; if (s.length > 4096) reject(new Error('Too large')); });
        req.on('end',  () => resolve(s));
        req.on('error', reject);
      });
      body = JSON.parse(raw);
    }
  } catch { return res.status(400).json({ error: 'Invalid request body.' }); }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ error: 'Invalid body.' });
  }

  const { username, password } = body;
  if (!username || !password || typeof username !== 'string' || typeof password !== 'string') {
    return res.status(400).json({ error: 'Username and password are required.' });
  }

  // Read credentials from env — never hardcoded
  const expectedUser = process.env.ADMIN_USERNAME;
  const expectedPass = process.env.ADMIN_PASSWORD;
  const supabaseUrl  = process.env.SUPABASE_URL;
  const serviceKey   = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const anonKey      = process.env.SUPABASE_ANON_KEY;

  if (!expectedUser || !expectedPass) {
    console.error('[admin-login] ADMIN_USERNAME or ADMIN_PASSWORD env vars not set');
    return res.status(503).json({ error: 'Admin authentication is not configured.' });
  }

  // Constant-time comparison to prevent timing attacks
  const userOk = safeEq(username.trim(), expectedUser.trim());
  const passOk = safeEq(password, expectedPass);

  if (!userOk || !passOk) {
    await recordAuthAudit(supabaseUrl, serviceKey, 'ADMIN_LOGIN_FAILED', { ip });
    await new Promise(r => setTimeout(r, 600 + Math.random() * 400));
    return res.status(401).json({ error: 'Invalid username or password.' });
  }

  if (!supabaseUrl || !anonKey) {
    return res.status(503).json({ error: 'Supabase not configured on server.' });
  }

  const ADMIN_EMAIL = 'floralyn.admin@internal.app'; // internal only, never exposed to users

  try {
    const sb = createClient(supabaseUrl, anonKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Try direct sign-in first to avoid unnecessary admin mutations on every login
    let { data: authData, error: authErr } = await sb.auth.signInWithPassword({
      email:    ADMIN_EMAIL,
      password: expectedPass,
    });

    const hasAdminRole = authData?.user?.app_metadata?.role === 'admin';

    // Sync/provision admin user with immutable app_metadata.role = 'admin' only when needed
    if ((authErr || !hasAdminRole) && serviceKey && serviceKey !== 'YOUR_SERVICE_ROLE_KEY_HERE') {
      try {
        const sbAdmin = createClient(supabaseUrl, serviceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        let existing = authData?.user || null;
        if (!existing) {
          const { data: list } = await sbAdmin.auth.admin.listUsers({ perPage: 200 });
          existing = (list?.users || []).find(u => u.email === ADMIN_EMAIL) || null;
        }
        if (existing) {
          await sbAdmin.auth.admin.updateUserById(existing.id, {
            password: expectedPass,
            email_confirm: true,
            app_metadata: { ...(existing.app_metadata || {}), role: 'admin' },
          });
        } else {
          await sbAdmin.auth.admin.createUser({
            email: ADMIN_EMAIL,
            password: expectedPass,
            email_confirm: true,
            app_metadata: { role: 'admin' },
          });
        }

        const retry = await sb.auth.signInWithPassword({
          email:    ADMIN_EMAIL,
          password: expectedPass,
        });
        authData = retry.data;
        authErr  = retry.error;
      } catch (e) {
        console.error('[admin-login] Supabase admin setup error:', e.message);
      }
    }

    if (authErr || !authData?.session) {
      console.error('[admin-login] Supabase signIn error:', authErr?.message || 'No session');
      await recordAuthAudit(supabaseUrl, serviceKey, 'ADMIN_LOGIN_FAILED', { ip, reason: 'supabase_signin' });
      return res.status(401).json({ error: 'Authentication failed. Please contact support.' });
    }

    await recordAuthAudit(supabaseUrl, serviceKey, 'ADMIN_LOGIN_SUCCESS', { ip });
    return res.status(200).json({ ok: true, session: authData.session });
  } catch (e) {
    console.error('[admin-login] Fatal error:', e.message);
    return res.status(500).json({ error: 'Internal error. Please try again.' });
  }
};
