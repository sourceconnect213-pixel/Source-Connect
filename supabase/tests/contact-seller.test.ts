import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { anon, staff, rpc, db } from './helpers.js';
import type { SupabaseClient } from '@supabase/supabase-js';

// "Contact seller" products: no price on the website, a WhatsApp / call button instead, and never sold through the cart.
let editor: SupabaseClient;
const base = { category: 'mens', brand: 'Test', sizes: ['M'], collections: [], images: [], origin: 'local', stockBySize: { M: 5 } };
const slugs = ['ask-no-price', 'ask-with-price', 'ask-normal'];

beforeAll(async () => { editor = await staff('editor1'); });
afterAll(async () => { await db().query(`UPDATE app.products SET status = 'archived' WHERE slug = ANY ($1)`, [slugs]); });

describe('contact seller products', () => {
  it('can be saved without a price; the website gets no price and contactSeller = true', async () => {
    const r = await rpc(editor, 'admin_save_product', { p_slug: null, p_data: { ...base, id: 'ask-no-price', name: 'Ask no price', price: 0, contactSeller: true } });
    expect(r.error).toBeNull();
    expect(r.data.contactSeller).toBe(true);
    expect(r.data.price).toBeNull();
    const p = (await rpc(anon(), 'get_product', { p_slug: 'ask-no-price' })).data;
    expect(p.contactSeller).toBe(true);
    expect(p.price).toBeNull();
    const row = (await db().query(`SELECT price_cents, contact_seller FROM app.products WHERE slug = 'ask-no-price'`)).rows[0];
    expect(row).toEqual({ price_cents: null, contact_seller: true });
  });

  it('a price entered by the admin stays private: the admin sees it, the website does not', async () => {
    const r = await rpc(editor, 'admin_save_product', { p_slug: null, p_data: { ...base, id: 'ask-with-price', name: 'Ask with price', price: 4200, comparePrice: 5000, contactSeller: true } });
    expect(r.error).toBeNull();
    expect(Number(r.data.price)).toBe(4200);
    const pub = (await rpc(anon(), 'storefront_snapshot')).data.products.find((x: any) => x.id === 'ask-with-price');
    expect(pub.price).toBeNull();
    expect(Number(pub.comparePrice)).toBe(0);
    expect(pub.variants.every((v: any) => v.price === null)).toBe(true);
    const s = (await rpc(anon(), 'search_products', { p_q: 'Ask with price' })).data.items[0];
    expect(s.price).toBeNull();
  });

  it('a normal product still needs a price', async () => {
    const r = await rpc(editor, 'admin_save_product', { p_slug: null, p_data: { ...base, id: 'ask-bad', name: 'Ask bad', price: 0 } });
    expect(r.error).not.toBeNull();
    const r2 = await rpc(editor, 'admin_save_product', { p_slug: null, p_data: { ...base, id: 'ask-bad', name: 'Ask bad' } });
    expect(r2.error).not.toBeNull();
    // the table itself refuses a product with no price that is not "contact seller"
    await expect(db().query(`INSERT INTO app.products (slug, shop_id, category_id, name, origin_code, price_cents)
      SELECT 'ask-db-bad', c.shop_id, c.id, 'x', 'local', NULL FROM app.categories c WHERE c.slug = 'mens'`)).rejects.toThrow(/products_price_or_contact/);
  });

  it('cannot be quoted or ordered through the cart, even with a price stored', async () => {
    for (const id of ['ask-no-price', 'ask-with-price']) {
      const q = (await rpc(anon(), 'quote_cart', { p_items: [{ id, size: 'M', qty: 1 }] })).data;
      expect(q.lines).toEqual([]);
      expect(q.issues).toEqual([{ id, size: 'M', problem: 'contact_seller' }]);
      expect(Number(q.total)).toBe(0);
    }
  });

  it('turning it off again needs a price, and then it sells normally', async () => {
    const bad = await rpc(editor, 'admin_save_product', { p_slug: 'ask-no-price', p_data: { ...base, name: 'Ask no price', price: 0, contactSeller: false } });
    expect(bad.error).not.toBeNull();
    const ok = await rpc(editor, 'admin_save_product', { p_slug: 'ask-no-price', p_data: { ...base, name: 'Ask no price', price: 990, contactSeller: false } });
    expect(ok.error).toBeNull();
    const q = (await rpc(anon(), 'quote_cart', { p_items: [{ id: 'ask-no-price', size: 'M', qty: 2 }] })).data;
    expect(q.issues).toEqual([]);
    expect(Number(q.subtotal)).toBe(1980);
    await rpc(editor, 'admin_save_product', { p_slug: 'ask-no-price', p_data: { ...base, name: 'Ask no price', price: 0, contactSeller: true } });
  });

  it('price sorting puts contact-seller products after the priced ones', async () => {
    const r = await rpc(editor, 'admin_save_product', { p_slug: null, p_data: { ...base, id: 'ask-normal', name: 'Ask normal', price: 100000 } });
    expect(r.error).toBeNull();
    for (const sort of ['price_asc', 'price_desc']) {
      const items = (await rpc(anon(), 'search_products', { p_q: 'Ask', p_sort: sort, p_limit: 100 })).data.items.map((x: any) => x.id);
      const iNormal = items.indexOf('ask-normal');
      expect(iNormal).toBeGreaterThanOrEqual(0);
      expect(items.indexOf('ask-no-price')).toBeGreaterThan(iNormal);
      expect(items.indexOf('ask-with-price')).toBeGreaterThan(iNormal);
    }
  });
});
