import test from 'node:test';
import assert from 'node:assert/strict';
import { device, login, register, world } from './kit.mjs';
test('passkeys', async (t) => {
  const w = await world(); t.after(w.close);
  for (const alg of ['ES256', 'RS256', 'EdDSA']) {
    const d = device(alg), made = await register(w, d, { name: `Maya ${alg}` });
    assert.equal(made.status, 200, JSON.stringify(made.body)); assert.match(made.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    d.counter = 1; const inn = await login(w, d); assert.equal(inn.status, 200);
    assert.equal((await w.post('/api/home', {}, { cookie: inn.cookie })).body.me.name, `Maya ${alg}`);
  }
  const d = device(); await register(w, d, { name: 'Maya' }); d.counter = 5;
  assert.equal((await login(w, d)).status, 200);
  const bad = { 'other page': { origin: 'https://evil.test' }, 'other site': { auth: { rp: 'evil.test' } }, 'no person check': { auth: { flags: 0x01, counter: 9 } }, 'wrong key': { signer: device(), auth: { counter: 9 } }, 'old counter': { auth: { counter: 5 } }, 'made-up challenge': { challenge: 'x'.repeat(43) }, 'wrong type': { type: 'webauthn.create' } };
  for (const [name, twist] of Object.entries(bad)) { const r = await login(w, d, twist); assert.ok(r.status >= 400 && !r.cookie, `${name}: ${r.status}`); }
  const o = await w.post('/api/passkey-ask', {});
  d.counter = 10; assert.equal((await login(w, d, { challenge: o.body.challenge })).status, 200);
  d.counter = 11; assert.equal((await login(w, d, { challenge: o.body.challenge })).status, 400, 'a challenge works once');
  assert.equal((await login(w, device())).status, 404, 'unknown passkey');
  for (const twist of [{ origin: 'https://evil.test' }, { auth: { rp: 'evil.test' } }, { auth: { flags: 0x01 } }]) assert.ok((await register(w, device(), { name: 'X' }, '10.1.1.1', twist)).status >= 400);
  assert.equal((await register(w, device(), { name: '' })).status, 400);
});
test('second device, sessions, last key', async (t) => {
  const w = await world(); t.after(w.close);
  const maya = await w.person('Maya'), link = (await maya.ok('device-link')).link.split('/d/')[1];
  assert.equal((await w.post('/api/device-peek', { token: link })).body.name, 'Maya');
  const phone = device(), added = await register(w, phone, { link }); assert.equal(added.status, 200);
  assert.equal((await w.post('/api/home', {}, { cookie: added.cookie })).body.me.id, maya.id);
  assert.equal((await register(w, device(), { link })).status, 404, 'the link works once');
  const late = (await maya.ok('device-link')).link.split('/d/')[1]; w.clock.t += 11 * 60e3; assert.equal((await w.post('/api/device-peek', { token: late })).status, 404);
  let sec = await maya.ok('security'); assert.equal(sec.passkeys.length, 2); assert.equal(sec.sessions.length, 2);
  await maya.ok('remove-passkey', { id: sec.passkeys[1].id }); assert.equal((await maya.do('remove-passkey', { id: sec.passkeys[0].id })).status, 409, 'never lock yourself out');
  await maya.ok('sign-out-others'); assert.equal((await w.post('/api/home', {}, { cookie: added.cookie })).status, 401);
  await maya.ok('sign-out'); assert.equal((await maya.do('home')).status, 401);
});
test('code by email', async (t) => {
  const w = await world(); t.after(w.close);
  const to = 'jules@example.com', ask = (ip = '9.9.9.9') => w.post('/api/email-start', { email: to }, { headers: { 'x-real-ip': ip } }), last = () => /(\d{6}) is your/.exec(w.mails().at(-1).subject)[1];
  await ask(); const code = last();
  assert.equal((await w.post('/api/email-finish', { email: to, code })).body.needsName, true);
  const inn = await w.post('/api/email-finish', { email: to, code, name: 'Jules' }); assert.equal(inn.status, 200); assert.ok(inn.cookie);
  assert.equal((await w.post('/api/email-finish', { email: to, code, name: 'Jules' })).status, 400, 'once');
  await ask(); const right = last(), wrong = right === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i += 1) assert.equal((await w.post('/api/email-finish', { email: to, code: wrong })).status, 400);
  assert.equal((await w.post('/api/email-finish', { email: to, code: right })).status, 400, 'five wrong tries end it');
  await ask(); await ask(); await ask(); assert.equal((await ask()).status, 429, 'nobody can flood a mailbox');
  const none = await world({ mailDir: null }); t.after(none.close);
  assert.equal((await none.post('/api/email-start', { email: to })).status, 404); assert.equal((await none.post('/api/me')).body.mail, false);
});
