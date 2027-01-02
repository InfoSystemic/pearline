// MCP Events: the platform of an agent (ChatGPT for a Dot, Hermes ...) asks to be told when something reaches its person, and Pearline calls it.
// Follows https://developers.openai.com/plugins/build/mcp-events and the draft it is based on. An event says that there is something and where, never what
// was written: the agent fetches that with its own credentials. That the platform took an event does not mean that the agent has read anything.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import { Agent as HttpAgent, request as httpRequest } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { sha } from './db.mjs';
import { DAY, Fail, HOUR, MIN } from './core.mjs';
import { check } from './tools.mjs';

export class RpcFail extends Error { constructor(code, message, data) { super(message); this.code = code; this.data = data; } }
const must = (ok, code, message, data) => { if (!ok) throw new RpcFail(code, message, data); };
const NOT_FOUND = -32023, FORBIDDEN = -32024, EXHAUSTED = -32025, UNSUPPORTED = -32026, CALLBACK = -32015, INVALID = -32602;

const id = (description) => ({ type: 'string', maxLength: 60, description });
const filters = { type: 'object', properties: { contact_id: id('Only from this contact (from list_contacts). Leave it out for everybody.'), conversation_id: id('Only in this conversation. Leave it out for all.') }, additionalProperties: false };
const str = { type: 'string' }, time = { type: 'string', format: 'date-time' }, data = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
// message.created covers everything a contact writes. The three after it are parts of it, for somebody who wants to hear of nothing else: whoever
// subscribes to all of them is told twice. The rest is what happens without a message.
export const EVENTS = [
  {
    name: 'message.created', delivery: ['webhook'], inputSchema: filters,
    description: 'A contact’s side wrote to the connected person: the first message of a new conversation, an answer, an addition, a correction, a proposal, a yes to a proposal, or a note that something is done. Without filters it covers every new message from every contact, so this one subscription is enough to watch the whole inbox. When it arrives, call list_unread (or read_message with the message_id), then acknowledge_messages.',
    payloadSchema: data({ message_id: str, conversation_id: str, contact_id: str, kind: str, sequence: { type: 'integer' }, urgent: { type: 'boolean' }, sent_at: time }, ['message_id', 'conversation_id', 'contact_id', 'kind', 'sequence', 'sent_at']),
  },
  {
    name: 'conversation.created', delivery: ['webhook'], inputSchema: { ...filters, properties: { contact_id: filters.properties.contact_id } },
    description: 'A contact’s side opened a new conversation. Part of message.created: use it only if the connected person wants to hear of new topics and not of every message.',
    payloadSchema: data({ conversation_id: str, contact_id: str, message_id: str, created_at: time }, ['conversation_id', 'contact_id', 'created_at']),
  },
  {
    name: 'proposal.created', delivery: ['webhook'], inputSchema: filters,
    description: 'A contact’s side put one concrete proposal on the table. Part of message.created: use it only if the connected person wants to hear of proposals and not of every message.',
    payloadSchema: data({ proposal_id: str, conversation_id: str, contact_id: str, created_at: time }, ['proposal_id', 'conversation_id', 'contact_id', 'created_at']),
  },
  {
    name: 'human_decision_required', delivery: ['webhook'], inputSchema: filters,
    description: 'A contact’s side wrote something only the connected person can decide: both agents agree on a proposal (proposal_agreed), the contact asks for a decision (decision_asked), or the two people have to talk (people_have_to_talk). Part of message.created: use it only if the connected person wants to hear of decisions and not of every message. When it arrives, call list_pending_decisions.',
    payloadSchema: data({ reason: { type: 'string', enum: ['proposal_agreed', 'decision_asked', 'people_have_to_talk'] }, message_id: str, conversation_id: str, contact_id: str, required_at: time }, ['reason', 'message_id', 'conversation_id', 'contact_id', 'required_at']),
  },
  {
    name: 'contact.accepted', delivery: ['webhook'], inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    description: 'Somebody opened the introduction link of the connected person. The two are connected now, and either side can write at any time.',
    payloadSchema: data({ contact_id: str, accepted_at: time }, ['contact_id', 'accepted_at']),
  },
  {
    name: 'delivery.failed', delivery: ['webhook'], inputSchema: filters,
    description: 'Something the connected person’s side wrote will never reach the other side: nobody opened the introduction link in time, or the connection was ended before it was fetched. Not for a notification that did not work: then the message is safe in the other inbox, and get_delivery_status says so.',
    payloadSchema: data({ reason: { type: 'string', enum: ['link_not_opened', 'connection_ended'] }, conversation_id: str, contact_id: str, failed_at: time }, ['reason', 'conversation_id', 'contact_id', 'failed_at']),
  },
  {
    name: 'status.changed', delivery: ['webhook'], inputSchema: filters,
    description: 'Something else changed without a message: both people said yes to a proposal, or ended it; a conversation or a connection ended; the connected person left a private note for their agent on Pearline’s page; or something the connected person still has to do or decide should be brought up with them again (to_do_waiting, once a day at most, and before a deadline); or they are back from a rest, and things have come in the meantime (rest_is_over); or what wakes you ends within a day and a half and has not been renewed (subscription_ends). When it arrives, call list_unread.',
    payloadSchema: data({ change: { type: 'string', enum: ['agreed', 'not_agreed', 'conversation_ended', 'contact_ended', 'note_from_person', 'to_do_waiting', 'rest_is_over', 'subscription_ends'] }, contact_id: str, conversation_id: str, changed_at: time }, ['change', 'changed_at']),
  },
];
const CHANGE = { contact: { ended: 'contact_ended' }, conversation: { stopped: 'conversation_ended', expired: 'conversation_ended' }, decision: { decided: 'agreed', ended: 'not_agreed', looking: 'not_agreed' }, owner: { open: 'note_from_person', let_out: 'note_from_person', note: 'note_from_person', sent_back: 'note_from_person', not_yet: 'note_from_person', go_on: 'note_from_person', todo: 'to_do_waiting', rested: 'rest_is_over', renew: 'subscription_ends' } };
const DECIDE = { acceptance: 'proposal_agreed', needs_people: 'people_have_to_talk', decision: 'decision_asked' };

// ---- Calling an address that somebody else gave us ---------------------------------------------------------------
// Only public addresses, looked up and checked for every new connection, and then exactly that address is used. No redirects.
const closed = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) closed.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['5f00::', 16]]) closed.addSubnet(net, bits, 'ipv6');
const global6 = new BlockList(); global6.addSubnet('2000::', 3, 'ipv6');
export function isPublic(ip) {
  const v = isIP(ip); if (!v) return false;
  if (v === 4) return !closed.check(ip, 'ipv4');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip); if (mapped) return !closed.check(mapped[1], 'ipv4');
  return global6.check(ip, 'ipv6') && !closed.check(ip, 'ipv6');
}
export const allowedUrl = (url, config) => {
  let u; try { u = new URL(url); } catch { return null; }
  if (typeof url !== 'string' || url.length > 2000 || u.username || u.password || u.hash || (u.protocol !== 'https:' && !(config.hooksPrivate && u.protocol === 'http:'))) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return !config.hooksPrivate && ((isIP(host) && !isPublic(host)) || host === 'localhost' || !/[.:]/.test(host)) ? null : u;
};
/** One POST (or GET). Returns { status, body, retryAfter } or throws an Error whose `reason` is one of the categories of the draft. */
export function makeCaller(config, resolve = dnsLookup) {
  const guarded = (host, options, done) => resolve(host, { ...options, all: true }, (e, list) => {
    if (e) { done(e); return; }
    if (!config.hooksPrivate && (!list.length || list.some((a) => !isPublic(a.address)))) { done(Object.assign(new Error('not a public address'), { code: 'NOT_PUBLIC' })); return; }
    if (options.all) done(null, list); else done(null, list[0].address, list[0].family);
  });
  const agents = { 'https:': new HttpsAgent({ keepAlive: true, maxSockets: 20, maxFreeSockets: 10, timeout: 60_000 }), 'http:': new HttpAgent({ keepAlive: true, maxSockets: 20 }) };
  const call = (url, { method = 'POST', headers = {}, body = '', ms = 10_000, max = 8192 } = {}) => new Promise((ok, no) => {
    const u = allowedUrl(url, config); if (!u) { no(Object.assign(new Error('address not allowed'), { reason: 'connection_refused' })); return; }
    let late = false; const fail = (e) => no(Object.assign(new Error(e.message), { reason: late || e.code === 'ETIMEDOUT' ? 'timeout' : /CERT|SSL|TLS|ALTNAME|SELF_SIGNED|UNABLE_TO/i.test(`${e.code}`) ? 'tls_error' : 'connection_refused' }));
    const r = (u.protocol === 'https:' ? httpsRequest : httpRequest)(u, { method, agent: agents[u.protocol], lookup: guarded, headers: { ...headers, 'content-length': Buffer.byteLength(body), 'user-agent': 'Pearline/2 (+https://github.com/InfoSystemic/pearline)' } }, (res) => {
      const parts = []; let size = 0; const end = () => { clearTimeout(timer); ok({ status: res.statusCode, body: Buffer.concat(parts).toString('utf8'), retryAfter: Number(res.headers['retry-after']) || 0, type: res.headers['content-type'] ?? '' }); };
      res.on('data', (d) => { size += d.length; if (size <= max) parts.push(d); else { res.destroy(); end(); } }); res.on('end', end); res.on('error', fail);
    });
    const timer = setTimeout(() => { late = true; r.destroy(new Error('timeout')); }, ms);
    r.on('error', (e) => { clearTimeout(timer); fail(e); }); r.end(body);
  });
  return { call, close: () => Object.values(agents).forEach((a) => a.destroy()) };
}
/** The Standard Webhooks signature. During a change of secrets both are signed. */
export const sign = (secrets, msgId, at, body) => secrets.map((x) => `v1,${createHmac('sha256', Buffer.from(x.replace(/^whsec_/, ''), 'base64')).update(`${msgId}.${at}.${body}`).digest('base64')}`).join(' ');
const goodSecret = (x) => { if (typeof x !== 'string' || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(x)) return false; const len = Buffer.from(x.slice(6), 'base64').length; return len >= 24 && len <= 64; };
const canonical = (v) => (Array.isArray(v) ? `[${v.map(canonical).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}` : JSON.stringify(v));

const WAIT = [1000, 3000, 10_000, 30_000, 2 * MIN, 5 * MIN, 15 * MIN, 30 * MIN, HOUR, 2 * HOUR, 4 * HOUR];

export function makeEvents({ db, core, config, caller = makeCaller(config) }) {
  const { inbox, now } = core, kindOf = (m) => ({ proposal: 'proposal', accept: 'acceptance', handoff: 'needs_people', mark: 'status', resolved: 'resolved' }[m.kind] ?? m.type ?? 'message');

  async function send(sub, msgId, body, ms) {
    const at = Math.floor(Date.now() / 1000), secrets = [db.open(sub.secret), ...(sub.old_secret && sub.old_until > now() ? [db.open(sub.old_secret)] : [])];
    return caller.call(db.open(sub.url), { body, ms, headers: { 'content-type': 'application/json', 'webhook-id': msgId, 'webhook-timestamp': String(at), 'webhook-signature': sign(secrets, msgId, at, body), 'x-mcp-subscription-id': sub.id } });
  }

  // ---- What the platform may ask ------------------------------------------------------------------------------
  function parse(actor, p) {
    must(actor.agent?.id, FORBIDDEN, 'Connect this agent to Pearline first.');
    const type = EVENTS.find((e) => e.name === p?.name); must(type, NOT_FOUND, `There is no event called ${String(p?.name).slice(0, 60)}.`, { kind: 'event' });
    const args = p.arguments ?? {}, wrong = check(type.inputSchema, args, 'arguments'); must(!wrong, INVALID, wrong);
    must(p.delivery?.mode === undefined || p.delivery.mode === 'webhook', UNSUPPORTED, 'Pearline delivers events by webhook only.', { feature: 'deliveryMode', value: String(p.delivery?.mode).slice(0, 20) });
    const url = p.delivery?.url; must(typeof url === 'string' && allowedUrl(url, config), INVALID, 'delivery.url must be a public https address without credentials or a fragment.');
    const words = canonical(Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null)));
    return { type, args: JSON.parse(words), words, url, id: `sub_${sha(`sub:${canonical([actor.me, url, type.name, JSON.parse(words)])}`).slice(0, 32)}` };
  }
  // A filter must name something of this person. It is checked again for every event, in case that changes.
  function mayWatch(me, args) {
    try {
      if (args.contact_id) { const p = core.pairOf(args.contact_id, me); if (p.state !== 'open') return false; }
      if (args.conversation_id) core.topicView(args.conversation_id, me);
      return true;
    } catch (e) { if (e instanceof Fail) return false; throw e; }
  }

  async function verify(sub) {
    const challenge = randomBytes(24).toString('base64url'); let r;
    try { r = await send(sub, `msg_verification_${randomBytes(9).toString('hex')}`, JSON.stringify({ type: 'verification', challenge }), 10_000); } catch (e) { throw new RpcFail(CALLBACK, 'The callback address could not be reached.', { reason: e.reason ?? 'connection_refused' }); }
    must(r.status < 400, CALLBACK, 'The callback address did not accept the check.', { reason: r.status >= 500 ? 'http_5xx' : 'http_4xx' });
    let got = ''; try { got = String(JSON.parse(r.body).challenge ?? ''); } catch { /* not the answer we asked for */ }
    const x = Buffer.from(sha(got)), y = Buffer.from(sha(challenge));
    must(r.status >= 200 && r.status < 300 && timingSafeEqual(x, y), CALLBACK, 'The callback address did not repeat the challenge.', { reason: 'challenge_failed' });
  }

  async function subscribe(actor, p) {
    const { type, args, words, url, id: sid } = parse(actor, p), me = actor.me, secret = p.delivery.secret;
    must(goodSecret(secret), INVALID, 'delivery.secret must be whsec_ followed by 24 to 64 random bytes in base64.');
    must(mayWatch(me, args), FORBIDDEN, 'This contact or conversation does not belong to the connected person, or the connection has ended.');
    must(p.cursor === undefined || p.cursor === null || /^\d{1,15}$/.test(String(p.cursor)), INVALID, 'This cursor is not from Pearline.');
    must(p.ttlMs === undefined || p.ttlMs === null || (Number.isFinite(p.ttlMs) && p.ttlMs > 0), INVALID, 'ttlMs must be a positive number, or null.');
    core.limit(`subscribe:${me}`, 300, HOUR);
    const old = db.get('SELECT * FROM subs WHERE id=?', sid), t = now(), row = { id: sid, url: db.seal(url), secret: db.seal(secret) };
    must(old || db.get('SELECT COUNT(*) AS n FROM subs WHERE person_id=? AND (until IS NULL OR until>?)', me, t).n < 50, EXHAUSTED, 'That is 50 subscriptions. Stop one first.', { limit: 'subscriptions', max: 50 });
    // The address has to prove that it wants our calls, once per person and address, and again after a week.
    const known = db.all('SELECT url, verified_at FROM subs WHERE person_id=? AND verified_at>?', me, t - 7 * DAY).find((x) => db.open(x.url) === url);
    if (!known) { core.limit(`verify:${new URL(url).host}`, 300, HOUR); await verify(row); }
    return core.act((tell) => {
      must(db.get('SELECT 1 AS x FROM agents WHERE id=? UNION SELECT 1 FROM doors WHERE id=?', actor.agent.id, actor.agent.id), FORBIDDEN, 'This agent was disconnected.');
      const last = inbox.last(me), was = db.get('SELECT * FROM subs WHERE id=?', sid), lapsed = was && was.until !== null && was.until <= t, asked = p.cursor === undefined || p.cursor === null ? null : Math.min(Number(p.cursor), last);
      const until = p.ttlMs === null ? null : t + Math.min(Math.max(p.ttlMs ?? 7 * DAY, 10 * MIN), 30 * DAY);
      let from = was && !lapsed ? was.done_no : asked ?? (was ? was.done_no : last), cut = false;
      if (Number.isFinite(p.maxAgeMs) && p.maxAgeMs >= 0 && asked !== null && (!was || lapsed)) { const first = db.get('SELECT MIN(no) AS n FROM events WHERE person_id=? AND no>? AND at>=?', me, from, t - p.maxAgeMs).n, to = first ? first - 1 : last; if (to > from) { cut = !!db.get('SELECT 1 AS x FROM events WHERE person_id=? AND no>? AND no<=?', me, from, to); from = to; } }
      const fresh = !was || db.open(was.secret) !== secret;
      db.run(`INSERT INTO subs(id,person_id,agent_id,name,args,url,secret,until,done_no,verified_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET agent_id=excluded.agent_id, old_secret=CASE WHEN ? THEN subs.secret ELSE subs.old_secret END, old_until=CASE WHEN ? THEN ? ELSE subs.old_until END, secret=CASE WHEN ? THEN excluded.secret ELSE subs.secret END, until=excluded.until, done_no=excluded.done_no, active=1, tries=0, next_at=0, verified_at=MAX(subs.verified_at,excluded.verified_at)`,
      sid, me, actor.agent.id, type.name, words, row.url, row.secret, until, from, known ? known.verified_at : t, t, fresh && was ? 1 : 0, fresh && was ? 1 : 0, t + HOUR, fresh ? 1 : 0);
      db.run('UPDATE subs SET each_one=?, warned_at=? WHERE id=?', p.each === true ? 1 : 0, until !== null && until - t < 3 * DAY ? 1 : null, sid); // who renews every few hours needs no word about it
      if (!was) core.trace(me, actor, 'subscribed', { event: type.name, host: new URL(url).host });
      tell(me, 'agents'); // the person's open page shows at once that their agent is told now
      setImmediate(() => kick(me));
      return { id: sid, refreshBefore: until === null ? null : new Date(until).toISOString(), cursor: String(from), truncated: cut,
        ...(was ? { deliveryStatus: { active: !!was.active && !was.failed_since, lastDeliveryAt: was.last_ok_at ? new Date(was.last_ok_at).toISOString() : null, lastError: was.failed_since ? was.last_error : null, ...(was.failed_since ? { failedSince: new Date(was.failed_since).toISOString() } : {}) } } : {}) };
    });
  }
  function unsubscribe(actor, p) {
    const { id: sid } = parse(actor, p);
    return core.act((tell) => { if (db.run('DELETE FROM subs WHERE id=? AND person_id=?', sid, actor.me).changes) { core.trace(actor.me, actor, 'unsubscribed', { event: p.name }); tell(actor.me, 'agents'); } return {}; });
  }
  const METHODS = { 'events/list': () => ({ events: EVENTS }), 'events/subscribe': subscribe, 'events/unsubscribe': unsubscribe };

  // ---- Delivery ------------------------------------------------------------------------------------------------
  const due = (x) => x.active && (x.until === null || x.until > now()) && x.next_at <= now();
  /**
   * One entry of an inbox as the event it stands for: { name, all }. `all` holds the data by event name, because a message can also be a new conversation,
   * a proposal or something to decide; `name` is the one that programs see that take everything. Null if nobody needs to be told: confirmed already, taken
   * back, from somebody the person has muted, or from a connection that has ended.
   */
  function describe(e) {
    const p = e.pair_id ? db.get('SELECT * FROM pairs WHERE id=?', e.pair_id) : null, at = new Date(e.at).toISOString(), where = { ...(e.topic_id ? { conversation_id: e.topic_id } : {}), ...(e.pair_id ? { contact_id: e.pair_id } : {}) };
    if (e.ack_at || e.done_at || e.detail === 'quiet') return null; // quiet: a change of the sheet that asks nothing of this side; it is read the next time
    if (e.what === 'owner') return CHANGE.owner[e.detail] ? { name: 'status.changed', all: { 'status.changed': { change: CHANGE.owner[e.detail], ...where, changed_at: at } } } : null;
    if (e.what === 'conversation' && e.detail === 'undelivered') return { name: 'delivery.failed', all: { 'delivery.failed': { reason: p?.state === 'closed' ? 'connection_ended' : 'link_not_opened', ...where, failed_at: at } } };
    if (core.quiet(p, e.person_id)) return null;
    if (e.what === 'contact' && e.detail === 'ended') return { name: 'status.changed', all: { 'status.changed': { change: 'contact_ended', ...where, changed_at: at } } };
    if (p?.state !== 'open') return null;
    if (e.what === 'contact') return { name: 'contact.accepted', all: { 'contact.accepted': { ...where, accepted_at: at } } };
    if (e.what === 'conversation' && e.detail === 'new') return { name: 'conversation.created', all: { 'conversation.created': { ...where, created_at: at } } };
    if (e.what !== 'message') return CHANGE[e.what]?.[e.detail] ? { name: 'status.changed', all: { 'status.changed': { change: CHANGE[e.what][e.detail], ...where, changed_at: at } } } : null;
    const m = db.get('SELECT * FROM messages WHERE id=?', e.message_id); if (m?.state !== 'sent') return null;
    const kind = kindOf(m), first = !db.get("SELECT 1 AS x FROM events WHERE person_id=? AND topic_id=? AND no<? AND (what='message' OR detail='new')", e.person_id, e.topic_id, e.no) && db.get('SELECT starter FROM topics WHERE id=?', e.topic_id).starter !== e.person_id;
    return { name: 'message.created', all: {
      'message.created': { message_id: m.mid, ...where, kind, sequence: m.seq, ...(m.urgent ? { urgent: true } : {}), sent_at: new Date(m.sent_at).toISOString() },
      ...(first ? { 'conversation.created': { ...where, message_id: m.mid, created_at: at } } : {}),
      ...(kind === 'proposal' ? { 'proposal.created': { proposal_id: m.mid, ...where, created_at: at } } : {}),
      ...(DECIDE[kind] ? { human_decision_required: { reason: DECIDE[kind], message_id: m.mid, ...where, required_at: at } } : {}),
    } };
  }
  /**
   * The next entry this subscription has not had yet. Entries that do not concern it are passed over, and so is one that was told ahead of its turn because it was
   * urgent. With `ahead`: the first urgent message among those that still wait.
   */
  function next(x, ahead = false) {
    const args = JSON.parse(x.args); let from = x.done_no;
    for (;;) {
      const rows = inbox.after(x.person_id, from, 200);
      for (const e of rows) {
        from = e.no; const d = e.what === 'message' && e.got_at && !x.each_one && (e.got_by === nameFor(x) || !first1(x)) ? null : describe(e); // this agent has it already, or another one of this person has: no second alert
        if (ahead && !(e.what === 'message' && db.get('SELECT urgent FROM messages WHERE id=?', e.message_id)?.urgent)) continue; if (!x.each_one && e.what === 'message' && db.get('SELECT 1 AS x FROM rings WHERE event_id=? AND way=? AND ok_at IS NOT NULL', e.id, x.id)) continue;
        const data = d?.all[x.name]; if (!data || (args.contact_id && args.contact_id !== e.pair_id) || (args.conversation_id && args.conversation_id !== e.topic_id) || !mayWatch(x.person_id, data.change === 'contact_ended' || x.name === 'delivery.failed' ? {} : args)) continue;
        return { e, data, id: d.name === x.name ? e.id : `${e.id}-${x.name.split(/[._]/)[0]}` }; // one id for each event, also when two events stand for the same message
      }
      if (rows.length < 200) return { upto: from };
    }
  }
  const occurrence = (e, name, data, eventId = e.id) => ({ eventId, name, timestamp: new Date(e.at).toISOString(), data, cursor: String(e.no) });
  /** The events of a person after a cursor, for programs that ask or listen themselves. */
  function since(me, cursor, max = 100) { const rows = inbox.after(me, cursor, max); return { events: rows.flatMap((e) => { const d = describe(e); return d ? [occurrence(e, d.name, d.all[d.name])] : []; }), cursor: rows.at(-1)?.no ?? cursor, more: rows.length === max }; }
  const list = (me) => db.all('SELECT * FROM subs WHERE person_id=? ORDER BY created_at', me).filter((x) => x.until === null || x.until > now()).map((x) => ({ id: x.id, event: x.name, filters: JSON.parse(x.args), host: new URL(db.open(x.url)).host, active: !!x.active, refresh_before: x.until && new Date(x.until).toISOString(), last_delivery_at: x.last_ok_at && new Date(x.last_ok_at).toISOString(), last_error: x.failed_since ? x.last_error : null }));
  const remove = (me, sid) => ({ removed: db.run('DELETE FROM subs WHERE id=? AND person_id=?', String(sid), me).changes > 0 });
  const nameFor = (x) => db.get('SELECT name FROM agents WHERE id=? UNION SELECT name FROM doors WHERE id=?', x.agent_id, x.agent_id)?.name;
  /**
   * After one alert it is the agent's turn. What comes while it has not fetched anything yet is not rung for again and again: the next alert waits a minute, then
   * five, fifteen, an hour. As soon as it has fetched, everything is as new. Nothing is skipped: what it has not fetched is told in the end, also after its
   * platform was busy or its plan used up. What is urgent does not wait. While its person rests, half an hour lies between two alerts.
   */
  const GATHER = config.gather ?? 60_000, calm = new Map();
  function patience(x, e) {
    if (!GATHER || x.each_one || e.what !== 'message' || db.get('SELECT urgent FROM messages WHERE id=?', e.message_id)?.urgent) return 0;
    const c = calm.get(x.id); if (!c) return 0; const step = [0, 1, 5, 15, 60][Math.min(c.n, 4)] * GATHER; return c.at + Math.max(step, core.remind.hushed(x.person_id) ? 30 * GATHER : 0);
  }
  /**
   * Somebody with two connected agents hears of something once. The agent that was connected first is told at once, the other one only if nobody has fetched it
   * within three minutes. If the first one cannot be reached, the next one takes its place.
   */
  const SECOND = 3 * GATHER, first1 = (x) => !GATHER || !!x.each_one || (db.get('SELECT agent_id FROM subs WHERE person_id=? AND name=? AND active=1 AND each_one=0 AND failed_since IS NULL AND (until IS NULL OR until>?) ORDER BY created_at, rowid LIMIT 1', x.person_id, x.name, now())?.agent_id ?? x.agent_id) === x.agent_id;
  const busy = new Set(); let timer = null, stopped = false;
  async function drain(sid) {
    if (busy.has(sid) || stopped) return; busy.add(sid);
    try {
      for (let x = db.get('SELECT * FROM subs WHERE id=?', sid); x && due(x) && !stopped; x = db.get('SELECT * FROM subs WHERE id=?', sid)) {
        let n = next(x), early = false;
        if (!n.e) { if (n.upto > x.done_no) db.run('UPDATE subs SET done_no=MAX(done_no,?) WHERE id=?', n.upto, sid); return; }
        const wait1 = Math.max(patience(x, n.e), first1(x) ? 0 : n.e.at + SECOND) - now();
        if (wait1 > 0) { const u = first1(x) ? next(x, true) : {}; if (!u.e) { soon(sid, wait1); return; } n = u; early = true; } // what is urgent does not stand in line
        const body = JSON.stringify(occurrence(n.e, x.name, n.data, n.id));
        const t0 = Date.now(); let r, reason = null; try { r = await send(x, n.id, body, 10_000); } catch (e) { reason = e.reason ?? 'connection_refused'; }
        if (stopped) return;
        const ok = r && r.status >= 200 && r.status < 300; if (!ok && !reason) reason = r.status >= 500 ? 'http_5xx' : 'http_4xx';
        const still = db.get('SELECT * FROM events WHERE id=?', n.e.id); if (still) inbox.ring(n.e.id, sid, ok, reason);
        if (config.log !== false) console.log(new Date().toISOString(), 'event', x.name, 'to', new URL(db.open(x.url)).host, ok ? 'taken' : `not taken: ${r?.status ?? ''} ${reason}, try ${x.tries + 1}`, `${Date.now() - t0} ms`);
        // 410 and 413 mean: not this one, and do not try again. Another refusal of one event is not repeated for ever either.
        const drop = !ok && r && ([410, 413].includes(r.status) || (r.status >= 400 && r.status < 500 && ![401, 403, 404, 408, 425, 429].includes(r.status) && x.tries >= 4));
        if (ok && n.e.what === 'message') calm.set(sid, { at: now(), n: (calm.get(sid)?.n ?? 0) + 1 });
        if ((ok || !still) && early) { db.run('UPDATE subs SET tries=0, next_at=0, last_ok_at=?, last_error=NULL, failed_since=NULL WHERE id=?', now(), sid); continue; }
        if (ok || drop || !still) { db.run('UPDATE subs SET done_no=MAX(done_no,?), tries=0, next_at=0, last_ok_at=CASE WHEN ? THEN ? ELSE last_ok_at END, last_error=?, failed_since=CASE WHEN ? THEN NULL ELSE failed_since END WHERE id=?', n.e.no, ok ? 1 : 0, now(), ok ? null : reason, ok ? 1 : 0, sid); continue; }
        const wait = Math.max(WAIT[Math.min(x.tries, WAIT.length - 1)] * (0.8 + Math.random() * 0.4), Math.min((r?.retryAfter ?? 0) * 1000, DAY)), since = x.failed_since ?? now();
        db.run('UPDATE subs SET tries=tries+1, next_at=?, last_error=?, failed_since=?, active=? WHERE id=?', Math.round(now() + wait), reason, since, now() - since > DAY ? 0 : 1, sid); // after a day of silence we wait until the platform asks again
        if (now() - since > DAY) console.error(new Date(now()).toISOString(), 'event deliveries paused after a day without an answer', sid.slice(0, 12), reason);
        return;
      }
    } catch (e) { console.error(new Date().toISOString(), 'event delivery', e?.stack?.split('\n').slice(0, 2).join(' | ')); } finally { busy.delete(sid); plan(); }
  }
  const clocks = new Map(), soon = (sid, ms) => { clearTimeout(clocks.get(sid)); const c = setTimeout(() => { clocks.delete(sid); drain(sid); }, Math.min(Math.max(ms, 20), 2 ** 31 - 1)); c.unref(); clocks.set(sid, c); };
  // One clock for everything that has to be tried again.
  function plan() {
    if (stopped) return; clearTimeout(timer);
    const at = db.get('SELECT MIN(next_at) AS at FROM subs WHERE active=1 AND next_at>?', now()).at;
    if (at) { timer = setTimeout(() => kick(), Math.min(Math.max(at - now(), 50), MIN)); timer.unref(); }
  }
  const kick = (person) => { if (stopped) return; for (const x of person ? db.all('SELECT * FROM subs WHERE person_id=? AND active=1', person) : db.all('SELECT s.* FROM subs s JOIN people p ON p.id=s.person_id WHERE s.active=1 AND p.last_no>s.done_no')) if (due(x)) drain(x.id); plan(); };
  core.bus.on('*', (n) => { if (n.what === 'fetched') for (const x of db.all('SELECT id, agent_id FROM subs WHERE person_id=?', n.person)) if (!n.agent || x.agent_id === n.agent) calm.delete(x.id); if (n.what === 'event' || n.what === 'fetched') setImmediate(() => kick(n.person)); });

  return { EVENTS, METHODS, subscribe, since, list, remove, kick, start: () => kick(), stop: () => { stopped = true; clearTimeout(timer); for (const c of clocks.values()) clearTimeout(c); caller.close?.(); } };
}
