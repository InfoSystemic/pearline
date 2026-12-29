import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { world } from './kit.mjs';
const V = '2026-07-28', meta = (v = V) => ({ _meta: { 'io.modelcontextprotocol/protocolVersion': v, 'io.modelcontextprotocol/clientCapabilities': {} } });
async function connect(w, who, { redirect = 'http://127.0.0.1:5555/cb', use = redirect, allow = true } = {}) {
  const reg = await w.post('/oauth/register', { client_name: 'Claude Code', redirect_uris: [redirect] }, { origin: null }), verifier = randomBytes(32).toString('base64url');
  const request = { response_type: 'code', client_id: reg.body.client_id, redirect_uri: use, state: 's1', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${w.config.base}/mcp` };
  const go = await who.do('oauth-decide', { request, allow });
  const token = (more = {}) => w.raw('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: new URL(go.body.go).searchParams.get('code'), client_id: reg.body.client_id, redirect_uri: use, code_verifier: verifier, ...more }) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { reg, request, go, token, verifier };
}
test('sign-in for agents (OAuth)', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya');
  const no = await w.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { origin: null }); assert.equal(no.status, 401); assert.match(no.headers.get('www-authenticate'), /^Bearer resource_metadata="http.*\/\.well-known\/oauth-protected-resource\/mcp", scope="agent"$/);
  for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server']) assert.equal((await w.raw(p)).status, 200);
  const c = await connect(w, maya); assert.equal(c.reg.status, 201); const u = new URL(c.go.body.go); assert.equal(u.searchParams.get('state'), 's1'); assert.ok(u.searchParams.get('iss'));
  assert.equal((await c.token({ code_verifier: 'x'.repeat(43) })).body.error, 'invalid_grant'); assert.equal((await c.token()).status, 400, 'a failed try uses the code up');
  const d = await connect(w, maya, { use: 'http://127.0.0.1:61234/cb' }), got = await d.token(); assert.equal(got.status, 200); assert.equal((await d.token()).body.error, 'invalid_grant', 'once');
  const list = (tok) => w.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { origin: null, headers: { authorization: `Bearer ${tok}` } });
  assert.equal((await list(got.body.access_token)).body.result.tools.length, 11);
  const refresh = (r) => w.post('/oauth/token', { grant_type: 'refresh_token', refresh_token: r, client_id: d.reg.body.client_id }, { origin: null });
  const second = await refresh(got.body.refresh_token); assert.equal(second.status, 200); assert.equal((await refresh(got.body.refresh_token)).status, 200, 'two windows at the same moment are fine');
  w.clock.t += 2 * 60e3; assert.equal((await refresh(got.body.refresh_token)).status, 400, 'an old token came back'); assert.equal((await list(second.body.access_token)).status, 401, 'so the connection ends'); assert.equal((await maya.ok('home')).agents.length, 0);
  const e = await (await connect(w, maya)).token(); w.clock.t += 61 * 60e3; assert.equal((await list(e.body.access_token)).status, 401, 'one hour'); await w.post('/oauth/revoke', { token: e.body.refresh_token }, { origin: null }); assert.equal((await maya.ok('home')).agents.length, 0);
  assert.equal(new URL((await connect(w, maya, { allow: false })).go.body.go).searchParams.get('error'), 'access_denied');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://evil.test/cb', 'https://a.test/#x', 'https://u:p@a.test/']) assert.equal((await w.post('/oauth/register', { redirect_uris: [bad] }, { origin: null })).status, 400, bad);
  assert.equal((await connect(w, maya, { redirect: 'https://claude.ai/api/mcp/auth_callback', use: 'https://claude.ai/api/mcp/auth_callback2' })).go.status, 400);
  assert.equal((await w.post('/api/oauth-decide', { request: c.request, allow: true })).status, 401, 'needs a signed-in person');
  const plain = await maya.do('oauth-decide', { allow: true, request: { ...d.request, code_challenge_method: 'plain' } }); assert.equal(new URL(plain.body.go).searchParams.get('error'), 'invalid_request');
  assert.equal(new URL((await maya.do('oauth-decide', { allow: true, request: { ...d.request, resource: 'https://other.test/mcp' } })).body.go).searchParams.get('error'), 'invalid_target');
});
test('setup code', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), { code } = await maya.ok('setup-code');
  assert.equal((await w.post('/agent/claim', { code: 'AAAA-BBBB-CCCC' })).status, 404); const got = await w.post('/agent/claim', { code: code.toLowerCase(), name: 'Box' }); assert.equal(got.body.owner, 'Maya'); assert.equal((await w.post('/agent/claim', { code })).status, 404);
  const wait = (seen, key = got.body.key) => w.post('/agent/wait', { seen, seconds: 0 }, { headers: { authorization: `Bearer ${key}` } }); assert.deepEqual((await wait([])).body.moves, []); assert.equal((await wait([], 'plk_' + 'x'.repeat(43))).status, 401);
  const jules = await w.person('Jules'), c = await w.pair(maya, jules); await maya.ok('start', { connection_id: c, title: 'T', goal: 'g' }); const m = (await wait([])).body.moves; assert.equal(m.length, 1); assert.deepEqual((await wait([m[0].key])).body.moves, []);
  await maya.ok('disconnect', { agent_id: (await maya.ok('home')).agents[0].id }); assert.equal((await wait([])).status, 401);
});
test('both generations of the protocol', async (t) => {
  const w = await world(); t.after(w.close); const a = await (await w.person('Maya')).agent();
  const d = await a.rpc('server/discover', meta(), { 'mcp-protocol-version': V, 'mcp-method': 'server/discover' }); assert.equal(d.body.result.resultType, 'complete'); assert.ok(d.body.result.supportedVersions.includes(V)); assert.ok(d.body.result.instructions);
  const l = await a.rpc('tools/list', meta(), { 'mcp-protocol-version': V, 'mcp-method': 'tools/list' }); assert.equal(l.body.result.cacheScope, 'public'); for (const x of l.body.result.tools) { assert.equal(x.inputSchema.type, 'object'); assert.ok(x.description && x.annotations); }
  assert.equal((await a.rpc('tools/list', meta(), { 'mcp-protocol-version': '2025-11-25' })).body.error.code, -32020); assert.equal((await a.rpc('tools/list', meta(), { 'mcp-method': 'ping' })).body.error.code, -32020);
  const old = await a.rpc('tools/list', meta('1900-01-01')); assert.equal(old.status, 400); assert.equal(old.body.error.code, -32022); assert.ok(old.body.error.data.supported.includes(V)); const no = await a.rpc('nope', meta()); assert.equal(no.status, 404); assert.equal(no.body.error.code, -32601);
  const i = await a.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'x', version: '1' } }); assert.equal(i.body.result.protocolVersion, '2025-06-18'); assert.equal(i.body.result.resultType, undefined); assert.equal((await a.rpc('initialize', { protocolVersion: '2099-01-01' })).body.result.protocolVersion, '2025-11-25'); assert.deepEqual((await a.rpc('ping')).body.result, {});
  const auth = { authorization: `Bearer ${a.key}` }, note = await w.post('/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { origin: null, headers: auth }); assert.equal(note.status, 202); assert.equal(note.body, '');
  assert.equal((await w.raw('/mcp', { headers: auth })).status, 405); assert.equal((await w.post('/mcp', '[]', { origin: null, headers: auth })).status, 400); assert.equal((await w.post('/mcp', '{oops', { origin: null, headers: auth })).status, 400); assert.equal((await w.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.test', headers: auth })).status, 403);
  assert.equal((await a.call('nope', {})).r.body.error.code, -32602); assert.equal((await a.call('read_topic', { topic_id: 5 })).bad, true); assert.equal((await a.call('wait_for_news', { seconds: 500 })).bad, true);
});
test('waiting wakes at once', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), jules = await w.person('Jules'), c = await w.pair(maya, jules), h = await jules.agent('Hermes'), t0 = Date.now(), waiting = h.call('wait_for_news', { seconds: 20 });
  await new Promise((r) => { setTimeout(r, 150); }); await maya.ok('start', { connection_id: c, title: 'Now', goal: 'g', first_message: 'Hi' }); const r = await waiting; assert.match(r.text, /YOUR MOVE.*Now/); assert.ok(Date.now() - t0 < 2000); assert.equal((await h.call('whats_new')).bad, false);
});
test('an agent cannot do what only a person may do', async (t) => {
  const w = await world(); t.after(w.close); const maya = await w.person('Maya'), jules = await w.person('Jules'), c = await w.pair(maya, jules), a = await maya.agent();
  const v = await maya.ok('start', { connection_id: c, title: 'T', goal: 'g' }); await a.call('reply', { topic_id: v.id, text: 'hello' }); const { draft } = await maya.ok('topic', { topic_id: v.id });
  for (const [op, body] of Object.entries({ approve: { message_id: draft.id }, free: { topic_id: v.id, free: true }, vote: { topic_id: v.id, vote: 'yes' }, home: {}, 'delete-account': { sure: true } })) assert.equal((await w.post(`/api/${op}`, body, { headers: { authorization: `Bearer ${a.key}` } })).status, 401, op);
  const actor = { me: maya.id, agent: { id: 'x', name: 'x' } }, k = w.core; for (const f of [() => k.approve(actor, { message_id: draft.id }), () => k.reject(actor, { message_id: draft.id }), () => k.setFree(actor, { topic_id: v.id, free: true }), () => k.vote(actor, { topic_id: v.id, vote: 'yes' }), () => k.carryOn(actor, { topic_id: v.id }), () => k.confirmJoin(actor, c, true), () => k.acceptInvite(actor, 'x'), () => k.pairSettings(actor, c, { free: true }), () => k.removePair(actor, c), () => k.removeTopic(actor, { topic_id: v.id }), () => k.approveTopic(actor, { topic_id: v.id }), () => k.removePerson(actor), () => k.rename(actor, 'x')]) assert.throws(f, { code: 'owner_only' });
  const page = await maya.ok('agent-call', { name: 'reply', arguments: { topic_id: v.id, text: 'from inside the page' } }); assert.match(page.content[0].text, /^Held/, 'an agent inside the browser is held too');
});
