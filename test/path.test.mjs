// Pearline under a path of a website that also holds other pages: example.com/pearline.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { world } from './kit.mjs';
const P = '/pearline', FORM = { 'content-type': 'application/x-www-form-urlencoded' };
const site = async (t, extra) => { const w = await world(extra, P); t.after(w.close); w.root = w.url.slice(0, -P.length); return w; };

test('every address on every page stays under the path', async (t) => {
  const w = await site(t), start = await w.raw('/talk', { method: 'POST', headers: FORM, body: new URLSearchParams({ me: 'Ruth', them: 'Leo', about: 'The dishes', agent: 'Dot' }) });
  assert.equal(start.status, 303); assert.ok(start.headers.get('location').includes(`${P}/a/`));
  const at = new URL(start.headers.get('location'), w.config.base).pathname.slice(P.length), seat = await (await w.raw(at)).text(), one = (k) => new RegExp(`localhost:\\d+${P}/${k}/[A-Za-z0-9_-]+`).exec(seat)[0].replace(/^localhost:\d+/, '').slice(P.length);
  const pages = ['/', '/start', '/privacy', '/terms', '/app', '/nope', '/talk', at, one('i'), `${one('i')}?agent=1`, one('a'), one('l'), '/i/wrong-link-wrong', '/s/wrong-link-wrong', '/a/wrong-link-wrong'];
  for (const p of pages) { const h = await (await w.raw(p)).text(); assert.ok(!h.includes('undefined') && !h.includes('{{'), p); for (const [, x] of h.matchAll(/(?:href|src|action)="(\/[^"]*)"/g)) assert.ok(x === P || x.startsWith(`${P}/`), `${p}: ${x}`); }
  for (const p of ['/assets/app.css', '/assets/site.css', '/manifest.webmanifest', '/sw.js', '/assets/start.js', '/assets/say.js']) { const s = await (await w.raw(p)).text(); assert.ok(!s.includes('{{'), p); for (const [, x] of s.matchAll(/["'(`](\/(?:assets|app|api)\b[^"')`]*)/g)) assert.ok(x.startsWith(`${P}/`), `${p}: ${x}`); }
  const app = await (await w.raw('/assets/app.js')).text(); assert.match(app, /const PATH = '\/pearline';/); assert.ok(!/fetch\(`\/|EventSource\('\/|register\('\/|= location\.pathname/.test(app), 'the app adds the path itself');
});
test('cookies, scripts and the strict-transport rule leave the rest of the website alone', async (t) => {
  const w = await site(t, { secure: true }), r = await w.raw('/talk', { method: 'POST', headers: FORM, body: new URLSearchParams({ me: 'Ruth', them: 'Leo', about: 'The dishes' }) }), c = r.headers.get('set-cookie');
  assert.match(c, /^__Secure-pearline-agent=[^;]+; Path=\/pearline\/; HttpOnly; SameSite=Lax; .*Secure$/);
  const q = await w.post('/api/quick', { name: 'Ruth', friend: 'Leo', goal: 'The dishes' }); assert.match(q.headers.get('set-cookie'), /^__Secure-pearline=[^;]+; Path=\/pearline\/;/);
  const page = await w.raw('/app'); assert.equal(page.headers.get('strict-transport-security'), null); assert.match(page.headers.get('content-security-policy'), /script-src http:\/\/localhost:\d+\/pearline\/assets\/;/);
  const own = await world({ secure: true }, ''); t.after(own.close); assert.match((await own.post('/api/quick', { name: 'Ruth', friend: 'Leo', goal: 'x' })).headers.get('set-cookie'), /^__Host-pearline=[^;]+; Path=\/;/); assert.ok((await own.raw('/app')).headers.get('strict-transport-security'));
});
test('agents with a connector find the way in, wherever their program looks', async (t) => {
  const w = await site(t), base = w.config.base, knock = await w.raw('/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(knock.status, 401); const hint = /resource_metadata="([^"]+)"/.exec(knock.headers.get('www-authenticate'))[1];
  for (const u of [hint.replace('localhost', '127.0.0.1'), `${w.root}/.well-known/oauth-protected-resource${P}/mcp`, `${w.root}/.well-known/oauth-protected-resource${P}`]) { const r = await fetch(u); assert.equal(r.status, 200, u); assert.equal((await r.json()).resource, `${base}/mcp`); }
  for (const u of [`${w.root}/.well-known/oauth-authorization-server${P}`, `${w.url}/.well-known/oauth-authorization-server`]) { const r = await fetch(u); assert.equal(r.status, 200, u); assert.equal((await r.json()).issuer, base); }
  assert.equal((await fetch(`${w.root}/.well-known/oauth-protected-resource/other`)).status, 404);
  const spec = await (await fetch(`${w.url}/v1/openapi.json`)).json(); assert.equal(spec.servers[0].url, base); assert.equal((await fetch(`${w.root}/.well-known/openai-apps-challenge`)).status, 404, 'nothing there before the plugin is submitted'); w.config.challenge = () => 'the-code-1'; const ch = await fetch(`${w.root}/.well-known/openai-apps-challenge`); assert.equal(await ch.text(), 'the-code-1'); assert.match(ch.headers.get('content-type'), /text\/plain/);
  for (const u of [`${w.root}${P}`, `${w.root}${P}?x=1`, `${w.root}/healthz`]) assert.equal((await fetch(u)).status, 200, u);
  assert.equal((await fetch(`${w.root}${P}nut`)).status, 404);
});
