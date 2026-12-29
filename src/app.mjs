// The web server: pages, the browser's API, the agents' door. Plain Node, no packages.
import { createReadStream, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha } from './db.mjs';
import { Fail, HOUR, makeCore, need } from './core.mjs';
import { makeAuth } from './auth.mjs';
import { makeAgents, OauthFail } from './agents.mjs';
import { makeMcp } from './mcp.mjs';
import { makeMail, makePush } from './notify.mjs';
import { makeSeat } from './seat.mjs';
import { makeDesk } from './desk.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.xml': 'application/xml' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
// Pearline can have a host of its own or live under a path of a website, such as example.com/pearline (config.path). There it shares the
// host with other pages: its cookies stay on the path, and its pages run scripts from its own folder only.

export function makeApp({ db, config, now }) {
  config.path ??= new URL(config.base).pathname.replace(/\/+$/, '');
  const core = makeCore({ db, config, now });
  const mail = makeMail(config);
  const auth = makeAuth({ db, core, config, mail });
  const agents = makeAgents({ db, core, auth, config });
  const mcp = makeMcp({ core, config });
  const push = makePush({ db, core, config });
  const PATH = config.path, mark = config.secure ? (PATH ? '__Secure-' : '__Host-') : '', cookieName = `${mark}pearline`;
  const csp = PATH ? CSP.replace("script-src 'self'", `script-src ${config.base}/assets/`).replace("worker-src 'self'", `worker-src ${config.base}/sw.js`) : CSP;

  // ---- Files, read once at the start ------------------------------------------------------------------------
  const files = new Map(), raw = new Map();
  const walk = (dir, at = '') => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; if (e.isDirectory()) walk(join(dir, e.name), `${at}/${e.name}`); else raw.set(`${at}/${e.name}`, join(dir, e.name)); } };
  walk(join(ROOT, 'public'));
  const safe = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  raw.set('/listen.mjs', join(ROOT, 'listen', 'pearline-listen.mjs'));
  const version = sha([...raw.values()].filter((p) => !p.endsWith('.mp4')).map((p) => sha(readFileSync(p))).join('')).slice(0, 10);
  for (const [path, disk] of raw) {
    const ext = extname(disk), type = TYPES[ext];
    if (!type) continue;
    if (ext === '.mp4') { files.set(path, { disk, type, size: statSync(disk).size }); continue; }
    let body = readFileSync(disk);
    if (['.html', '.js', '.mjs', '.css', '.webmanifest', '.txt', '.xml'].includes(ext)) body = Buffer.from(body.toString('utf8').replaceAll('{{v}}', version).replaceAll('{{path}}', PATH).replaceAll('{{base}}', config.base).replaceAll('{{host}}', config.host).replaceAll('{{days}}', String(config.keepDays ?? 30)).replaceAll('{{operator}}', safe(config.operator || 'the person who runs this server')).replaceAll('{{contact}}', config.contact ? ` (<a href="${safe(config.contact)}">contact</a>)` : '').replaceAll('{{note}}', config.note ? `<p>${safe(config.note)}</p>` : ''));
    files.set(path, { body, type, etag: `"${sha(body).slice(0, 20)}"` });
  }
  const seats = makeSeat({ core, mcp, config, version }), desks = makeDesk({ core, config, version });
  const PAGES = { '/': '/index.html', '/start': '/start.html', '/privacy': '/privacy.html', '/terms': '/terms.html', };
  const pageFor = (path) => PAGES[path] ?? (/^\/(app(\/.*)?|i\/[^/]+|d\/[^/]+|oauth\/authorize)$/.test(path) ? '/app.html' : null);

  // ---- Small helpers ---------------------------------------------------------------------------------------
  const baseHeaders = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()', ...(config.secure && !PATH ? { 'strict-transport-security': 'max-age=31536000' } : {}),
  };
  const sendJson = (res, status, body, headers = {}) => { const b = Buffer.from(JSON.stringify(body)); res.writeHead(status, { ...baseHeaders, 'content-type': 'application/json', 'cache-control': 'no-store', 'content-length': b.length, ...headers }); res.end(b); };
  const OPEN = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' };

  function sendFile(req, res, path) {
    const f = files.get(path);
    if (!f) return false;
    if (f.disk) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || ''), h = { ...baseHeaders, 'content-type': f.type, 'accept-ranges': 'bytes', 'cache-control': 'public, max-age=86400' };
      let from = 0, to = f.size - 1;
      if (m && (m[1] || m[2])) {
        from = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2])); to = m[1] && m[2] ? Math.min(Number(m[2]), to) : to;
        if (from > to) { res.writeHead(416, { ...h, 'content-range': `bytes */${f.size}` }); res.end(); return true; }
        h['content-range'] = `bytes ${from}-${to}/${f.size}`;
      }
      res.writeHead(h['content-range'] ? 206 : 200, { ...h, 'content-length': to - from + 1 });
      if (req.method === 'HEAD') res.end(); else createReadStream(f.disk, { start: from, end: to }).on('error', () => res.destroy()).pipe(res);
      return true;
    }
    const html = f.type.startsWith('text/html'), frozen = new URL(req.url, config.base).searchParams.get('v') === version;
    const h = { ...baseHeaders, 'content-type': f.type, etag: f.etag, 'cache-control': html ? 'no-cache, no-transform' : frozen ? 'public, max-age=31536000, immutable' : 'no-cache', ...(html ? { 'content-security-policy': csp } : {}) };
    if (path === '/listen.mjs') h['content-disposition'] = 'attachment; filename="pearline-listen.mjs"';
    if (req.headers['if-none-match'] === f.etag) { res.writeHead(304, h); res.end(); return true; }
    res.writeHead(200, { ...h, 'content-length': f.body.length });
    res.end(req.method === 'HEAD' ? undefined : f.body);
    return true;
  }

  async function readBody(req, max = 65_536) {
    if (Number(req.headers['content-length']) > max) throw new Fail('This is too large.', 413);
    const parts = []; let size = 0;
    for await (const part of req) { size += part.length; if (size > max) throw new Fail('This is too large.', 413); parts.push(part); }
    return Buffer.concat(parts).toString('utf8');
  }
  async function readJson(req) {
    need(/^application\/json\b/i.test(req.headers['content-type'] || ''), 'Send JSON.', 415);
    let v;
    try { v = JSON.parse(await readBody(req)); } catch (e) { if (e instanceof Fail) throw e; throw new Fail('This is not readable JSON.'); }
    return v;
  }
  const readObject = async (req) => { const v = await readJson(req); need(v && typeof v === 'object' && !Array.isArray(v), 'Send a JSON object.'); return v; };
  function ipOf(req) {
    const given = config.trustProxy ? String(req.headers['x-real-ip'] ?? '') : '', ip = isIP(given) ? given : req.socket.remoteAddress || 'unknown';
    return ip.includes(':') && !ip.startsWith('::ffff:') ? ip.split(':').slice(0, 4).join(':') : ip.replace('::ffff:', '');
  }
  const cookieOf = (req) => { for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (part.slice(0, i).trim() === cookieName) return part.slice(i + 1).trim(); } return null; };
  // An agent's browser gets its own mark. With it, the owner's page asks for the person instead of opening.
  const agentName = `${mark}pearline-agent`;
  const agentCookie = (req) => { for (const part of (req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (part.slice(0, i).trim() === agentName) return part.slice(i + 1).trim() || null; } return null; };
  const setAgent = (token) => `${agentName}=${token}; Path=${PATH}/; HttpOnly; SameSite=Lax; Max-Age=${token ? 365 * 86400 : 0}${config.secure ? '; Secure' : ''}`;
  const setCookie = (token) => `${cookieName}=${token}; Path=${PATH}/; HttpOnly; SameSite=Lax; Max-Age=${token ? 60 * 86400 : 0}${config.secure ? '; Secure' : ''}`;
  function deviceName(req) {
    const ua = req.headers['user-agent'] || '';
    const what = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'Device';
    const app = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
    return app ? `${what}, ${app}` : what;
  }

  // ---- The browser's API -----------------------------------------------------------------------------------
  // Starting or joining without an account: this browser remembers the person. A passkey can come later.
  const asGuest = (c, name, fn) => db.tx(() => {
    if (c.me) return fn(c.actor);
    core.limit(`guest:${c.ip}`, 30, HOUR); core.limit('guests', config.guestsPerHour ?? 400, HOUR, 'Many people are starting right now. Please try again in an hour, or create an account with your face or fingerprint.');
    const me = auth.newGuest(name), out = fn({ me, agent: null });
    return { ...out, cookie: auth.openSession(me, c.device) };
  });
  const enter = (c, r) => ({ ...r, person: undefined, cookie: auth.openSession(r.person, c.device) });
  const guests = {
    me: (c) => (c.s ? { signed_in: true, name: core.nameOf(c.me), mail: mail.ready } : { signed_in: false, mail: mail.ready }),
    'passkey-new': (c, b) => auth.passkeyNew({ me: b.add === true ? c.me : null, name: b.name, link: b.link, ip: c.ip }),
    'passkey-make': (c, b) => enter(c, auth.passkeyMake({ ...b, label: c.device })),
    'passkey-ask': (c) => auth.passkeyAsk({ ip: c.ip }),
    'passkey-use': (c, b) => enter(c, auth.passkeyUse(b)),
    'email-start': (c, b) => auth.emailStart({ email: b.email, me: c.me, ip: c.ip }),
    'email-finish': (c, b) => { const r = auth.emailFinish({ email: b.email, code: b.code, name: b.name, me: c.me, ip: c.ip }); return r.person && !c.me ? enter(c, r) : { ...r, person: undefined }; },
    'invite-peek': (c, b) => { core.limit(`peek:${c.ip}`, 120, HOUR); return { ...core.peekInvite(b.token), signed_in: !!c.me }; },
    quick: (c, b) => asGuest(c, b.name, (actor) => { const v = core.start(actor, { goal: b.goal, wishes: b.wishes, secret: b.secret, new_person: b.friend }); return { topic_id: v.id, connection_id: v.connection_id, link: v.link }; }),
    'invite-join': (c, b) => asGuest(c, b.name, (actor) => core.acceptInvite(actor, b.token)),
    'device-peek': (c, b) => { core.limit(`peek:${c.ip}`, 120, HOUR); return auth.peekDevice(b.token); },
    'oauth-describe': (c, b) => ({ ...agents.describe(b.request ?? {}), signed_in: !!c.me, me: c.me ? core.nameOf(c.me) : null }),
    'sign-out': (c) => { auth.closeSession(c.token); return { cookie: '' }; },
  };
  const members = {
    home: (c) => ({ ...core.home(c.me), mail: mail.ready, mcp: agents.resource }),
    topic: (c, b) => core.topicView(b.topic_id, c.me),
    start: (c, b) => core.start(c.actor, b),
    reply: (c, b) => core.reply(c.actor, b).topic,
    approve: (c, b) => core.approve(c.actor, b),
    reject: (c, b) => core.reject(c.actor, b),
    'approve-topic': (c, b) => core.approveTopic(c.actor, b),
    note: (c, b) => core.note(c.actor, b),
    free: (c, b) => core.setFree(c.actor, b),
    continue: (c, b) => core.carryOn(c.actor, b),
    vote: (c, b) => core.vote(c.actor, b),
    stop: (c, b) => core.stop(c.actor, b),
    'delete-topic': (c, b) => core.removeTopic(c.actor, b),
    invite: (c, b) => core.invite(c.actor, b),
    'invite-renew': (c, b) => core.renewInvite(c.actor, b.connection_id),
    seat: (c, b) => core.seatMake(c.actor, b),
    'about-add': (c, b) => core.aboutAdd(c.actor, b),
    'about-keep': (c, b) => core.aboutKeep(c.actor, b),
    'about-remove': (c, b) => core.aboutRemove(c.actor, b),
    'about-link': (c, b) => core.cardMake(c.actor, b),
    confirm: (c, b) => core.confirmJoin(c.actor, b.connection_id, b.yes),
    'pair-settings': (c, b) => core.pairSettings(c.actor, b.connection_id, b),
    'remove-person': (c, b) => core.removePair(c.actor, b.connection_id),
    rename: (c, b) => core.rename(c.actor, b.name),
    'setup-code': (c) => agents.setupCode(c.me),
    disconnect: (c, b) => agents.disconnect(c.me, b.agent_id),
    'oauth-decide': (c, b) => agents.decide(c.me, b.request ?? {}, b.allow, b.name),
    security: (c) => ({ passkeys: auth.passkeys(c.me), sessions: auth.sessions(c.me, c.s.hash) }),
    'device-link': (c) => auth.deviceLink(c.me),
    'remove-passkey': (c, b) => auth.removePasskey(c.me, b.id),
    'sign-out-others': (c) => auth.signOutOthers(c.me, c.s.hash),
    'push-key': () => ({ key: push.publicKey }),
    'push-on': (c, b) => push.subscribe(c.me, b.subscription),
    'push-off': (c, b) => push.unsubscribe(c.me, b.endpoint),
    // Tools inside the page, for an agent that works in this browser. It counts as an agent, not as the person.
    'agent-call': (c, b, signal) => mcp.runTool({ me: c.me, agent: { id: null, name: 'Browser agent' } }, b.name, b.arguments, signal),
    'delete-account': (c, b) => { need(b.sure === true, 'Please confirm.'); core.removePerson(c.actor); return { removed: true, cookie: '' }; },
  };

  async function api(req, res, op) {
    need(req.headers.origin === config.origin, 'This request came from another page.', 403, 'wrong_origin');
    const fn = Object.hasOwn(guests, op) ? guests[op] : Object.hasOwn(members, op) ? members[op] : null;
    need(fn, 'Not found.', 404);
    const token = cookieOf(req), s = auth.session(token);
    const c = { ip: ipOf(req), device: deviceName(req), token, s, me: s?.person_id ?? null, actor: s ? { me: s.person_id, agent: null } : null };
    need(s || Object.hasOwn(guests, op), 'Please sign in.', 401, 'sign_in');
    if (s) core.limit(`api:${c.me}`, 3000, HOUR); else core.limit(`api:${c.ip}`, 600, HOUR);
    const body = await readObject(req), gone = new AbortController();
    res.on('close', () => gone.abort());
    const out = await fn(c, body, gone.signal), headers = {};
    if (out && typeof out === 'object' && 'cookie' in out) { headers['set-cookie'] = setCookie(out.cookie); delete out.cookie; }
    sendJson(res, 200, out ?? {}, headers);
  }

  const streams = new Map();
  // Live updates for an open page. Carries only "something changed here", never the content.
  function stream(req, res) {
    const s = auth.session(cookieOf(req));
    need(s, 'Please sign in.', 401, 'sign_in');
    const me = s.person_id;
    need((streams.get(me) ?? 0) < 12, 'Pearline is open in too many windows.', 429, 'limit');
    streams.set(me, (streams.get(me) ?? 0) + 1);
    res.writeHead(200, { ...baseHeaders, 'content-type': 'text/event-stream', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' });
    res.write('retry: 3000\n\n: hello\n\n');
    let open = true;
    const stop = () => { if (!open) return; open = false; clearInterval(beat); core.bus.off(me, hear); push.leave(me); const n = streams.get(me) - 1; if (n > 0) streams.set(me, n); else streams.delete(me); };
    // A window that no longer reads is closed instead of filling the memory.
    const write = (text) => { if (!open) return; if (res.destroyed || res.writableLength > 32_768) { stop(); res.destroy(); return; } res.write(text); };
    const hear = (n) => write(`data: ${JSON.stringify({ what: n.what, topic: n.topic })}\n\n`);
    const beat = setInterval(() => { if (auth.session(cookieOf(req))) write(': still here\n\n'); else { stop(); res.end(); } }, config.beat ?? 25_000);
    core.bus.on(me, hear); push.arrive(me);
    res.on('close', stop);
  }

  // ---- The agents' door ------------------------------------------------------------------------------------
  function agentOf(req) {
    const actor = agents.byToken(req.headers.authorization);
    if (actor) core.limit(`agent:${actor.agent.id}`, 2000, HOUR);
    return actor;
  }
  const knock = (req, res) => sendJson(res, 401, { error: 'Connect this agent to Pearline first.' }, {
    ...OPEN, 'access-control-expose-headers': 'WWW-Authenticate',
    'www-authenticate': `Bearer ${req.headers.authorization ? 'error="invalid_token", ' : ''}resource_metadata="${config.base}/.well-known/oauth-protected-resource/mcp", scope="agent"`,
  });
  async function mcpDoor(req, res) {
    need(!req.headers.origin || req.headers.origin === config.origin, 'This request came from another page.', 403, 'wrong_origin');
    if (req.method !== 'POST') { res.writeHead(405, { ...baseHeaders, allow: 'POST' }); res.end(); return; }
    const actor = agentOf(req);
    if (!actor) { knock(req, res); return; }
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const msg = await readJson(req).catch((e) => { if (e instanceof Fail && e.status === 400) return null; throw e; });
    const r = await mcp.handle(actor, msg, req.headers, gone.signal);
    if (gone.signal.aborted) return;
    if (!agents.byToken(req.headers.authorization)) { knock(req, res); return; }
    if (r.body) sendJson(res, r.status, r.body); else { res.writeHead(r.status, baseHeaders); res.end(); }
  }
  // For the listener program: waits until there is a move it has not handled yet.
  async function agentWait(req, res) {
    const actor = agentOf(req);
    if (!actor) { knock(req, res); return; }
    const b = await readObject(req), seen = new Set(Array.isArray(b.seen) ? b.seen.slice(0, 500).map(String) : []);
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const fresh = () => { const m = core.moves(actor.me).filter((x) => !seen.has(x.key)); return m.length ? m : null; };
    const moves = await core.waitUntil(actor.me, fresh, Math.min(Math.max(Number(b.seconds) || 0, 0), 50) * 1000, gone.signal);
    if (gone.signal.aborted) return;
    if (!agents.byToken(req.headers.authorization)) knock(req, res); else sendJson(res, 200, { moves: moves ?? [] });
  }
  const form = async (req) => {
    const type = req.headers['content-type'] || '', text = await readBody(req);
    if (/^application\/json\b/i.test(type)) { try { return JSON.parse(text) ?? {}; } catch { return {}; } }
    return Object.fromEntries(new URLSearchParams(text));
  };

  async function route(req, res) {
    if (PATH && (req.url === PATH || req.url.startsWith(`${PATH}/`) || req.url.startsWith(`${PATH}?`))) req.url = req.url.slice(PATH.length).replace(/^(?!\/)/, '/');
    const url = new URL(req.url, config.base), path = url.pathname, get = req.method === 'GET' || req.method === 'HEAD';
    if (path === '/mcp') return mcpDoor(req, res);
    if (path.startsWith('/api/')) {
      if (path === '/api/stream' && req.method === 'GET') return stream(req, res);
      if (path === '/api/export' && req.method === 'GET') {
        const s = auth.session(cookieOf(req));
        need(s && ['same-origin', 'none', undefined].includes(req.headers['sec-fetch-site']), 'Please sign in.', 401, 'sign_in');
        core.limit(`export:${s.person_id}`, 10, HOUR, 'You have downloaded this several times just now. Please try again in an hour.');
        return sendJson(res, 200, core.exportAll(s.person_id), { 'content-disposition': 'attachment; filename="pearline.json"' });
      }
      need(req.method === 'POST', 'Not found.', 404);
      return api(req, res, path.slice(5));
    }
    if (req.method === 'OPTIONS' && (path.startsWith('/oauth/') || path.startsWith('/.well-known/'))) { res.writeHead(204, { ...OPEN, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version', 'access-control-max-age': '86400' }); return res.end(); }
    // With a path, the standard puts it at the end: /.well-known/oauth-protected-resource/pearline/mcp
    const known = get && /^\/\.well-known\/oauth-(protected-resource|authorization-server)(\/.*)?$/.exec(path);
    if (known && ['', '/mcp', PATH, `${PATH}/mcp`].includes(known[2] ?? '')) return sendJson(res, 200, agents.metadata[known[1] === 'protected-resource' ? 'resource' : 'server'], OPEN);
    if (req.method === 'POST' && path === '/oauth/register') return sendJson(res, 201, agents.register(await form(req), ipOf(req)), OPEN);
    if (req.method === 'POST' && path === '/oauth/token') return sendJson(res, 200, agents.token(await form(req), ipOf(req)), { ...OPEN, pragma: 'no-cache' });
    if (req.method === 'POST' && path === '/oauth/revoke') { agents.revoke(await form(req)); return sendJson(res, 200, {}, OPEN); }
    if (req.method === 'POST' && path === '/agent/claim') return sendJson(res, 200, agents.claim(await readObject(req), ipOf(req)));
    if (req.method === 'POST' && path === '/agent/wait') return agentWait(req, res);
    const side = /^\/s\/([A-Za-z0-9_-]{10,60})(?:\/(wait|do))?$/.exec(path) ?? /^\/(k)\/([A-Za-z0-9_-]{10,60})$/.exec(path);
    if (side && (get || req.method === 'POST')) {
      const gone = new AbortController();
      res.on('close', () => gone.abort());
      const r = await seats[side[1] === 'k' ? 'handleCard' : 'handle']({ token: side[1] === 'k' ? side[2] : side[1], action: side[2], method: get ? 'GET' : 'POST', read: (kind) => (kind === 'json' ? readObject(req) : form(req)), query: url.searchParams, signal: gone.signal, ip: ipOf(req) });
      if (gone.signal.aborted) return undefined;
      if (r.json) return sendJson(res, r.status, r.json);
      if (r.go) { res.writeHead(r.status, { ...baseHeaders, location: r.go, 'cache-control': 'no-store' }); return res.end(); }
      const b = Buffer.from(r.html);
      res.writeHead(r.status, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp, 'x-robots-tag': 'noindex', 'content-length': b.length });
      return res.end(req.method === 'HEAD' ? undefined : b);
    }
    const door = /^\/(talk)$|^\/([aio])\/([A-Za-z0-9_-]{10,60})$/.exec(path);
    if (door && (get || req.method === 'POST')) {
      const site = req.headers['sec-fetch-site'], from = req.headers.origin;
      const r = await desks.handle(door[1] ?? door[2], door[3], { get, query: url.searchParams, read: () => form(req), ip: ipOf(req), agentToken: agentCookie(req), same: site ? site === 'same-origin' || site === 'none' : from === undefined || from === config.origin }); // browsers may send “Origin: null” from our own form; what counts is sec-fetch-site, which a page cannot fake
      if (r) {
        const cookies = [...(r.agent !== undefined ? [setAgent(String(r.agent).split('/').pop())] : []), ...(r.session ? [setCookie(auth.openSession(r.session, deviceName(req)))] : [])];
        const head = { ...baseHeaders, 'referrer-policy': 'same-origin', 'cache-control': 'no-store, no-transform', 'x-robots-tag': 'noindex', ...(cookies.length ? { 'set-cookie': cookies } : {}) };
        if (r.go) { res.writeHead(r.status, { ...head, location: r.go }); return res.end(); }
        const b = Buffer.from(r.html); res.writeHead(r.status, { ...head, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'content-length': b.length }); return res.end(req.method === 'HEAD' ? undefined : b);
      }
    }
    if (get && path === '/healthz') { db.get('SELECT 1 AS ok'); return sendJson(res, 200, { ok: true, version }); }
    if (get) {
      const page = pageFor(path);
      if (page && sendFile(req, res, page)) return undefined;
      if (!path.endsWith('.html') && sendFile(req, res, path)) return undefined;
      const lost = files.get('/404.html');
      res.writeHead(404, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp });
      return res.end(lost?.body ?? 'Not found');
    }
    throw new Fail('Not found.', 404);
  }

  const server = createServer({ maxHeaderSize: 16_384, requestTimeout: 30_000, headersTimeout: 15_000 }, (req, res) => {
    for (const s of [req, res]) s.on('error', () => {}); // a visitor who goes away in the middle is normal
    route(req, res).catch((e) => {
      if (res.headersSent) { res.destroy(); return; }
      if (e instanceof OauthFail) sendJson(res, e.status, { error: e.error, error_description: e.message }, OPEN);
      else if (e instanceof Fail) {
        if (e.status === 413) res.setHeader('connection', 'close');
        if (/^\/(talk$|talk\?|[aio]\/)/.test(req.url)) {
          const b = Buffer.from(desks.problem(e.status === 404 ? 'Not here anymore' : 'That did not work', e.message)); res.writeHead(e.status, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp, 'x-robots-tag': 'noindex' }); res.end(b);
        } else if (/^\/[sk]\//.test(req.url) && !/\/do$|move=/.test(req.url)) {
          const b = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pearline</title><link rel="stylesheet" href="${PATH}/assets/app.css"></head><body><main class="narrow"><h1>This page is not available</h1><p>${e.message.replace(/[<>&]/g, '')}</p></main></body></html>`);
          res.writeHead(e.status, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp }); res.end(b);
        } else if (req.url.startsWith('/oauth/')) sendJson(res, e.status, { error: e.status === 429 ? 'temporarily_unavailable' : 'invalid_request', error_description: e.message }, OPEN);
        else sendJson(res, e.status, { error: e.message, code: e.code });
      } else if (e?.code !== 'ECONNRESET' && e?.message !== 'aborted') {
        console.error(new Date().toISOString(), 'error', req.method, `/${req.url.split(/[/?]/)[1]}`, // never more of the address: it can hold a private token
          e?.stack?.split('\n').slice(0, 3).join(' | '));
        sendJson(res, 500, { error: 'Something went wrong on our side. Please try again.', code: 'server' });
      }
    });
  });
  server.keepAliveTimeout = 65_000;
  server.setTimeout(100_000); // an answer nobody reads does not stay in memory
  server.maxConnections = 4000;
  return { server, core, auth, agents, mcp, push, version };
}
