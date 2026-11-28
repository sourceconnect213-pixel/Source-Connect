/* =========================================================
   Source Connect Global — small animations that answer what the shopper does.
   Loaded after app.js. It only watches and decorates: carts, orders and payments are handled by app.js
   exactly as before, and nothing here runs when the device asks for reduced motion (the result of each
   action is still shown, just without movement).
   - Add to cart: the product picture flies to the cart, the cart answers with a bump, the button says "Added".
   - Proceed to checkout: a delivery truck with a parcel drives across the button, then checkout opens.
   - Placing an order: the truck keeps driving inside the button until the shop answers (marked busy).
   - Wishlist: the heart pops.
   ========================================================= */
(function () {
  'use strict';
  var SCG = window.SCG; if (!SCG || !SCG.getCart) return;
  var reduce = function () { return window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches; };
  var EASE_IN_OUT = 'cubic-bezier(.55, 0, .2, 1)';
  var TRUCK = '<svg class="truck" viewBox="0 0 48 28" aria-hidden="true"><rect class="t-box" x="2" y="7" width="26" height="14" rx="2"/><path class="t-cab" d="M28 11h9l6 6v4H28z"/><rect class="t-parcel" x="8" y="2" width="12" height="9" rx="1.5"/><path class="t-tape" d="M14 2v9"/><circle class="t-wheel" cx="10" cy="22" r="3.5"/><circle class="t-wheel" cx="36" cy="22" r="3.5"/><path class="t-win" d="M31 13h4l3 3h-7z"/></svg>';

  var count = function () { return SCG.getCart().reduce(function (s, l) { return s + (+l.qty || 0); }, 0); };
  var visible = function (el) { if (!el) return false; var r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight && getComputedStyle(el).visibility !== 'hidden'; };
  function cartTarget() {
    var list = [document.querySelector('.bottom-nav a[href="#cart"]'), document.getElementById('cartCount') && document.getElementById('cartCount').closest('a, button')];
    for (var i = 0; i < list.length; i++) if (visible(list[i])) return list[i];
    return null;
  }
  function bump(el) { if (!el) return; el.classList.remove('cart-hit'); void el.offsetWidth; el.classList.add('cart-hit'); setTimeout(function () { el.classList.remove('cart-hit'); }, 600); }

  /* ---------- add to cart ---------- */
  var before = 0;
  document.addEventListener('click', function (e) { if (e.target.closest('[data-add], #addCart, #buyNow')) before = count(); }, true);   // before app.js adds
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-add], #addCart'); if (!btn) return;
    var was = before;
    // app.js may register its own click handler after this file (once the shop data has loaded), so look at the
    // cart only after every handler of this click has run
    setTimeout(function () { if (count() > was) celebrate(btn); }, 0);   // nothing added = out of stock / all already in the cart
  });
  function celebrate(btn) {
    var target = cartTarget();
    var src = btn.closest('.card') ? btn.closest('.card').querySelector('.media img, .media .pic') : document.querySelector('#big img, #big .pic, #big svg');
    added(btn);
    if (reduce() || !target || !src || !src.getBoundingClientRect().width || !document.body.animate) { bump(target); return; }
    fly(src, target);
  }
  function added(btn) {
    if (btn.dataset.motionLabel) return;
    var label = btn.innerHTML; btn.dataset.motionLabel = '1';
    btn.classList.add('just-added');
    btn.innerHTML = '<svg class="ok-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>Added';
    setTimeout(function () { btn.innerHTML = label; btn.classList.remove('just-added'); delete btn.dataset.motionLabel; }, 1300);
  }
  function fly(src, target) {
    var a = src.getBoundingClientRect(), b = target.getBoundingClientRect();
    var size = Math.min(96, Math.max(48, a.width * .5));
    var ghost = document.createElement('div'); ghost.className = 'fly-ghost'; ghost.setAttribute('aria-hidden', 'true');
    ghost.appendChild(src.cloneNode(true));
    ghost.style.width = ghost.style.height = size + 'px';
    ghost.style.left = (a.left + a.width / 2 - size / 2) + 'px'; ghost.style.top = (a.top + a.height / 2 - size / 2) + 'px';
    document.body.appendChild(ghost);
    var dx = b.left + b.width / 2 - (a.left + a.width / 2), dy = b.top + b.height / 2 - (a.top + a.height / 2);
    var lift = Math.min(-60, dy * .35 - 80);   // an arc: up first, then down into the cart
    var anim = ghost.animate([
      { transform: 'translate(0, 0) scale(1)', opacity: 1 },
      { transform: 'translate(' + dx * .45 + 'px,' + lift + 'px) scale(.75)', opacity: 1, offset: .45 },
      { transform: 'translate(' + dx + 'px,' + dy + 'px) scale(.18)', opacity: .35 }
    ], { duration: 720, easing: EASE_IN_OUT });
    anim.onfinish = anim.oncancel = function () { ghost.remove(); bump(target); };
  }

  /* ---------- wishlist heart ---------- */
  document.addEventListener('click', function (e) {
    var w = e.target.closest('[data-wish]'); if (!w || reduce()) return;
    var id = w.dataset.wish;
    setTimeout(function () {   // after app.js has saved it; every heart for this product answers
      Array.prototype.forEach.call(document.querySelectorAll('[data-wish="' + id + '"]'), function (h) {
        h.classList.remove('pop'); void h.offsetWidth; h.classList.add('pop');
        setTimeout(function () { h.classList.remove('pop'); }, 600);
      });
    }, 0);
  });

  /* ---------- proceed to checkout: the truck drives off with the parcel ---------- */
  document.addEventListener('click', function (e) {
    var go = e.target.closest('a.btn[href="#checkout"]');
    if (!go || reduce() || go.classList.contains('driving') || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    drive(go, false);
    setTimeout(function () { location.hash = 'checkout'; }, 900);
  });
  function drive(btn, loop) {
    btn.classList.add('driving'); if (loop) btn.classList.add('loop');
    if (!btn.querySelector('.truck-lane')) btn.insertAdjacentHTML('beforeend', '<span class="truck-lane" aria-hidden="true">' + TRUCK + '</span>');
  }
  function park(btn) { btn.classList.remove('driving', 'loop'); var l = btn.querySelector('.truck-lane'); if (l) l.remove(); }

  /* ---------- placing an order: the truck keeps going until the shop answers ---------- */
  new MutationObserver(function () {
    var b = document.getElementById('placeBtn'); if (!b) return;
    var busy = /Placing/.test(b.textContent);
    if (busy && !b.classList.contains('loop')) { b.setAttribute('aria-busy', 'true'); if (!reduce()) drive(b, true); }
    if (!busy && b.getAttribute('aria-busy') === 'true') { b.removeAttribute('aria-busy'); park(b); }
  }).observe(document.getElementById('app') || document.body, { childList: true, subtree: true, characterData: true });
})();

/* =========================================================
   Home "Categories" as an orbit (computers, wide screens): the category tiles travel round an ellipse,
   front ones large and bright, back ones small and dim. Every tile stays a normal link.
   - Pointer over the ring or keyboard focus inside it pauses it; focusing a tile turns it to the front.
   - Drag sideways to turn it by hand (a drag never opens a category).
   - Stops when off screen or in a background tab. Phones, narrow screens and reduced motion keep the grid.
   ========================================================= */
(function () {
  'use strict';
  var app = document.getElementById('app'); if (!app || !window.requestAnimationFrame) return;
  var wide = window.matchMedia ? matchMedia('(min-width: 961px) and (hover: hover)') : null;
  var reduce = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  var ring = null;

  function setup(box) {
    if (box.dataset.orbit) return; box.dataset.orbit = '1';
    var items = Array.prototype.slice.call(box.querySelectorAll('a.cat')); if (items.length < 5) return;
    var n = items.length, theta = 0, target = null, paused = false, visible = true, last = 0, raf = 0;
    var drag = null, moved = false;
    box.classList.add('orbiting');
    function place() {
      // the back of the ring sits higher than the front, so back tiles never hide behind front ones' labels
      var w = box.clientWidth, rx = Math.min(w * .44, 540), ry = 78, best = -2, bi = -1;
      for (var i = 0; i < n; i++) {
        var a = theta + i * 2 * Math.PI / n, z = Math.cos(a), k = (z + 1) / 2;
        var el = items[i];
        el.style.transform = 'translate(-50%, -50%) translate3d(' + (Math.sin(a) * rx).toFixed(1) + 'px,' + (z * ry * .55 - (1 - k) * ry * .9).toFixed(1) + 'px,0) scale(' + (.52 + .48 * k).toFixed(3) + ')';
        el.style.opacity = (.7 + .3 * k).toFixed(3);   // never below .7: the back labels still read at about 5.9:1
        el.style.zIndex = String(Math.round(k * 100));
        if (z > best) { best = z; bi = i; }
      }
      for (var j = 0; j < n; j++) items[j].classList.toggle('front', j === bi);   // one tile is "in front" at a time
    }
    function frame(t) {
      raf = 0;
      if (!box.isConnected || !box.classList.contains('orbiting')) return;
      var dt = last ? Math.min(64, t - last) : 16; last = t;
      if (target !== null) { var d = Math.atan2(Math.sin(target - theta), Math.cos(target - theta)); theta += d * .14; if (Math.abs(d) < .002) { theta = target; target = null; } }
      else if (!paused && !drag) theta -= dt * .00016;   // about 40 s per turn
      place();
      if (visible && !document.hidden) raf = requestAnimationFrame(frame);
    }
    function go() { if (!raf) { last = 0; raf = requestAnimationFrame(frame); } }
    box.addEventListener('pointerenter', function () { paused = true; });
    box.addEventListener('pointerleave', function () { paused = false; });
    box.addEventListener('focusin', function (e) { var i = items.indexOf(e.target.closest('a.cat')); paused = true; if (i > -1) { target = -i * 2 * Math.PI / n; go(); } });
    box.addEventListener('focusout', function () { paused = false; });
    box.addEventListener('pointerdown', function (e) { if (e.button !== 0) return; drag = { x: e.clientX, t: theta }; moved = false; });
    box.addEventListener('pointermove', function (e) { if (!drag) return; var dx = e.clientX - drag.x; if (Math.abs(dx) > 5) moved = true; theta = drag.t + dx / 220; target = null; go(); });
    window.addEventListener('pointerup', function () { drag = null; });
    box.addEventListener('click', function (e) { if (moved) { e.preventDefault(); e.stopPropagation(); moved = false; } }, true);
    box.addEventListener('dragstart', function (e) { e.preventDefault(); });   // the browser's own link dragging would fight the turn
    if ('IntersectionObserver' in window) new IntersectionObserver(function (en) { visible = en[0].isIntersecting; if (visible) go(); }).observe(box);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) go(); });
    ring = { box: box, stop: function () { box.classList.remove('orbiting'); items.forEach(function (el) { el.style.transform = el.style.opacity = el.style.zIndex = ''; el.classList.remove('front'); }); delete box.dataset.orbit; } };
    go();
  }
  function scan() {
    var box = app.querySelector('.cat-orbit');
    if (ring && (!ring.box.isConnected || ring.box !== box)) ring = null;
    var ok = box && wide && wide.matches && !(reduce && reduce.matches);
    if (ok && !box.dataset.orbit) setup(box);
    if (!ok && ring) { ring.stop(); ring = null; }
  }
  new MutationObserver(scan).observe(app, { childList: true });
  if (wide && wide.addEventListener) wide.addEventListener('change', scan);
  if (reduce && reduce.addEventListener) reduce.addEventListener('change', scan);
  scan();
})();

/* =========================================================
   Product photo: a glass lens follows the pointer over it (computers). Purely visual; the page's own zoom stays.
   ========================================================= */
(function () {
  'use strict';
  if (!window.matchMedia || !matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  document.addEventListener('pointermove', function (e) {
    var st = e.target.closest && e.target.closest('.big-stage'); if (!st) return;
    var lens = st.querySelector('.pd-lens');
    if (!lens) { lens = document.createElement('span'); lens.className = 'pd-lens'; lens.setAttribute('aria-hidden', 'true'); st.appendChild(lens); }
    var r = st.getBoundingClientRect();
    st.style.setProperty('--lx', (e.clientX - r.left) + 'px'); st.style.setProperty('--ly', (e.clientY - r.top) + 'px');
    st.classList.add('lens-on');
  });
  document.addEventListener('pointerout', function (e) { var st = e.target.closest && e.target.closest('.big-stage'); if (st && !st.contains(e.relatedTarget)) st.classList.remove('lens-on'); });
})();
