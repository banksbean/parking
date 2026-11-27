// Signs in to the City of Bend CMR Pay portal (classic Auth0 Universal Login at auth.cmrpay.com)
// with plain HTTP requests and returns an API access token for api.us.passportlabs.io.
//
// Flow (the same requests the browser makes):
//   1. GET  /authorize?...            -> 302 to /login?state=...   (sets _csrf / state cookies)
//   2. GET  /login?...                -> HTML with a base64 config holding _csrf and state
//   3. POST /usernamepassword/login   -> HTML auto-submit form (wa, wresult, wctx)
//   4. POST /login/callback           -> 302 /authorize/resume -> 302 redirect_uri#access_token=...

export const PORTAL = {
  authOrigin: 'https://auth.cmrpay.com',
  tenant: 'passport-cmrpay-prod',
  clientId: '0Cu3ZYnqinDBJlUbnkjDhoXM23AfvFKV',
  connection: 'bendor-customers',
  audience: 'apps.api.passportlabs.io',
  scope: 'read:hydra write:hydra',
  operatorId: '9410a1c1-28f4-4d55-b817-9c7ae47fe8e4',
  redirectUri: 'https://bendor.cmrpay.com?hydra_redirect=%2Fdashboard%2Flanding',
};

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

class CookieJar {
  constructor() { this.c = new Map(); }
  take(res) {
    const list = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') || '').split(/,(?=\s*[A-Za-z0-9_.-]+=)/);
    for (const raw of list) {
      const [pair] = raw.split(';');
      const i = pair.indexOf('=');
      if (i > 0) this.c.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
    }
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join('; '); }
}

async function step(jar, url, init = {}) {
  const res = await fetch(url, {
    ...init,
    redirect: 'manual',
    headers: { 'user-agent': UA, cookie: jar.header(), ...(init.headers || {}) },
  });
  jar.take(res);
  return res;
}

function rand() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function decodeHtml(s) {
  return s.replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

export async function login(email, password) {
  const jar = new CookieJar();
  const state = rand();
  const nonce = rand();
  const q = new URLSearchParams({
    client_id: PORTAL.clientId,
    response_type: 'token',
    redirect_uri: PORTAL.redirectUri,
    scope: PORTAL.scope,
    audience: PORTAL.audience,
    connection: PORTAL.connection,
    operator_id: PORTAL.operatorId,
    application_name: 'hydra',
    state,
    nonce,
  });

  // 1-2. authorize -> login page
  let res = await step(jar, `${PORTAL.authOrigin}/authorize?${q}`);
  let loc = res.headers.get('location');
  if (!loc) throw new Error(`authorize: expected redirect, got ${res.status}`);
  const loginUrl = new URL(loc, PORTAL.authOrigin);
  res = await step(jar, loginUrl.href);
  const html = await res.text();
  const b64 = html.match(/atob\(\s*["']([A-Za-z0-9+/=]+)["']\s*\)/);
  let cfg = {};
  if (b64) cfg = JSON.parse(atob(b64[1]));
  const extra = cfg.extraParams || cfg.internalOptions || {};
  const csrf = extra._csrf || jar.c.get('_csrf');
  const loginState = extra.state || loginUrl.searchParams.get('state');
  if (!loginState) throw new Error('login page: no state');

  // 3. credentials
  res = await step(jar, `${PORTAL.authOrigin}/usernamepassword/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: PORTAL.authOrigin, referer: loginUrl.href },
    body: JSON.stringify({
      client_id: PORTAL.clientId,
      redirect_uri: PORTAL.redirectUri,
      tenant: PORTAL.tenant,
      response_type: 'token',
      scope: PORTAL.scope,
      audience: PORTAL.audience,
      protocol: 'oauth2',
      operator_id: PORTAL.operatorId,
      application_name: 'hydra',
      _csrf: csrf,
      state: loginState,
      _intstate: 'deprecated',
      nonce,
      username: email,
      password,
      connection: PORTAL.connection,
    }),
  });
  const formHtml = await res.text();
  if (res.status !== 200) throw new Error(`login rejected (${res.status}): ${formHtml.slice(0, 200)}`);
  const fields = {};
  for (const m of formHtml.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/g)) fields[m[1]] = decodeHtml(m[2]);
  const action = decodeHtml((formHtml.match(/<form[^>]*action="([^"]+)"/) || [])[1] || `${PORTAL.authOrigin}/login/callback`);

  // 4. callback -> follow redirects until the token appears in a Location fragment
  res = await step(jar, action, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: PORTAL.authOrigin },
    body: new URLSearchParams(fields),
  });
  for (let i = 0; i < 6; i++) {
    loc = res.headers.get('location');
    if (!loc) break;
    const hash = loc.includes('#') ? new URLSearchParams(loc.split('#')[1]) : null;
    if (hash?.get('access_token')) {
      return {
        token: hash.get('access_token'),
        expiresAt: Date.now() + (Number(hash.get('expires_in') || 3600) - 120) * 1000,
      };
    }
    if (hash?.get('error')) throw new Error(`auth error: ${hash.get('error')} ${hash.get('error_description') || ''}`);
    res = await step(jar, new URL(loc, PORTAL.authOrigin).href);
  }
  throw new Error(`no access token after callback (status ${res.status})`);
}
