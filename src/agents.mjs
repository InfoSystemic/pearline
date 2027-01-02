// How agents connect. Three ways, one result: a token that lets one agent act for one person, and nothing else.
//   sign-in     the agent opens a browser page, the person presses Allow (OAuth 2.1 with PKCE). ChatGPT, Hermes, Claude and others do this.
//   setup code  a code from the browser, good once for ten minutes, for programs without a browser
//   desk        the last part of an agent's desk address is a key as well, so an agent that got in through a link can use the tools, too
import { createHash } from 'node:crypto';
import { newId, secret, sha } from './db.mjs';
import { DAY, Fail, HOUR, MIN, need, oneLine } from './core.mjs';

const ACCESS = HOUR, REFRESH = 90 * DAY, GRACE = MIN;
const BAD_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:', 'view-source:']);
const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

export class OauthFail extends Error { constructor(error, message, status = 400) { super(message); this.error = error; this.status = status; } }
const must = (ok, error, message, status) => { if (!ok) throw new OauthFail(error, message, status); };

function redirectOk(uri) {
  if (typeof uri !== 'string' || uri.length > 500 || uri.includes('#')) return false;
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.username || u.password || BAD_SCHEMES.has(u.protocol)) return false;
  return u.protocol === 'http:' ? LOOPBACK.has(u.hostname) : true;
}
// A program on the person's own computer may pick a new port every time. Everything else must match exactly.
function sameRedirect(registered, asked) {
  if (registered === asked) return true;
  try {
    const r = new URL(registered), a = new URL(asked);
    return r.protocol === 'http:' && a.protocol === 'http:' && LOOPBACK.has(r.hostname) && r.hostname === a.hostname && r.pathname === a.pathname && r.search === a.search;
  } catch { return false; }
}

export function makeAgents({ db, core, auth, config }) {
  const { now, limit, act } = core;
  const resource = `${config.base}/mcp`;

  const metadata = {
    resource: { resource, resource_name: 'Pearline', authorization_servers: [config.base], scopes_supported: ['agent', 'offline_access'], bearer_methods_supported: ['header'], resource_documentation: 'https://github.com/InfoSystemic/pearline', resource_policy_uri: `${config.base}/privacy`, resource_tos_uri: `${config.base}/terms` },
    server: {
      issuer: config.base, authorization_endpoint: `${config.base}/oauth/authorize`, token_endpoint: `${config.base}/oauth/token`,
      registration_endpoint: `${config.base}/oauth/register`, revocation_endpoint: `${config.base}/oauth/revoke`,
      response_types_supported: ['code'], response_modes_supported: ['query'], grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'], revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['agent', 'offline_access'], authorization_response_iss_parameter_supported: true,
    },
  };

  function register(body, ip) {
    limit(`register:${ip}`, 30, HOUR);
    const uris = body?.redirect_uris;
    must(Array.isArray(uris) && uris.length > 0 && uris.length <= 10 && uris.every(redirectOk), 'invalid_redirect_uri', 'redirect_uris must be https addresses, addresses on your own computer, or app links.');
    must(!body.token_endpoint_auth_method || ['none', 'client_secret_post', 'client_secret_basic'].includes(body.token_endpoint_auth_method), 'invalid_client_metadata', 'Unknown token_endpoint_auth_method.');
    const name = typeof body.client_name === 'string' && body.client_name.trim() ? oneLine(body.client_name.slice(0, 60), 60, 'The name') : 'An agent';
    const id = newId('app');
    db.run('INSERT INTO clients(id,name,redirect_uris,created_at) VALUES(?,?,?,?)', id, name, JSON.stringify(uris), now());
    return { client_id: id, client_id_issued_at: Math.floor(now() / 1000), client_name: name, redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: 'agent' };
  }

  // Everything about the request that must be right before we show it to a person or send anybody anywhere.
  function checkRequest(q) {
    const client = typeof q.client_id === 'string' ? db.get('SELECT * FROM clients WHERE id=?', q.client_id) : null;
    need(client, 'Pearline does not know this app. Please connect it again from the start.', 400, 'unknown_client');
    const uris = JSON.parse(client.redirect_uris);
    const uri = q.redirect_uri ?? (uris.length === 1 ? uris[0] : '');
    need(redirectOk(uri) && uris.some((u) => sameRedirect(u, uri)), 'This app wants to send you to an address it did not register. Pearline stopped it.', 400, 'bad_redirect');
    return { client, uri };
  }
  const back = (uri, params) => { const u = new URL(uri); for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v); u.searchParams.set('iss', config.base); return u.toString(); };
  function requestProblem(q) {
    if (q.response_type !== 'code') return ['unsupported_response_type', 'Only response_type=code is supported.'];
    if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.code_challenge || '')) return ['invalid_request', 'PKCE with S256 is required.'];
    if (q.resource && ![resource, config.base, `${config.base}/`].includes(q.resource)) return ['invalid_target', 'Unknown resource.'];
    return null;
  }
  function describe(q) {
    const { client, uri } = checkRequest(q), bad = requestProblem(q);
    if (bad) return { problem: `The app sent an incomplete request: ${bad[1]}` };
    const u = new URL(uri);
    return { name: client.name, goes_to: LOOPBACK.has(u.hostname) ? 'an app on this computer' : u.protocol === 'https:' ? u.host : `an app that opens ${u.protocol}//` };
  }
  function decide(me, q, allow, name) {
    const { client, uri } = checkRequest(q), bad = requestProblem(q);
    if (bad) return { go: back(uri, { error: bad[0], error_description: bad[1], state: q.state }) };
    if (allow !== true) return { go: back(uri, { error: 'access_denied', state: q.state }) };
    const code = secret(32);
    act(() => {
      db.run('UPDATE clients SET used_at=? WHERE id=?', now(), client.id);
      auth.giveCode('oauth', code, { client: client.id, uri, challenge: q.code_challenge, name: name ? oneLine(name, 40, 'The name') : client.name.slice(0, 40) }, 5 * MIN, me); // long enough for a slow computer on the way back to the app
    });
    return { go: back(uri, { code, state: q.state }) };
  }

  // ---- Tokens ----------------------------------------------------------------------------------------------
  function newAgent(me, name, how, clientId = null) {
    need(db.get('SELECT COUNT(*) AS n FROM agents WHERE person_id=?', me).n < 25, 'You have 25 connected agents. Disconnect one first.', 409);
    const id = newId('a');
    db.run('INSERT INTO agents(id,person_id,name,how,client_id,created_at) VALUES(?,?,?,?,?,?)', id, me, name, how, clientId, now()); core.trace(me, null, 'agent_connected', { agent: name, how });
    return id;
  }
  function givePair(agentId, parent = null) {
    const access = 'pla_' + secret(32), refresh = 'plr_' + secret(32), t = now();
    db.run("INSERT INTO tokens(hash,agent_id,kind,expires_at,parent) VALUES(?,?,'access',?,?),(?,?,'refresh',?,?)", sha(access), agentId, t + ACCESS, parent, sha(refresh), agentId, t + REFRESH, parent);
    return { access_token: access, token_type: 'Bearer', expires_in: ACCESS / 1000, refresh_token: refresh, scope: 'agent offline_access' };
  }
  function token(form, ip) {
    limit(`token:${ip}`, 600, HOUR);
    if (form.resource) must([resource, config.base, `${config.base}/`].includes(form.resource), 'invalid_target', 'Unknown resource.');
    if (form.grant_type === 'authorization_code') {
      // The code is gone after the first try, right or wrong. That is why this stands before the transaction.
      const data = auth.useCode('oauth', form.code);
      must(data, 'invalid_grant', 'This code was used or is too old.');
      const out = act(() => {
        must(data.client === form.client_id && (form.redirect_uri === undefined || form.redirect_uri === data.uri), 'invalid_grant', 'This code belongs to another request.');
        const proof = createHash('sha256').update(String(form.code_verifier || '')).digest('base64url');
        must(/^[A-Za-z0-9._~-]{43,128}$/.test(form.code_verifier || '') && proof === data.challenge, 'invalid_grant', 'The code verifier does not match.');
        // Connecting the same app again continues the earlier connection, with its subscriptions, if that one has gone quiet. One that was here today may
        // belong to a second account of the same person at the same company, so it stays as it is.
        const quiet = db.get("SELECT id FROM agents WHERE person_id=? AND client_id=? AND how='sign-in' AND COALESCE(seen_at,created_at)<? ORDER BY created_at DESC LIMIT 1", data.person, data.client, now() - DAY);
        if (quiet) { db.run('DELETE FROM tokens WHERE agent_id=?', quiet.id); db.run('UPDATE agents SET name=? WHERE id=?', data.name, quiet.id); }
        return { ...givePair(quiet?.id ?? newAgent(data.person, data.name, 'sign-in', data.client)), person: data.person };
      });
      core.bus.emit(out.person, { person: out.person, what: 'agents' });
      delete out.person;
      return out;
    }
    if (form.grant_type === 'refresh_token') {
      const hash = sha(String(form.refresh_token || ''));
      const row = db.get("SELECT t.*, a.client_id FROM tokens t JOIN agents a ON a.id=t.agent_id WHERE t.hash=? AND t.kind='refresh' AND t.expires_at>?", hash, now());
      must(row, 'invalid_grant', 'Please connect again.');
      must(!form.client_id || row.client_id === form.client_id, 'invalid_grant', 'This token belongs to another app.');
      // An old token came back. Either the last answer got lost on the way, then nothing that came out of it was ever used; or somebody has copied it,
      // then this connection ends.
      const from = row.used_at ? db.all('SELECT hash, used_at FROM tokens WHERE parent=?', hash) : [];
      if (row.used_at && from.some((k) => k.used_at) && now() - row.used_at > GRACE) {
        const gone = db.get('DELETE FROM agents WHERE id=? RETURNING person_id, name', row.agent_id); core.trace(gone?.person_id, { agent: { name: 'Pearline' } }, 'agent_stopped', { agent: gone?.name });
        throw new OauthFail('invalid_grant', 'This token was already used. Please connect again.');
      }
      return act(() => { if (row.used_at && now() - row.used_at > GRACE) db.run('DELETE FROM tokens WHERE parent=?', hash); db.run('UPDATE tokens SET used_at=COALESCE(used_at,?) WHERE hash=?', now(), hash); return givePair(row.agent_id, hash); });
    }
    throw new OauthFail('unsupported_grant_type', 'Unknown grant_type.');
  }
  function revoke(form) {
    const row = db.get('SELECT agent_id FROM tokens WHERE hash=?', sha(String(form.token || '')));
    if (row) { const gone = db.get('DELETE FROM agents WHERE id=? RETURNING person_id, name', row.agent_id); core.trace(gone?.person_id, { agent: { name: gone?.name } }, 'agent_removed', { agent: gone?.name }); }
  }

  function setupCode(me) {
    limit(`setup:${me}`, 30, DAY);
    const raw = secret(9).replace(/[-_]/g, 'x').toUpperCase().slice(0, 12), code = raw.match(/.{4}/g).join('-');
    auth.giveCode('setup', raw, {}, 10 * MIN, me);
    return { code, minutes: 10 };
  }
  function claim(body, ip) {
    limit(`claim:${ip}`, 30, HOUR);
    const raw = String(body?.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
    const out = act(() => {
      const data = auth.useCode('setup', raw);
      need(data, 'This setup code was used or is older than ten minutes. Make a new one in Pearline.', 404, 'code_gone');
      const id = newAgent(data.person, body.name ? oneLine(String(body.name).slice(0, 40), 40, 'The name') : 'My agent', 'setup code');
      const key = 'plk_' + secret(32);
      db.run("INSERT INTO tokens(hash,agent_id,kind) VALUES(?,?,'key')", sha(key), id);
      return { key, person: data.person, owner: core.nameOf(data.person) };
    });
    core.bus.emit(out.person, { person: out.person, what: 'agents' });
    return { key: out.key, owner: out.owner, mcp: resource };
  }

  /** The agent behind a request, or null. */
  function byToken(header) {
    const key = /^Bearer\s+([A-Za-z0-9_-]{20,70})$/i.exec(header || '')?.[1];
    if (!key) return null;
    if (!/^pl[ak]_/.test(key)) { try { return core.door(key, 'desk').actor; } catch { return null; } }
    const row = db.get("SELECT t.hash, t.kind, t.used_at, a.id, a.name, a.person_id, a.seen_at FROM tokens t JOIN agents a ON a.id=t.agent_id WHERE t.hash=? AND t.kind IN ('access','key') AND (t.expires_at IS NULL OR t.expires_at>?)", sha(key), now());
    if (!row) return null;
    if (!row.used_at) db.run('UPDATE tokens SET used_at=? WHERE hash=?', now(), row.hash);
    if (!row.seen_at || now() - row.seen_at > MIN) db.run('UPDATE agents SET seen_at=? WHERE id=?', now(), row.id);
    return { me: row.person_id, agent: { id: row.id, name: row.name } };
  }
  function disconnect(me, id) {
    const gone = db.get('DELETE FROM agents WHERE id=? AND person_id=? RETURNING name', String(id), me);
    need(gone, 'This agent is not connected.', 404); core.trace(me, null, 'agent_removed', { agent: gone.name });
    core.bus.emit(me, { person: me, what: 'agents' });
    return { removed: true };
  }

  /** What the others read on this agent's messages. */
  function rename(me, id, name) {
    const n = oneLine(name, 40, 'The name'); need(db.run('UPDATE agents SET name=? WHERE id=? AND person_id=?', n, String(id), me).changes, 'This agent is not connected.', 404);
    core.bus.emit(me, { person: me, what: 'agents' });
    return { name: n };
  }

  return { metadata, resource, register, describe, decide, token, revoke, setupCode, claim, byToken, disconnect, rename, Fail };
}
