/* Sign-in background: the planes, ship, trucks and bikes drive along their routes.
   Moved from script (not SVG <animateMotion>) so it runs the same in every browser.
   Many PCs ask for reduced motion (Windows "Animation effects" off): there they drive at half speed.
   A small button pauses / plays them for everyone (the choice is remembered on this device).
   Runs only while the sign-in screen is shown. */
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
  var KEY = 'scg_login_fx_paused', paused = false;
  try { paused = localStorage.getItem(KEY) === '1'; } catch (e) {}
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
    if (login.hidden || paused) { raf = 0; return; }
    if (last) clock += Math.min(100, now - last) * (mq.matches ? 0.5 : 1);
    last = now; draw();
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    last = 0; draw();
    if (!login.hidden && !paused) raf = requestAnimationFrame(frame);
  }

  // pause / play button (bottom-left corner of the sign-in screen)
  var btn = document.createElement('button');
  btn.type = 'button'; btn.className = 'login-fx-toggle';
  function label() {
    btn.setAttribute('aria-pressed', paused ? 'true' : 'false');
    btn.setAttribute('aria-label', paused ? 'Play background animation' : 'Pause background animation');
    btn.title = paused ? 'Play animation' : 'Pause animation';
    btn.innerHTML = paused
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>';
  }
  btn.onclick = function () {
    paused = !paused; label();
    try { localStorage.setItem(KEY, paused ? '1' : '0'); } catch (e) {}
    start();
  };
  label(); login.appendChild(btn);

  start();
  if (mq.addEventListener) mq.addEventListener('change', start); else if (mq.addListener) mq.addListener(start);
  if (window.MutationObserver) new MutationObserver(start).observe(login, { attributes: true, attributeFilter: ['hidden'] });
})();
