// A whole Pearline in memory, a clock that can be moved, and people with (simulated) passkeys.
import { createHash, createHmac, generateKeyPairSync, randomBytes, randomInt, sign } from 'node:crypto';
import { createServer as createHttp } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import { makeApp } from '../src/app.mjs';

// PEARLINE_PATH=/pearline runs every test on a Pearline that lives under a path of a website. In the tests, addresses are written without it.
export const PATH = process.env.PEARLINE_PATH ?? '';
export const strip = (u) => { const x = new URL(u, 'http://x'); return (PATH && x.pathname.startsWith(PATH) ? x.pathname.slice(PATH.length) || '/' : x.pathname) + x.search; };

// A port that stays ours: bound once, then handed to the server itself, so that no other test can take it in between. It lies below the range from which
// the system gives ports to outgoing connections (32768 and up), so it is still free when a test starts its server a second time.
async function ownPort() {
  for (;;) { const port = randomInt(20000, 32000), held = createServer(); if (await new Promise((r) => { held.once('error', () => r(false)); held.listen(port, '127.0.0.1', () => r(true)); })) return { port, held }; }
}

// A new server on a busy computer now and then drops its very first connection. That is asked once more, and said; anything else fails as it should.
const DROPPED = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET']);
const fetch = async (...x) => { try { return await globalThis.fetch(...x); } catch (e) { if (!DROPPED.has(e?.cause?.code) || x[1]?.signal?.aborted) throw e; console.error('the connection was dropped once:', e.cause.code); await new Promise((r) => { setTimeout(r, 50); }); return globalThis.fetch(...x); } };
export async function world(extra = {}, PATH_ = PATH) {
  const dir = mkdtempSync(join(tmpdir(), 'pearline-test-')), clock = { t: Date.UTC(2027, 0, 4, 12) };
  const db = openDb(join(dir, 'p.db'), 'ab'.repeat(32));
  const { port, held } = await ownPort(); // the server needs to know its own address from the start
  const origin = `http://localhost:${port}`, base = origin + PATH_;
  const config = { base, origin, host: `localhost:${port}`, rpId: 'localhost', secure: false, trustProxy: true, maxPeople: 500, keepDays: 30, contact: 'https://example.com', gather: 0, mailDir: join(dir, 'mail'), smtp: null, log: false, ...extra };
  const app = makeApp({ db, config, now: () => clock.t, caller: extra.caller });
  await new Promise((r) => { app.server.listen(held, r); });
  const url = `http://127.0.0.1:${port}${PATH_}`;
  let ip = 1;
  const w = {
    dir, db, app, clock, config, url, core: app.core, mails: () => readdirSync(config.mailDir).sort().map((f) => JSON.parse(readFileSync(join(config.mailDir, f), 'utf8'))),
    raw: (path, o = {}) => fetch(url + path, { redirect: 'manual', ...o }),
    async post(path, body, { cookie, origin = config.origin, headers = {} } = {}) {
      const r = await fetch(url + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}), ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body ?? {}) });
      const text = await r.text(); let v; try { v = JSON.parse(text); } catch { v = text; }
      return { status: r.status, body: v, headers: r.headers, cookie: r.headers.get('set-cookie')?.split(';')[0] };
    },
    async person(name) {
      const me = { name, key: device(), ip: `10.0.0.${ip += 1}` };
      const made = await register(w, me.key, { name }, me.ip);
      if (made.status !== 200) throw new Error(JSON.stringify(made.body));
      me.cookie = made.cookie;
      me.do = async (op, body) => { if (op === 'vote' && !('suggestion_id' in body)) body = { ...body, suggestion_id: (await me.do('topic', { topic_id: body.topic_id })).body.suggestion?.id }; const r = await w.post(`/api/${op}`, body, { cookie: me.cookie, headers: { 'x-real-ip': me.ip } }); return r; };
      me.ok = async (op, body) => { const r = await me.do(op, body); if (r.status !== 200) throw new Error(`${op}: ${r.status} ${JSON.stringify(r.body)}`); return r.body; };
      me.id = (await me.ok('home')).me.id;
      // An agent of this person, connected with a setup code.
      me.agent = async (label = 'Robo') => {
        const { code } = await me.ok('setup-code'), got = await w.post('/agent/claim', { code, name: label });
        const a = { key: got.body.key, n: 0 };
        a.rpc = (method, params, headers = {}) => w.post('/mcp', { jsonrpc: '2.0', id: (a.n += 1), method, params }, { origin: null, headers: { authorization: `Bearer ${a.key}`, ...headers } });
        a.call = async (tool, input) => { const r = await a.rpc('tools/call', { name: tool, arguments: input }); return { text: r.body.result?.content[0].text, data: r.body.result?.structuredContent, bad: r.body.result?.isError, r }; };
        a.ok = async (tool, input) => { const x = await a.call(tool, input); if (x.bad !== false) throw new Error(`${tool}: ${x.text ?? JSON.stringify(x.r.body)}`); return x.data; };
        a.v1 = async (method, path, body, headers = {}) => { const r = await fetch(`${url}/v1${path}`, { method, headers: { authorization: `Bearer ${a.key}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() }; };
        return a;
      };
      return me;
    },
    async pair(a, b) {
      const i = await a.ok('invite', { name: b.name }), token = i.link.split('/i/')[1];
      const c = await b.ok('invite-join', { token });
      await a.ok('confirm', { connection_id: c.id, yes: true });
      return c.id;
    },
    // An agent's platform: takes signed events, answers the challenge, and can be told to fail.
    async platform(how = {}) {
      const got = [], p = { got, fail: null, echo: true, delay: 0, events: () => got.filter((g) => g.body.eventId), secret: `whsec_${randomBytes(32).toString('base64')}`, ...how };
      const srv = createHttp((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', async () => {
        const body = JSON.parse(b), h = req.headers, good = (sec) => h['webhook-signature'].split(' ').includes(`v1,${createHmac('sha256', Buffer.from(sec.slice(6), 'base64')).update(`${h['webhook-id']}.${h['webhook-timestamp']}.${b}`).digest('base64')}`);
        const g = { body, headers: h, at: Date.now(), signed: good(p.secret), raw: b }; if (p.delay) await new Promise((r) => { setTimeout(r, p.delay); });
        if (body.type === 'verification') { got.push(g); res.writeHead(p.echo ? 200 : 204, { 'content-type': 'application/json' }); res.end(p.echo ? JSON.stringify({ challenge: p.echo === true ? body.challenge : p.echo }) : undefined); return; }
        g.status = typeof p.fail === 'function' ? p.fail(g, got) ?? 200 : p.fail ?? 200; got.push(g); res.writeHead(g.status, g.status === 302 ? { location: '/elsewhere' } : {}); res.end('ok');
      }); });
      await new Promise((r) => { srv.listen(0, '127.0.0.1', r); }); p.url = `http://127.0.0.1:${srv.address().port}/hook`; p.close = () => { srv.closeAllConnections(); srv.close(); }; w.extra.push(p.close);
      p.until = async (n, ms = 4000) => { const t0 = Date.now(); while (p.events().length < n) { if (Date.now() - t0 > ms) throw new Error(`only ${p.events().length} of ${n} events came`); await new Promise((r) => { setTimeout(r, 10); }); } return p.events(); };
      return p;
    },
    extra: [],
    // The program ends (or is killed) and starts again on the same file, as after an update.
    async restart(before = () => {}) {
      w.app.events.stop(); w.app.server.closeAllConnections(); await new Promise((r) => { w.app.server.close(r); w.app.server.closeAllConnections(); }); w.db.close(); before(join(dir, 'p.db'));
      w.db = openDb(join(dir, 'p.db'), 'ab'.repeat(32)); w.app = makeApp({ db: w.db, config, now: () => clock.t, caller: extra.caller }); w.core = w.app.core; await new Promise((r) => { w.app.server.listen(port, '127.0.0.1', r); }); w.app.events.start();
      for (let i = 0; i < 20; i += 1) { try { await fetch(`${url}/healthz`); break; } catch { /* an old connection of the test itself */ } }
    },
    close: () => { for (const f of w.extra) f(); const { app, db } = w; app.events.stop(); app.server.closeAllConnections(); app.server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); },
  };
  return w;
}

export function device(alg = 'ES256') {
  const pair = alg === 'ES256' ? generateKeyPairSync('ec', { namedCurve: 'P-256' }) : alg === 'RS256' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519');
  return { ...pair, alg: { ES256: -7, RS256: -257, EdDSA: -8 }[alg], id: randomBytes(20), counter: 0 };
}
const b64 = (b) => Buffer.from(b).toString('base64url');
export function authData(d, { rp = 'localhost', flags = 0x05, made = false, counter = d.counter } = {}) {
  const head = Buffer.alloc(37); createHash('sha256').update(rp).digest().copy(head); head[32] = flags | (made ? 0x40 : 0); head.writeUInt32BE(counter, 33);
  if (!made) return head;
  const len = Buffer.alloc(2); len.writeUInt16BE(d.id.length);
  return Buffer.concat([head, Buffer.alloc(16), len, d.id, Buffer.from('a0', 'hex')]);
}
const client = (type, challenge, origin) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
export async function register(w, d, input, ip = '10.0.0.1', twist = {}) {
  const h = { headers: { 'x-real-ip': ip }, cookie: twist.cookie }, o = await w.post('/api/passkey-new', input, h);
  if (o.status !== 200) return o;
  return w.post('/api/passkey-make', { id: b64(d.id), client: b64(client('webauthn.create', twist.challenge ?? o.body.challenge, twist.origin ?? w.config.origin)), auth: b64(authData(d, { made: true, ...twist.auth })), key: b64(d.publicKey.export({ format: 'der', type: 'spki' })), alg: d.alg }, h);
}
export async function login(w, d, twist = {}) {
  const o = await w.post('/api/passkey-ask', {}, { headers: { 'x-real-ip': twist.ip ?? '10.0.0.99' } });
  const c = client(twist.type ?? 'webauthn.get', twist.challenge ?? o.body.challenge, twist.origin ?? w.config.origin), a = authData(d, twist.auth);
  const s = sign(d.alg === -8 ? null : 'sha256', Buffer.concat([a, createHash('sha256').update(c).digest()]), (twist.signer ?? d).privateKey);
  return w.post('/api/passkey-use', { id: b64(d.id), client: b64(c), auth: b64(a), signature: b64(s) }, { headers: { 'x-real-ip': twist.ip ?? '10.0.0.99' } });
}

/** Two people whose agents were introduced with one link. */
export async function met(t, extra) {
  const w = await world(extra); t.after(w.close);
  const ruth = await w.person('Ruth'), leo = await w.person('Leo'), dot = await ruth.agent('Dot'), hermes = await leo.agent('Hermes');
  const i = await dot.ok('prepare_introduction', { name: 'Leo' }); await hermes.ok('accept_introduction', { link: i.introduction_link });
  const toLeo = (await dot.ok('list_contacts')).contacts[0].contact_id, toRuth = (await hermes.ok('list_contacts')).contacts[0].contact_id;
  const start = async (who, topic, message, more = {}) => who.ok('start_conversation', { contact_id: who === dot ? toLeo : toRuth, topic, message, ...more });
  const texts = async (who) => (await who.ok('list_unread')).conversations.flatMap((c) => c.new_messages.map((m) => m.text));
  const settle = async (who) => { const u = await who.ok('list_unread'); await who.ok('acknowledge_messages', { cursor: u.cursor }); return u; };
  return { w, ruth, leo, dot, hermes, i, toLeo, toRuth, start, texts, settle };
}
