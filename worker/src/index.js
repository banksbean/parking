// Cloudflare Worker: POST /api/pass {plate, state, start: "YYYY-MM-DD", days: 1-5, renew: bool}
// Signs in to the City of Bend permit portal with the resident's account (Worker secrets
// CMR_EMAIL / CMR_PASSWORD) and creates a free Old Bend Guest Permit for the plate.
// With renew: true the plate is also renewed every 5 days for a year (see renewals.js).
// POST /api/renewals {tokens} | {cancel: token} for guests, {admin: code[, plate, state]} for the resident.

import { bookPermit } from './book.js';
import { bendDate, daysBetween, fmtRange } from './dates.js';

export { Renewals } from './renewals.js';

const ALLOWED_ORIGINS = ['https://parking.beansalad.org', 'https://banksbean.github.io'];
const MAX_DAYS_AHEAD = 10; // portal rule: no more than ten days in advance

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

const cleanPlate = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const cleanState = (v) => String(v || 'OR').toUpperCase();
const renewals = (env) => env.RENEWALS.get(env.RENEWALS.idFromName('all'));

async function limited(req, env) {
  if (!env.RATE_LIMITER) return false;
  const ip = req.headers.get('cf-connecting-ip') || 'unknown';
  return !(await env.RATE_LIMITER.limit({ key: ip })).success;
}

async function handlePass(req, env) {
  let body;
  try { body = await req.json(); } catch { return json(req, 400, { ok: false, error: 'Bad request' }); }

  const plate = cleanPlate(body.plate);
  const state = cleanState(body.state);
  const days = Number(body.days || 5); // default: 5 days starting today
  const today = bendDate();
  const start = /^\d{4}-\d{2}-\d{2}$/.test(body.start || '') ? body.start : today;

  if (plate.length < 2 || plate.length > 17) return json(req, 400, { ok: false, error: 'That plate does not look right.' });
  if (!/^[A-Z]{2}$/.test(state)) return json(req, 400, { ok: false, error: 'Pick a state.' });
  if (!(days >= 1 && days <= 5 && Number.isInteger(days))) return json(req, 400, { ok: false, error: 'Pick 1 to 5 days.' });
  const ahead = daysBetween(today, start);
  if (ahead < 0 || ahead > MAX_DAYS_AHEAD) {
    return json(req, 400, { ok: false, error: `Start date must be between today and ${MAX_DAYS_AHEAD} days from now.` });
  }

  if (await limited(req, env)) return json(req, 429, { ok: false, error: 'Too many requests. Try again in a minute.' });

  const renew = body.renew === true;
  if (renew) {
    const blocked = await renewals(env).blocked(plate, state);
    if (blocked) return json(req, 409, { ok: false, error: blocked });
  }

  const input = { plate, state, start, days };
  try {
    const permit = await bookPermit(env, input);
    console.log(JSON.stringify({ event: 'permit_created', plate, state, start, days, number: permit.number, status: permit.status }));
    let renewal;
    if (renew) {
      // The permit exists by now, so a storage failure must not be reported as a failed permit.
      renewal = await renewals(env).add({ ...input, permit }).catch((e) => {
        console.log(JSON.stringify({ event: 'renewal_add_failed', error: String(e.message || e) }));
        return { error: 'Automatic renewal could not be set up.' };
      });
    }
    return json(req, 200, { ok: true, renewal, plate, state, permit: permit.number, status: permit.status, valid: fmtRange(permit.start, permit.end), start: permit.start, end: permit.end });
  } catch (e) {
    console.log(JSON.stringify({ event: 'permit_failed', plate, state, start, days, error: String(e.message || e) }));
    return json(req, 502, { ok: false, error: 'The city permit system did not accept the request. Try again, or text Ryan.' });
  }
}

async function handleRenewals(req, env) {
  let body;
  try { body = await req.json(); } catch { /* handled below */ }
  if (!body || typeof body !== 'object') return json(req, 400, { ok: false, error: 'Bad request' });
  if (await limited(req, env)) return json(req, 429, { ok: false, error: 'Too many requests. Try again in a minute.' });
  const store = renewals(env);

  if (body.admin !== undefined) {
    if (!env.ADMIN_CODE || body.admin !== env.ADMIN_CODE) return json(req, 403, { ok: false, error: 'That code is not right.' });
    if (body.plate) await store.adminCancel(cleanPlate(body.plate), cleanState(body.state));
    return json(req, 200, { ok: true, renewals: await store.adminList() });
  }
  if (typeof body.cancel === 'string') return json(req, 200, { ok: true, cancelled: await store.cancel(body.cancel) });
  if (Array.isArray(body.tokens)) return json(req, 200, { ok: true, renewals: await store.status(body.tokens.slice(0, 50)) });
  return json(req, 400, { ok: false, error: 'Bad request' });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    if (url.pathname === '/api/pass' && req.method === 'POST') return handlePass(req, env);
    if (url.pathname === '/api/renewals' && req.method === 'POST') return handleRenewals(req, env);
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain', 'x-robots-tag': 'noindex' } });
    if (url.pathname === '/api/health') return json(req, 200, { ok: true });
    return json(req, 404, { ok: false, error: 'Not found' });
  },
};
