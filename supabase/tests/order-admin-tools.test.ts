import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { anon, staff, customer, rpc, q1, db, cfg, setStock, placeOrder } from './helpers.js';
import type { SupabaseClient } from '@supabase/supabase-js';

// Seller Center tools: photos of ordered items, a customer's orders, Accept, deleting a closed order (main admin, typed confirmation),
// deleting a customer account (main admin; orders kept), and codes that are never shared between two orders.
const IMG = 'https://example.com/bags-8-front.jpg';
const ids = async (num: string) => (await q1(`SELECT id FROM app.orders WHERE order_number = $1`, [num]))?.id as string | undefined;
let owner: SupabaseClient, sup: SupabaseClient, fin: SupabaseClient, supId: string;
const tok = async (c: SupabaseClient) => (await c.auth.getSession()).data.session!.access_token;
const staffFn = async (c: SupabaseClient, body: unknown) => fetch(`${cfg().url}/functions/v1/admin-staff`, { method: 'POST',
  headers: { 'content-type': 'application/json', apikey: cfg().anon, authorization: `Bearer ${await tok(c)}` }, body: JSON.stringify(body) });

beforeAll(async () => {
  await setStock('BAGS-8', 60);
  await db().query(`UPDATE app.rate_limits SET hits = 0 WHERE key LIKE 'admin-staff:%'`);
  await db().query(`DELETE FROM app.product_images WHERE product_id = (SELECT id FROM app.products WHERE slug = 'bags-8')`);
  await db().query(`INSERT INTO app.product_images (product_id, url, sort_order) SELECT id, $1, 0 FROM app.products WHERE slug = 'bags-8'`, [IMG]);
  owner = await staff('owner1'); sup = await staff('support1'); fin = await staff('finance1');
  supId = (await q1(`SELECT id FROM app.staff_users WHERE username = 'support1'`)).id;
});
afterAll(async () => {   // leave nothing behind for the next test files
  await db().query(`DELETE FROM app.staff_extra_permissions WHERE staff_id = $1 AND permission IN ('customers.write', 'orders.update')`, [supId]);
  await db().query(`UPDATE app.rate_limits SET hits = 0 WHERE key LIKE 'admin-staff:%'`);
});

describe('order photos and a customer\'s orders', () => {
  it('the order pop-up has a photo of each item; the list and the customer\'s list have the first photo', async () => {
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 2 }])).data;
    const d = (await rpc(owner, 'admin_order', { p_number: o.orderNumber })).data;
    expect(d.items[0]).toMatchObject({ id: 'bags-8', image: IMG, listed: true, qty: 2 });
    expect(d.canDelete).toBe(false);   // still open
    const l = (await rpc(owner, 'admin_orders', { p_q: o.orderNumber })).data;
    expect(l.items[0]).toMatchObject({ number: o.orderNumber, thumb: IMG });
    // guest: key is 'phone:<number>' (as admin_customers gives it)
    const key = (await rpc(owner, 'admin_customers', { p_q: '0771234567' })).data.find((c: any) => c.key.startsWith('phone:')).key;
    const mine = (await rpc(owner, 'admin_customer_orders', { p_key: key })).data;
    expect(mine.find((x: any) => x.number === o.orderNumber)).toMatchObject({ thumb: IMG, items: 2, status: 'confirmed', names: expect.any(String) });
    expect((await rpc(owner, 'admin_customer_orders', { p_key: 'nonsense' })).error?.message).toMatch(/Unknown customer/);
    expect((await rpc(anon(), 'admin_customer_orders', { p_key: key })).error).not.toBeNull();
  });

  it('Accept moves a new order to Accepted (packing)', async () => {
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    expect((await rpc(owner, 'admin_orders', { p_status: 'confirmed', p_q: o.orderNumber })).data.total).toBe(1);
    expect((await rpc(owner, 'admin_set_order_status', { p_number: o.orderNumber, p_status: 'processing', p_note: 'accepted' })).error).toBeNull();
    expect((await rpc(owner, 'admin_orders', { p_status: 'confirmed', p_q: o.orderNumber })).data.total).toBe(0);
    expect((await rpc(owner, 'admin_orders', { p_status: 'processing', p_q: o.orderNumber })).data.total).toBe(1);
  });
});

describe('deleting an order', () => {
  it('main admin only, typed DELETE, closed orders only; everything of the order goes, the number is retired, the audit log keeps a copy', async () => {
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 3 }])).data;
    const id = await ids(o.orderNumber);
    const del = (c: SupabaseClient, w = 'DELETE') => rpc(c, 'admin_order_delete', { p_number: o.orderNumber, p_confirm: w });
    expect((await del(owner)).error?.message).toMatch(/Cancel the order first/);
    expect((await rpc(owner, 'admin_add_shipment', { p_number: o.orderNumber, p_data: { carrier: 'Domex', trackingNumber: 'DEL-TEST-1', status: 'preparing' } })).error).toBeNull();
    expect((await rpc(owner, 'admin_cancel_order', { p_number: o.orderNumber, p_reason: 'test order' })).error).toBeNull();
    expect((await rpc(owner, 'admin_order', { p_number: o.orderNumber })).data.canDelete).toBe(true);
    // others may not, even with orders.update
    expect((await del(sup)).error?.code).toBe('42501');
    await db().query(`INSERT INTO app.staff_extra_permissions (staff_id, permission) VALUES ($1, 'orders.update') ON CONFLICT DO NOTHING`, [supId]);
    const sup2 = await staff('support1');
    expect((await rpc(sup2, 'admin_order', { p_number: o.orderNumber })).data.canDelete).toBe(false);
    expect((await del(sup2)).error?.message).toMatch(/Only the main admin/);
    expect((await del(owner, 'delete it')).error?.message).toMatch(/Type DELETE/);
    expect((await del(owner, '')).error?.message).toMatch(/Type DELETE/);
    expect(await ids(o.orderNumber)).toBe(id);   // nothing removed yet
    // done
    const r = await del(owner, ' delete ');
    expect(r.error).toBeNull(); expect(r.data).toMatchObject({ ok: true, number: o.orderNumber });
    expect(await ids(o.orderNumber)).toBeUndefined();
    for (const t of ['order_items', 'order_status_history', 'payments', 'shipments', 'stock_reservations', 'refunds', 'coupon_redemptions'])
      expect((await q1(`SELECT count(*)::int n FROM app.${t} WHERE order_id = $1`, [id])).n, t).toBe(0);
    expect((await q1(`SELECT count(*)::int n FROM app.deleted_order_numbers WHERE order_number = $1`, [o.orderNumber])).n).toBe(1);
    const a = await q1(`SELECT before FROM app.audit_logs WHERE action = 'order.delete' AND entity_id = $1`, [id]);
    expect(a.before).toMatchObject({ number: o.orderNumber, status: 'cancelled', items: [{ sku: 'BAGS-8', qty: 3 }] });
    expect((await rpc(owner, 'admin_order', { p_number: o.orderNumber })).error?.message).toMatch(/Order not found/);
    expect((await del(owner)).error?.message).toMatch(/Order not found/);
    // the tracking number of a deleted order can be used again (the order is gone)
    const n2 = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    expect((await rpc(owner, 'admin_add_shipment', { p_number: n2.orderNumber, p_data: { carrier: 'Domex', trackingNumber: 'DEL-TEST-1', status: 'preparing' } })).error).toBeNull();
  });

  it('order lines and history stay append-only for everyone else', async () => {
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data, other = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    const id = await ids(o.orderNumber), otherId = await ids(other.orderNumber);
    await expect(db().query(`DELETE FROM app.order_items WHERE order_id = $1`, [id])).rejects.toThrow(/append-only/);
    await expect(db().query(`UPDATE app.order_status_history SET note = 'x' WHERE order_id = $1`, [id])).rejects.toThrow(/append-only/);
    const c = await db().connect();
    try {   // naming a DIFFERENT order does not open this one
      await c.query('BEGIN'); await c.query(`SELECT set_config('app.purge_order', $1, true)`, [otherId]);
      await expect(c.query(`DELETE FROM app.order_items WHERE order_id = $1`, [id])).rejects.toThrow(/append-only/);
    } finally { await c.query('ROLLBACK'); c.release(); }
    expect((await q1(`SELECT count(*)::int n FROM app.order_items WHERE order_id = $1`, [id])).n).toBe(1);
    await expect(db().query(`DELETE FROM app.audit_logs WHERE true`)).rejects.toThrow(/append-only/);
  });

  it('an order with a return request is kept', async () => {
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    const id = await ids(o.orderNumber);
    await db().query(`UPDATE app.orders SET status = 'cancelled' WHERE id = $1`, [id]);
    await db().query(`INSERT INTO app.return_requests (order_id, reason, details, wants) VALUES ($1, 'damaged', 'Broken zip on arrival.', 'replacement')`, [id]);
    expect((await rpc(owner, 'admin_order', { p_number: o.orderNumber })).data).toMatchObject({ canDelete: false, returns: 1 });
    expect((await rpc(owner, 'admin_order_delete', { p_number: o.orderNumber, p_confirm: 'DELETE' })).error?.message).toMatch(/return request/);
    await db().query(`DELETE FROM app.return_requests WHERE order_id = $1`, [id]);   // (returns.test.ts starts from no requests)
  });
});

describe('codes are never shared', () => {
  it('order numbers and tracking tokens are unique in the database; a deleted number is never given out again', async () => {
    expect((await q1(`SELECT count(*)::int n FROM pg_indexes WHERE schemaname = 'app' AND indexname IN ('orders_order_number_key', 'orders_tracking_token_hash_key', 'shipments_tracking_number_key')`)).n).toBe(3);
    const a = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data, b = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    expect(a.orderNumber).not.toBe(b.orderNumber); expect(a.trackingToken).not.toBe(b.trackingToken);
    await expect(db().query(`UPDATE app.orders SET tracking_token_hash = (SELECT tracking_token_hash FROM app.orders WHERE order_number = $1) WHERE order_number = $2`, [a.orderNumber, b.orderNumber])).rejects.toThrow(/duplicate key/);
    const many = (await db().query(`SELECT app.new_order_number() n FROM generate_series(1, 2000)`)).rows.map((r: any) => r.n);
    expect(new Set(many).size).toBe(2000);
    expect(many.every((n: string) => /^SC-\d{6}-[A-HJ-NP-Z2-9]{6}$/.test(n))).toBe(true);
    // a retired number is skipped: retire all but one 1-letter variation is impractical, so check the rule directly
    const fn = (await q1(`SELECT pg_get_functiondef('app.new_order_number()'::regprocedure) d`)).d;
    expect(fn).toMatch(/deleted_order_numbers/);
  });

  it('one courier tracking number cannot be put on two orders (any letter case); the same order may update it', async () => {
    const a = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data, b = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }])).data;
    const ship = (n: string, trk: string, st = 'preparing') => rpc(owner, 'admin_add_shipment', { p_number: n, p_data: { carrier: 'Pronto', trackingNumber: trk, status: st } });
    expect((await ship(a.orderNumber, 'PR-55501')).error).toBeNull();
    expect((await ship(a.orderNumber, 'pr-55501', 'shipped_abroad')).error).toBeNull();   // same order: update, not a second parcel
    expect((await q1(`SELECT count(*)::int n, max(s.status) s FROM app.shipments s JOIN app.orders o ON o.id = s.order_id WHERE o.order_number = $1`, [a.orderNumber]))).toEqual({ n: 1, s: 'shipped_abroad' });
    const dup = await ship(b.orderNumber, 'PR-55501');
    expect(dup.error?.message).toMatch(new RegExp('already on order ' + a.orderNumber));
    expect((await ship(b.orderNumber, 'Pr-55501')).error?.message).toMatch(/already on order/);
    expect((await ship(b.orderNumber, '')).error).toBeNull();   // blank = not known yet
    expect((await ship(a.orderNumber, '')).error).toBeNull();
  });
});

describe('deleting a customer account', () => {
  it('main admin only, typed DELETE; orders stay with the delivery details; sign-in, profile, address and cart go', async () => {
    const { c, id, email } = await customer('Kamala Delete');
    expect((await rpc(c, 'update_my_profile', { p_data: { name: 'Kamala Delete', phone: '0771234567' } })).error).toBeNull();
    const o = (await placeOrder([{ id: 'bags-8', size: '', qty: 1 }], 'cod', {}, id)).data;
    const call = (cl: SupabaseClient, body: Record<string, unknown>) => staffFn(cl, { action: 'customer-delete', id, ...body });
    expect((await call(sup, { confirm: 'DELETE' })).status).toBe(403);
    await db().query(`INSERT INTO app.staff_extra_permissions (staff_id, permission) VALUES ($1, 'customers.write') ON CONFLICT DO NOTHING`, [supId]);
    const sup2 = await staff('support1');
    const r403 = await call(sup2, { confirm: 'DELETE' });
    expect(r403.status).toBe(403); expect((await r403.json()).message).toMatch(/Only the main admin/);
    expect((await call(owner, { confirm: 'yes' })).status).toBe(400);
    expect((await call(owner, {})).status).toBe(400);
    const ownerId = (await q1(`SELECT id FROM app.staff_users WHERE username = 'owner1'`)).id;
    expect((await staffFn(owner, { action: 'customer-delete', id: ownerId, confirm: 'DELETE' })).status).toBe(404);   // never a staff account
    expect((await q1(`SELECT customer_id FROM app.orders WHERE order_number = $1`, [o.orderNumber])).customer_id).toBe(id);   // nothing changed yet
    const ok = await call(owner, { confirm: 'DELETE' });
    expect(ok.status).toBe(200); expect(await ok.json()).toMatchObject({ ok: true, orders: 1 });
    expect((await q1(`SELECT count(*)::int n FROM auth.users WHERE id = $1`, [id])).n).toBe(0);
    expect((await q1(`SELECT count(*)::int n FROM app.customers WHERE id = $1`, [id])).n).toBe(0);
    expect((await q1(`SELECT count(*)::int n FROM app.customer_addresses WHERE customer_id = $1`, [id])).n).toBe(0);
    const kept = await q1(`SELECT customer_id, ship_name, status FROM app.orders WHERE order_number = $1`, [o.orderNumber]);
    expect(kept).toMatchObject({ customer_id: null, status: 'confirmed' });
    expect((await anon().auth.signInWithPassword({ email, password: 'Customer-Pass-123' })).error).not.toBeNull();
    expect((await q1(`SELECT count(*)::int n FROM app.audit_logs WHERE action = 'customer.delete' AND entity_id = $1`, [id])).n).toBe(1);
    expect((await call(owner, { confirm: 'DELETE' })).status).toBe(404);   // already gone
  });
});
