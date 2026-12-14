-- Order and customer tools for the Seller Center (30 Nov 2026)
--   * order pop-up shows a photo of every item; the order list and a customer's order list show the first photo
--   * a customer's own order list (click a customer in Customers)
--   * the main admin may delete a CLOSED order (cancelled, expired or refunded) — typed confirmation, full snapshot in the audit log,
--     and its number is never given out again
--   * the main admin may delete a customer ACCOUNT — orders stay (they carry the delivery details), they just no longer belong to an account
--   * no two orders ever share a tracking token, and one courier tracking number cannot be put on two different orders

-- ---------------------------------------------------------------------------
-- who is the main admin (an active staff account with the owner role)
-- ---------------------------------------------------------------------------
CREATE FUNCTION app.is_main_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM app.staff_users u JOIN app.staff_roles sr ON sr.staff_id = u.id JOIN app.roles r ON r.id = sr.role_id
                  WHERE u.id = auth.uid() AND u.status = 'active' AND r.code = 'owner');
$$;
REVOKE ALL ON FUNCTION app.is_main_admin() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- unique codes
-- ---------------------------------------------------------------------------
-- the private tracking token: 24 random bytes, so a repeat is practically impossible — the database now also refuses one
CREATE UNIQUE INDEX orders_tracking_token_hash_key ON app.orders (tracking_token_hash);
-- a courier tracking number belongs to one order only (blank = not known yet, allowed many times)
CREATE UNIQUE INDEX shipments_tracking_number_key ON app.shipments (lower(tracking_number)) WHERE tracking_number <> '';

-- numbers of deleted orders: kept so the same order number is never given to another customer
CREATE TABLE app.deleted_order_numbers (
  order_number text PRIMARY KEY,
  deleted_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid
);
ALTER TABLE app.deleted_order_numbers ENABLE ROW LEVEL SECURITY; ALTER TABLE app.deleted_order_numbers FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_all ON app.deleted_order_numbers FOR ALL TO postgres USING (true) WITH CHECK (true);
REVOKE ALL ON app.deleted_order_numbers FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION app.new_order_number() RETURNS text LANGUAGE plpgsql VOLATILE SET search_path = '' AS $$
DECLARE a text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; b bytea; s text; i int; k int; v text;
BEGIN
  FOR k IN 1..20 LOOP
    b := extensions.gen_random_bytes(6); s := '';
    FOR i IN 0..5 LOOP s := s || substr(a, (get_byte(b, i) % length(a)) + 1, 1); END LOOP;
    v := 'SC-' || to_char(now() AT TIME ZONE 'UTC', 'YYMMDD') || '-' || s;
    -- never one that is in use, and never one that belonged to a deleted order (place_order also retries on a clash)
    IF NOT EXISTS (SELECT 1 FROM app.orders o WHERE o.order_number = v) AND NOT EXISTS (SELECT 1 FROM app.deleted_order_numbers d WHERE d.order_number = v) THEN
      RETURN v;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'could not allocate an order number';
END $$;

-- shipments: a tracking number already on another order is refused with a clear message (the index above is the hard stop)
CREATE OR REPLACE FUNCTION public.admin_add_shipment(p_number text, p_data jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o app.orders; v_carrier text; v_trk text; v_status text; v_sid uuid; v_other text;
BEGIN
  PERFORM app.require_perm('orders.update');
  o := app.lock_order(p_number);
  IF o.status IN ('cancelled','expired','pending_payment','awaiting_bank_transfer','refunded') THEN PERFORM app.fail('bad_request', 'Only confirmed orders can be shipped.'); END IF;
  v_carrier := app.v_text(p_data, 'carrier', 60, 1); v_trk := app.v_text(p_data, 'trackingNumber', 80); v_status := app.v_text(p_data, 'status', 30, 1);
  IF v_status NOT IN ('preparing','shipped_abroad','arrived_lk','out_for_delivery','delivered','returned') THEN PERFORM app.fail('bad_request', 'Unknown shipment status.'); END IF;
  IF v_trk <> '' THEN
    SELECT x.order_number INTO v_other FROM app.shipments s JOIN app.orders x ON x.id = s.order_id WHERE lower(s.tracking_number) = lower(v_trk) AND s.order_id <> o.id LIMIT 1;
    IF v_other IS NOT NULL THEN PERFORM app.fail('conflict', 'This tracking number is already on order ' || v_other || '. Check the number on the courier slip.'); END IF;
  END IF;
  SELECT id INTO v_sid FROM app.shipments WHERE order_id = o.id AND lower(tracking_number) = lower(v_trk) ORDER BY created_at LIMIT 1;
  IF v_sid IS NULL THEN INSERT INTO app.shipments (order_id, carrier, tracking_number, status) VALUES (o.id, v_carrier, v_trk, v_status) RETURNING id INTO v_sid; END IF;
  UPDATE app.shipments SET status = v_status, carrier = v_carrier, shipped_at = coalesce(shipped_at, CASE WHEN v_status <> 'preparing' THEN now() END),
         delivered_at = CASE WHEN v_status = 'delivered' THEN now() ELSE delivered_at END WHERE id = v_sid;
  INSERT INTO app.shipment_events (shipment_id, status, location, note, staff_id) VALUES (v_sid, v_status, app.v_text(p_data, 'location', 80), app.v_text(p_data, 'note', 200), app.staff_actor());
  PERFORM app.audit('shipment.update', 'order', o.id::text, NULL, p_data);
  RETURN jsonb_build_object('ok', true);
END $$;

-- ---------------------------------------------------------------------------
-- photos of ordered items
-- ---------------------------------------------------------------------------
-- first photo of the product (the photo of the chosen variant first); the product may since have been deleted → NULL
CREATE FUNCTION app.item_image(p_product uuid, p_variant uuid, p_slug text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pi.url FROM app.product_images pi
   WHERE pi.product_id = coalesce(p_product, (SELECT p.id FROM app.products p WHERE p.slug = p_slug))
   ORDER BY coalesce(pi.variant_id = p_variant, false) DESC, pi.sort_order, pi.id LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.item_image(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
CREATE FUNCTION app.order_thumb(p_order uuid) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.item_image(i.product_id, i.variant_id, i.product_slug) FROM app.order_items i WHERE i.order_id = p_order ORDER BY i.line_total_cents DESC, i.product_name LIMIT 1;
$$;
REVOKE ALL ON FUNCTION app.order_thumb(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_orders(p_status text DEFAULT NULL, p_payment text DEFAULT NULL, p_review boolean DEFAULT false, p_q text DEFAULT NULL, p_limit int DEFAULT 50, p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_pii boolean; v_total bigint; v_items jsonb; v_like text;
BEGIN
  PERFORM app.require_perm('orders.read');
  IF p_limit NOT BETWEEN 1 AND 200 OR p_offset < 0 OR length(coalesce(p_q, '')) > 80 THEN PERFORM app.fail('bad_request', 'invalid filter'); END IF;
  v_pii := app.has_perm('customers.read');
  v_like := CASE WHEN coalesce(p_q, '') = '' THEN NULL ELSE '%' || replace(replace(p_q, '%', ''), '_', '') || '%' END;
  WITH m AS (
    SELECT o.*, d.name AS district FROM app.orders o JOIN app.districts d ON d.code = o.ship_district
     WHERE (p_status IS NULL OR o.status = p_status) AND (p_payment IS NULL OR o.payment_status = p_payment) AND (NOT coalesce(p_review, false) OR o.needs_review)
       AND (v_like IS NULL OR o.order_number ILIKE v_like OR o.ship_name ILIKE v_like OR o.ship_phone ILIKE v_like OR o.ship_email::text ILIKE v_like)
       AND app.staff_sees_order(o.id))
  SELECT (SELECT count(*) FROM m), coalesce((SELECT jsonb_agg(x ORDER BY x ->> 'placedAt' DESC) FROM (
      SELECT jsonb_build_object('number', order_number, 'placedAt', placed_at, 'status', status, 'paymentStatus', payment_status, 'paymentMethod', payment_method,
        'total', app.rs(total_cents), 'needsReview', needs_review, 'items', (SELECT sum(quantity)::int FROM app.order_items WHERE order_id = m.id),
        'thumb', app.order_thumb(m.id),
        'customer', CASE WHEN v_pii THEN jsonb_build_object('name', ship_name, 'phone', ship_phone, 'city', ship_city, 'district', district) ELSE jsonb_build_object('name', split_part(ship_name, ' ', 1)) END) AS x
      FROM m ORDER BY placed_at DESC LIMIT p_limit OFFSET p_offset) s), '[]'::jsonb)
    INTO v_total, v_items;
  RETURN jsonb_build_object('total', v_total, 'items', v_items);
END $$;

CREATE OR REPLACE FUNCTION public.admin_order(p_number text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_pii boolean;
BEGIN
  PERFORM app.require_perm('orders.read');
  SELECT ord.*, d.name AS district INTO o FROM app.orders ord JOIN app.districts d ON d.code = ord.ship_district WHERE ord.order_number = upper(btrim(p_number));
  IF NOT FOUND OR NOT app.staff_sees_order(o.id) THEN PERFORM app.fail('not_found', 'Order not found.'); END IF;
  v_pii := app.has_perm('customers.read');
  RETURN jsonb_build_object('number', o.order_number, 'placedAt', o.placed_at, 'status', o.status, 'paymentStatus', o.payment_status, 'paymentMethod', o.payment_method,
    'needsReview', o.needs_review, 'reviewReason', o.review_reason, 'subtotal', app.rs(o.subtotal_cents), 'discount', app.rs(o.discount_cents),
    'shipping', app.rs(o.shipping_cents), 'total', app.rs(o.total_cents),
    'customer', CASE WHEN v_pii THEN jsonb_build_object('name', o.ship_name, 'phone', o.ship_phone, 'email', o.ship_email, 'address', o.ship_line1, 'city', o.ship_city,
                  'district', o.district, 'note', o.note, 'account', o.customer_id IS NOT NULL) ELSE jsonb_build_object('name', split_part(o.ship_name, ' ', 1)) END,
    'items', coalesce((SELECT jsonb_agg(jsonb_build_object('id', i.product_slug, 'sku', i.sku, 'name', i.product_name, 'variant', i.variant_label, 'qty', i.quantity,
               'price', app.rs(i.unit_price_cents), 'lineTotal', app.rs(i.line_total_cents), 'origin', i.origin_code, 'shop', s.name,
               'image', app.item_image(i.product_id, i.variant_id, i.product_slug), 'listed', i.product_id IS NOT NULL) ORDER BY i.product_name)
               FROM app.order_items i LEFT JOIN app.shops s ON s.id = i.shop_id WHERE i.order_id = o.id), '[]'::jsonb),
    'timeline', coalesce((SELECT jsonb_agg(jsonb_build_object('from_status', h.from_status, 'to_status', h.to_status, 'actor', h.actor, 'note', h.note, 'created_at', h.created_at) ORDER BY h.created_at, h.id)
               FROM app.order_status_history h WHERE h.order_id = o.id), '[]'::jsonb),
    'payments', coalesce((SELECT jsonb_agg(jsonb_build_object('provider', p.provider, 'provider_payment_id', p.provider_payment_id, 'status', p.status, 'expected', app.rs(p.expected_amount_cents),
               'method', p.method, 'card_mask', p.card_mask, 'reference', p.reference, 'paid_at', p.paid_at, 'verified_at', p.verified_at, 'verified_by', u.username::text))
               FROM app.payments p LEFT JOIN app.staff_users u ON u.id = p.verified_by WHERE p.order_id = o.id), '[]'::jsonb),
    'paymentEvents', CASE WHEN app.has_perm('payments.read') THEN coalesce((SELECT jsonb_agg(jsonb_build_object('status_code', e.status_code, 'signature_valid', e.signature_valid,
               'amount_text', e.amount_text, 'currency', e.currency, 'result', e.result, 'received_at', e.received_at, 'provider_payment_id', e.provider_payment_id) ORDER BY e.received_at, e.id)
               FROM app.payment_events e WHERE e.merchant_order_ref = o.order_number), '[]'::jsonb) ELSE '[]'::jsonb END,
    'shipments', coalesce((SELECT jsonb_agg(to_jsonb(s) || jsonb_build_object('events', coalesce((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.occurred_at) FROM app.shipment_events e WHERE e.shipment_id = s.id), '[]'::jsonb)) ORDER BY s.created_at)
               FROM app.shipments s WHERE s.order_id = o.id), '[]'::jsonb),
    'refunds', coalesce((SELECT jsonb_agg(jsonb_build_object('amount', app.rs(r.amount_cents), 'reason', r.reason, 'restock', r.restock, 'created_at', r.created_at, 'username', u.username::text))
               FROM app.refunds r LEFT JOIN app.staff_users u ON u.id = r.staff_id WHERE r.order_id = o.id), '[]'::jsonb),
    'returns', (SELECT count(*) FROM app.return_requests rr WHERE rr.order_id = o.id)::int,
    'canDelete', app.is_main_admin() AND o.status IN ('cancelled', 'expired', 'refunded') AND NOT EXISTS (SELECT 1 FROM app.return_requests rr WHERE rr.order_id = o.id));
END $$;

-- one customer's orders (key = account id, or 'phone:<number>' for guests — the same key admin_customers gives)
CREATE FUNCTION public.admin_customer_orders(p_key text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; v_phone text;
BEGIN
  PERFORM app.require_perm('orders.read');
  PERFORM app.require_perm('customers.read');
  IF coalesce(p_key, '') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN v_id := p_key::uuid;
  ELSIF coalesce(p_key, '') LIKE 'phone:%' AND length(p_key) BETWEEN 7 AND 60 THEN v_phone := substr(p_key, 7);
  ELSE PERFORM app.fail('bad_request', 'Unknown customer.'); END IF;
  RETURN coalesce((SELECT jsonb_agg(x ORDER BY x ->> 'placedAt' DESC) FROM (
    SELECT jsonb_build_object('number', o.order_number, 'placedAt', o.placed_at, 'status', o.status, 'paymentStatus', o.payment_status, 'paymentMethod', o.payment_method,
      'total', app.rs(o.total_cents), 'items', (SELECT sum(quantity)::int FROM app.order_items WHERE order_id = o.id),
      'names', (SELECT string_agg(i.product_name, ', ' ORDER BY i.product_name) FROM app.order_items i WHERE i.order_id = o.id),
      'thumb', app.order_thumb(o.id)) AS x
      FROM app.orders o
     WHERE (CASE WHEN v_id IS NOT NULL THEN o.customer_id = v_id ELSE o.customer_id IS NULL AND o.ship_phone = v_phone END)
       AND app.staff_sees_order(o.id)
     ORDER BY o.placed_at DESC LIMIT 100) q), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.admin_customer_orders(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_customer_orders(text) TO authenticated;

-- ---------------------------------------------------------------------------
-- deleting a closed order (main admin only)
-- ---------------------------------------------------------------------------
-- append-only tables stay append-only; the single exception is the order that public.admin_order_delete is removing right now
-- (it names the order in a setting that lives only inside its own transaction, and browsers cannot set it)
CREATE OR REPLACE FUNCTION app.forbid_change() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v text := nullif(current_setting('app.purge_order', true), '');
BEGIN
  IF TG_OP = 'DELETE' AND v IS NOT NULL AND TG_TABLE_SCHEMA = 'app' THEN
    IF TG_TABLE_NAME IN ('order_items', 'order_status_history') AND to_jsonb(OLD) ->> 'order_id' = v THEN RETURN OLD; END IF;
    IF TG_TABLE_NAME = 'order_item_cost_fills' AND EXISTS (SELECT 1 FROM app.order_items i WHERE i.id = (to_jsonb(OLD) ->> 'order_item_id')::uuid AND i.order_id::text = v) THEN RETURN OLD; END IF;
    IF TG_TABLE_NAME = 'payment_events' AND EXISTS (SELECT 1 FROM app.payments p WHERE p.id = (to_jsonb(OLD) ->> 'payment_id')::uuid AND p.order_id::text = v) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

CREATE FUNCTION public.admin_order_delete(p_number text, p_confirm text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o app.orders; v_snap jsonb;
BEGIN
  PERFORM app.require_perm('orders.update');
  IF NOT app.is_main_admin() THEN PERFORM app.fail('forbidden', 'Only the main admin can delete orders.'); END IF;
  o := app.lock_order(p_number);
  IF upper(btrim(coalesce(p_confirm, ''))) <> 'DELETE' THEN PERFORM app.fail('bad_request', 'Type DELETE to confirm.'); END IF;
  IF o.status NOT IN ('cancelled', 'expired', 'refunded') THEN
    PERFORM app.fail('conflict', 'Cancel the order first. Only cancelled, expired or refunded orders can be deleted.');
  END IF;
  IF EXISTS (SELECT 1 FROM app.return_requests WHERE order_id = o.id) THEN PERFORM app.fail('conflict', 'This order has a return request, so it is kept as a record.'); END IF;
  IF EXISTS (SELECT 1 FROM app.stock_reservations WHERE order_id = o.id AND state = 'active') THEN PERFORM app.fail('conflict', 'This order still holds stock. Try again in a minute.'); END IF;
  -- what is being removed, kept in the audit log
  v_snap := jsonb_build_object('number', o.order_number, 'placedAt', o.placed_at, 'status', o.status, 'paymentMethod', o.payment_method, 'paymentStatus', o.payment_status,
    'total', app.rs(o.total_cents), 'customer', o.ship_name, 'city', o.ship_city, 'account', o.customer_id,
    'items', (SELECT jsonb_agg(jsonb_build_object('sku', i.sku, 'name', i.product_name, 'qty', i.quantity, 'lineTotal', app.rs(i.line_total_cents))) FROM app.order_items i WHERE i.order_id = o.id),
    'payments', (SELECT jsonb_agg(jsonb_build_object('provider', p.provider, 'status', p.status, 'ref', coalesce(p.provider_payment_id, p.reference))) FROM app.payments p WHERE p.order_id = o.id),
    'refunds', (SELECT jsonb_agg(jsonb_build_object('amount', app.rs(r.amount_cents), 'reason', r.reason)) FROM app.refunds r WHERE r.order_id = o.id));
  PERFORM set_config('app.purge_order', o.id::text, true);
  DELETE FROM app.order_item_cost_fills f USING app.order_items i WHERE f.order_item_id = i.id AND i.order_id = o.id;
  DELETE FROM app.refunds WHERE order_id = o.id;
  DELETE FROM app.payment_events e USING app.payments p WHERE e.payment_id = p.id AND p.order_id = o.id;
  DELETE FROM app.payments WHERE order_id = o.id;
  DELETE FROM app.shipment_events e USING app.shipments s WHERE e.shipment_id = s.id AND s.order_id = o.id;
  DELETE FROM app.shipments WHERE order_id = o.id;
  DELETE FROM app.stock_reservations WHERE order_id = o.id;
  DELETE FROM app.coupon_redemptions WHERE order_id = o.id;
  DELETE FROM app.order_status_history WHERE order_id = o.id;
  DELETE FROM app.order_items WHERE order_id = o.id;
  DELETE FROM app.orders WHERE id = o.id;   -- reviews of this order go with it (ON DELETE CASCADE); the stock ledger keeps its lines
  PERFORM set_config('app.purge_order', '', true);
  INSERT INTO app.deleted_order_numbers (order_number, deleted_by) VALUES (o.order_number, auth.uid()) ON CONFLICT DO NOTHING;
  PERFORM app.audit('order.delete', 'order', o.id::text, v_snap, NULL);
  RETURN jsonb_build_object('ok', true, 'number', o.order_number);
END $$;
REVOKE ALL ON FUNCTION public.admin_order_delete(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_order_delete(text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- deleting a customer account (main admin only). Step 1 here: checks, orders kept without the account, audit.
-- Step 2 in the admin-staff Edge Function: the sign-in account is removed (that removes the profile, addresses and cart)
-- and the profile photo files are deleted.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.admin_customer_delete(p_id uuid, p_confirm text) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c app.customers; v_orders int; v_files jsonb;
BEGIN
  PERFORM app.require_perm('customers.write');
  IF NOT app.is_main_admin() THEN PERFORM app.fail('forbidden', 'Only the main admin can delete customer accounts.'); END IF;
  SELECT * INTO c FROM app.customers WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM app.staff_users WHERE id = p_id) THEN PERFORM app.fail('not_found', 'Customer account not found.'); END IF;
  IF upper(btrim(coalesce(p_confirm, ''))) <> 'DELETE' THEN PERFORM app.fail('bad_request', 'Type DELETE to confirm.'); END IF;
  UPDATE app.orders SET customer_id = NULL WHERE customer_id = p_id;
  GET DIAGNOSTICS v_orders = ROW_COUNT;
  SELECT coalesce(jsonb_agg(o.name), '[]'::jsonb) INTO v_files FROM storage.objects o WHERE o.bucket_id = 'avatars' AND split_part(o.name, '/', 1) = p_id::text;
  PERFORM app.audit('customer.delete', 'customer', p_id::text, jsonb_build_object('name', c.name, 'email', c.email::text, 'orders', v_orders), NULL);
  RETURN jsonb_build_object('ok', true, 'orders', v_orders, 'avatarFiles', v_files);
END $$;
REVOKE ALL ON FUNCTION public.admin_customer_delete(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_customer_delete(uuid, text) TO authenticated;
