-- "Contact seller" products: the shop shows "Contact seller" (WhatsApp / call) instead of a price, and the product
-- cannot be put in the cart or ordered. The price is optional for these products.
SET search_path = app, extensions;

ALTER TABLE app.products ADD COLUMN contact_seller boolean NOT NULL DEFAULT false;
ALTER TABLE app.products ALTER COLUMN price_cents DROP NOT NULL;
ALTER TABLE app.products DROP CONSTRAINT products_price_cents_check;
ALTER TABLE app.products ADD CONSTRAINT products_price_cents_check CHECK (price_cents IS NULL OR (price_cents > 0 AND price_cents <= 1000000000));
ALTER TABLE app.products ADD CONSTRAINT products_price_or_contact CHECK (price_cents IS NOT NULL OR contact_seller);

CREATE OR REPLACE FUNCTION app.legacy_products(p_include_inactive boolean DEFAULT false, p_slugs text[] DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(x.j ORDER BY x.created_at DESC, x.id), '[]'::jsonb) FROM (
    SELECT p.id, p.created_at, jsonb_build_object(
      'id', p.slug, 'name', p.name, 'category', c.slug, 'shop', s.slug, 'brand', p.brand, 'description', p.description,
      'shape', coalesce(p.visual ->> 'shape', 'tshirt'), 'pattern', coalesce(p.visual ->> 'pattern', 'solid'),
      'color', coalesce(p.visual ->> 'color', '#0b2a6f'), 'accent', coalesce(p.visual ->> 'accent', ''),
      'collections', coalesce((SELECT jsonb_agg(co.slug ORDER BY co.sort_order) FROM app.collection_products cp JOIN app.collections co ON co.id = cp.collection_id WHERE cp.product_id = p.id), '[]'::jsonb),
      -- "Contact seller": the shop never shows a price for it (the admin still sees any price that was entered)
      'price', CASE WHEN p.contact_seller AND NOT p_include_inactive THEN NULL ELSE app.rs(p.price_cents) END,
      'comparePrice', CASE WHEN p.contact_seller AND NOT p_include_inactive THEN 0 ELSE app.rs(p.compare_price_cents) END,
      'contactSeller', p.contact_seller,
      'image', coalesce((SELECT im.url FROM app.product_images im WHERE im.product_id = p.id ORDER BY im.sort_order LIMIT 1), ''),
      'images', coalesce((SELECT jsonb_agg(im.url ORDER BY im.sort_order) FROM app.product_images im WHERE im.product_id = p.id), '[]'::jsonb),
      'sizes', coalesce((SELECT jsonb_agg(v.size ORDER BY v.sort_order, v.size) FROM app.product_variants v WHERE v.product_id = p.id AND v.active AND v.size <> ''), '[]'::jsonb),
      'variants', coalesce((SELECT jsonb_agg(jsonb_build_object('sku', v.sku, 'size', v.size, 'color', v.color, 'stock', greatest(0, i.on_hand - i.reserved),
                   'price', CASE WHEN v.price_cents IS NULL OR (p.contact_seller AND NOT p_include_inactive) THEN NULL ELSE app.rs(v.price_cents) END) ORDER BY v.sort_order, v.size)
                 FROM app.product_variants v JOIN app.inventory i ON i.variant_id = v.id WHERE v.product_id = p.id AND v.active), '[]'::jsonb),
      'stock', coalesce((SELECT sum(greatest(0, i.on_hand - i.reserved)) FROM app.product_variants v JOIN app.inventory i ON i.variant_id = v.id WHERE v.product_id = p.id AND v.active), 0),
      'sold', p.sold_count, 'rating', p.rating, 'reviews', p.reviews_count, 'origin', p.origin_code, 'badge', p.badge,
      'flash', p.flash, 'featured', p.featured, 'status', p.status, 'createdAt', app.ms(p.created_at)) AS j
    FROM app.products p JOIN app.categories c ON c.id = p.category_id JOIN app.shops s ON s.id = p.shop_id
    WHERE (p_include_inactive OR p.status = 'active') AND (p_slugs IS NULL OR p.slug = ANY (p_slugs))) x
$$;

CREATE OR REPLACE FUNCTION app.price_cart(p_items jsonb, p_coupon text DEFAULT NULL, p_lock boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_items jsonb := app.validate_cart_items(p_items);
  it jsonb; r record; v_avail int; v_qty int;
  v_lines jsonb := '[]'::jsonb; v_issues jsonb := '[]'::jsonb;
  v_sub bigint := 0; v_disc bigint := 0; v_ship bigint := 0;
  v_coupon record; v_coupon_json jsonb := NULL; v_coupon_err text := NULL;
  v_rate record; v_free bigint;
BEGIN
  IF p_lock THEN
    -- lock every inventory row this cart touches, in a fixed order
    PERFORM 1 FROM app.inventory i
      WHERE i.variant_id IN (SELECT v.id FROM app.products p JOIN app.product_variants v ON v.product_id = p.id
                              JOIN jsonb_array_elements(v_items) x ON p.slug = x ->> 'id' AND v.size = coalesce(x ->> 'size', ''))
      ORDER BY i.variant_id FOR UPDATE;
  END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(v_items) LOOP
    SELECT p.slug, v.size, v.id AS variant_id, p.id AS product_id, p.shop_id, v.sku, p.name, p.origin_code,
           coalesce(v.price_cents, p.price_cents) AS unit_cents, i.on_hand - i.reserved AS available, p.contact_seller
      INTO r
      FROM app.products p JOIN app.product_variants v ON v.product_id = p.id JOIN app.inventory i ON i.variant_id = v.id
     WHERE p.slug = it ->> 'id' AND v.size = coalesce(it ->> 'size', '') AND p.status = 'active' AND v.active;
    IF NOT FOUND THEN
      v_issues := v_issues || jsonb_build_object('id', it ->> 'id', 'size', it ->> 'size', 'problem', 'not_found'); CONTINUE;
    END IF;
    -- "Contact seller" products are never sold through the cart: the price is agreed with the seller first
    IF r.contact_seller OR r.unit_cents IS NULL THEN
      v_issues := v_issues || jsonb_build_object('id', r.slug, 'size', r.size, 'problem', 'contact_seller'); CONTINUE;
    END IF;
    v_avail := greatest(0, r.available);
    IF v_avail <= 0 THEN
      v_issues := v_issues || jsonb_build_object('id', r.slug, 'size', r.size, 'problem', 'out_of_stock', 'available', 0); CONTINUE;
    END IF;
    v_qty := least((it ->> 'qty')::int, v_avail);
    IF v_qty < (it ->> 'qty')::int THEN
      v_issues := v_issues || jsonb_build_object('id', r.slug, 'size', r.size, 'problem', 'reduced', 'available', v_avail);
    END IF;
    v_lines := v_lines || jsonb_build_object('id', r.slug, 'size', r.size, 'qty', v_qty, 'requestedQty', (it ->> 'qty')::int,
      'variantId', r.variant_id, 'productId', r.product_id, 'shopId', r.shop_id, 'sku', r.sku, 'name', r.name, 'origin', r.origin_code,
      'unitCents', r.unit_cents, 'lineCents', r.unit_cents * v_qty, 'available', v_avail);
    v_sub := v_sub + r.unit_cents * v_qty;
  END LOOP;

  IF p_coupon IS NOT NULL AND btrim(p_coupon) <> '' THEN
    SELECT c.*, (SELECT count(*) FROM app.coupon_redemptions x WHERE x.coupon_id = c.id)::int AS used INTO v_coupon FROM app.coupons c WHERE lower(c.code::text) = lower(btrim(p_coupon));
    IF NOT FOUND OR NOT v_coupon.active THEN v_coupon_err := 'This promo code is not valid.';
    ELSIF v_coupon.starts_at IS NOT NULL AND v_coupon.starts_at > now() THEN v_coupon_err := 'This promo code is not active yet.';
    ELSIF v_coupon.ends_at IS NOT NULL AND v_coupon.ends_at < now() THEN v_coupon_err := 'This promo code has expired.';
    ELSIF v_coupon.max_redemptions IS NOT NULL AND v_coupon.used >= v_coupon.max_redemptions THEN v_coupon_err := 'This promo code has been fully used.';
    ELSIF v_sub < v_coupon.min_subtotal_cents THEN v_coupon_err := 'Spend at least Rs. ' || to_char(v_coupon.min_subtotal_cents / 100.0, 'FM999,999,990') || ' to use this code.';
    ELSE
      v_disc := CASE WHEN v_coupon.kind = 'percent' THEN floor(v_sub * v_coupon.value / 100.0)::bigint ELSE least(v_sub, v_coupon.value) END;
      v_coupon_json := jsonb_build_object('id', v_coupon.id, 'code', v_coupon.code::text);
    END IF;
  END IF;

  SELECT fee_cents, free_over_cents INTO v_rate FROM app.shipping_rates WHERE code = 'standard' AND active;
  v_free := v_rate.free_over_cents;
  IF jsonb_array_length(v_lines) > 0 AND v_rate IS NOT NULL THEN
    v_ship := CASE WHEN v_free IS NOT NULL AND v_free > 0 AND v_sub >= v_free THEN 0 ELSE v_rate.fee_cents END;
  END IF;
  RETURN jsonb_build_object('lines', v_lines, 'issues', v_issues, 'subtotalCents', v_sub, 'discountCents', v_disc, 'shippingCents', v_ship,
    'totalCents', v_sub - v_disc + v_ship, 'coupon', v_coupon_json, 'couponError', v_coupon_err, 'freeShippingOverCents', v_free);
END $$;

CREATE OR REPLACE FUNCTION public.search_products(p_q text DEFAULT NULL, p_category text DEFAULT NULL, p_shop text DEFAULT NULL, p_origin text DEFAULT NULL,
  p_sort text DEFAULT 'new', p_limit int DEFAULT 24, p_offset int DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_slugs text[]; v_total bigint;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 OR p_offset IS NULL OR p_offset < 0 OR p_offset > 10000 THEN RAISE EXCEPTION 'invalid paging' USING ERRCODE = '22023'; END IF;
  IF p_sort NOT IN ('new', 'price_asc', 'price_desc') THEN RAISE EXCEPTION 'invalid sort' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_q, '')) > 80 THEN RAISE EXCEPTION 'search text too long' USING ERRCODE = '22023'; END IF;
  WITH m AS (
    SELECT p.slug, p.created_at, CASE WHEN p.contact_seller THEN NULL ELSE p.price_cents END AS price_cents, p.contact_seller, p.id FROM app.products p JOIN app.categories c ON c.id = p.category_id JOIN app.shops s ON s.id = p.shop_id
     WHERE p.status = 'active'
       AND (p_q IS NULL OR p_q = '' OR p.search @@ plainto_tsquery('simple', p_q) OR p.name ILIKE '%' || replace(replace(p_q, '%', ''), '_', '') || '%')
       AND (p_category IS NULL OR c.slug = p_category) AND (p_shop IS NULL OR s.slug = p_shop) AND (p_origin IS NULL OR p.origin_code = p_origin))
  SELECT (SELECT count(*) FROM m),
         ARRAY(SELECT slug FROM m ORDER BY
           CASE WHEN p_sort IN ('price_asc', 'price_desc') THEN contact_seller END ASC,   -- "Contact seller" products after the priced ones
           CASE WHEN p_sort = 'price_asc' THEN price_cents END ASC, CASE WHEN p_sort = 'price_desc' THEN price_cents END DESC,
           CASE WHEN p_sort = 'new' THEN created_at END DESC, id LIMIT p_limit OFFSET p_offset)
    INTO v_total, v_slugs;
  RETURN jsonb_build_object('total', v_total, 'items', coalesce((
    SELECT jsonb_agg(p ORDER BY array_position(v_slugs, p ->> 'id')) FROM jsonb_array_elements(app.legacy_products(false, v_slugs)) p), '[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.admin_save_product(p_slug text, p_data jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_name text; v_cat record; v_brand text; v_desc text; v_badge text; v_price bigint; v_compare bigint; v_color text; v_accent text; v_shape text; v_pattern text;
  v_origin text; v_sizes text[]; v_cols text[]; v_imgs text[]; v_featured boolean; v_flash boolean; v_contact boolean; v_status text; v_initial jsonb;
  cur record; v_slug text; v_pid uuid; v_before jsonb; u text; v_stock int;
BEGIN
  PERFORM app.require_perm('catalog.write');
  IF jsonb_typeof(p_data) <> 'object' THEN PERFORM app.fail('bad_request', 'product data missing'); END IF;
  v_name := app.v_text(p_data, 'name', 160, 1);
  SELECT id, shop_id INTO v_cat FROM app.categories WHERE slug = app.v_text(p_data, 'category', 80, 1);
  IF NOT FOUND THEN PERFORM app.fail('bad_request', 'Unknown category.'); END IF;
  IF NOT app.can_shop(v_cat.shop_id) THEN PERFORM app.fail('forbidden', 'This product belongs to a department you do not manage.'); END IF;
  v_brand := app.v_text(p_data, 'brand', 80); v_desc := app.v_text(p_data, 'description', 5000); v_badge := app.v_text(p_data, 'badge', 30);
  v_contact := app.v_bool(p_data, 'contactSeller', false);
  -- the price may be left empty only for a "Contact seller" product (a price of 0 means "no price" there)
  IF v_contact AND jsonb_typeof(p_data -> 'price') = 'number' AND (p_data ->> 'price')::numeric = 0 THEN v_price := NULL;
  ELSE v_price := app.v_money(p_data, 'price', NULL, true); END IF;
  IF v_price IS NULL AND NOT v_contact THEN PERFORM app.fail('bad_request', 'price must be more than 0'); END IF;
  v_compare := app.v_money(p_data, 'comparePrice', 0, false);
  v_color := app.v_match(app.v_text(p_data, 'color', 20, 0, '#0b2a6f'), '^#[0-9a-fA-F]{3,8}$', 'color must be like #0b2a6f');
  v_accent := app.v_text(p_data, 'accent', 20); IF v_accent <> '' THEN PERFORM app.v_match(v_accent, '^#[0-9a-fA-F]{3,8}$', 'accent must be like #0b2a6f'); END IF;
  v_shape := app.v_match(app.v_text(p_data, 'shape', 30, 0, 'tshirt'), '^[a-z0-9-]+$', 'invalid shape');
  v_pattern := app.v_match(app.v_text(p_data, 'pattern', 30, 0, 'solid'), '^[a-z0-9-]*$', 'invalid pattern');
  v_origin := app.v_text(p_data, 'origin', 80, 1);
  IF NOT EXISTS (SELECT 1 FROM app.import_countries WHERE code = v_origin) THEN PERFORM app.fail('bad_request', 'Unknown import country.'); END IF;
  v_sizes := app.v_text_array(p_data, 'sizes', 30, '^[A-Za-z0-9 ./+-]{0,20}$', 'sizes use letters, numbers, - . / +');
  v_sizes := ARRAY(SELECT x FROM unnest(v_sizes) x WHERE x <> '');
  v_cols := app.v_text_array(p_data, 'collections', 30, '^[a-z0-9]+(-[a-z0-9]+)*$', 'invalid collection');
  v_imgs := app.v_text_array(p_data, 'images', 8, '^(https?://|/)\S+$', 'photos must be uploaded images or https links (up to 8)');
  v_featured := app.v_bool(p_data, 'featured', false); v_flash := app.v_bool(p_data, 'flash', false);
  v_status := app.v_text(p_data, 'status', 10, 0, 'active');
  IF v_status NOT IN ('draft', 'active', 'archived') THEN PERFORM app.fail('bad_request', 'invalid status'); END IF;
  -- initial stock (new products only)
  v_initial := CASE WHEN jsonb_typeof(p_data -> 'stockBySize') = 'object' THEN p_data -> 'stockBySize' END;
  IF v_initial IS NULL AND jsonb_typeof(p_data -> 'stock') = 'number' THEN
    v_stock := (p_data ->> 'stock')::numeric::int;
    v_initial := CASE WHEN cardinality(v_sizes) > 0 THEN jsonb_build_object(v_sizes[1], v_stock) ELSE jsonb_build_object('', v_stock) END;
  END IF;

  IF p_slug IS NULL THEN
    v_slug := coalesce(nullif(app.v_text(p_data, 'id', 80), ''), app.slugify(v_name));
    IF v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' THEN v_slug := app.slugify(v_name); END IF;
    WHILE EXISTS (SELECT 1 FROM app.products WHERE slug = v_slug) LOOP v_slug := left(app.slugify(v_name), 52) || '-' || substr(md5(random()::text), 1, 5); END LOOP;
    INSERT INTO app.products (slug, shop_id, category_id, name, brand, description, origin_code, status, badge, featured, flash, price_cents, compare_price_cents, contact_seller, visual, created_by)
    VALUES (v_slug, v_cat.shop_id, v_cat.id, v_name, v_brand, v_desc, v_origin, v_status, v_badge, v_featured, v_flash, v_price, v_compare, v_contact,
            jsonb_build_object('shape', v_shape, 'pattern', v_pattern, 'color', v_color, 'accent', v_accent), app.staff_actor())
    RETURNING id INTO v_pid;
    PERFORM app.audit('product.create', 'product', v_slug, NULL, p_data);
  ELSE
    SELECT * INTO cur FROM app.products WHERE slug = p_slug FOR UPDATE;
    IF NOT FOUND THEN PERFORM app.fail('not_found', 'Product not found.'); END IF;
    IF NOT app.can_shop(cur.shop_id) THEN PERFORM app.fail('forbidden', 'This product belongs to a department you do not manage.'); END IF;
    v_slug := p_slug; v_pid := cur.id; v_initial := NULL;
    v_before := app.legacy_products(true, ARRAY[p_slug]) -> 0;
    UPDATE app.products SET shop_id = v_cat.shop_id, category_id = v_cat.id, name = v_name, brand = v_brand, description = v_desc, origin_code = v_origin, status = v_status,
           badge = v_badge, featured = v_featured, flash = v_flash, price_cents = v_price, compare_price_cents = v_compare, contact_seller = v_contact,
           visual = jsonb_build_object('shape', v_shape, 'pattern', v_pattern, 'color', v_color, 'accent', v_accent) WHERE id = v_pid;
    PERFORM app.audit('product.update', 'product', v_slug, v_before, p_data);
  END IF;
  PERFORM app.sync_variants(v_pid, v_slug, v_sizes, v_initial, app.staff_actor());
  DELETE FROM app.collection_products WHERE product_id = v_pid AND collection_id NOT IN (SELECT id FROM app.collections WHERE slug = ANY (v_cols));
  INSERT INTO app.collection_products (collection_id, product_id, sort_order) SELECT id, v_pid, 1000 FROM app.collections WHERE slug = ANY (v_cols) ON CONFLICT DO NOTHING;
  DELETE FROM app.product_images WHERE product_id = v_pid;
  FOR u IN SELECT x FROM unnest(v_imgs) WITH ORDINALITY t(x, o) ORDER BY o LOOP
    INSERT INTO app.product_images (product_id, url, sort_order, object_key)
    VALUES (v_pid, u, (SELECT count(*) FROM app.product_images WHERE product_id = v_pid), CASE WHEN position('/product-images/' IN u) > 0 THEN split_part(u, '/product-images/', 2) END);
  END LOOP;
  PERFORM app.enqueue_job('catalog.snapshot', '{}'::jsonb, 'catalog.snapshot:' || to_char(now(), 'YYYYMMDDHH24MI'));
  RETURN app.legacy_products(true, ARRAY[v_slug]) -> 0;
END $$;
