import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { sealPush } from '../src/notify.mjs';
import { world, PATH } from './kit.mjs';
test('pages and headers', async (t) => {
  const w = await world(); t.after(w.close);
  for (const p of ['/', '/start', '/privacy', '/terms', '/app', '/app/t/x', '/i/abc', '/d/abc', '/oauth/authorize?x=1']) { const r = await w.raw(p); assert.equal(r.status, 200, p); const csp = r.headers.get('content-security-policy'); assert.match(csp, PATH ? /default-src 'none'.*script-src http:\/\/localhost:\d+\/pearline\/assets\/;.*frame-ancestors 'none'/ : /default-src 'none'.*script-src 'self';.*frame-ancestors 'none'/); assert.equal(r.headers.get('referrer-policy'), 'no-referrer'); const h = await r.text(); assert.ok(!/<script(?![^>]*src=)[^>]*>/.test(h) && !/ style="(?!padding:2rem)/.test(h) && !/\son\w+="/.test(h), `${p}: nothing inline`); assert.ok(!h.includes('{{'), p); }
  const js = await w.raw('/assets/app.js'); assert.match(js.headers.get('content-type'), /javascript/); assert.equal((await w.raw('/assets/app.js', { headers: { 'if-none-match': js.headers.get('etag') } })).status, 304);
  for (const p of ['/nope', '/app.html', '/../src/main.mjs', '/%2e%2e/src/main.mjs', '/assets/../../package.json', '/.env']) assert.equal((await w.raw(p)).status, 404, p);
  assert.match(await (await w.raw('/listen.mjs')).text(), /^#!\/usr\/bin\/env node/);
});
test('the API refuses other pages, large and broken input', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya');
  for (const origin of ['https://evil.test', null, 'null']) assert.equal((await w.post('/api/home', {}, { cookie: maya.cookie, origin })).status, 403);
  assert.equal((await maya.do('home', 'x'.repeat(70000))).status, 413); assert.equal((await maya.do('home', '[1]')).status, 400); assert.equal((await maya.do('home', '{')).status, 400); assert.equal((await w.post('/api/home', 'a=1', { cookie: maya.cookie, headers: { 'content-type': 'text/plain' } })).status, 415);
  for (const op of ['constructor', '__proto__', 'toString', 'hasOwnProperty', 'nope']) assert.equal((await maya.do(op)).status, 404, op);
  assert.equal((await w.raw('/api/export')).status, 401); assert.equal((await w.raw('/api/stream')).status, 401); assert.equal((await w.raw('/api/export', { headers: { cookie: maya.cookie, 'sec-fetch-site': 'cross-site' } })).status, 401);
  const c = await w.pair(maya, await w.person('Jules')); for (const body of [{ title: 'x' }, { title: '', goal: 'y' }, { title: 'x', goal: 'y'.repeat(1001) }, { title: 'x', goal: 'y', max_messages: 3 }, { title: 'x', goal: 'y', max_messages: '9' }, { title: { a: 1 }, goal: 'y' }]) assert.equal((await maya.do('start', { connection_id: c, ...body })).status, 400, JSON.stringify(body));
  const v = await maya.ok('start', { connection_id: c, title: 'a\u202Eb\u0000c', goal: 'line one\nline two' }); assert.equal(v.title, 'abc'); assert.equal(v.goal, 'line one\nline two');
  for (let i = 0; i < 40; i += 1) { const r = await maya.do('invite', { name: 'A' }); if (r.status !== 200) { assert.ok([400, 429].includes(r.status)); break; } assert.ok(i < 30, 'there is a daily limit'); }
});
test('notifications are encrypted and go only to browser makers', async (t) => {
  const v = sealPush('When I grow up, I want to be a watermelon', 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', 'BTBZMqHH6r4Tts7J_aSIgg', { privateKey: Buffer.from('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', 'base64url'), salt: Buffer.from('DGv6ra1nlYgDCS1FRnbzlw', 'base64url') });
  assert.equal(v.toString('base64url'), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN', 'the example in RFC 8291');
  const ua = createECDH('prime256v1'); ua.generateKeys(); const auth = randomBytes(16), body = sealPush('{"a":1}', ua.getPublicKey('base64url'), auth.toString('base64url')), as = body.subarray(21, 86);
  const ikm = Buffer.from(hkdfSync('sha256', ua.computeSecret(as), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), as]), 32)), k = (i, n) => Buffer.from(hkdfSync('sha256', ikm, body.subarray(0, 16), `Content-Encoding: ${i}\0`, n)), d = createDecipheriv('aes-128-gcm', k('aes128gcm', 16), k('nonce', 12)); d.setAuthTag(body.subarray(-16)); assert.equal(Buffer.concat([d.update(body.subarray(86, -16)), d.final()]).toString(), '{"a":1}\u0002');
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), sub = (endpoint) => maya.do('push-on', { subscription: { endpoint, keys: { p256dh: ua.getPublicKey('base64url'), auth: auth.toString('base64url') } } });
  for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.test/x', 'https://fcm.googleapis.com.evil.test/x', 'https://127.0.0.1/x', 'https://fcm.googleapis.com:8443/x', 'nonsense']) assert.equal((await sub(bad)).status, 400, bad); assert.equal((await sub('https://fcm.googleapis.com/fcm/send/abc')).status, 200);
});
