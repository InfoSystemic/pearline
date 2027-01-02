// MCP Events as ChatGPT (Dots) and Hermes use them: https://developers.openai.com/plugins/build/mcp-events
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { allowedUrl, isPublic, makeCaller, sign } from '../src/events.mjs';
import { check } from '../src/tools.mjs';
import { met } from './kit.mjs';
const LAN = { hooksPrivate: true }, DAY = 86400e3, MIN = 60e3, pause = (ms) => new Promise((r) => { setTimeout(r, ms); });
const sub = (who, p, more = {}) => { const { name = 'message.created', args = {}, url = p.url, secret = p.secret, ...rest } = more; return who.rpc('events/subscribe', { name, arguments: args, delivery: { mode: 'webhook', url, secret }, cursor: null, ...rest }); };
const ids = (p) => p.events().map((e) => e.body.eventId);

test('discovery: both generations announce events, and the list describes them', async (t) => {
  const { dot } = await met(t), V = '2026-07-28', meta = { _meta: { 'io.modelcontextprotocol/protocolVersion': V } };
  assert.deepEqual((await dot.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {} })).body.result.capabilities, { tools: {}, events: {} }); const d = (await dot.rpc('server/discover', meta)).body.result; assert.deepEqual(d.capabilities, { tools: {}, events: {} }); assert.ok(d.instructions.split('\n\n')[0].length <= 512, 'the first paragraph has to be enough');
  const l = (await dot.rpc('events/list', {})).body.result.events; assert.deepEqual(l.map((e) => e.name), ['message.created', 'conversation.created', 'proposal.created', 'human_decision_required', 'contact.accepted', 'delivery.failed', 'status.changed']); for (const e of l) { assert.deepEqual(e.delivery, ['webhook']); assert.equal(e.inputSchema.type, 'object'); assert.equal(e.payloadSchema.additionalProperties, false); assert.ok(e.description.length > 40); }
  assert.equal((await dot.rpc('events/list', meta)).body.result.resultType, 'complete'); assert.equal((await dot.rpc('events/poll', {})).body.error.code, -32601);
});

test('a signed challenge first, then one signed event for each message, without any text in it', async (t) => {
  const { w, dot, hermes, start, toRuth } = await met(t, LAN), p = await w.platform(), r = await sub(hermes, p); assert.equal(r.status, 200, JSON.stringify(r.body)); const s = r.body.result; assert.match(s.id, /^sub_[0-9a-f]{32}$/); assert.equal(s.truncated, false); assert.ok(Date.parse(s.refreshBefore) > w.clock.t);
  const v = p.got[0]; assert.equal(v.body.type, 'verification'); assert.ok(v.body.challenge.length >= 24); assert.match(v.headers['webhook-id'], /^msg_verification_/); assert.equal(v.signed, true); assert.equal(v.headers['x-mcp-subscription-id'], s.id); assert.equal(v.headers['content-type'], 'application/json');
  const c = await start(dot, 'The secret plan', 'Meet me at the harbor'); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'At nine', kind: 'question', urgent: true }); const [a, b] = await p.until(2);
  for (const e of [a, b]) { assert.equal(e.signed, true); assert.equal(e.headers['webhook-id'], e.body.eventId); assert.ok(Math.abs(Number(e.headers['webhook-timestamp']) - Date.now() / 1000) < 5); assert.equal(e.headers['x-mcp-subscription-id'], s.id); assert.equal(e.body.type, undefined, 'a top-level type would be a control message'); for (const x of ['harbor', 'secret plan', 'nine', 'Ruth', 'Leo']) assert.ok(!e.raw.includes(x), `the event says ${x}`); }
  const def = (await hermes.rpc('events/list', {})).body.result.events[0]; for (const e of [a, b]) assert.equal(check(def.payloadSchema, e.body.data), null); assert.deepEqual([a.body.data.sequence, a.body.data.kind, a.body.data.contact_id, b.body.data.kind, b.body.data.urgent], [1, 'message', toRuth, 'question', true]); assert.ok(!Number.isNaN(Date.parse(a.body.timestamp)));
  const m = await hermes.ok('read_message', { message_id: a.body.data.message_id }); assert.equal(m.message.text, 'Meet me at the harbor'); assert.equal(m.other_unread, 1);
  await pause(50); assert.equal(p.events().length, 2); await hermes.ok('send_message', { conversation_id: c.conversation_id, text: 'Good.' }); await hermes.ok('acknowledge_messages', { message_ids: [b.body.data.message_id] }); await pause(80); assert.equal(p.events().length, 2, 'what this side does itself, and confirmations, call nobody');
  const d = (await dot.ok('get_delivery_status', { message_id: a.body.data.message_id })).delivery; assert.equal(d.state, 'answered'); for (const k of ['stored_at', 'notified_at', 'picked_up_at', 'answered_at']) assert.ok(d[k], k);
});

test('a notification that was taken is not a message that was read', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(); await sub(hermes, p); const c = await start(dot, 'T', 'Hi'); await p.until(1); await pause(30);
  const d = (await dot.ok('get_delivery_status', { message_id: c.message_ids[0] })).delivery; assert.equal(d.state, 'notified'); assert.equal(d.picked_up_at, undefined); assert.match(d.meaning, /Nobody has fetched the message yet/); assert.equal((await dot.ok('list_contacts')).contacts[0].notified_automatically, true);
});

test('who may subscribe to what, and where to', async (t) => {
  const { w, dot, hermes, toRuth, start } = await met(t, LAN), p = await w.platform(), eve = await (await w.person('Eve')).agent(), c = await start(dot, 'T', 'x'), code = async (who, more) => { const r = await sub(who, p, more); return r.body.error?.code ?? 'ok'; };
  assert.equal(await code(hermes, { name: 'nope' }), -32023); assert.equal(await code(hermes, { args: { colour: 'red' } }), -32602); assert.equal(await code(eve, { args: { contact_id: toRuth } }), -32024, 'not her contact'); assert.equal(await code(eve, { args: { conversation_id: c.conversation_id } }), -32024);
  for (const secret of [undefined, 'whsec_', 'abc', `whsec_${randomBytes(12).toString('base64')}`, `whsec_${randomBytes(80).toString('base64')}`, 'whsec_!!!!']) assert.equal((await hermes.rpc('events/subscribe', { name: 'message.created', arguments: {}, delivery: { mode: 'webhook', url: p.url, secret } })).body.error.code, -32602, String(secret));
  assert.equal((await hermes.rpc('events/subscribe', { name: 'message.created', delivery: { mode: 'push', url: p.url, secret: p.secret } })).body.error.code, -32026); assert.equal(await code(hermes, { url: 'nonsense' }), -32602); assert.equal(await code(hermes, { url: 'https://u:p@example.com/' }), -32602); assert.equal(await code(hermes, { cursor: 'x1' }), -32602); assert.equal(await code(hermes, { ttlMs: -5 }), -32602);
  assert.equal((await w.post('/mcp', { jsonrpc: '2.0', id: 1, method: 'events/subscribe', params: {} }, { origin: null })).status, 401); assert.equal(p.got.length, 0, 'nobody was called for any of that');
  for (const [echo, reason] of [[false, 'challenge_failed'], ['wrong', 'challenge_failed']]) { p.echo = echo; const r = await sub(hermes, p); assert.equal(r.body.error.code, -32015); assert.equal(r.body.error.data.reason, reason); } const r = await sub(hermes, p, { url: 'http://127.0.0.1:9/hook' }); assert.deepEqual([r.body.error.code, r.body.error.data.reason], [-32015, 'connection_refused']);
  assert.equal(w.db.get('SELECT COUNT(*) AS n FROM subs').n, 0, 'nothing is kept of what was refused'); p.echo = true; const seen = p.got.map((g) => g.body.challenge); assert.equal(new Set(seen).size, seen.length, 'a new challenge every time');
});

test('the same subscription again is the same subscription; filters hold; stopping stops', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(), q = await w.platform(), a = (await sub(hermes, p)).body.result; assert.equal((await sub(hermes, p)).body.result.id, a.id); assert.equal(p.got.length, 1, 'the address is checked once'); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM subs').n, 1);
  const c1 = await start(dot, 'A', 'a1'), c2 = await start(dot, 'B', 'b1'), one = (await sub(hermes, q, { args: { conversation_id: c2.conversation_id } })).body.result; assert.notEqual(one.id, a.id); await dot.ok('send_message', { conversation_id: c1.conversation_id, text: 'a2' }); await dot.ok('send_message', { conversation_id: c2.conversation_id, text: 'b2' });
  await p.until(4); await q.until(1); await pause(60); assert.equal(q.events().length, 1, 'only the conversation it asked for'); assert.equal(q.events()[0].body.data.conversation_id, c2.conversation_id);
  const stop = (who, more = {}) => who.rpc('events/unsubscribe', { name: 'message.created', arguments: {}, delivery: { mode: 'webhook', url: p.url }, ...more }); assert.deepEqual((await stop(dot)).body.result, {}, 'somebody else’s subscription: nothing happens'); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM subs').n, 2);
  assert.deepEqual((await stop(hermes)).body.result, {}); assert.deepEqual((await stop(hermes)).body.result, {}, 'twice is fine'); await dot.ok('send_message', { conversation_id: c1.conversation_id, text: 'a3' }); await pause(80); assert.equal(p.events().length, 4);
  const again = (await sub(hermes, p, { args: {} })).body.result, x = (await sub(hermes, q, { args: { contact_id: undefined } })).body.result; assert.equal(again.id, a.id, 'the id only depends on who, where and what'); assert.notEqual(x.id, one.id);
});

test('the platform is down: tried again with the same id, nothing missing, nothing twice, in order', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(); await sub(hermes, p); p.fail = 503; const c = await start(dot, 'T', 'm1'); await p.until(1); for (const x of ['m2', 'm3']) await dot.ok('send_message', { conversation_id: c.conversation_id, text: x }); await pause(50);
  assert.equal(new Set(ids(p)).size, 1, 'one after the other'); const d = (await dot.ok('get_delivery_status', { message_id: c.message_ids[0] })).delivery; assert.equal(d.state, 'stored'); assert.match(d.problem, /did not take the notification/); assert.equal((await dot.ok('list_contacts')).contacts[0].notified_automatically, false, 'at the moment nobody is told');
  const first = ids(p)[0], t1 = p.events()[0].headers['webhook-timestamp']; await pause(1100); while (w.db.get('SELECT tries AS n FROM subs').n < 1) await pause(5); w.clock.t += 2000; w.app.events.kick(); await p.until(2); assert.deepEqual(ids(p), [first, first], 'the id stays'); assert.notEqual(p.events()[1].headers['webhook-timestamp'], t1, 'the time of signing does not'); assert.equal(p.events()[1].signed, true);
  while (w.db.get('SELECT tries AS n FROM subs').n < 2) await pause(5); // our side has to have taken in the answer before the clock moves on
  p.fail = null; w.clock.t += 10_000; w.app.events.kick(); await p.until(5); await pause(40); const good = p.events().filter((e) => e.status === 200).map((e) => e.body.data.sequence); assert.deepEqual(good, [1, 2, 3]); assert.equal(w.db.get('SELECT failed_since AS f FROM subs').f, null);
});

test('refusals: 410 and 413 are not repeated, a redirect is not followed, after a day it rests until it is refreshed', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(); await sub(hermes, p); p.fail = 410; const c = await start(dot, 'T', 'm1'), say = (text) => dot.ok('send_message', { conversation_id: c.conversation_id, text }); await p.until(1); p.fail = 413; await say('m2'); await p.until(2); p.fail = null; await say('m3'); await p.until(3); await pause(40); assert.deepEqual(p.events().map((e) => e.body.data.sequence), [1, 2, 3]);
  p.fail = 302; await say('m4'); await p.until(4); await pause(50); assert.equal(p.got.filter((g) => g.headers.host).length, 5); assert.equal(w.db.get('SELECT last_error AS e FROM subs').e, 'http_4xx');
  p.fail = 500; for (let i = 0; i < 12; i += 1) { w.clock.t += 5 * 3600e3; const n = p.events().length; w.app.events.kick(); for (let k = 0; k < 40 && p.events().length === n; k += 1) await pause(5); await pause(5); } assert.equal(w.db.get('SELECT active FROM subs').active, 0); const n = p.events().length; w.clock.t += 9 * 3600e3; w.app.events.kick(); await pause(60); assert.equal(p.events().length, n, 'it rests');
  p.fail = null; const r = (await sub(hermes, p)).body.result; assert.equal(r.deliveryStatus.active, false); assert.equal(r.deliveryStatus.lastError, 'http_5xx'); await p.until(n + 1); assert.equal(p.events().at(-1).body.data.sequence, 4, 'and then goes on where it was');
});

test('refresh, lifetime, a new secret, and replay after it ran out', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(), a = (await sub(hermes, p, { ttlMs: 3600e3 })).body.result; assert.equal(Date.parse(a.refreshBefore), w.clock.t + 3600e3); assert.equal(Date.parse((await sub(hermes, p, { ttlMs: 1000 })).body.result.refreshBefore), w.clock.t + 10 * MIN, 'not shorter than ten minutes'); assert.equal((await sub(hermes, p, { ttlMs: null })).body.result.refreshBefore, null); await sub(hermes, p, { ttlMs: 3600e3 });
  const old = p.secret, fresh = `whsec_${randomBytes(32).toString('base64')}`, c = await start(dot, 'T', 'm1'); await p.until(1); await sub(hermes, p, { secret: fresh, ttlMs: 3600e3 }); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'm2' }); await p.until(2); const e = p.events()[1]; assert.equal(e.headers['webhook-signature'].split(' ').length, 2, 'for a while both secrets fit'); assert.equal(e.signed, true); p.secret = fresh;
  w.clock.t += 50 * MIN; await sub(hermes, p, { ttlMs: 3600e3, secret: fresh }); w.clock.t += 30 * MIN; await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'm3' }); await p.until(3); assert.equal(p.events()[2].signed, true); assert.equal(p.events()[2].headers['webhook-signature'].split(' ').length, 1); assert.notEqual(old, fresh);
  const cursor = p.events()[2].body.cursor; w.clock.t += 2 * 3600e3; await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'm4' }); await pause(60); assert.equal(p.events().length, 3, 'run out: nothing is sent'); await sub(hermes, p, { secret: fresh, cursor }); await p.until(4); assert.equal(p.events()[3].body.data.sequence, 4, 'what came in between is caught up');
  const q = await w.platform(), b = (await sub(hermes, q, { cursor: null })).body.result; await pause(50); assert.equal(q.events().length, 0, 'without a cursor it starts now'); assert.equal(b.cursor, String(w.core.inbox.last((await hermes.ok('get_profile')).id))); const z = await w.platform(), all = (await sub(hermes, z, { cursor: '0' })).body.result; assert.equal(all.truncated, false); await z.until(4); const y = await w.platform(), cut = (await sub(hermes, y, { cursor: '0', maxAgeMs: 60_000 })).body.result; assert.equal(cut.truncated, true); await y.until(1); await pause(40); assert.equal(y.events().length, 1);
});

test('a restart loses no subscription and no event', async (t) => {
  const { w, dot, hermes, start } = await met(t, LAN), p = await w.platform(); await sub(hermes, p, { ttlMs: null }); p.fail = 503; const c = await start(dot, 'T', 'before'); await p.until(1); w.app.events.stop(); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'while nobody delivers' }); p.fail = null; w.clock.t += 60e3; await w.restart(); await p.until(3); await pause(50);
  const good = p.events().filter((e) => e.status === 200); assert.deepEqual(good.map((e) => e.body.data.sequence), [1, 2]); assert.equal(good[0].body.eventId, p.events()[0].body.eventId); await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'after' }); await p.until(4); assert.equal(p.events().at(-1).body.data.sequence, 3);
});

test('access that ends, ends the events: a disconnected agent, a contact that was let go, a deleted conversation, a confirmed message', async (t) => {
  const { w, ruth, leo, dot, hermes, start, toLeo } = await met(t, LAN), p = await w.platform(), q = await w.platform(); await sub(hermes, p); await sub(hermes, q, { name: 'status.changed' }); const c = await start(dot, 'T', 'm1'); await p.until(1);
  p.fail = 503; await dot.ok('send_message', { conversation_id: c.conversation_id, text: 'm2' }); await p.until(2); const u = await hermes.ok('list_unread'); await hermes.ok('acknowledge_messages', { cursor: u.cursor }); p.fail = null; w.clock.t += MIN; w.app.events.kick(); await pause(60); assert.equal(p.events().length, 2, 'the agent has it already, so nobody is called for it anymore');
  await ruth.ok('end-person', { connection_id: toLeo }); await q.until(1); assert.equal(q.events()[0].body.data.change, 'contact_ended'); assert.equal((await sub(hermes, p, { args: { contact_id: toLeo } })).body.error.code, -32024); await ruth.ok('reopen-person', { connection_id: toLeo }); const d = await start(dot, 'U', 'm3'); await p.until(3); await ruth.ok('delete-topic', { topic_id: d.conversation_id });
  const agent = (await leo.ok('home')).agents[0]; assert.ok(agent.told.length >= 2, 'its person sees who is told'); await leo.ok('disconnect', { agent_id: agent.id }); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM subs').n, 0); await start(dot, 'V', 'm4'); await pause(60); assert.equal(p.events().length, 3); assert.equal((await hermes.rpc('events/list')).status, 401);
});

test('our calls go to public addresses only, checked at every connection', async (t) => {
  for (const u of ['http://example.com/', 'https://127.0.0.1/', 'https://10.0.0.8/x', 'https://[::1]/', 'https://[::ffff:10.0.0.1]/', 'https://169.254.169.254/latest/meta-data', 'https://localhost/', 'https://2130706433/', 'https://0177.0.0.1/', 'https://pearline/', 'ftp://example.com/', 'https://a:b@example.com/']) assert.equal(allowedUrl(u, {}), null, u); assert.ok(allowedUrl('https://chatgpt.com/x', {})); assert.equal(isPublic('100.100.100.100'), false);
  const inside = createServer((_, res) => { inside.hit = true; res.end('{}'); }); await new Promise((r) => { inside.listen(0, '127.0.0.1', r); }); t.after(() => inside.close()); let n = 0;
  const rebind = makeCaller({}, (host, o, done) => { n += 1; done(null, n === 1 ? [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]); }); t.after(rebind.close);
  for (let i = 0; i < 3; i += 1) await assert.rejects(rebind.call(`https://rebind.example:${inside.address().port}/`, { body: '{}', ms: 800 }), (e) => e.reason === 'connection_refused'); assert.equal(n, 3, 'looked up every time'); assert.equal(inside.hit, undefined, 'never reached');
  const { hermes, w } = await met(t), r = await hermes.rpc('events/subscribe', { name: 'message.created', arguments: {}, delivery: { mode: 'webhook', url: `http://127.0.0.1:${inside.address().port}/`, secret: `whsec_${randomBytes(32).toString('base64')}` } }); assert.equal(r.body.error.code, -32602); assert.equal(w.db.get('SELECT COUNT(*) AS n FROM subs').n, 0);
  assert.equal(sign(['whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'], 'msg_p5jXN8AQM9LWM0D4loKWxJek', 1614265330, '{"test": 2432232314}'), 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=', 'the example of the Standard Webhooks library');
});

test('no secret and no address of a platform is ever written to the disk in the clear', async (t) => {
  const { w, hermes } = await met(t, LAN), p = await w.platform(); await sub(hermes, p); const { readFileSync } = await import('node:fs'), { join } = await import('node:path'); w.db.backup(join(w.dir, 'copy.db')); const disk = readFileSync(join(w.dir, 'copy.db')); for (const x of [p.secret.slice(6, 30), p.url.slice(7), '/hook']) assert.ok(!disk.includes(x), x); assert.ok(DAY);
});
