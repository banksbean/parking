// Creates a free Old Bend Guest Permit through the CMR Pay / Passport Labs "hydra" API,
// replaying the same calls the customer portal makes (recorded 2026-11-27).

import { PORTAL } from './auth.js';

const API = 'https://api.us.passportlabs.io/v1/uisvc/hydra';
const API_KEY = 'd41d8cd98f00b204e9800998ecf8427e'; // public key shipped in the portal's own bundle

export const GUEST = {
  typeId: '1734d262-d528-471c-86b2-7a4cafb3b532', // "Guest Permit"
  parentTypeId: '94d0a64e-1b56-4d95-9d14-f536597591e0', // "Residential Parking"
  permissionId: 'bcfe7eec-f639-480a-a883-374b2fb7feed', // "Old Bend Parking District"
  // cycle ids by number of days
  cycles: {
    1: 'a1385c91-1d14-4446-83b5-958a0b8f98bc',
    2: '35c0cd1a-3145-46a3-b70c-3e00380c9c16',
    3: 'd34348dd-db2a-4524-bde1-b4cdcc86f202',
    4: 'a2048a83-3c36-4b00-a741-7b5a0271b4a1',
    5: '19c4ca8e-ef14-4e54-af26-ba7042fcbb6b',
  },
};

export class PortalError extends Error {
  constructor(message, status, body) { super(message); this.status = status; this.body = body; }
}

function api(token) {
  return async (method, path, body) => {
    const res = await fetch(API + path, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        'x-api-key': API_KEY,
        accept: 'application/json',
        'content-type': 'application/json',
        origin: 'https://bendor.cmrpay.com',
        referer: 'https://bendor.cmrpay.com/',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    if (!res.ok) {
      const msg = json?.message || json?.error?.message || json?.error || text.slice(0, 200);
      throw new PortalError(`${method} ${path.split('?')[0]} failed (${res.status}): ${msg}`, res.status, json || text);
    }
    return json;
  };
}

// The active Residential Parking permit supplies the address and permit-holder fields.
async function residentPermit(call) {
  const list = await call('GET', '/permits/permits');
  const p = (list?.data || []).find((x) => x.type_id === GUEST.parentTypeId && x.status === 'active');
  if (!p) throw new PortalError('No active Residential Parking permit on the account', 409);
  return p;
}

export async function createGuestPermit(token, { plate, state, start, days }) {
  const call = api(token);
  const parent = await residentPermit(call);
  const f = parent.fields || {};
  const fields = {
    email: f.email,
    first_name: f.first_name,
    last_name: f.last_name,
    phone_number: f.phone_number,
    address_line_1: f.address_line_1,
    address_city: f.address_city,
    address_state: typeof f.address_state === 'object' ? f.address_state?.value : f.address_state,
    address_postal_code: f.address_postal_code,
  };
  const cycleId = GUEST.cycles[days];
  if (!cycleId) throw new PortalError('days must be 1-5', 400);

  // 1. draft application
  const app = await call('POST', '/permits/applications?eager_fetch=true', {
    type_id: GUEST.typeId,
    cycle_id: cycleId,
    start_date: start,
    address_id: parent.address_id,
    permission_id: GUEST.permissionId,
    vehicles: [],
    fields,
  });
  const appId = app.id;

  // 2. vehicle + holder details
  await call('PATCH', `/permits/applications/${appId}?eager_fetch=true`, {
    fields,
    vehicles: [{ vehicle_plate: plate, vehicle_state: state }],
  });

  // 3. eligibility (requires the active parent permit)
  const elig = await call('POST', `/permits/eligible-permits/${GUEST.typeId}/check`, { application_id: appId });
  if (elig && elig.eligible === false) throw new PortalError('Portal says this guest permit is not eligible', 409, elig);

  // 4. price the cart (must be $0) and get the order items
  const cart = await call('POST', '/permits/cart', {
    items: [{ id: appId, type: 'permit_application', date_added: Date.now() }],
    payment_type: 'card',
  });
  const total = cart?.product_totals?.permits?.total;
  if (total !== 0) throw new PortalError(`Refusing to order: permit total is ${total}, expected 0`, 409);

  // 5. no auto renew, then 6. place the $0 order
  await call('PATCH', `/permits/applications/${appId}?eager_fetch=true`, { auto_renew: false });
  const order = await call('POST', '/permits/orders', {
    card: { token: '', type: '', tail: '' },
    items: cart.items,
    payment_type: 'card',
  });

  const permit = order?.items?.[0]?.permit || {};
  const pay = permit.payments?.[0] || {};

  // 7. link to the Residential Parking permit (the portal's own checkout leaves guest
  // permits unlinked, which shows a "Prerequisite Permit Needed" banner). The permit is
  // "pending" for a few seconds after the order and a link made then does not stick, so
  // wait until it is active, then link and confirm.
  if (permit.id) {
    let linked = false;
    for (let i = 0; i < 6 && !linked; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      try {
        const cur = await call('GET', `/permits/permits/${permit.id}`);
        if (cur?.status !== 'active') continue;
        const res = await call('PATCH', `/permits/permits/${permit.id}`, { parent_id: parent.id });
        linked = res?.parent_id === parent.id;
        if (linked) permit.status = 'active';
      } catch (e) {
        console.log(JSON.stringify({ event: 'parent_link_retry', number: permit.number, error: String(e.message || e) }));
      }
    }
    if (!linked) console.log(JSON.stringify({ event: 'parent_link_failed', number: permit.number }));
  }

  return {
    number: permit.number,
    id: permit.id,
    status: permit.status,
    start: pay.start_date || permit.start_date,
    end: pay.end_date || permit.end_date,
    order: pay.order_number,
  };
}

export { PORTAL };
