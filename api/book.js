// api/book.js
// Booking enquiry handler
// Channels: Supabase (DB) → Resend (email) → Telegram (instant push)

'use strict';

const { createClient } = require('@supabase/supabase-js');
const { isOriginAllowed } = require('../lib/cors');
let Resend;
try { Resend = require('resend').Resend; } catch (_) {}

// ── Rate limiting (in-memory per function instance) ───────────
const rateLimitMap = new Map();
function isRateLimited(ip) {
  const now  = Date.now();
  const hits = (rateLimitMap.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  if (hits.length >= 5) return true;
  hits.push(now);
  rateLimitMap.set(ip, hits);
  if (rateLimitMap.size > 500) rateLimitMap.delete(rateLimitMap.keys().next().value);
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

// ── Sanitise & Escape ─────────────────────────────────────────
function san(v, max = 2000) {
  if (typeof v !== 'string') return '';
  return v.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim().slice(0, max);
}

// Single-line sanitiser (strips CR/LF/TAB to prevent header/subject injection)
function sanLine(v, max = 120) {
  return san(v, max).replace(/[\r\n\t]+/g, ' ').trim();
}

function escHtml(v) {
  return String(v || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function format24To12(t24) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t24 || '').trim());
  if (!m) return String(t24 || '').trim();
  let h = parseInt(m[1], 10);
  const min = m[2];
  if (h < 0 || h > 23) return String(t24 || '').trim();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${min} ${ap}`;
}

// ── Allowed fallback services & timeslots ─────────────────────
const DEFAULT_SERVICES = ['Simple Manicure', 'Gel Nails', 'Custom Design', 'Bridal / Special Occasion'];
const LEGACY_DB_SERVICES = new Set(DEFAULT_SERVICES);
const DEFAULT_TIMESLOTS = [
  '10:00 AM', '10:30 AM', '11:00 AM', '11:30 AM',
  '12:00 PM', '12:30 PM', '1:00 PM', '1:30 PM',
  '2:00 PM', '2:30 PM', '3:00 PM', '3:30 PM',
  '4:00 PM', '4:30 PM', '5:00 PM', '5:30 PM',
  '6:00 PM', '6:30 PM',
];

// ── Email HTML ────────────────────────────────────────────────
function buildEmail(d) {
  const row = (label, val) => !val ? '' : `
    <tr>
      <td style="padding:9px 14px;font-size:11px;font-weight:700;letter-spacing:.07em;text-transform:uppercase;color:#8F5D87;width:100px;vertical-align:top;">${escHtml(label)}</td>
      <td style="padding:9px 14px;font-size:14px;color:#3D1A47;font-weight:500;">${escHtml(val)}</td>
    </tr>`;
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:20px 8px;background:#fff7fb;font-family:'Helvetica Neue',Arial,sans-serif;">
  <div style="max-width:520px;margin:0 auto;background:#fff;border-radius:20px;overflow:hidden;box-shadow:0 8px 40px rgba(110,58,117,.12);">
    <div style="background:linear-gradient(135deg,#A47DC4,#E890C0);padding:24px 28px;">
      <p style="margin:0 0 4px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:rgba(255,255,255,.75);">Floralyn Nail Art Studio</p>
      <h1 style="margin:0;font-size:20px;color:#fff;font-weight:700;">💅 New Booking Request</h1>
    </div>
    <div style="padding:24px 28px;">
      <table style="width:100%;border-collapse:collapse;border:1px solid #F2D6F3;border-radius:12px;overflow:hidden;">
        ${row('Name', d.from_name)}
        ${row('Phone', d.phone)}
        ${row('Date', d.date)}
        ${row('Time', d.time)}
        ${row('Service', d.service)}
        ${row('Note', d.message)}
      </table>
      <div style="margin-top:20px;padding:14px 18px;background:#fff7fb;border-radius:12px;border-left:3px solid #A47DC4;">
        <p style="margin:0;font-size:13px;color:#6E3A75;font-weight:600;">Action Required</p>
        <p style="margin:4px 0 0;font-size:12px;color:#8F5D87;line-height:1.5;">Contact ${escHtml(d.from_name)} at ${escHtml(d.phone)} to confirm their slot.</p>
      </div>
    </div>
    <div style="padding:12px 28px 16px;border-top:1px solid #F2D6F3;">
      <p style="margin:0;font-size:11px;color:#8F5D87;">Floralyn booking system · floralyn-nails.vercel.app</p>
    </div>
  </div>
</body></html>`;
}

// ── Parse human-readable date to ISO & UTC calendar metadata ──
function parseDisplayDate(str) {
  if (!str) return null;
  const trimmed = String(str).trim();
  let y, m, d;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    [y, m, d] = trimmed.split('-').map(Number);
  } else {
    const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    const match = trimmed.match(/(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})/);
    if (!match) return null;
    d = parseInt(match[1], 10);
    m = MONTHS[match[2].toLowerCase()];
    y = parseInt(match[3], 10);
  }
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return {
    iso: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    utcMs: dt.getTime(),
    dayOfWeek: dt.getUTCDay(),
  };
}

function getTodayIstMs() {
  const istIso = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const [y, m, d] = istIso.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

// ── Main handler ──────────────────────────────────────────────
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  // CORS
  const origin = req.headers.origin || '';
  const ok = isOriginAllowed(origin);
  if (ok && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST')   return res.status(405).json({ ok: false, error: 'Method not allowed.' });
  if (origin && !ok)           return res.status(403).json({ ok: false, error: 'Origin not allowed.' });

  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  if (!ctype.includes('application/json')) {
    return res.status(415).json({ ok: false, error: 'Content-Type must be application/json.' });
  }

  // Rate limit
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return res.status(429).json({ ok: false, error: 'Too many requests. Try again in 10 minutes.' });
  }

  // Parse body
  let body;
  try {
    if (req.body) {
      body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    } else {
      const raw = await new Promise((resolve, reject) => {
        let s = '';
        req.on('data', c => { s += c; if (s.length > 16384) reject(new Error('Too large')); });
        req.on('end', () => resolve(s));
        req.on('error', reject);
      });
      body = JSON.parse(raw);
    }
  } catch { return res.status(400).json({ ok: false, error: 'Invalid request body.' }); }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ ok: false, error: 'Invalid body.' });
  }

  // Honeypot
  if (body._h) return res.status(200).json({ ok: true });

  // Validate fields
  const from_name = sanLine(body.from_name, 100);
  const phone     = sanLine(body.phone, 24);
  const date      = sanLine(body.date, 60);
  const time      = sanLine(body.time, 30);
  const service   = sanLine(body.service || '', 100);
  const message   = san(body.message || '', 800);

  if (body.consent !== true) {
    return res.status(400).json({ ok: false, error: 'Please accept the Privacy Policy before submitting your booking request.' });
  }
  if (!from_name || from_name.length < 2) return res.status(400).json({ ok: false, error: 'Valid name is required.' });
  if (!phone || !/^[\d\s+\-().]{7,20}$/.test(phone)) return res.status(400).json({ ok: false, error: 'Valid phone number is required.' });
  if (!date)    return res.status(400).json({ ok: false, error: 'Date is required.' });
  if (!time)    return res.status(400).json({ ok: false, error: 'Time is required.' });
  if (!service) return res.status(400).json({ ok: false, error: 'Service selection is required.' });

  const parsedDate = parseDisplayDate(date);
  if (!parsedDate) return res.status(400).json({ ok: false, error: 'Invalid appointment date.' });
  const isoDate = parsedDate.iso;

  const sbUrl = process.env.SUPABASE_URL;
  const sbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const sb    = (sbUrl && sbKey && sbKey !== 'YOUR_SERVICE_ROLE_KEY_HERE')
    ? createClient(sbUrl, sbKey, { auth: { autoRefreshToken: false, persistSession: false } })
    : null;

  // Load dynamic services, booking rules, and timeslots from Supabase when readable
  let allowedServices = [...DEFAULT_SERVICES];
  let bookingCfg = null;
  let timeslotsCfg = null;

  if (sb) {
    try {
      const [svcRes, cfgRes] = await Promise.all([
        sb.from('services').select('name').eq('enabled', true).limit(40),
        sb.from('settings').select('key, value').in('key', ['booking', 'timeslots']),
      ]);
      if (!svcRes.error && Array.isArray(svcRes.data) && svcRes.data.length > 0) {
        allowedServices = svcRes.data.map(r => r.name).filter(Boolean);
      }
      if (!cfgRes.error && Array.isArray(cfgRes.data)) {
        bookingCfg   = cfgRes.data.find(r => r.key === 'booking')?.value || null;
        timeslotsCfg = cfgRes.data.find(r => r.key === 'timeslots')?.value || null;
      }
    } catch (e) {
      console.error('[book:config]', e.message);
    }
  }

  // Enforce advance_days_min/max & closed_days in Asia/Kolkata (IST)
  const minRaw = Number(bookingCfg?.advance_days_min);
  const maxRaw = Number(bookingCfg?.advance_days_max);
  const minDays = Number.isFinite(minRaw) ? Math.max(0, Math.min(30, Math.floor(minRaw))) : 1;
  const maxDays = Number.isFinite(maxRaw) ? Math.max(minDays, Math.min(365, Math.floor(maxRaw))) : 90;
  const closedDays = Array.isArray(bookingCfg?.closed_days)
    ? new Set(bookingCfg.closed_days.map(n => parseInt(n, 10)).filter(n => n >= 0 && n <= 6))
    : new Set([0]);

  const diffDays = Math.round((parsedDate.utcMs - getTodayIstMs()) / 86400000);
  if (diffDays < minDays || diffDays > maxDays) {
    const errMsg = diffDays < minDays
      ? `Appointments require at least ${minDays} day${minDays === 1 ? '' : 's'} advance notice (IST).`
      : `Appointments can be booked up to ${maxDays} days in advance.`;
    return res.status(400).json({ ok: false, error: errMsg });
  }
  if (closedDays.has(parsedDate.dayOfWeek)) {
    return res.status(400).json({ ok: false, error: 'The studio is closed on the selected day. Please choose another date.' });
  }

  // Validate time slot against dynamic settings.timeslots (or default slots)
  const validSlotSet = new Set();
  if (Array.isArray(timeslotsCfg) && timeslotsCfg.length > 0) {
    timeslotsCfg.forEach(slot => {
      if (!slot) return;
      if (slot.label) validSlotSet.add(String(slot.label).trim().toLowerCase());
      if (slot.time) {
        validSlotSet.add(String(slot.time).trim().toLowerCase());
        validSlotSet.add(format24To12(slot.time).toLowerCase());
      }
    });
  }
  if (validSlotSet.size === 0) {
    DEFAULT_TIMESLOTS.forEach(s => validSlotSet.add(s.toLowerCase()));
  }
  if (!validSlotSet.has(time.toLowerCase())) {
    return res.status(400).json({ ok: false, error: 'Please select a valid available time slot.' });
  }

  // Strict service validation — do not silently coerce unknown services
  const matchedSvc = allowedServices.find(s => s.toLowerCase() === service.toLowerCase());
  if (!matchedSvc) {
    return res.status(400).json({ ok: false, error: 'Selected service is unavailable. Please choose a service from the menu.' });
  }
  const normSvc = matchedSvc;

  const data = { from_name, phone, date, time, service: normSvc, message };
  const out  = { ok: false, saved: false, email: false, telegram: false };
  let savedId = null;

  // ── 1. Supabase ───────────────────────────────────────────────
  if (sb) {
    try {
      const { data: inserted, error: e } = await sb.from('appointments').insert({
        name: from_name, phone, preferred_time: time,
        preferred_date: isoDate, service: normSvc,
        message: message || null, status: 'PENDING',
      }).select('id').maybeSingle();

      if (!e) {
        out.saved = true;
        savedId = inserted?.id || null;
      } else if (!LEGACY_DB_SERVICES.has(normSvc)) {
        // Fallback if DB still has legacy 4-value CHECK constraint: preserve booking cleanly
        const taggedMsg = `[Requested Service: ${normSvc}]` + (message ? `\n${message}` : '');
        const { data: ins2, error: e2 } = await sb.from('appointments').insert({
          name: from_name, phone, preferred_time: time,
          preferred_date: isoDate, service: 'Custom Design',
          message: taggedMsg.slice(0, 1000), status: 'PENDING',
        }).select('id').maybeSingle();
        if (!e2) {
          out.saved = true;
          savedId = ins2?.id || null;
        } else {
          console.error('[Supabase fallback]', e2.message);
        }
      } else {
        console.error('[Supabase]', e.message);
      }
    } catch (e) { console.error('[Supabase]', e.message); }
  }

  // ── 2. Resend Email ───────────────────────────────────────────
  const rKey = process.env.RESEND_API_KEY;
  const rTo  = process.env.OWNER_EMAIL || 'floralyyn7@gmail.com';
  if (Resend && rKey) {
    try {
      const resend = new Resend(rKey);
      const r = await resend.emails.send({
        from:    process.env.RESEND_FROM || 'Floralyn Bookings <onboarding@resend.dev>',
        to:      [rTo],
        subject: `New Booking: ${from_name} — ${normSvc} · ${date}`,
        html:    buildEmail(data),
      });
      if (r.error) console.error('[Resend]', r.error);
      else out.email = true;
    } catch (e) { console.error('[Resend]', e.message); }
  }

  // ── 3. Telegram (HTML parse_mode, multi-recipient) ────────────
  const tgToken   = process.env.TELEGRAM_BOT_TOKEN;
  const tgChatIds = (process.env.TELEGRAM_CHAT_ID || '')
    .split(',').map(s => s.trim()).filter(Boolean);

  if (tgToken && tgChatIds.length) {
    const tgMsg =
      `💅 <b>New Floralyn Booking!</b>\n\n` +
      `👤 <b>Name:</b> ${escHtml(from_name)}\n` +
      `📞 <b>Phone:</b> <code>${escHtml(phone)}</code>\n` +
      `📅 <b>Date:</b> ${escHtml(date)}\n` +
      `⏰ <b>Time:</b> ${escHtml(time)}\n` +
      `💎 <b>Service:</b> ${escHtml(normSvc)}` +
      (message ? `\n💬 <b>Note:</b> ${escHtml(message)}` : '') +
      `\n\n<i>Contact client to confirm 🌸</i>`;

    const sends = tgChatIds.map(chatId =>
      fetch(`https://api.telegram.org/bot${tgToken}/sendMessage`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ chat_id: chatId, text: tgMsg, parse_mode: 'HTML' }),
      })
      .then(r => r.json().catch(() => ({})))
      .then(d => { if (!d.ok) console.error(`[Telegram:${chatId}]`, d.description); return Boolean(d.ok); })
      .catch(e => { console.error(`[Telegram:${chatId}]`, e.message); return false; })
    );
    const sent = await Promise.all(sends);
    out.telegram = sent.some(Boolean);
  }

  if (!out.saved) {
    console.error('[book] Database persistence failed', {
      service: normSvc,
      preferred_date: isoDate,
      email_notified: out.email,
      telegram_notified: out.telegram,
    });
  } else if (sb) {
    try {
      await sb.from('audit_log').insert({
        action: 'BOOKING_SUBMITTED',
        entity_type: 'appointment',
        entity_id: savedId ? String(savedId) : null,
        details: {
          service: normSvc,
          preferred_date: isoDate,
          preferred_time: time,
          ip,
          email: out.email,
          telegram: out.telegram,
        },
      });
    } catch (_) {}
  }

  // Never report success if DB save AND all notification channels failed
  if (!out.saved && !out.email && !out.telegram) {
    return res.status(502).json({
      ok: false,
      saved: false,
      email: false,
      telegram: false,
      error: 'Unable to record booking right now. Please email floralyyn7@gmail.com or try again shortly.',
    });
  }

  out.ok = true;
  return res.status(200).json(out);
};
