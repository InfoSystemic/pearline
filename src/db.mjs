// Storage: one SQLite file. Everything people write is encrypted before it reaches the disk.
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

const MIGRATIONS = [
  `
  CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;

  CREATE TABLE people(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE,
    created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE passkeys(
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    public_key BLOB NOT NULL, alg INTEGER NOT NULL, counter INTEGER NOT NULL,
    label TEXT NOT NULL, created_at INTEGER NOT NULL, used_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX passkeys_person ON passkeys(person_id);

  CREATE TABLE sessions(
    hash TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    label TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sessions_person ON sessions(person_id);

  -- One-time things: passkey challenges, email codes, device links, agent setup codes, sign-in codes for agents.
  CREATE TABLE codes(
    hash TEXT PRIMARY KEY, kind TEXT NOT NULL, person_id TEXT REFERENCES people(id) ON DELETE CASCADE,
    data TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, expires_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX codes_until ON codes(expires_at);

  CREATE TABLE clients(
    id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL,
    created_at INTEGER NOT NULL, used_at INTEGER
  ) STRICT;

  CREATE TABLE agents(
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL, how TEXT NOT NULL, client_id TEXT,
    created_at INTEGER NOT NULL, seen_at INTEGER
  ) STRICT;
  CREATE INDEX agents_person ON agents(person_id);

  CREATE TABLE tokens(
    hash TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('access','refresh','key')),
    expires_at INTEGER, used_at INTEGER
  ) STRICT;
  CREATE INDEX tokens_agent ON tokens(agent_id);

  CREATE TABLE pairs(
    id TEXT PRIMARY KEY,
    a TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    b TEXT REFERENCES people(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('invited','joined','open','closed')),
    invite_hash TEXT UNIQUE, invite_name TEXT NOT NULL, invite_until INTEGER,
    a_free INTEGER NOT NULL DEFAULT 0, b_free INTEGER NOT NULL DEFAULT 0,
    a_starts INTEGER NOT NULL DEFAULT 0, b_starts INTEGER NOT NULL DEFAULT 0,
    quick INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL, opened_at INTEGER, closed_at INTEGER,
    CHECK(b IS NULL OR b <> a)
  ) STRICT;
  CREATE INDEX pairs_a ON pairs(a);
  CREATE INDEX pairs_b ON pairs(b);

  CREATE TABLE topics(
    id TEXT PRIMARY KEY, pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
    starter TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    title TEXT NOT NULL, goal TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','talking','people','full','suggested','decided','declined','stopped','expired')),
    turn TEXT, suggestion INTEGER, tick INTEGER NOT NULL DEFAULT 0,
    used INTEGER NOT NULL DEFAULT 0, max_messages INTEGER NOT NULL,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER
  ) STRICT;
  CREATE INDEX topics_pair ON topics(pair_id, updated_at);

  -- What one person set for one topic. Never shown to the other person.
  CREATE TABLE sides(
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    free INTEGER NOT NULL DEFAULT 0,
    vote TEXT CHECK(vote IN ('yes','no')), voted_at INTEGER,
    PRIMARY KEY(topic_id, person_id)
  ) STRICT;

  CREATE TABLE messages(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    agent_name TEXT, kind TEXT NOT NULL CHECK(kind IN ('message','proposal','accept','handoff')),
    body TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('held','sent')),
    hits TEXT, edited INTEGER NOT NULL DEFAULT 0, tick INTEGER NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX messages_topic ON messages(topic_id, tick);

  -- The private lane between one person and their own agent.
  CREATE TABLE notes(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    agent_name TEXT, kind TEXT NOT NULL CHECK(kind IN ('note','secret','question','rejected')),
    body TEXT NOT NULL, tick INTEGER NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX notes_topic ON notes(topic_id, person_id, tick);

  -- A private link to one side of one topic, for an agent that has nothing but a browser.
  CREATE TABLE seats(
    hash TEXT PRIMARY KEY, token TEXT NOT NULL,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER,
    UNIQUE(topic_id, person_id)
  ) STRICT;

  CREATE TABLE push(
    endpoint_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    data TEXT NOT NULL, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX push_person ON push(person_id);

  CREATE TABLE limits(
    key TEXT NOT NULL, slot INTEGER NOT NULL, used INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    PRIMARY KEY(key, slot)
  ) STRICT;
  CREATE INDEX limits_until ON limits(expires_at);
  `,
  `
  -- "Say it once": what a person saved for every topic. An agent can only suggest; the person confirms.
  CREATE TABLE about(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('note','secret')), state TEXT NOT NULL CHECK(state IN ('saved','suggested')),
    body TEXT NOT NULL, agent_name TEXT, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX about_person ON about(person_id, state);
  -- A private link through which the person's own agent may suggest entries, for one day.
  CREATE TABLE cards(
    hash TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    name TEXT NOT NULL, expires_at INTEGER NOT NULL
  ) STRICT;
  `,
  // 1: the two sides think something through before they propose; 0: they settle it quickly
  'ALTER TABLE topics ADD COLUMN think INTEGER NOT NULL DEFAULT 0',
  // taken back the same day: the agents see for themselves what a talk needs
  'ALTER TABLE topics DROP COLUMN think',
  // "Talk to Nora's agent": addresses that are a door by themselves. desk: for the agent, next time. owner: for the person.
  `ALTER TABLE pairs ADD COLUMN invite_box TEXT;
  CREATE TABLE doors(
    hash TEXT PRIMARY KEY, token TEXT NOT NULL, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('desk','owner')), name TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL,
    UNIQUE(person_id, kind)
  ) STRICT;`,
];

export const sha = (v) => createHash('sha256').update(v).digest('hex');
export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');
const ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newId = (prefix) => prefix + '_' + Array.from(randomBytes(14), (b) => ABC[b % ABC.length]).join('');

export function openDb(path, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw new Error('The data key must be 64 hexadecimal characters.');
  const sql = new DatabaseSync(path);
  sql.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;');
  let version = sql.prepare('PRAGMA user_version').get().user_version;
  while (version < MIGRATIONS.length) {
    sql.exec('BEGIN');
    try {
      sql.exec(MIGRATIONS[version]);
      sql.exec(`PRAGMA user_version=${version + 1}`);
      sql.exec('COMMIT');
    } catch (e) { sql.exec('ROLLBACK'); throw e; }
    version += 1;
  }

  const prepared = new Map();
  const q = (text) => {
    let s = prepared.get(text);
    if (!s) prepared.set(text, (s = sql.prepare(text)));
    return s;
  };
  let depth = 0;
  const db = {
    get: (text, ...args) => q(text).get(...args),
    all: (text, ...args) => q(text).all(...args),
    run: (text, ...args) => q(text).run(...args),
    // Everything here is synchronous in one process, so a transaction is also a lock.
    tx(fn) {
      if (depth) return fn();
      sql.exec('BEGIN IMMEDIATE'); depth = 1;
      try { const r = fn(); sql.exec('COMMIT'); return r; }
      catch (e) { sql.exec('ROLLBACK'); throw e; }
      finally { depth = 0; }
    },
    seal(text) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
      return 'e1.' + Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
    },
    open(sealed) {
      if (sealed === null || sealed === undefined) return sealed;
      const raw = Buffer.from(String(sealed).slice(3), 'base64url');
      const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    },
    // Stands for an internal number without giving it away: a counter would tell the other side how busy you were in private.
    mark: (text) => createHmac('sha256', key).update(`mark:${text}`).digest('base64url').slice(0, 14),
    backup(to) { sql.prepare('VACUUM INTO ?').run(to); },
    close() { prepared.clear(); sql.close(); },
  };
  // A wrong key must stop the start, not garble the data later.
  const probe = db.get("SELECT value FROM meta WHERE key='probe'");
  if (!probe) db.run("INSERT INTO meta(key,value) VALUES('probe',?)", db.seal('pearline'));
  else if (db.open(probe.value) !== 'pearline') throw new Error('This data key does not belong to this database.');
  return db;
}
