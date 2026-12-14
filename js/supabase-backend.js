/* =========================================================
   Source Connect Global — Supabase backend adapter
   Maps the calls the existing website/admin make (SCG.api(method, path, body))
   onto Supabase: database functions (REST /rpc), Edge Functions, Auth and Storage.
   Only the public "anon" key is used here; secrets never reach the browser.
   No external libraries: plain fetch.
   ========================================================= */
(function (global) {
  'use strict';
  var cfg = global.SCG_SUPABASE;
  if (!cfg || !cfg.url || !cfg.anonKey) return;
  var URL_ = String(cfg.url).replace(/\/+$/, ''), ANON = cfg.anonKey;

  // ---------- sessions: customers stay signed in on this device; staff sessions end when the browser closes ----------
  var STORE = { customer: { area: 'localStorage', key: 'scg_sb_customer_v1' }, staff: { area: 'sessionStorage', key: 'scg_sb_staff_v1' } };
  function load(kind) { try { return JSON.parse(global[STORE[kind].area].getItem(STORE[kind].key) || 'null'); } catch (e) { return null; } }
  function save(kind, s) {
    try {
      if (!s) global[STORE[kind].area].removeItem(STORE[kind].key);
      else global[STORE[kind].area].setItem(STORE[kind].key, JSON.stringify({ access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || (Math.floor(Date.now() / 1000) + (s.expires_in || 3600)) }));
    } catch (e) {}
  }
  // Keys: a legacy anon key is a JWT and may also be sent as "Bearer"; a publishable key (sb_publishable_...) goes ONLY in
  // the apikey header (Supabase rejects it as a Bearer token). A signed-in person's own token is always the Bearer.
  function hdrs(token) { var h = { apikey: ANON, 'content-type': 'application/json' }; if (token) h.authorization = 'Bearer ' + token; else if (!/^sb_/.test(ANON)) h.authorization = 'Bearer ' + ANON; return h; }
  function err(status, code, message, data) { var e = new Error(message || 'Request failed'); e.status = status; e.code = code; e.data = data; return e; }
  function readJson(res) { return res.text().then(function (t) { try { return t ? JSON.parse(t) : null; } catch (e) { return null; } }); }

  function authFetch(path, body, token, method) {
    return fetch(URL_ + '/auth/v1' + path, {
      method: method || (body === undefined ? 'GET' : 'POST'), cache: 'no-store',
      headers: hdrs(token),
      body: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (res) {
      return readJson(res).then(function (d) {
        if (!res.ok) throw err(res.status, (d && (d.error_code || d.error)) || 'auth_error', authMessage(d, res.status), d);
        return d;
      });
    }, function () { throw err(0, 'network', 'Cannot reach the shop server. Check your internet connection and try again.'); });
  }
  function authMessage(d, status) {
    var m = d && (d.msg || d.message || d.error_description) || '';
    var code = d && (d.error_code || (typeof d.code === 'string' ? d.code : '')) || '';
    // plain words for the Auth error codes a visitor can run into (codes as documented by Supabase)
    if (code === 'email_address_not_authorized') return 'Sorry, we cannot send emails to this address yet, so this step is not open at the moment. You can still order without an account.';
    if (code === 'email_not_confirmed') return 'Please confirm your email first: open the link in the message we sent you.';
    if (code === 'over_email_send_rate_limit') return 'We have just sent too many emails. Please wait a few minutes and try again.';
    if (code === 'email_address_invalid') return 'That email address does not look right. Please check it.';
    if (code === 'same_password') return 'Your new password must be different from the old one.';
    if (code === 'signup_disabled') return 'New accounts are not open at the moment. You can still order without an account.';
    if (code === 'user_banned') return 'This account is blocked. Please contact us.';
    if (code === 'otp_expired') return 'That link has expired. Please ask for a new one.';
    if (/invalid login credentials/i.test(m)) return 'Incorrect email or password.';
    if (/already (been )?registered|already exists/i.test(m)) return 'An account with this email already exists. Please sign in.';
    // Supabase refuses passwords found in known data leaks (leaked-password protection)
    if (((d && d.weak_password && d.weak_password.reasons) || []).indexOf('pwned') > -1 || /known to be weak|easy to guess|pwned|data breach/i.test(m)) return 'That password has appeared in a known data leak, so it is not safe. Please choose a different one.';
    if (/password/i.test(m) && status === 422) return 'Use at least 8 characters.';
    if (status === 429) return 'Too many tries. Please wait a few minutes.';
    return m || 'Request failed (' + status + ')';
  }
  // valid access token for this kind of user (refreshes it when it is about to expire)
  function token(kind) {
    var s = load(kind);
    if (!s) return Promise.resolve(null);
    if (s.expires_at - 60 > Date.now() / 1000) return Promise.resolve(s.access_token);
    return authFetch('/token?grant_type=refresh_token', { refresh_token: s.refresh_token }).then(function (n) { save(kind, n); return n.access_token; },
      function () { save(kind, null); return null; });
  }
  // bot protection: when it is on, Supabase Auth needs a fresh Turnstile token with every sign-up / sign-in
  function withCaptcha(body) {
    var C = global.SCGCaptcha;
    if (!C || !C.on) return Promise.resolve(body);
    return C.token().then(function (t) { body.gotrue_meta_security = { captcha_token: t }; return body; });
  }
  function signIn(kind, email, password) {
    return withCaptcha({ email: email, password: password }).then(function (b) { return authFetch('/token?grant_type=password', b); }).then(function (s) { save(kind, s); return s; });
  }
  function signOut(kind) {
    return token(kind).then(function (t) { save(kind, null); if (t) return authFetch('/logout', {}, t).catch(function () {}); });
  }

  // ---------- database functions and Edge Functions ----------
  // `ms` (only for READS that are safe to repeat): give up after this long instead of waiting for ever on a connection that never answers
  function rpc(fn, args, kind, ms) {
    var ctl = ms && global.AbortController ? new global.AbortController() : null, timer = ctl ? setTimeout(function () { ctl.abort(); }, ms) : 0;
    var p = rpcCall(fn, args, kind, ctl);
    if (!timer) return p;
    return p.then(function (d) { clearTimeout(timer); return d; }, function (e) {
      clearTimeout(timer);
      if (e && e.status !== undefined) throw e;
      throw err(0, 'network', 'Cannot reach the shop server. Check your internet connection and try again.');   // stopped while the answer was arriving
    });
  }
  function rpcCall(fn, args, kind, ctl) {
    return (kind ? token(kind) : Promise.resolve(null)).then(function (t) {
      return fetch(URL_ + '/rest/v1/rpc/' + fn, {
        method: 'POST', cache: 'no-store', signal: ctl ? ctl.signal : undefined,
        headers: hdrs(t),
        body: JSON.stringify(args || {})
      });
    }).then(function (res) {
      return readJson(res).then(function (d) {
        if (!res.ok) {
          var code = (d && d.hint) || (d && d.code === '42501' ? 'forbidden' : 'error');
          var st = { bad_request: 400, unauthorized: 401, forbidden: 403, mfa_required: 403, pin_required: 403, password_change_required: 403, not_found: 404, conflict: 409, stock_changed: 409, price_changed: 409, duplicate_order: 409 }[code] || res.status;
          var details; try { details = d && d.details ? JSON.parse(d.details) : undefined; } catch (e) { details = undefined; }
          throw err(st, code, (d && d.message) || 'Request failed', { error: code, message: d && d.message, details: details });
        }
        return d;
      });
    }, function (e) { if (e && e.status !== undefined) throw e; throw err(0, 'network', 'Cannot reach the shop server. Check your internet connection and try again.'); });
  }
  function edge(name, body, kind, headers) {
    return (kind ? token(kind) : Promise.resolve(null)).then(function (t) {
      var h = hdrs(t);
      Object.keys(headers || {}).forEach(function (k) { h[k] = headers[k]; });
      return fetch(URL_ + '/functions/v1/' + name, { method: 'POST', cache: 'no-store', headers: h, body: JSON.stringify(body || {}) });
    }).then(function (res) {
      return readJson(res).then(function (d) {
        if (!res.ok) throw err(res.status, d && d.error, (d && d.message) || 'Request failed', d);
        return d;
      });
    }, function (e) { if (e && e.status !== undefined) throw e; throw err(0, 'network', 'Cannot reach the shop server. Check your internet connection and try again.'); });
  }
  // customer profile photo: <user id>/<uuid>.<ext> in the public "avatars" bucket (2 MB, JPEG/PNG/WebP)
  function avatarUrl(path) { return path ? URL_ + '/storage/v1/object/public/avatars/' + path : ''; }
  function withAvatar(p) { if (p) p.avatarUrl = avatarUrl(p.avatar); return p; }
  function jwtSub(t) { try { var b = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'); return JSON.parse(atob(b + '==='.slice((b.length + 3) % 4))).sub || ''; } catch (e) { return ''; } }
  function storageDelete(bucket, key, t) { return fetch(URL_ + '/storage/v1/object/' + bucket + '/' + key, { method: 'DELETE', headers: { apikey: ANON, authorization: 'Bearer ' + t } }).catch(function () {}); }
  function setAvatar(file, prev) {
    return token('customer').then(function (t) {
      if (!t) throw err(401, 'unauthorized', 'Please sign in to your account.');
      if (!file) return rpc('set_my_avatar', { p_path: null }, 'customer').then(function (p) { if (prev) storageDelete('avatars', prev, t); return { customer: withAvatar(p) }; });
      if (file.size > 2 * 1024 * 1024) throw err(400, 'too_big', 'The photo is larger than 2 MB. Choose a smaller photo.');
      if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw err(400, 'bad_type', 'Use a JPEG, PNG or WebP photo.');
      var ext = /png/.test(file.type) ? 'png' : /webp/.test(file.type) ? 'webp' : 'jpg';
      var id = (global.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); });
      var key = jwtSub(t) + '/' + id + '.' + ext;
      return fetch(URL_ + '/storage/v1/object/avatars/' + key, { method: 'POST', headers: { apikey: ANON, authorization: 'Bearer ' + t, 'content-type': file.type, 'x-upsert': 'false' }, body: file })
        .then(function (res) { return readJson(res).then(function (d) {
          if (!res.ok) throw err(res.status, 'upload_failed', /exceed|too large|size/i.test((d && (d.message || d.error)) || '') ? 'The photo is larger than 2 MB. Choose a smaller photo.' : /too many/i.test((d && (d.message || d.error)) || '') ? 'Too many photos. Try again in a moment.' : 'The photo could not be uploaded (JPEG, PNG or WebP up to 2 MB).');
          return rpc('set_my_avatar', { p_path: key }, 'customer');
        }); })
        .then(function (p) { if (prev && prev !== key) storageDelete('avatars', prev, t); return { customer: withAvatar(p) }; });
    });
  }

  function uploadImage(file) {
    var ext = /png/.test(file.type) ? 'png' : /webp/.test(file.type) ? 'webp' : 'jpg';
    var d = new Date(), id = (global.crypto && crypto.randomUUID) ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2);
    var key = 'products/' + d.getUTCFullYear() + '/' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '/' + id + '.' + ext;
    return token('staff').then(function (t) {
      if (!t) throw err(401, 'unauthorized', 'Please sign in.');
      return fetch(URL_ + '/storage/v1/object/product-images/' + key, { method: 'POST', headers: { apikey: ANON, authorization: 'Bearer ' + t, 'content-type': file.type || 'image/jpeg', 'x-upsert': 'false' }, body: file });
    }).then(function (res) {
      return readJson(res).then(function (d) {
        if (!res.ok) throw err(res.status, 'upload_failed', (d && (d.message || d.error)) || 'The photo could not be uploaded (JPEG, PNG or WebP up to 4 MB).');
        return { url: URL_ + '/storage/v1/object/public/product-images/' + key, key: key };
      });
    });
  }

  // ---------- staff sign-in with MFA (two-step verification) ----------
  function renewalArgs(id, b) {
    b = b || {};
    return { p_id: id, p_name: b.name, p_provider: b.provider || '', p_due: b.dueOn || null, p_cycle: b.cycle,
             p_remind_days: b.remindDays === undefined || b.remindDays === '' ? 1 : Number(b.remindDays), p_note: b.note || '', p_active: b.active !== false };
  }
  function staffEmail(u) { u = String(u || '').trim(); return u.indexOf('@') > -1 ? u : u + '@staff.invalid'; }
  function me(kind) { return token(kind).then(function (t) { return t ? authFetch('/user', undefined, t) : null; }); }
  var mfa = {
    // returns {factors: [...verified TOTP factors]}
    status: function () { return me('staff').then(function (u) { return { factors: ((u && u.factors) || []).filter(function (f) { return f.factor_type === 'totp' && f.status === 'verified'; }) }; }); },
    enroll: function () {
      return token('staff').then(function (t) { return authFetch('/factors', { factor_type: 'totp', friendly_name: 'Source Connect ' + new Date().toISOString().slice(0, 10) }, t); });
    },
    verify: function (factorId, code) {
      return token('staff').then(function (t) {
        return authFetch('/factors/' + factorId + '/challenge', {}, t).then(function (c) {
          return authFetch('/factors/' + factorId + '/verify', { challenge_id: c.id, code: String(code).replace(/\s/g, '') }, t);
        });
      }).then(function (s) { save('staff', s); return s; });
    }
  };

  // ---------- the router: old API paths -> Supabase ----------
  function q(path) { var i = path.indexOf('?'); var o = {}; if (i > -1) new URLSearchParams(path.slice(i + 1)).forEach(function (v, k) { o[k] = v; }); return o; }
  function m(re, path) { return re.exec(path.split('?')[0]); }
  function call(method, path, body, opts) {
    opts = opts || {};
    var x, qs = q(path);
    // ---- storefront ----
    if (path === '/storefront') return rpc('storefront_snapshot', null, null, 30000);
    if (path === '/site-status') return rpc('site_status', null, null, 15000);
    if (path === '/cart/quote') return rpc('quote_cart', { p_items: body.items, p_coupon: body.coupon || null }, null, 30000);
    if (path === '/orders') return edge('checkout', body, load('customer') ? 'customer' : null, opts.idempotencyKey ? { 'idempotency-key': opts.idempotencyKey } : {});
    if (path === '/orders/track') return edge('track-order', body);
    // ---- product reviews (buyers of a delivered order; the database checks who may write) ----
    if ((x = m(/^\/reviews\/([a-z0-9-]+)$/, path))) return rpc('product_reviews', { p_product: x[1], p_stars: qs.stars ? Number(qs.stars) : null, p_limit: 10, p_offset: Number(qs.offset || 0) })
      .then(function (d) { if (d && d.reviews) d.reviews.forEach(withAvatar); return d; });
    // ---- return / refund requests (buyers of a delivered order; the database checks who may ask and what) ----
    if (path === '/orders/returns') return rpc('order_returns', { p_number: body.number, p_token: body.token || null }, 'customer');
    if (path === '/orders/returns/photo') return edge('return-photo', { number: body.number, token: body.token || null, image: body.image }, 'customer');
    if (path === '/orders/returns/create') return rpc('return_request_create', { p_number: body.number, p_token: body.token || null, p_data: body.data }, 'customer');
    if (path === '/orders/returns/cancel') return rpc('return_request_cancel', { p_number: body.number, p_token: body.token || null, p_id: Number(body.id) }, 'customer');
    if (path === '/orders/reviews') return rpc('order_reviews', { p_number: body.number, p_token: body.token || null }, 'customer');
    if (path === '/orders/reviews/save') return rpc('submit_review', { p_number: body.number, p_token: body.token || null, p_product: body.product, p_rating: Number(body.rating), p_comment: body.comment || '' }, 'customer');
    if (path === '/account/orders') return rpc('my_orders', {}, 'customer');
    if ((x = m(/^\/account\/orders\/([^/]+)$/, path))) return rpc('my_order', { p_number: decodeURIComponent(x[1]) }, 'customer').then(function (o) { if (!o) throw err(404, 'not_found', 'Order not found.'); return o; });
    if (path === '/customers/me' && method === 'GET') return token('customer').then(function (t) {
      if (!t) throw err(401, 'unauthorized', 'Please sign in to your account.');
      return rpc('my_profile', {}, 'customer').then(function (p) { if (!p) throw err(401, 'unauthorized', 'Please sign in to your account.'); return { customer: withAvatar(p) }; });
    });
    if (path === '/customers/me' && method === 'PUT') return rpc('update_my_profile', { p_data: body }, 'customer');
    if (path === '/customers/login') return signIn('customer', body.email, body.password).then(function () { return call('GET', '/customers/me'); });
    if (path === '/account/avatar') return setAvatar(body.file || null, body.previous || null);
    if (path === '/customers/register') return withCaptcha({ email: body.email, password: body.password, data: { name: body.name, phone: body.phone || '', phone2: body.phone2 || '', address: body.address || null } })
      .then(function (b) { return authFetch('/signup', b); })
      .then(function (s) { if (s && s.access_token) { save('customer', s); return call('GET', '/customers/me'); } return { customer: { name: body.name, email: body.email, verified: false, pendingConfirmation: true } }; });
    if (path === '/customers/logout') return signOut('customer').then(function () { return { ok: true }; });
    if (path === '/customers/password-reset/request') return authFetch('/recover?redirect_to=' + encodeURIComponent(location.origin + location.pathname), { email: body.email }).then(function () { return { ok: true }; });
    if (path === '/customers/password-reset/confirm') return authFetch('/user', { password: body.password }, body.token, 'PUT').then(function () { return { ok: true }; });
    if (path === '/customers/verify-email') return Promise.resolve({ ok: true });   // Supabase confirms the email when the link is opened
    // ---- staff auth ----
    if (path === '/admin/auth/login') return signIn('staff', staffEmail(body.username), body.password).then(function () { return call('GET', '/admin/auth/session'); });
    if (path === '/admin/auth/session') return token('staff').then(function (t) {
      if (!t) throw err(401, 'unauthorized', 'Please sign in.');
      return rpc('admin_me', {}, 'staff').then(function (s) {
        return { staff: { username: s.username, displayName: s.displayName, roles: s.roles, permissions: s.permissions, mustChangePassword: !!s.mustChangePassword,
          // second sign-in step: authenticator app (default) or the owner-set admin PIN; the database decides (secondStepOk)
          needsMfa: !!(s.mfaRequired && (s.secondStepOk === undefined ? s.aal !== 'aal2' : !s.secondStepOk) && s.secondStep !== 'pin'),
          needsPin: !!(s.mfaRequired && s.secondStepOk === false && s.secondStep === 'pin'), hasPin: !!s.hasPin, allShops: s.shops === null,
          mainAdmin: !!s.mainAdmin, extra: s.extra || [] } };
      });
    });
    if (path === '/admin/auth/pin') return rpc('staff_verify_pin', { p_pin: String(body.pin || '') }, 'staff');
    if (path === '/admin/auth/logout') return signOut('staff').then(function () { return { ok: true }; });
    if (path === '/admin/auth/password') return withCaptcha({ action: 'change-own-password', currentPassword: body.currentPassword, newPassword: body.newPassword })
      .then(function (b) { if (b.gotrue_meta_security) { b.captchaToken = b.gotrue_meta_security.captcha_token; delete b.gotrue_meta_security; } return edge('admin-staff', b, 'staff'); });
    // ---- admin catalogue ----
    if (path === '/admin/state') return rpc('admin_state', {}, 'staff');
    if (path === '/admin/products' && method === 'POST') return rpc('admin_save_product', { p_slug: null, p_data: body }, 'staff');
    if ((x = m(/^\/admin\/products\/([^/]+)\/stock$/, path))) return rpc('admin_set_stock', { p_slug: decodeURIComponent(x[1]), p_stock: body.stock || null, p_total: body.total == null ? null : body.total, p_reorder: body.reorder || null, p_note: body.note || '' }, 'staff');
    if ((x = m(/^\/admin\/products\/([^/]+)\/stock-history$/, path))) return rpc('admin_stock_history', { p_slug: decodeURIComponent(x[1]) }, 'staff');
    if ((x = m(/^\/admin\/products\/([^/]+)$/, path))) return method === 'DELETE' ? rpc('admin_archive_product', { p_slug: decodeURIComponent(x[1]) }, 'staff')
      : rpc('admin_save_product', { p_slug: decodeURIComponent(x[1]), p_data: body }, 'staff');
    if (path === '/admin/categories-order') return rpc('admin_order_categories', { p_slugs: body.slugs }, 'staff');
    if ((x = m(/^\/admin\/categories\/([^/]+)$/, path))) return method === 'DELETE' ? rpc('admin_delete_category', { p_slug: decodeURIComponent(x[1]) }, 'staff')
      : rpc('admin_save_category', { p_slug: decodeURIComponent(x[1]), p_data: body }, 'staff');
    if ((x = m(/^\/admin\/collections\/([^/]+)$/, path))) return method === 'DELETE' ? rpc('admin_delete_collection', { p_slug: decodeURIComponent(x[1]) }, 'staff')
      : rpc('admin_save_collection', { p_slug: decodeURIComponent(x[1]), p_data: body }, 'staff');
    if (path === '/admin/settings') return rpc('admin_save_settings', { p_data: body }, 'staff');
    if (path === '/admin/maintenance') return rpc('admin_set_maintenance', { p_on: !!body.on, p_message: body.message || null }, 'staff');
    if (path === '/admin/banners') return rpc('admin_save_banners', { p_list: body }, 'staff');
    if (path === '/admin/uploads') return uploadImage(body.get('file'));
    // ---- admin orders ----
    if (m(/^\/admin\/orders$/, path)) return rpc('admin_orders', { p_status: qs.status || null, p_payment: qs.payment || null, p_review: qs.review === '1', p_q: qs.q || null, p_limit: +(qs.limit || 50), p_offset: +(qs.offset || 0) }, 'staff');
    if ((x = m(/^\/admin\/orders\/([^/]+)$/, path))) return method === 'DELETE' ? rpc('admin_order_delete', { p_number: decodeURIComponent(x[1]), p_confirm: (body && body.confirm) || '' }, 'staff')
      : rpc('admin_order', { p_number: decodeURIComponent(x[1]) }, 'staff');
    if ((x = m(/^\/admin\/orders\/([^/]+)\/(status|shipments|verify-bank-transfer|cod-collected|cancel|resolve-review)$/, path))) {
      var n = decodeURIComponent(x[1]);
      switch (x[2]) {
        case 'status': return rpc('admin_set_order_status', { p_number: n, p_status: body.status, p_note: body.note || '' }, 'staff');
        case 'shipments': return rpc('admin_add_shipment', { p_number: n, p_data: body }, 'staff');
        case 'verify-bank-transfer': return rpc('admin_verify_bank_transfer', { p_number: n, p_reference: body.reference, p_confirm_checked: body.confirmChecked === true }, 'staff');
        case 'cod-collected': return rpc('admin_cod_collected', { p_number: n }, 'staff');
        case 'cancel': return rpc('admin_cancel_order', { p_number: n, p_reason: body.reason, p_refund: body.refund || null }, 'staff');
        case 'resolve-review': return rpc('admin_resolve_review', { p_number: n, p_note: body.note }, 'staff');
      }
    }
    // ---- admin ops ----
    if (path === '/admin/dashboard') return rpc('admin_dashboard', {}, 'staff');
    if (m(/^\/admin\/customer-accounts$/, path)) return rpc('admin_customer_accounts', { p_q: qs.q || null, p_limit: 100, p_offset: +(qs.offset || 0) }, 'staff')
      .then(function (l) { (l || []).forEach(withAvatar); return l; });
    if ((x = m(/^\/admin\/customers\/([0-9a-f-]{36})\/password$/, path))) return edge('admin-staff', { action: 'customer-password', id: x[1], newPassword: body.password }, 'staff');
    if ((x = m(/^\/admin\/customers\/([0-9a-f-]{36})$/, path)) && method === 'DELETE') return edge('admin-staff', { action: 'customer-delete', id: x[1], confirm: (body && body.confirm) || '' }, 'staff');
    if (m(/^\/admin\/customer-orders$/, path)) return rpc('admin_customer_orders', { p_key: qs.key || '' }, 'staff');
    if (m(/^\/admin\/customers$/, path)) return rpc('admin_customers', { p_q: qs.q || null, p_limit: +(qs.limit || 100), p_offset: +(qs.offset || 0) }, 'staff');
    if (m(/^\/admin\/audit$/, path)) return rpc('admin_audit', { p_before: qs.before ? +qs.before : null, p_action: qs.action || null, p_limit: +(qs.limit || 100) }, 'staff');
    if (path === '/admin/backups') return rpc('admin_backups', {}, 'staff');
    if (m(/^\/admin\/reports\/sales$/, path)) return rpc('admin_sales_report', { p_from: qs.from, p_to: qs.to }, 'staff');
    if (path === '/admin/product-costs') return rpc('admin_product_costs', {}, 'staff');
    if ((x = m(/^\/admin\/product-costs\/([^/]+)$/, path))) return rpc('admin_set_product_cost', { p_slug: decodeURIComponent(x[1]), p_cost: body.cost == null || body.cost === '' ? null : Number(body.cost), p_apply_to_past: body.applyToPast === true }, 'staff');
    if (path === '/admin/renewals' && method === 'GET') return rpc('admin_renewals', {}, 'staff');
    if (path === '/admin/renewals' && method === 'POST') return rpc('admin_save_renewal', renewalArgs(null, body), 'staff');
    if ((x = m(/^\/admin\/renewals\/([0-9a-f-]{36})$/, path))) return method === 'DELETE' ? rpc('admin_delete_renewal', { p_id: x[1] }, 'staff')
      : rpc('admin_save_renewal', renewalArgs(x[1], body), 'staff');
    if (path === '/admin/coupons' && method === 'GET') return rpc('admin_coupons', {}, 'staff');
    if (path === '/admin/coupons' && method === 'POST') return rpc('admin_create_coupon', { p_data: body }, 'staff');
    if ((x = m(/^\/admin\/coupons\/([^/]+)$/, path))) return rpc('admin_set_coupon_active', { p_id: x[1], p_active: !!body.active }, 'staff');
    // extra access: a staff member asks, the main admin approves (or gives it directly)
    if (path === '/admin/usage') return rpc('admin_usage', {}, 'staff');
    if (path.split('?')[0] === '/admin/returns') return rpc('admin_returns', { p_filter: qs.filter || 'open', p_limit: 50, p_offset: Number(qs.offset || 0) }, 'staff');
    if ((x = m(/^\/admin\/returns\/([0-9]+)$/, path))) return rpc('admin_return_update', { p_id: Number(x[1]), p_action: body.action, p_note: body.note || '', p_data: body.data || {} }, 'staff');
    if (path === '/admin/returns/photo') return token('staff').then(function (t) {   // a short-lived link to a private return photo
      if (!t) throw err(401, 'unauthorized', 'Please sign in.');
      return fetch(URL_ + '/storage/v1/object/sign/return-photos/' + String(body.path || '').split('/').map(encodeURIComponent).join('/'), { method: 'POST', headers: { apikey: ANON, authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify({ expiresIn: 600 }) })
        .then(function (res) { return readJson(res).then(function (d) { if (!res.ok || !d || !(d.signedURL || d.signedUrl)) throw err(res.status, 'photo', 'The photo could not be opened.'); return { url: URL_ + '/storage/v1' + (d.signedURL || d.signedUrl) }; }); });
    });
    if (path.split('?')[0] === '/admin/reviews') return rpc('admin_reviews', { p_filter: qs.filter || 'all', p_limit: 50, p_offset: Number(qs.offset || 0) }, 'staff');
    if ((x = m(/^\/admin\/reviews\/([0-9]+)$/, path))) return rpc('admin_review_update', { p_id: Number(x[1]), p_status: body.status || null, p_reply: body.reply === undefined ? null : String(body.reply) }, 'staff');
    if (path === '/admin/access/mine') return rpc('admin_my_access', {}, 'staff');
    if (path === '/admin/access' && method === 'GET') return rpc('admin_access_overview', {}, 'staff');
    if (path === '/admin/access/requests' && method === 'POST') return rpc('admin_request_access', { p_permission: body.permission, p_note: body.note || '' }, 'staff');
    if ((x = m(/^\/admin\/access\/requests\/(\d+)$/, path))) return rpc('admin_decide_access', { p_id: +x[1], p_approve: !!body.approve, p_note: body.note || '' }, 'staff');
    if ((x = m(/^\/admin\/staff\/([0-9a-f-]{36})\/access$/, path))) return rpc('admin_set_extra_access', { p_staff_id: x[1], p_permissions: body.permissions || [] }, 'staff');
    if (path === '/admin/staff' && method === 'GET') return rpc('admin_staff_list', {}, 'staff');
    if (path === '/admin/staff' && method === 'POST') return edge('admin-staff', Object.assign({ action: 'create' }, body), 'staff');
    if (path === '/admin/sign-in' && method === 'GET') return rpc('admin_sign_in_settings', {}, 'staff');
    if (path === '/admin/sign-in' && method === 'PUT') return rpc('admin_set_second_step', { p_mode: body.secondStep }, 'staff');
    if ((x = m(/^\/admin\/staff\/([0-9a-f-]{36})\/pin$/, path))) return rpc('admin_set_staff_pin', { p_staff_id: x[1], p_pin: body.pin ? String(body.pin) : null }, 'staff');
    if ((x = m(/^\/admin\/staff\/([^/]+)$/, path)) && method === 'DELETE') return edge('admin-staff', { action: 'delete', id: x[1] }, 'staff');
    if ((x = m(/^\/admin\/staff\/([^/]+)$/, path))) return edge('admin-staff', Object.assign({ action: 'update', id: x[1] }, body), 'staff');
    return Promise.reject(err(404, 'not_found', 'Unknown request: ' + method + ' ' + path));
  }

  // Links from Supabase Auth emails land on the website with a session in the address (#access_token=...&type=...)
  // ---------- Google sign-in (OAuth with PKCE: the code that comes back is useless without the secret kept in this tab) ----------
  var PKCE_KEY = 'scg_sb_pkce_v1', provCache = null;
  function b64url(bytes) { var t = ''; for (var i = 0; i < bytes.length; i++) t += String.fromCharCode(bytes[i]); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  // which sign-in providers the owner has switched on in Supabase (Authentication > Sign In / Providers)
  function providers() {
    if (!provCache) provCache = authFetch('/settings').then(function (d) { return (d && d.external) || {}; }, function () { provCache = null; return {}; });
    return provCache;
  }
  function oauthStart(provider) {
    if (!global.crypto || !global.crypto.subtle || !global.TextEncoder) return Promise.reject(err(0, 'unsupported', 'This browser cannot use Google sign-in. Please sign in with your email and password.'));
    var verifier = b64url(global.crypto.getRandomValues(new Uint8Array(48)));   // 64 characters (the standard allows 43 to 128)
    return global.crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then(function (hash) {
      try { global.sessionStorage.setItem(PKCE_KEY, JSON.stringify({ v: verifier, p: provider, at: Date.now() })); }
      catch (e) { throw err(0, 'storage', 'This browser is blocking site storage, so Google sign-in cannot finish. Please sign in with your email and password.'); }
      var q = new URLSearchParams({ provider: provider, redirect_to: location.origin + location.pathname, code_challenge: b64url(new Uint8Array(hash)), code_challenge_method: 's256' });
      location.assign(URL_ + '/auth/v1/authorize?' + q.toString());
      return new Promise(function () {});   // the page is leaving
    });
  }
  // back from Google: swap the one-time code (plus the secret kept in this tab) for a session
  function takeOAuthReturn() {
    var qs = new URLSearchParams(location.search), h = location.hash, pk = null;
    var hq = new URLSearchParams(h.replace(/^#/, ''));
    var hasErr = qs.has('error') || qs.has('error_code') || (/(^#|&)error(_code)?=/.test(h) && !/access_token=/.test(h));
    try { pk = JSON.parse(global.sessionStorage.getItem(PKCE_KEY) || 'null'); } catch (e) { pk = null; }
    var code = qs.get('code');
    if (!(code && /^[0-9a-f-]{20,64}$/i.test(code)) && !(pk && hasErr)) return null;
    try { global.sessionStorage.removeItem(PKCE_KEY); } catch (e) {}
    history.replaceState(null, '', location.pathname + '#account');
    var name = 'Google';
    if (!code) {
      var ec = qs.get('error') || hq.get('error') || '', ed = qs.get('error_description') || hq.get('error_description') || '';
      global.SCG_AUTH_NOTICE = ec === 'access_denied' && !/database|account_exists/i.test(ed) ? name + ' sign-in was cancelled.'
        : name + ' sign-in did not work. If you already have an account with this email, please sign in with your email and password.';
      return Promise.resolve('error');
    }
    if (!pk || !pk.v || Date.now() - (pk.at || 0) > 10 * 60 * 1000) {
      global.SCG_AUTH_NOTICE = name + ' sign-in took too long or was started in another tab. Please press "Continue with Google" again.';
      return Promise.resolve('error');
    }
    return authFetch('/token?grant_type=pkce', { auth_code: code, code_verifier: pk.v }).then(function (s) {
      if (!s || !s.access_token) throw err(0, 'no_session', '');
      save('customer', s); return 'oauth';
    }, function () {
      global.SCG_AUTH_NOTICE = name + ' sign-in did not finish. Please try again.';
      return 'error';
    });
  }

  function takeAuthRedirect() {
    var oauth = takeOAuthReturn();
    if (oauth) return oauth;
    var h = location.hash;
    // a link that has expired or was already used comes back with an error instead of a session: say so on the account page
    if (/(^#|&)error(_code|_description)?=/.test(h) && !/access_token=/.test(h)) {
      var q0 = new URLSearchParams(h.replace(/^#/, ''));
      global.SCG_AUTH_NOTICE = q0.get('error_code') === 'otp_expired' ? 'That link has expired or was already used. Please ask for a new one.' : (q0.get('error_description') || 'That link did not work. Please ask for a new one.');
      history.replaceState(null, '', location.pathname + location.search + '#account');
      return 'error';
    }
    if (!/access_token=/.test(h)) return null;
    var p = new URLSearchParams(h.replace(/^#/, ''));
    var s = { access_token: p.get('access_token'), refresh_token: p.get('refresh_token'), expires_in: +(p.get('expires_in') || 3600) };
    var type = p.get('type');
    if (type === 'recovery') { history.replaceState(null, '', location.pathname + location.search + '#reset/' + encodeURIComponent(s.access_token)); return 'recovery'; }
    save('customer', s);
    history.replaceState(null, '', location.pathname + location.search + '#account');
    return type || 'signin';
  }

  global.SCGSupabase = { avatarUrl: avatarUrl, call: call, rpc: rpc, edge: edge, mfa: mfa, signOut: signOut, token: token, url: URL_, takeAuthRedirect: takeAuthRedirect, providers: providers, oauthStart: oauthStart };
})(window);
