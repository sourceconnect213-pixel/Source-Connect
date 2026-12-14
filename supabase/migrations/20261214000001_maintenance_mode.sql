-- Maintenance mode ("the shop is closed for a short while").
-- The main admin (or anyone with settings.write) switches it on in Store Settings. While it is on:
--   * storefront_snapshot() tells the website, which then shows only a "We'll be back soon" page;
--   * quote_cart() and place_order() refuse, so no order can be placed even by calling the API directly.
-- The flag lives in app.site_content under the key 'maintenance': {"on": bool, "message": text}.

CREATE FUNCTION app.maintenance() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('on', coalesce((v.value ->> 'on')::boolean, false), 'message', coalesce(v.value ->> 'message', ''),
                            'since', v.value ->> 'since')
    FROM (SELECT (SELECT value FROM app.site_content WHERE key = 'maintenance') AS value) v
$$;

CREATE FUNCTION app.require_open() RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (app.maintenance() ->> 'on')::boolean THEN
    PERFORM app.fail('conflict', 'The shop is closed for a short while. Please try again later.', '{"reason":"site_closed"}'::jsonb);
  END IF;
END $$;

-- public status, also used by the admin switch
CREATE FUNCTION public.site_status() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('maintenance', app.maintenance())
$$;

CREATE FUNCTION public.admin_set_maintenance(p_on boolean, p_message text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_before jsonb := app.maintenance(); v_msg text := btrim(coalesce(p_message, '')); v_new jsonb;
BEGIN
  PERFORM app.require_perm('settings.write');
  IF p_on IS NULL THEN PERFORM app.fail('bad_request', 'Choose on or off.'); END IF;
  IF length(v_msg) > 300 THEN PERFORM app.fail('bad_request', 'The message is too long (300 characters at most).'); END IF;
  v_new := jsonb_build_object('on', p_on, 'message', v_msg,
    'since', CASE WHEN p_on AND (v_before ->> 'on')::boolean THEN v_before ->> 'since' WHEN p_on THEN to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') END);
  INSERT INTO app.site_content (key, value, updated_at, updated_by) VALUES ('maintenance', v_new, now(), auth.uid())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = auth.uid();
  PERFORM app.audit(CASE WHEN p_on THEN 'site.closed' ELSE 'site.opened' END, 'settings', NULL, v_before, v_new);
  RETURN app.maintenance();
END $$;

-- the website's catalogue now carries the flag (the data itself is public anyway; the website hides it while closed)
CREATE OR REPLACE FUNCTION public.storefront_snapshot() RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('version', 4, 'source', 'supabase', 'settings', app.legacy_settings(), 'categories', app.legacy_categories(false),
    'collections', app.legacy_collections(), 'hero', app.legacy_banners(false), 'products', app.legacy_products(false, NULL), 'shops', app.shops_json(),
    'maintenance', app.maintenance())
$$;

CREATE OR REPLACE FUNCTION public.quote_cart(p_items jsonb, p_coupon text DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.require_open();
  RETURN app.quote_for_client(app.price_cart(p_items, p_coupon, false));
END $$;

-- place_order: keep the existing body, moved to app.place_order_open; the public name becomes a guard in front of it.
ALTER FUNCTION public.place_order(jsonb, uuid, text, text) RENAME TO place_order_open;
ALTER FUNCTION public.place_order_open(jsonb, uuid, text, text) SET SCHEMA app;
CREATE FUNCTION public.place_order(p_input jsonb, p_customer_id uuid DEFAULT NULL, p_idempotency_key text DEFAULT NULL, p_request_id text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.require_open();
  RETURN app.place_order_open(p_input, p_customer_id, p_idempotency_key, p_request_id);
END $$;

REVOKE ALL ON FUNCTION app.maintenance(), app.require_open(), app.place_order_open(jsonb, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.place_order(jsonb, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.place_order(jsonb, uuid, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.site_status(), public.admin_set_maintenance(boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.site_status() TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_maintenance(boolean, text) TO authenticated;
