/* Sign-in background: the planes, ship, trucks and bikes drive along their routes.
   Moved from script (not SVG <animateMotion>) so it runs the same in every browser, phones included.
   With reduced motion they stay parked on their routes. Runs only while the sign-in screen is shown. */
(function () {
  var login = document.getElementById('login');
  var svg = login && login.querySelector('.login-fx svg');
  if (!svg || !svg.querySelectorAll) return;
  var list = [].slice.call(svg.querySelectorAll('.vehicle[data-lane]')).map(function (g) {
    var p = document.getElementById(g.getAttribute('data-lane'));
    if (!p || !p.getTotalLength) return null;
    return { g: g, p: p, len: p.getTotalLength(), dur: (+g.getAttribute('data-dur') || 15) * 1000, off: (+g.getAttribute('data-off') || 0) * 1000 };
  }).filter(Boolean);
  if (!list.length) return;
  var mq = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var raf = 0;

  function place(v, t) {
    var d = (((t + v.off) % v.dur) + v.dur) % v.dur / v.dur * v.len;
    var a = v.p.getPointAtLength(d);
    var b = v.p.getPointAtLength(Math.min(v.len, d + 2)), c = v.p.getPointAtLength(Math.max(0, d - 2));
    var ang = Math.atan2(b.y - c.y, b.x - c.x) * 180 / Math.PI;
    v.g.setAttribute('transform', 'translate(' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ') rotate(' + ang.toFixed(1) + ')');
  }
  function frame(now) {
    if (login.hidden) { raf = 0; return; }
    for (var i = 0; i < list.length; i++) place(list[i], now);
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    if (login.hidden) return;
    if (mq.matches) { list.forEach(function (v) { place(v, 0); }); return; }
    raf = requestAnimationFrame(frame);
  }
  start();
  if (mq.addEventListener) mq.addEventListener('change', start); else if (mq.addListener) mq.addListener(start);
  if (window.MutationObserver) new MutationObserver(start).observe(login, { attributes: true, attributeFilter: ['hidden'] });
})();
