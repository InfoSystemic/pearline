// A whole Pearline in memory, a clock that can be moved, and people with (simulated) passkeys.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.mjs';
import { makeApp } from '../src/app.mjs';

// PEARLINE_PATH=/pearline runs every test on a Pearline that lives under a path of a website. In the tests, addresses are written without it.
export const PATH = process.env.PEARLINE_PATH ?? '';
export const strip = (u) => { const x = new URL(u, 'http://x'); return (PATH && x.pathname.startsWith(PATH) ? x.pathname.slice(PATH.length) || '/' : x.pathname) + x.search; };

export async function world(extra = {}, PATH_ = PATH) {
  const dir = mkdtempSync(join(tmpdir(), 'pearline-test-')), clock = { t: Date.UTC(2027, 0, 4, 12) };
  const db = openDb(join(dir, 'p.db'), 'ab'.repeat(32));
  // The server needs to know its own address from the start, so pick a free port first.
  const port = await new Promise((r) => { const probe = createServer(); probe.listen(0, '127.0.0.1', () => { const n = probe.address().port; probe.close(() => r(n)); }); });
  const origin = `http://localhost:${port}`, base = origin + PATH_;
  const config = { base, origin, host: `localhost:${port}`, rpId: 'localhost', secure: false, trustProxy: true, maxPeople: 500, keepDays: 30, contact: 'https://example.com', mailDir: join(dir, 'mail'), smtp: null, ...extra };
  const app = makeApp({ db, config, now: () => clock.t });
  await new Promise((r) => app.server.listen(port, '127.0.0.1', r));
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
        a.call = async (tool, input) => { const r = await a.rpc('tools/call', { name: tool, arguments: input }); return { text: r.body.result?.content[0].text, bad: r.body.result?.isError, r }; };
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
    close: () => { app.server.closeAllConnections(); app.server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); },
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
