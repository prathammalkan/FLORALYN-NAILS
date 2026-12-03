// lib/cors.js
// Shared explicit origin allowlist for API endpoints
'use strict';

function getAllowedOrigins() {
  const raw = process.env.ALLOWED_ORIGIN || 'https://floralyn-nails.vercel.app';
  const set = new Set(
    String(raw)
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );
  set.add('https://floralyn-nails.vercel.app');

  if (process.env.VERCEL_URL) {
    set.add(`https://${String(process.env.VERCEL_URL).trim()}`);
  }

  if (process.env.VERCEL_ENV !== 'production') {
    set.add('http://localhost:3000');
    set.add('http://localhost:5500');
    set.add('http://127.0.0.1:3000');
    set.add('http://127.0.0.1:5500');
  }

  return set;
}

function isOriginAllowed(origin) {
  if (!origin) return true;
  return getAllowedOrigins().has(origin);
}

module.exports = { getAllowedOrigins, isOriginAllowed };
