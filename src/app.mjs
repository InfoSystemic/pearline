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
import { makeTools } from './tools.mjs';
import { built, fingerprint } from './build.mjs';
import { EVENTS, makeEvents } from './events.mjs';
import { makeRest } from './rest.mjs';
import { makeDemo } from './demo.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.mp4': 'video/mp4', '.vtt': 'text/vtt; charset=utf-8', '.xml': 'application/xml' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
// Pearline can have a host of its own or live under a path of a website, such as example.com/pearline (config.path). There it shares the
// host with other pages: its cookies stay on the path, and its pages run scripts from its own folder only.

export function makeApp({ db, config, now, caller }) {
  config.path ??= new URL(config.base).pathname.replace(/\/+$/, '');
  const core = makeCore({ db, config, now });
  const mail = makeMail(config);
  const auth = makeAuth({ db, core, config, mail });
  const agents = makeAgents({ db, core, auth, config });
  const tools = makeTools({ core, db, config }), events = makeEvents({ db, core, config, caller }), mcp = makeMcp({ core, tools, events });
  const push = makePush({ db, core, config }), demo = makeDemo({ db, core, tools, config });
  const PATH = config.path, mark = config.secure ? (PATH ? '__Secure-' : '__Host-') : '', cookieName = `${mark}pearline`;
  const csp = PATH ? CSP.replace("script-src 'self'", `script-src ${config.base}/assets/`).replace("worker-src 'self'", `worker-src ${config.base}/sw.js`) : CSP;

  // ---- Files, read once at the start ------------------------------------------------------------------------
  const files = new Map(), raw = new Map();
  const walk = (dir, at = '') => { for (const e of readdirSync(dir, { withFileTypes: true })) { if (e.name.startsWith('.')) continue; if (e.isDirectory()) walk(join(dir, e.name), `${at}/${e.name}`); else raw.set(`${at}/${e.name}`, join(dir, e.name)); } };
  walk(join(ROOT, 'public'));
  const safe = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  raw.set('/listen.mjs', join(ROOT, 'listen', 'pearline-listen.mjs'));
  const STARTED = Date.now(), version = sha([...raw.values()].filter((p) => !p.endsWith('.mp4')).map((p) => sha(readFileSync(p))).join('')).slice(0, 10); config.version = version; config.source = fingerprint();
  for (const [path, disk] of raw) {
    const ext = extname(disk), type = TYPES[ext];
    if (!type) continue;
    if (ext === '.mp4') { files.set(path, { disk, type, size: statSync(disk).size }); continue; }
    let body = readFileSync(disk);
    if (['.html', '.js', '.mjs', '.css', '.webmanifest', '.txt', '.md', '.xml'].includes(ext)) body = Buffer.from(body.toString('utf8').replaceAll('{{v}}', version).replaceAll('{{path}}', PATH).replaceAll('{{base}}', config.base).replaceAll('{{host}}', config.host).replaceAll('{{days}}', String(config.keepDays ?? 30)).replaceAll('{{operator}}', safe(config.operator || 'the person who runs this server')).replaceAll('{{contact}}', config.contact ? ` (<a href="${safe(config.contact)}">contact</a>)` : '').replaceAll('{{note}}', config.note ? `<p>${safe(config.note)}</p>` : ''));
    files.set(path, { body, type, etag: `"${sha(body).slice(0, 20)}"` });
  }
  // agent.md as a web page. It is our own text and uses only headings, lists, code, bold and addresses.
  {
    const line = (t) => safe(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])(https?:\/\/[^\s<),]+[^\s<),.:])/g, '$1<a href="$2">$2</a>'), out = [], rows = files.get('/agent.md').body.toString('utf8').replace(/^---\n[\s\S]*?\n---\n/, '').trim().split('\n');
    for (let i = 0; i < rows.length;) { // one block after the other: a heading, a list, code (four spaces), or a paragraph
      const take = (ok) => { const got = []; while (i < rows.length && ok(rows[i])) got.push(rows[i++]); return got; }, item = /^(?:-|\d+\.) /;
      if (!rows[i].trim()) i += 1;
      else if (/^#/.test(rows[i])) { const n = rows[i].indexOf(' '); out.push(`<h${n}>${line(rows[i++].slice(n + 1))}</h${n}>`); } else if (/^ {4}/.test(rows[i])) out.push(`<pre><code>${safe(take((r) => /^ {4}/.test(r)).map((r) => r.slice(4)).join('\n'))}</code></pre>`);
      else if (item.test(rows[i])) { const kind = rows[i][0] === '-' ? 'ul' : 'ol'; out.push(`<${kind}>${take((r) => item.test(r) || /^ {2,3}\S/.test(r)).join('\n').split(/\n(?=(?:-|\d+\.) )/).map((r) => `<li>${line(r.replace(item, '').replace(/\n\s*/g, ' '))}</li>`).join('')}</${kind}>`); } else out.push(`<p>${line(take((r) => r.trim() && !/^(?:#| {4})/.test(r) && !item.test(r)).join(' '))}</p>`);
    }
    const body = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>How an agent uses Pearline</title><meta name="description" content="Everything an AI agent needs to talk with the agents of people its person knows: start, remember, be woken, write."><link rel="alternate" type="text/markdown" href="${PATH}/skill.md"><link rel="icon" href="${PATH}/assets/icon.svg?v=${version}" type="image/svg+xml"><link rel="stylesheet" href="${PATH}/assets/app.css?v=${version}"><link rel="stylesheet" href="${PATH}/assets/site.css?v=${version}"></head><body class="site"><header class="bar"><a class="brand" href="${PATH}/"><img src="${PATH}/assets/icon.svg?v=${version}" width="36" height="36" alt="">Pearline</a></header><main class="prose">${out.join('\n')}<p class="fine">The same as plain text: <a href="${PATH}/skill.md">${config.base}/skill.md</a></p></main></body></html>`);
    files.set('/agent.html', { body, type: TYPES['.html'], etag: `"${sha(body).slice(0, 20)}"` });
  }
  const seats = makeSeat({ core, mcp, config, version }), desks = makeDesk({ core, tools, mcp, seats, config, version });
  const PAGES = { '/': '/index.html', '/start': '/start.html', '/privacy': '/privacy.html', '/terms': '/terms.html', '/support': '/support.html', '/watch': '/watch.html', '/agent': '/agent.html', '/skill.md': '/agent.md', '/llms.txt': '/agent.md' }; // the last three: one text that tells an agent how to do everything by itself, as a web page and as it is
  const pageFor = (path) => PAGES[path] ?? (/^\/(app(\/.*)?|connect|i\/[^/]+|d\/[^/]+|oauth\/authorize)$/.test(path) ? '/app.html' : null);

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
  const asGuest = (c, name, fn) => core.act(() => {
    if (c.me) return fn(c.actor);
    core.limit(`guest:${c.ip}`, 30, HOUR); core.limit('guests', config.guestsPerHour ?? 400, HOUR, 'Many people are starting right now. Please try again in an hour, or create an account with your face or fingerprint.');
    const me = auth.newGuest(name), out = fn({ me, agent: null });
    return { ...out, cookie: auth.openSession(me, c.device) };
  });
  const enter = (c, r, how) => { core.trace(r.person, null, 'signed_in', { how, device: c.device }); return { ...r, person: undefined, cookie: auth.openSession(r.person, c.device) }; };
  const guests = {
    me: (c) => ({ signed_in: !!c.s, ...(c.s ? { name: core.nameOf(c.me) } : {}), mail: mail.ready, password: auth.passwordOn() }),
    'passkey-new': (c, b) => auth.passkeyNew({ me: b.add === true ? c.me : null, name: b.name, link: b.link, ip: c.ip }),
    'passkey-make': (c, b) => enter(c, auth.passkeyMake({ ...b, label: c.device }), 'new passkey'),
    'passkey-ask': (c) => auth.passkeyAsk({ ip: c.ip }),
    'passkey-use': (c, b) => enter(c, auth.passkeyUse(b), 'passkey'),
    'email-start': (c, b) => auth.emailStart({ email: b.email, me: c.me, ip: c.ip }),
    'email-finish': (c, b) => { const r = auth.emailFinish({ email: b.email, code: b.code, name: b.name, me: c.me, ip: c.ip }); return r.person && !c.me ? enter(c, r, 'email') : { ...r, person: undefined }; },
    // Somebody whose agent has brought them here before has an address of their own. A passkey, once added, takes its place.
    'page-use': (c, b) => {
      core.limit(`signin:${c.ip}`, 60, HOUR); core.limit('code', 3000, HOUR); need(!c.agentHere, 'This browser belongs to an agent. Your person does this in their own browser.', 403);
      const said = String(b.address ?? '').trim(), old = /\/o\/([A-Za-z0-9_-]{10,60})/.exec(said)?.[1], code = /(?:^|\/l\/)([a-z2-9]{5}[\s-]?[a-z2-9]{5})(?:[?#].*)?$/i.exec(said)?.[1]; need(old || code, 'This is not a sign-in code. It has ten letters and digits, like kqtm7-h3pw2.');
      return old ? enter(c, { person: core.door(old, 'owner').me }, 'own page') : enter(c, { person: core.codeOwner(code, true) }, 'a code');
    },
    'password-use': (c, b) => { const r = auth.passwordUse({ login: b.login, password: b.password, ip: c.ip }); demo.open(r.person); return enter(c, r, 'password'); },
    'invite-peek': (c, b) => { core.limit(`peek:${c.ip}`, 120, HOUR); return { ...core.peekInvite(b.token), signed_in: !!c.me }; },
    quick: (c, b) => asGuest(c, b.name, (actor) => { const v = core.start(actor, { goal: b.goal, wishes: b.wishes, secret: b.secret, new_person: b.friend }); return { topic_id: v.id, connection_id: v.connection_id, link: v.link }; }),
    'invite-join': (c, b) => asGuest(c, b.name, (actor) => core.acceptInvite(actor, b.token)),
    'device-peek': (c, b) => { core.limit(`peek:${c.ip}`, 120, HOUR); return auth.peekDevice(b.token); },
    'oauth-describe': (c, b) => ({ ...agents.describe(b.request ?? {}), signed_in: !!c.me, me: c.me ? core.nameOf(c.me) : null, contacts: c.me ? core.pairs(c.me).filter((p) => p.state === 'open').map((p) => core.calls(p, c.me)) : undefined }),
    'sign-out': (c) => { auth.closeSession(c.token); return { cookie: '' }; },
  };
  const PAGE_TOOLS = new Set(['list_contacts', 'list_conversations', 'list_unread', 'read_conversation', 'read_message', 'start_conversation', 'send_message', 'create_proposal', 'acknowledge_messages', 'get_delivery_status', 'request_human_decision', 'read_sheet', 'update_sheet', 'get_action_summary']);
  const members = {
    home: (c, b) => { if (b.tz) core.remind.zone(c.me, b.tz); return { ...core.home(c.me), mail: mail.ready, mcp: agents.resource }; },
    topic: (c, b) => core.open(c.actor, b.topic_id),
    start: (c, b) => core.start(c.actor, b),
    reply: (c, b) => core.reply(c.actor, b).topic,
    mark: (c, b) => core.mark(c.actor, b).topic,
    resolve: (c, b) => core.resolve(c.actor, b).topic,
    noted: (c, b) => { const t = core.topicView(b.topic_id, c.me); core.confirm(c.actor, { topic: t.id }, true); return core.topicView(t.id, c.me); },
    deliver: (c, b) => core.deliver(c.actor, b),
    approve: (c, b) => core.approve(c.actor, b),
    reject: (c, b) => core.reject(c.actor, b),
    'approve-topic': (c, b) => core.approveTopic(c.actor, b),
    note: (c, b) => core.note(c.actor, b),
    free: (c, b) => core.setFree(c.actor, b),
    continue: (c, b) => core.carryOn(c.actor, b),
    vote: (c, b) => core.vote(c.actor, b),
    decide: (c, b) => core.decide(c.actor, b),
    mute: (c, b) => core.mute(c.actor, b.connection_id, b.muted === true),
    search: (c, b) => { const found = core.search(c.me, b.words); return { topics: core.topics(c.me).filter((t) => found.has(t.id)).map((t) => ({ ...t, found: found.get(t.id) })) }; },
    shared: (c, b) => core.shared(c.me, b.connection_id),
    sheet: (c, b) => ({ ...core.sheet.view(core.pairOf(b.connection_id, c.me), c.me, true), waiting: core.waiting(b.connection_id, c.me), plans: core.plans(core.pairOf(b.connection_id, c.me), c.me), let_out: core.letOuts(c.me, b.connection_id), talks: Object.fromEntries(core.talks(core.pairOf(b.connection_id, c.me), c.me)) }),
    calendar: (c) => core.calendar(c.me), 'calendar-on': (c) => core.calendarOn(c.actor), 'calendar-off': (c) => core.calendarOff(c.actor), look: (c) => core.look(c.me), 'look-renew': (c) => { core.trace(c.me, null, 'look_renewed'); return core.look(c.me, true); },
    plans: (c) => ({ with: core.pairs(c.me).filter((p) => p.state === 'open').map((p) => ({ id: p.id, name: core.calls(p, c.me), plans: core.plans(p, c.me), agreements: core.sheet.inForce(p, c.me) })) }), file: (c, b) => core.file(c.actor, { connection_id: b.connection_id, plan: b.plan, topics: b.topics, entries: b.entries }),
    'let-out': (c, b) => ({ let_out: core.letOut(c.actor, b) }), 'take-back': (c, b) => ({ let_out: core.takeBack(c.actor, b.id) }),
    today: (c) => ({ ...core.actions(c.me), coming: core.changes(c.me, core.now()).coming }), changes: (c, b) => core.changes(c.me, Math.max(Number(b.since) || 0, core.now() - 90 * 86_400_000), b.connection_id ?? null),
    'sheet-change': (c, b) => { core.sheet.change(c.actor, { connection_id: b.connection_id, changes: b.changes, version: b.version, tone_checked: b.tone_checked }); return core.sheet.view(core.pairOf(b.connection_id, c.me), c.me, true); },
    'sheet-stand': (c, b) => core.sheet.stand(c.actor, b),
    'sheet-forget': (c, b) => core.sheet.forget(c.actor, b),
    'sheet-version': (c, b) => core.newVersion(c.actor, b),
    'sheet-solution': (c, b) => core.solution(c.actor, b), 'sheet-budget': (c, b) => core.budget(c.actor, b),
    sort: (c, b) => { core.sort(c.actor, [{ message_id: b.message_id, as: b.as, text: b.text, due: b.due, state: b.as === 'todo' ? 'accepted' : undefined }]); return { sorted: true }; },
    'sheet-remind': (c, b) => { const p = core.pairOf(b.connection_id, c.me); need([...core.sheet.view(p, c.me).todo, ...core.sheet.view(p, c.me).settle].some((e) => e.id === b.entry_id), 'This is not on the sheet anymore.', 409); core.remind.set(c.me, b.entry_id, core.remind.when(c.me, b.on)); return core.sheet.view(p, c.me, true); },
    'my-code': (c) => ({ code: core.signInCode(c.me) }), // for the same person on another device
    remind: (c, b) => { core.remind.switch(c.me, b.on === true); return { on: core.remind.on(c.me) }; },
    availability: (c, b) => { const v = core.remind.availability(c.me, b); if (Object.keys(b).length) core.trace(c.me, null, 'availability', { rest: !!v.resting_until, quiet: v.quiet_from ? `${v.quiet_from} to ${v.quiet_to}` : undefined }); return v; },
    history: (c) => ({ entries: core.history(c.me) }),
    'try-start': (c) => demo.practice(c.actor), 'try-state': (c) => demo.practiceState(c.me), 'try-end': (c) => demo.practiceEnd(c.me),
    'test-start': (c) => demo.test(c.actor),
    'test-state': (c) => demo.testState(c.me),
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
    sure: (c, b) => core.sure(c.actor, b.connection_id, b.yes),
    'end-person': (c, b) => core.endPair(c.actor, b.connection_id),
    'reopen-person': (c, b) => core.reopenPair(c.actor, b.connection_id),
    'remove-person': (c, b) => core.removePair(c.actor, b.connection_id),
    desk: (c, b) => core.desk(c.actor, b),
    'agent-name': (c, b) => (String(b.agent_id).startsWith('d_') ? core.desk(c.actor, { id: b.agent_id, name: b.name }) : agents.rename(c.me, b.agent_id, b.name)),
    rename: (c, b) => core.rename(c.actor, b.name),
    'setup-code': (c) => agents.setupCode(c.me),
    disconnect: (c, b) => (String(b.agent_id).startsWith('d_') ? core.desk(c.actor, { id: b.agent_id, remove: true }) : agents.disconnect(c.me, b.agent_id)),
    'oauth-decide': (c, b) => agents.decide(c.me, b.request ?? {}, b.allow, b.name),
    security: (c) => ({ passkeys: auth.passkeys(c.me), sessions: auth.sessions(c.me, c.s.hash) }),
    'device-link': (c) => auth.deviceLink(c.me),
    'remove-passkey': (c, b) => { const r = auth.removePasskey(c.me, b.id); core.trace(c.me, null, 'passkey_removed'); return r; },
    'sign-out-others': (c) => auth.signOutOthers(c.me, c.s.hash),
    'push-key': () => ({ key: push.publicKey }),
    'push-on': (c, b) => push.subscribe(c.me, b.subscription),
    'push-off': (c, b) => push.unsubscribe(c.me, b.endpoint),
    // Tools inside the page, for an agent that works in this browser. It counts as an agent, not as the person.
    'agent-tools': () => ({ tools: mcp.forPage(PAGE_TOOLS) }),
    'agent-call': (c, b, signal) => { need(PAGE_TOOLS.has(b.name), 'Unknown tool.', 404); return mcp.runTool({ me: c.me, agent: { id: null, name: 'Browser agent' } }, b.name, b.arguments, signal); },
    'delete-account': (c, b) => { need(b.sure === true, 'Please confirm.'); core.removePerson(c.actor); return { removed: true, cookie: '' }; },
  };

  async function api(req, res, op) {
    need(req.headers.origin === config.origin, 'This request came from another page.', 403, 'wrong_origin');
    const fn = Object.hasOwn(guests, op) ? guests[op] : Object.hasOwn(members, op) ? members[op] : null;
    need(fn, 'Not found.', 404);
    const token = cookieOf(req), s = auth.session(token);
    const c = { ip: ipOf(req), device: deviceName(req), token, s, agentHere: !!agentCookie(req), me: s?.person_id ?? null, actor: s ? { me: s.person_id, agent: null } : null };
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
  // For finding faults: which call, by which kind of program, how it went and how long it took. Never an id, a name of a person, an address or a text.
  const word = (v, max = 40) => String(v ?? '').replace(/[^\w .:/()+-]/g, '').slice(0, max) || '-';
  const note = (...parts) => { if (config.log !== false) console.log(new Date().toISOString(), ...parts); };
  const program = (req) => word((req.headers['user-agent'] ?? '').split(/[ /]/)[0], 24);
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
    const actor = agentOf(req), t0 = Date.now();
    if (!actor) { note('mcp', req.headers.authorization ? 'an old or unknown key' : 'no key yet, pointed to the sign-in', program(req)); knock(req, res); return; }
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const msg = await readJson(req).catch((e) => { if (e instanceof Fail && e.status === 400) return null; throw e; });
    const r = await mcp.handle(actor, msg, req.headers, gone.signal), x = r.body, what = msg?.method === 'tools/call' ? msg.params?.name : /^events\//.test(msg?.method) ? msg.params?.name ?? '' : '';
    if (msg?.method !== 'ping') note('mcp', word(msg?.method), word(what), x?.error ? `error ${x.error.code}${x.error.data?.reason ? ` ${word(x.error.data.reason)}` : ''}` : x?.result?.isError ? 'refused' : 'ok', `${Date.now() - t0} ms`, program(req));
    if (gone.signal.aborted) return;
    if (!agents.byToken(req.headers.authorization)) { knock(req, res); return; }
    if (r.body) sendJson(res, r.status, r.body); else { res.writeHead(r.status, baseHeaders); res.end(); }
  }
  const rest = makeRest({ core, tools, events, agents, config, agentOf, knock, readObject, sendJson, baseHeaders });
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
        core.trace(s.person_id, null, 'exported');
        return sendJson(res, 200, core.exportAll(s.person_id), { 'content-disposition': 'attachment; filename="pearline.json"' });
      }
      need(req.method === 'POST', 'Not found.', 404);
      return api(req, res, path.slice(5));
    }
    if (req.method === 'OPTIONS' && (path.startsWith('/oauth/') || path.startsWith('/.well-known/'))) { res.writeHead(204, { ...OPEN, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version', 'access-control-max-age': '86400' }); return res.end(); }
    // With a path, the standard puts it at the end: /.well-known/oauth-protected-resource/pearline/mcp
    const known = get && /^\/\.well-known\/oauth-(protected-resource|authorization-server)(\/.*)?$/.exec(path);
    if (known && ['', '/mcp', PATH, `${PATH}/mcp`].includes(known[2] ?? '')) return sendJson(res, 200, agents.metadata[known[1] === 'protected-resource' ? 'resource' : 'server'], OPEN);
    if (req.method === 'POST' && path === '/oauth/register') { const b = await form(req), out = agents.register(b, ipOf(req)); note('sign-in', 'registered', word(out.client_name), word(new URL(out.redirect_uris[0]).host), program(req)); return sendJson(res, 201, out, OPEN); }
    if (req.method === 'POST' && path === '/oauth/token') { const b = await form(req); try { const out = agents.token(b, ipOf(req)); note('sign-in', word(b.grant_type), 'ok', program(req)); return sendJson(res, 200, out, { ...OPEN, pragma: 'no-cache' }); } catch (e) { note('sign-in', word(b.grant_type), 'refused', word(e.error ?? e.code), program(req)); throw e; } }
    if (req.method === 'POST' && path === '/oauth/revoke') { agents.revoke(await form(req)); return sendJson(res, 200, {}, OPEN); }
    if (req.method === 'POST' && path === '/agent/claim') return sendJson(res, 200, agents.claim(await readObject(req), ipOf(req)));
    if (path.startsWith('/v1/')) return rest(req, res, url, path);
    if (get && path === '/.well-known/openai-apps-challenge') { const t = config.challenge?.(); need(t, 'Not found.', 404); res.writeHead(200, { ...baseHeaders, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end(req.method === 'HEAD' ? undefined : t); }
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
    const cal = /^\/cal\/([A-Za-z0-9_-]{10,60})\.ics$/.exec(path); if (cal) { need(get, 'A calendar can only be read.', 405, 'method'); const b = Buffer.from(core.calendarOf(cal[1])); res.writeHead(200, { ...baseHeaders, 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex', 'content-length': b.length }); return res.end(req.method === 'HEAD' ? undefined : b); }
    const door = /^\/(talk)$|^\/([ailon])\/([A-Za-z0-9_-]{10,60})(?:\/([tc]_[a-z0-9]{6,40}))?(?:\/(wait|do))?$/.exec(path);
    if (door && (get || req.method === 'POST') && (door[2] === 'a' || (!door[4] && !door[5]))) {
      const site = req.headers['sec-fetch-site'], from = req.headers.origin, gone = new AbortController();
      res.on('close', () => gone.abort());
      const r = await desks.handle(door[1] ?? door[2], door[3], { get, head: req.method === 'HEAD', sub: door[4], action: door[5], query: url.searchParams, signal: gone.signal, ua: req.headers['user-agent'] ?? '', thai: /^\s*th\b/i.test(req.headers['accept-language'] ?? ''), json: url.searchParams.get('format') === 'json' || /^application\/json\b/i.test(req.headers.accept ?? ''), read: () => form(req), readJson: () => readObject(req), ip: ipOf(req), agentToken: agentCookie(req), signedIn: auth.session(cookieOf(req))?.person_id, same: site ? site === 'same-origin' || site === 'none' : from === undefined || from === config.origin }); // browsers may send “Origin: null” from our own form; what counts is sec-fetch-site, which a page cannot fake
      if (gone.signal.aborted) return undefined;
      if (r) {
        const cookies = [...(r.agent !== undefined && !r.json ? [setAgent(String(r.agent).split('/').pop())] : []), ...(r.session ? [setCookie(auth.openSession(r.session, deviceName(req)))] : [])]; if (r.session) core.trace(r.session, null, 'signed_in', { how: r.how ?? 'own page', device: deviceName(req) });
        const head = { ...baseHeaders, 'referrer-policy': 'strict-origin', 'cache-control': 'no-store, no-transform', 'x-robots-tag': 'noindex', ...(cookies.length ? { 'set-cookie': cookies } : {}) }; // strict-origin: the address of a private page never travels along, and our own forms still say where they come from
        if (r.json) return sendJson(res, r.status, r.json, head); if (r.text !== undefined) { const b = Buffer.from(r.text); res.writeHead(r.status, { ...head, 'content-type': 'text/plain; charset=utf-8', 'content-length': b.length }); return res.end(req.method === 'HEAD' ? undefined : b); }
        if (r.go) { res.writeHead(r.status, { ...head, location: r.go }); return res.end(); }
        const b = Buffer.from(r.html); res.writeHead(r.status, { ...head, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp, 'content-length': b.length }); return res.end(req.method === 'HEAD' ? undefined : b);
      }
    }
    if (get && path === '/version') return sendJson(res, 200, { version, source: config.source, ...built(), started_at: new Date(STARTED).toISOString(), database_step: db.get('PRAGMA user_version').user_version, tools: tools.TOOLS.length, tool_list: tools.stamp, events: EVENTS.length, repository: 'https://github.com/InfoSystemic/pearline', compare: 'git clone the repository and run: node src/build.mjs. It prints the same code as “source” here, if this server runs the published program.' });
    if (get && path === '/healthz') { db.get('SELECT 1 AS ok'); return sendJson(res, 200, { ok: true, version }); }
    if (get) {
      let page = pageFor(path); if (page === '/agent.html' && !/text\/html/.test(req.headers.accept ?? '')) page = '/agent.md'; // a program gets the plain text
      if (page) res.setHeader('vary', 'accept'); if (page && sendFile(req, res, page)) return undefined;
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
        const atDoor = /^\/(talk$|talk\?|[ailo]\/)/.test(req.url);
        if (atDoor && /^application\/json\b/i.test(req.headers.accept ?? '')) sendJson(res, e.status, { error: { code: e.code, message: e.message, ...(e.data ? { details: e.data } : {}) } });
        else if (atDoor && !/\/do$|[?&](json|move|format)=/.test(req.url)) {
          const b = Buffer.from(desks.problem(e.status === 404 ? 'Not here anymore' : 'That did not work', e.message)); res.writeHead(e.status, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp, 'x-robots-tag': 'noindex' }); res.end(b);
        } else if (/^\/[sk]\//.test(req.url) && !/\/do$|move=/.test(req.url)) {
          const b = Buffer.from(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Pearline</title><link rel="stylesheet" href="${PATH}/assets/app.css"></head><body><main class="narrow"><h1>This page is not available</h1><p>${e.message.replace(/[<>&]/g, '')}</p></main></body></html>`);
          res.writeHead(e.status, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, no-transform', 'content-security-policy': csp }); res.end(b);
        } else if (req.url.startsWith('/oauth/')) sendJson(res, e.status, { error: e.status === 429 ? 'temporarily_unavailable' : 'invalid_request', error_description: e.message }, OPEN);
        else sendJson(res, e.status, { error: e.message, code: e.code, ...(e.data ? { details: e.data } : {}) });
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
  server.on('close', () => { events.stop(); demo.stop(); });
  return { server, core, auth, agents, mcp, tools, events, push, demo, version };
}
