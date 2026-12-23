// Durable Object that stores the plates on automatic renewal and books their next permits.
//
// One instance holds every renewal. Its alarm is set for the earliest `dueAt`. Permits are
// booked just after midnight on the day they start, because the portal's checkout and the link
// to the Residential Parking permit are only proven for permits that start the same day.

import { DurableObject } from 'cloudflare:workers';
import { bookPermit } from './book.js';
import { addDays, bendDate, bendMidnight, daysBetween, fmtRange } from './dates.js';

const RENEW_DAYS = 365;
const CYCLE_DAYS = 5;
const MAX_ACTIVE = 25; // keeps a bot from filling the city account
const AFTER_MIDNIGHT_MS = 5 * 60_000;
const RETRY_MS = 15 * 60_000;
const MAX_RETRY_MS = 6 * 36e5;

const keyOf = (plate, state) => `r:${state}:${plate}`;
const dueAt = (date) => bendMidnight(date) + AFTER_MIDNIGHT_MS;

// What a guest or the admin may see; never includes another guest's token.
function view(r) {
  return {
    plate: r.plate, state: r.state, through: addDays(r.until, -1), next: r.next < r.until ? r.next : null,
    permit: r.permit, valid: r.valid, start: r.start, end: r.end, failing: r.failures > 0,
  };
}

export class Renewals extends DurableObject {
  async all() { return [...(await this.ctx.storage.list({ prefix: 'r:' })).entries()]; }

  // Returns a message if this plate cannot be added, otherwise null.
  async blocked(plate, state) {
    const list = await this.all();
    const mine = list.find(([k]) => k === keyOf(plate, state));
    if (mine) return `This plate already renews automatically through ${addDays(mine[1].until, -1)}.`;
    return list.length >= MAX_ACTIVE ? 'Automatic renewal is full right now. Uncheck it to get a 5-day permit.' : null;
  }

  // Called after the first permit (start, days) has been booked.
  async add({ plate, state, start, days, permit }) {
    const error = await this.blocked(plate, state);
    if (error) return { error };
    const next = addDays(start, days);
    const r = {
      plate, state, token: crypto.randomUUID(), next, until: addDays(start, RENEW_DAYS), dueAt: dueAt(next), failures: 0,
      permit: permit.number, valid: fmtRange(permit.start, permit.end), start: permit.start, end: permit.end,
    };
    await this.ctx.storage.put(keyOf(plate, state), r);
    await this.schedule();
    return { token: r.token, ...view(r) };
  }

  async status(tokens) {
    return (await this.all()).filter(([, r]) => tokens.includes(r.token)).map(([, r]) => ({ token: r.token, ...view(r) }));
  }

  async cancel(token) {
    const hit = (await this.all()).find(([, r]) => r.token === token);
    if (hit) await this.remove(hit[0]);
    return Boolean(hit);
  }

  async adminList() { return (await this.all()).map(([, r]) => ({ ...view(r), error: r.error })); }

  async adminCancel(plate, state) { await this.remove(keyOf(plate, state)); }

  async remove(key) {
    await this.ctx.storage.delete(key);
    await this.schedule();
  }

  async schedule() {
    const times = (await this.all()).map(([, r]) => r.dueAt);
    if (times.length) await this.ctx.storage.setAlarm(Math.max(Date.now() + 1000, Math.min(...times)));
    else await this.ctx.storage.deleteAlarm();
  }

  // Handles one renewal per alarm, which stays under the free plan's 50 subrequests per invocation.
  async alarm() {
    const now = Date.now();
    const due = (await this.all()).filter(([, r]) => r.dueAt <= now).sort((a, b) => a[1].dueAt - b[1].dueAt)[0];
    if (due) await this.renew(...due);
    await this.schedule();
  }

  async renew(key, r) {
    const today = bendDate();
    const start = r.next > today ? r.next : today; // after an outage, start from today
    const days = Math.min(CYCLE_DAYS, daysBetween(start, r.until));
    if (days < 1) { await this.ctx.storage.delete(key); return; } // the year is over: forget the plate

    let change;
    try {
      const p = await bookPermit(this.env, { plate: r.plate, state: r.state, start, days });
      if (!p.number) throw new Error('order returned no permit');
      const next = addDays(start, days);
      change = { next, dueAt: dueAt(next), failures: 0, error: null, permit: p.number, valid: fmtRange(p.start, p.end), start: p.start, end: p.end };
      console.log(JSON.stringify({ event: 'renewed', plate: r.plate, state: r.state, start, days, number: p.number }));
    } catch (e) {
      const error = String(e.message || e);
      change = { failures: r.failures + 1, error, dueAt: Date.now() + Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** Math.min(r.failures, 10)) };
      console.log(JSON.stringify({ event: 'renew_failed', plate: r.plate, state: r.state, start, days, error }));
    }
    // The guest may have cancelled (or cancelled and signed up again) while the portal was working.
    const current = await this.ctx.storage.get(key);
    if (current?.token === r.token) await this.ctx.storage.put(key, { ...current, ...change });
  }
}
