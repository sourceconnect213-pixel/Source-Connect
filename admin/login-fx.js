/* Sign-in background: the planes, ship, trucks and bikes drive along their routes, always (the owner wants them moving on every
   device, PCs that ask for reduced motion included). Moved from script (not SVG <animateMotion>) so it runs the same in every
   browser. Runs only while the sign-in screen is shown. */
(function () {
  var login = document.getElementById('login');
  var svg = login && login.querySelector('.login-fx svg');
  if (!svg || !svg.querySelectorAll) return;
  try { localStorage.removeItem('scg_login_fx_paused'); } catch (e) {}
  var list = [].slice.call(svg.querySelectorAll('.vehicle[data-lane]')).map(function (g) {
    var p = document.getElementById(g.getAttribute('data-lane'));
    if (!p || !p.getTotalLength) return null;
    return { g: g, p: p, len: p.getTotalLength(), dur: (+g.getAttribute('data-dur') || 15) * 1000, off: (+g.getAttribute('data-off') || 0) * 1000 };
  }).filter(Boolean);
  if (!list.length) return;
  var raf = 0, clock = 0, last = 0;

  function place(v, t) {
    var d = (((t + v.off) % v.dur) + v.dur) % v.dur / v.dur * v.len;
    var a = v.p.getPointAtLength(d);
    var b = v.p.getPointAtLength(Math.min(v.len, d + 2)), c = v.p.getPointAtLength(Math.max(0, d - 2));
    var ang = Math.atan2(b.y - c.y, b.x - c.x) * 180 / Math.PI;
    v.g.setAttribute('transform', 'translate(' + a.x.toFixed(1) + ' ' + a.y.toFixed(1) + ') rotate(' + ang.toFixed(1) + ')');
  }
  function draw() { for (var i = 0; i < list.length; i++) place(list[i], clock); }
  function frame(now) {
    if (login.hidden) { raf = 0; return; }
    if (last) clock += Math.min(100, now - last);
    last = now; draw();
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    last = 0; draw();
    if (!login.hidden) raf = requestAnimationFrame(frame);
  }
  start();
  if (window.MutationObserver) new MutationObserver(start).observe(login, { attributes: true, attributeFilter: ['hidden'] });
})();
