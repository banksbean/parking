// Cloudflare Worker: POST /api/pass {plate, state, start: "YYYY-MM-DD", days: 1-5}
// Signs in to the City of Bend permit portal with the resident's account (Worker secrets
// CMR_EMAIL / CMR_PASSWORD) and creates a free Old Bend Guest Permit for the plate.

import { login } from './auth.js';
import { createGuestPermit, PortalError } from './portal.js';

const ALLOWED_ORIGINS = ['https://parking.beansalad.org', 'https://banksbean.github.io'];
const MAX_DAYS_AHEAD = 10; // portal rule: no more than ten days in advance
const TOKEN_CACHE_KEY = 'https://parking-pass.internal/token';

function cors(req) {
  const origin = req.headers.get('origin') || '';
  const ok = ALLOWED_ORIGINS.includes(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  return {
    'access-control-allow-origin': ok ? origin : ALLOWED_ORIGINS[0],
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    vary: 'origin',
  };
}

function json(req, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-robots-tag': 'noindex, nofollow, noarchive', ...cors(req) },
  });
}

function bendToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

function daysBetween(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 864e5);
}

function fmtRange(start, end) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', month: 'short', day: 'numeric' });
  const s = f.format(new Date(start));
  const e = f.format(new Date(end));
  return s === e ? `all day ${s}` : `${s} through ${e}`;
}

async function getToken(env, force = false) {
  const cache = caches.default;
  if (!force) {
    const hit = await cache.match(TOKEN_CACHE_KEY);
    if (hit) {
      const t = await hit.json();
      if (t.expiresAt > Date.now() + 60_000) return t.token;
    }
  }
  const t = await login(env.CMR_EMAIL, env.CMR_PASSWORD);
  const ttl = Math.max(60, Math.floor((t.expiresAt - Date.now()) / 1000));
  await cache.put(TOKEN_CACHE_KEY, new Response(JSON.stringify(t), { headers: { 'cache-control': `max-age=${ttl}` } }));
  return t.token;
}

async function handlePass(req, env) {
  let body;
  try { body = await req.json(); } catch { return json(req, 400, { ok: false, error: 'Bad request' }); }

  const plate = String(body.plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const state = String(body.state || 'OR').toUpperCase();
  const days = Number(body.days || 5); // default: 5 days starting today
  const today = bendToday();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(body.start || '') ? body.start : today;

  if (plate.length < 2 || plate.length > 17) return json(req, 400, { ok: false, error: 'That plate does not look right.' });
  if (!/^[A-Z]{2}$/.test(state)) return json(req, 400, { ok: false, error: 'Pick a state.' });
  if (!(days >= 1 && days <= 5 && Number.isInteger(days))) return json(req, 400, { ok: false, error: 'Pick 1 to 5 days.' });
  const ahead = daysBetween(today, start);
  if (ahead < 0 || ahead > MAX_DAYS_AHEAD) {
    return json(req, 400, { ok: false, error: `Start date must be between today and ${MAX_DAYS_AHEAD} days from now.` });
  }

  if (env.RATE_LIMITER) {
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const { success } = await env.RATE_LIMITER.limit({ key: ip });
    if (!success) return json(req, 429, { ok: false, error: 'Too many requests. Try again in a minute.' });
  }

  const input = { plate, state, start, days };
  try {
    let token = await getToken(env);
    let permit;
    try {
      permit = await createGuestPermit(token, input);
    } catch (e) {
      if (!(e instanceof PortalError) || e.status !== 401) throw e;
      token = await getToken(env, true); // token revoked early: sign in again once
      permit = await createGuestPermit(token, input);
    }
    console.log(JSON.stringify({ event: 'permit_created', plate, state, start, days, number: permit.number, status: permit.status }));
    return json(req, 200, { ok: true, plate, state, permit: permit.number, status: permit.status, valid: fmtRange(permit.start, permit.end), start: permit.start, end: permit.end });
  } catch (e) {
    console.log(JSON.stringify({ event: 'permit_failed', plate, state, start, days, error: String(e.message || e) }));
    return json(req, 502, { ok: false, error: 'The city permit system did not accept the request. Try again, or text Ryan.' });
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (url.pathname === '/api/pass' && req.method === 'POST') return handlePass(req, env);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain', 'x-robots-tag': 'noindex' } });
    if (url.pathname === '/api/health') return json(req, 200, { ok: true });
    return json(req, 404, { ok: false, error: 'Not found' });
  },
};
