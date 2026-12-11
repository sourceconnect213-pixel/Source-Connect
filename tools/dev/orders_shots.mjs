// New-orders tab, order pop-up with photos, a customer's orders, and the two-step delete — screenshots + axe (local stack).
// usage: node orders_shots.mjs <anon> <outDir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/user/Source-Connect/e2e/package.json');
const { chromium } = require('playwright');
const AXE = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8')   // npm i axe-core@4.10.3 in e2e/;
const [anon, out] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch();
const report = [];
for (const [name, w, h] of [['desk', 1366, 900], ['phone', 400, 860]]) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000 });
  await ctx.addInitScript(([sb, anon]) => { sessionStorage.setItem('scg_sb_url', sb); sessionStorage.setItem('scg_sb_anon', anon); }, ['http://127.0.0.1:54321', anon]);
  const p = await ctx.newPage(); const errs = [];
  p.on('pageerror', e => errs.push('js: ' + e.message)); p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push('console: ' + m.text().slice(0, 160)); });
  await p.goto('http://127.0.0.1:8000/admin/'); await p.waitForSelector('input[name=user]');
  await p.fill('input[name=user]', 'owner1@staff.test'); await p.fill('input[name=pass]', 'Test-Password-2026!'); await p.click('#loginForm button:not(.pw-eye)');
  await p.waitForSelector('#shell:not([hidden])', { timeout: 30000 });
  const shot = n => p.screenshot({ path: `${out}/${name}-${n}.png` });
  const axe = async (label) => {
    await p.addScriptTag({ content: AXE }).catch(() => {});
    const r = await p.evaluate(async () => { const x = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa'] }); return x.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => v.id + '(' + v.nodes.length + '): ' + v.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')); });
    report.push(`${name} ${label}: ${r.length ? r.join('; ') : 'no serious/critical issues'}`);
  };
  const noScroll = async (label) => report.push(`${name} ${label}: sideways scroll ${await p.evaluate(() => document.documentElement.scrollWidth - innerWidth)}px`);
  await p.goto('http://127.0.0.1:8000/admin/#orders'); await p.waitForSelector('#olist table, #olist .empty', { timeout: 20000 }); await p.waitForTimeout(1200);
  await shot('orders-new'); await axe('orders New tab'); await noScroll('orders');
  report.push(`${name} tabs: ` + (await p.$$eval('#otabs .chip', l => l.map(x => x.textContent.trim()).join(' | '))));
  await p.click('#otabs [data-st=""]'); await p.waitForSelector('#olist tr[data-n]', { timeout: 20000 }); await p.waitForTimeout(800); await shot('orders-all');
  await p.click('#olist tr[data-n]'); await p.waitForSelector('#modalBody .sum-row.total', { timeout: 20000 }); await p.waitForTimeout(900);
  await shot('order-popup'); await axe('order pop-up'); await noScroll('order pop-up');
  await p.evaluate(() => document.getElementById('modal').classList.remove('open'));
  await p.goto('http://127.0.0.1:8000/admin/#customers'); await p.reload(); await p.waitForSelector('#clist tr[data-key]', { timeout: 20000 }); await p.waitForTimeout(800);
  await shot('customers'); await axe('customers');
  await p.click('#clist tr[data-key]'); await p.waitForSelector('#modalBody .co-ord, #modalBody .empty', { timeout: 20000 }); await p.waitForTimeout(900);
  await shot('customer-orders'); await axe('customer orders'); await noScroll('customer orders');
  await p.evaluate(() => document.getElementById('modal').classList.remove('open'));
  const del = await p.$('#alist [data-cdel]');
  if (del) {
    await del.scrollIntoViewIfNeeded(); await del.click(); await p.waitForSelector('#ds1', { timeout: 10000 }); await p.waitForTimeout(400);
    await shot('delete-step1'); await axe('delete step 1');
    await p.click('#ds1 [data-ds=next]'); await p.mouse.move(5, 5); await p.waitForTimeout(400); await shot('delete-step2-locked');
    await p.fill('#ds2 [name=w]', 'DELETE'); await p.mouse.move(5, 5); await p.waitForTimeout(400); await shot('delete-step2-ready'); await axe('delete step 2');
    const st = await p.$eval('#ds2 button.danger', b => { const s = getComputedStyle(b); return s.color + ' on ' + s.backgroundImage.slice(0, 60); });
    report.push(`${name} final button: ${st}`);
    await p.click('#ds2 [data-ds=no]');   // nothing is deleted here
  } else report.push(`${name}: no registered account to open the delete dialog`);
  report.push(`${name} errors: ${errs.length ? errs.join(' / ') : 'none'}`);
  await ctx.close();
}
await b.close();
console.log(report.join('\n'));
