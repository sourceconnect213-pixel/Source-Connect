import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { anon, staff, rpc, db, placeOrder, setStock } from './helpers.js';

// Maintenance mode: the admin closes the website; customers see a "back soon" page and no order can be placed.
const item = [{ id: 'mens-1', size: 'M', qty: 1 }];
beforeAll(async () => { await setStock('MENS-1-M', 10); });

afterAll(async () => { await db().query(`DELETE FROM app.site_content WHERE key = 'maintenance'`); });

describe('maintenance mode', () => {
  it('is off by default and the website is told so', async () => {
    const s = (await rpc(anon(), 'site_status')).data;
    expect(s.maintenance.on).toBe(false);
    const snap = (await rpc(anon(), 'storefront_snapshot')).data;
    expect(snap.maintenance.on).toBe(false);
    expect(snap.products.length).toBeGreaterThan(0);
  });

  it('customers, guests and staff without settings.write cannot switch it', async () => {
    expect((await rpc(anon(), 'admin_set_maintenance', { p_on: true })).error).not.toBeNull();
    expect((await rpc(await staff('editor1'), 'admin_set_maintenance', { p_on: true })).error).not.toBeNull();
    expect((await rpc(anon(), 'site_status')).data.maintenance.on).toBe(false);
  });

  it('the owner closes the website: status, snapshot, quotes and orders all follow', async () => {
    const owner = await staff('owner1');
    const r = await rpc(owner, 'admin_set_maintenance', { p_on: true, p_message: '  Stock update, back at 6 pm  ' });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ on: true, message: 'Stock update, back at 6 pm' });
    expect(typeof r.data.since).toBe('string');

    expect((await rpc(anon(), 'site_status')).data.maintenance).toMatchObject({ on: true, message: 'Stock update, back at 6 pm' });
    expect((await rpc(anon(), 'storefront_snapshot')).data.maintenance.on).toBe(true);

    const q = await rpc(anon(), 'quote_cart', { p_items: item });
    expect(q.error).not.toBeNull();
    expect(q.error.hint).toBe('conflict');
    expect(q.error.message).toMatch(/closed/);

    const before = (await db().query(`SELECT count(*)::int n FROM app.orders`)).rows[0].n;
    const o = await placeOrder(item);
    expect(o.error).not.toBeNull();
    expect(o.error.hint).toBe('conflict');
    expect((await db().query(`SELECT count(*)::int n FROM app.orders`)).rows[0].n).toBe(before);

    const audit = (await db().query(`SELECT action FROM app.audit_logs WHERE action = 'site.closed' ORDER BY id DESC LIMIT 1`)).rows[0];
    expect(audit.action).toBe('site.closed');
  });

  it('closing again keeps the first "since" time; a too-long message is refused', async () => {
    const owner = await staff('owner1');
    const first = (await rpc(anon(), 'site_status')).data.maintenance.since;
    const again = await rpc(owner, 'admin_set_maintenance', { p_on: true, p_message: 'x' });
    expect(again.data.since).toBe(first);
    expect((await rpc(owner, 'admin_set_maintenance', { p_on: true, p_message: 'y'.repeat(301) })).error).not.toBeNull();
  });

  it('opening it again lets customers order as before', async () => {
    const owner = await staff('owner1');
    const r = await rpc(owner, 'admin_set_maintenance', { p_on: false });
    expect(r.error).toBeNull();
    expect(r.data.on).toBe(false);
    expect(r.data.since).toBeNull();
    const q = await rpc(anon(), 'quote_cart', { p_items: item });
    expect(q.error).toBeNull();
    const o = await placeOrder(item);
    expect(o.error).toBeNull();
    expect(o.data.orderNumber).toBeTruthy();
  });

  it('place_order still cannot be called by the public, and the inner function is private', async () => {
    expect((await rpc(anon(), 'place_order', { p_input: {} })).error).not.toBeNull();
    const priv = (await db().query(`SELECT has_function_privilege('anon', 'app.place_order_open(jsonb, uuid, text, text)', 'EXECUTE') a,
      has_function_privilege('authenticated', 'app.place_order_open(jsonb, uuid, text, text)', 'EXECUTE') b`)).rows[0];
    expect(priv).toEqual({ a: false, b: false });
  });
});
