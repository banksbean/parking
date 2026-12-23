// Books one guest permit, signing in to the portal when needed.

import { login } from './auth.js';
import { createGuestPermit, PortalError } from './portal.js';

const TOKEN_CACHE_KEY = 'https://parking-pass.internal/token';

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

export async function bookPermit(env, input) {
  const token = await getToken(env);
  try {
    return await createGuestPermit(token, input);
  } catch (e) {
    if (!(e instanceof PortalError) || e.status !== 401) throw e;
    return createGuestPermit(await getToken(env, true), input); // token revoked early: sign in again once
  }
}
