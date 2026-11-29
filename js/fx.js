/* =========================================================
   Source Connect Global — shared interaction effects (shop and Seller Center).
   Only the look reacts; no click, form or data behaviour changes here.
   - Buttons: a glass ripple spreads from where they are pressed.
   - Cards (products, dashboard numbers, category/collection cards): on computers they lean a little toward the
     pointer and catch a soft light where it is.
   Nothing runs when the device asks for reduced motion; tilt and light need a real mouse (no touch screens).
   ========================================================= */
(function () {
  'use strict';
  if (!window.matchMedia) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)');
  var finePointer = matchMedia('(hover: hover) and (pointer: fine)');

  /* ---------- ripple ---------- */
  document.addEventListener('pointerdown', function (e) {
    if (reduce.matches || e.button !== 0) return;
    var b = e.target.closest && e.target.closest('.btn, .g-btn, .add-mini button, .hbtn, .bottom-nav a, .filters .chip, .chip-btn');
    if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return;
    var r = b.getBoundingClientRect(), size = Math.max(r.width, r.height) * 2.2;
    var wrap = b.querySelector(':scope > .rip-wrap');
    if (!wrap) { wrap = document.createElement('span'); wrap.className = 'rip-wrap'; wrap.setAttribute('aria-hidden', 'true'); b.appendChild(wrap); }
    var dot = document.createElement('span'); dot.className = 'rip';
    dot.style.width = dot.style.height = size + 'px';
    dot.style.left = (e.clientX - r.left - size / 2) + 'px'; dot.style.top = (e.clientY - r.top - size / 2) + 'px';
    wrap.appendChild(dot);
    setTimeout(function () { dot.remove(); }, 650);
  });

  /* ---------- tilt and light on cards ---------- */
  var SEL = '.card, .stat, .item-card';
  var current = null, raf = 0, last = null;
  function apply() {
    raf = 0; if (!current || !last) return;
    var r = current.getBoundingClientRect(); if (!r.width) return;
    var x = (last.clientX - r.left) / r.width, y = (last.clientY - r.top) / r.height;
    current.style.setProperty('--mx', (x * 100).toFixed(1) + '%'); current.style.setProperty('--my', (y * 100).toFixed(1) + '%');
    current.style.transform = 'perspective(900px) rotateX(' + ((.5 - y) * 5).toFixed(2) + 'deg) rotateY(' + ((x - .5) * 6).toFixed(2) + 'deg) translateY(-2px)';
  }
  function leave(el) { el.classList.remove('lit'); el.style.transform = ''; }
  document.addEventListener('pointermove', function (e) {
    if (reduce.matches || !finePointer.matches || e.pointerType !== 'mouse') return;
    var el = e.target.closest && e.target.closest(SEL);
    if (el && el.closest('.orbiting')) el = null;   // the category orbit moves its own tiles
    if (el !== current) { if (current) leave(current); current = el; if (el) el.classList.add('lit'); }
    if (!el) return;
    last = e; if (!raf) raf = requestAnimationFrame(apply);
  }, { passive: true });
  document.addEventListener('pointerleave', function () { if (current) { leave(current); current = null; } });
  window.addEventListener('blur', function () { if (current) { leave(current); current = null; } });
})();
