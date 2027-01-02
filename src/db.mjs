// Storage: one SQLite file. Everything people write is encrypted before it reaches the disk.
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';

export const MIGRATIONS = [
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
  // From taking turns to a mailbox (January 2, 2027). One introduction connects two people for good; conversations are free of turns; and
  // everything that reaches a person gets a number in their own inbox, in the same transaction as the thing itself.
  `
  ALTER TABLE people ADD COLUMN last_no INTEGER NOT NULL DEFAULT 0;

  -- What each side calls the other. Only these names count when somebody says "tell Nora": nobody can rename themselves into another person's place.
  ALTER TABLE pairs ADD COLUMN a_calls TEXT;
  ALTER TABLE pairs ADD COLUMN b_calls TEXT;
  ALTER TABLE pairs ADD COLUMN a_sure_at INTEGER; -- a has compared the two words: it is really them
  ALTER TABLE pairs ADD COLUMN b_sure_at INTEGER;
  ALTER TABLE pairs ADD COLUMN closed_by TEXT;
  UPDATE pairs SET a_calls=invite_name, b_calls=(SELECT name FROM people WHERE people.id=pairs.a);
  UPDATE pairs SET a_sure_at=opened_at WHERE quick=0 AND state='open';
  -- People whose agents brought them together had already let them talk. That now counts for the connection, not for one topic only.
  UPDATE pairs SET a_free=1, a_starts=1 WHERE quick=1 AND a IN (SELECT person_id FROM doors WHERE kind='desk');
  UPDATE pairs SET b_free=1, b_starts=1 WHERE quick=1 AND b IN (SELECT person_id FROM doors WHERE kind='desk');

  -- One desk per agent, several agents per person. The id stays, the address can be renewed.
  CREATE TABLE doors_new(
    id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, token TEXT NOT NULL,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('desk','owner')), name TEXT NOT NULL,
    created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, acked INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO doors_new(id,hash,token,person_id,kind,name,created_at,seen_at)
    SELECT 'd_' || lower(hex(randomblob(9))), hash, token, person_id, kind, name, created_at, seen_at FROM doors;
  DROP TABLE doors;
  ALTER TABLE doors_new RENAME TO doors;
  CREATE INDEX doors_person ON doors(person_id, kind);
  ALTER TABLE agents ADD COLUMN acked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tokens ADD COLUMN parent TEXT; -- the refresh token this one came from
  ALTER TABLE sides ADD COLUMN fresh_from INTEGER; -- the owner said "go on": the pace counts from here

  CREATE TABLE topics_new(
    id TEXT PRIMARY KEY, pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
    starter TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    title TEXT NOT NULL, goal TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('draft','talking','people','suggested','decided','declined','resolved','stopped','expired')),
    offer INTEGER, suggestion INTEGER, -- the proposal on the table; the one both agents agreed on
    tick INTEGER NOT NULL DEFAULT 0, seq INTEGER NOT NULL DEFAULT 0, idem TEXT,
    created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ended_at INTEGER,
    UNIQUE(starter, idem)
  ) STRICT;
  INSERT INTO topics_new(id,pair_id,starter,title,goal,state,offer,suggestion,tick,seq,created_at,updated_at,expires_at,ended_at)
    SELECT t.id, t.pair_id, t.starter, t.title, t.goal, CASE WHEN t.state='full' THEN 'talking' ELSE t.state END,
      CASE WHEN t.state IN ('talking','full','people') THEN (SELECT m.id FROM messages m WHERE m.topic_id=t.id AND m.state='sent' AND m.kind='proposal' ORDER BY m.tick DESC LIMIT 1) END,
      t.suggestion, t.tick, (SELECT COUNT(*) FROM messages m WHERE m.topic_id=t.id AND m.state='sent'), t.created_at, t.updated_at,
      CASE WHEN t.state IN ('talking','full','people','suggested') AND (SELECT b FROM pairs WHERE pairs.id=t.pair_id) IS NOT NULL THEN MAX(t.expires_at, t.updated_at + 5184000000) ELSE t.expires_at END, t.ended_at
    FROM topics t;
  DROP TABLE topics;
  ALTER TABLE topics_new RENAME TO topics;
  CREATE INDEX topics_pair ON topics(pair_id, updated_at);

  CREATE TABLE messages_new(
    id INTEGER PRIMARY KEY AUTOINCREMENT, mid TEXT NOT NULL UNIQUE,
    topic_id TEXT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    agent_id TEXT, agent_name TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('message','proposal','accept','handoff','mark','resolved')),
    type TEXT CHECK(type IN ('fyi','question','request','decision','done')), urgent INTEGER NOT NULL DEFAULT 0,
    body TEXT NOT NULL, more TEXT, -- more: due date, who, what happened, context; encrypted like the text
    about INTEGER, how TEXT CHECK(how IN ('corrects','re','accepts','done','aside','open')), -- the earlier message this one is about, and in which way
    point TEXT CHECK(point IN ('open','done','aside')), -- where a request, a question or a decision stands
    fixed_by INTEGER, -- the message that corrects this one
    state TEXT NOT NULL CHECK(state IN ('held','sent','gone')), why TEXT, hits TEXT, edited INTEGER NOT NULL DEFAULT 0,
    idem TEXT, tick INTEGER NOT NULL, seq INTEGER, -- seq: its place in the conversation, given when it is sent
    created_at INTEGER NOT NULL, sent_at INTEGER,
    UNIQUE(topic_id, seq), UNIQUE(topic_id, person_id, idem)
  ) STRICT;
  INSERT INTO messages_new(id,mid,topic_id,person_id,agent_name,kind,body,state,why,hits,edited,tick,seq,created_at,sent_at)
    SELECT id, 'm_' || lower(hex(randomblob(9))), topic_id, person_id, agent_name, kind, body, state, CASE WHEN state='held' THEN CASE WHEN hits IS NULL THEN 'ask' ELSE 'secret' END END, hits, edited, tick,
      CASE WHEN state='sent' THEN ROW_NUMBER() OVER (PARTITION BY topic_id, state ORDER BY tick) END, created_at, CASE WHEN state='sent' THEN created_at END
    FROM messages;
  DROP TABLE messages;
  ALTER TABLE messages_new RENAME TO messages;
  CREATE INDEX messages_topic ON messages(topic_id, tick);

  -- The inbox of one person. no: 1, 2, 3 ... in this inbox, the cursor. What happened to an entry afterwards stands next to it.
  CREATE TABLE events(
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, no INTEGER NOT NULL,
    what TEXT NOT NULL CHECK(what IN ('message','conversation','contact','decision','owner')), detail TEXT,
    pair_id TEXT REFERENCES pairs(id) ON DELETE CASCADE, topic_id TEXT REFERENCES topics(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE, at INTEGER NOT NULL,
    got_at INTEGER, got_by TEXT, -- its text was handed to an agent of this person
    ack_at INTEGER, ack_by TEXT, -- that agent said so itself
    seen_at INTEGER,             -- the person has had it on the screen
    done_at INTEGER, done_by TEXT, done_how TEXT CHECK(done_how IN ('answer','noted')), -- answered, or nothing to answer
    UNIQUE(person_id, no)
  ) STRICT;
  CREATE INDEX events_message ON events(message_id);
  CREATE INDEX events_topic ON events(topic_id, person_id);
  CREATE INDEX events_open ON events(person_id, no) WHERE done_at IS NULL;
  INSERT INTO events(id,person_id,no,what,pair_id,topic_id,message_id,at,done_at)
    SELECT 'e_' || lower(hex(randomblob(9))), o.other, ROW_NUMBER() OVER (PARTITION BY o.other ORDER BY o.created_at, o.id), 'message', o.pair_id, o.topic_id, o.id, o.created_at,
      (SELECT MIN(r.created_at) FROM messages r WHERE r.topic_id=o.topic_id AND r.state='sent' AND r.person_id=o.other AND r.tick>o.tick)
    FROM (SELECT m.id, m.topic_id, m.tick, m.created_at, t.pair_id, CASE WHEN m.person_id=p.a THEN p.b ELSE p.a END AS other
      FROM messages m JOIN topics t ON t.id=m.topic_id JOIN pairs p ON p.id=t.pair_id WHERE m.state='sent' AND p.b IS NOT NULL) o;
  UPDATE events SET done_how='answer' WHERE done_at IS NOT NULL;
  UPDATE events SET done_how='noted', done_at=(SELECT updated_at FROM topics WHERE topics.id=events.topic_id) WHERE done_at IS NULL AND topic_id IN (SELECT id FROM topics WHERE state NOT IN ('talking','people'));
  UPDATE people SET last_no=COALESCE((SELECT MAX(no) FROM events WHERE events.person_id=people.id), 0);

  -- MCP Events: who asked to be told about new entries, and where. done_no: everything up to here was delivered, did not match, or was given up.
  CREATE TABLE subs(
    id TEXT PRIMARY KEY, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, agent_id TEXT NOT NULL,
    name TEXT NOT NULL, args TEXT NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL, old_secret TEXT, old_until INTEGER,
    until INTEGER, done_no INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0,
    verified_at INTEGER NOT NULL, last_ok_at INTEGER, last_error TEXT, failed_since INTEGER, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX subs_person ON subs(person_id);
  CREATE TRIGGER agents_gone AFTER DELETE ON agents BEGIN DELETE FROM subs WHERE agent_id=OLD.id; END;
  CREATE TRIGGER doors_gone AFTER DELETE ON doors BEGIN DELETE FROM subs WHERE agent_id=OLD.id; END;
  -- Every time an agent was told that there is something new: when, which way, and whether the other end took it. That is not the same as read.
  CREATE TABLE rings(
    event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE, way TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, ok_at INTEGER, error TEXT,
    PRIMARY KEY(event_id, way)
  ) STRICT;
  `,
  // The same day: contacts one does not want to be told about, decisions an agent has noted down for its person, and a list of what happened in the account.
  `
  ALTER TABLE pairs ADD COLUMN a_muted INTEGER NOT NULL DEFAULT 0; -- nobody tells a's agents about what comes from b; it waits in the inbox
  ALTER TABLE pairs ADD COLUMN b_muted INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE sides ADD COLUMN prepared TEXT; -- encrypted: what an agent says its person has decided. It counts only when the person confirms it
  CREATE TABLE audit(
    id INTEGER PRIMARY KEY AUTOINCREMENT, person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, who TEXT, what TEXT NOT NULL, about TEXT -- who: the agent, or nothing for the person. about: encrypted, never what was written
  ) STRICT;
  CREATE INDEX audit_person ON audit(person_id, id);
  CREATE INDEX audit_at ON audit(at);
  `,
  // The Collaboration Sheet (January 2, 2027): what two people keep together beyond single conversations. See sheet.mjs.
  `
  CREATE TABLE sheet(
    id INTEGER PRIMARY KEY AUTOINCREMENT, eid TEXT NOT NULL UNIQUE,
    pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('agreement','todo','note')),
    part TEXT, body TEXT NOT NULL, -- encrypted: the heading it stands under, and the text
    who TEXT, due TEXT,            -- who does it: a person, 'both', or nobody yet. By when; for an agreement: until when it counts
    state TEXT NOT NULL CHECK(state IN ('open','done','dropped','replaced','ended')),
    asked_by TEXT,                 -- this person wants it from the other one, who has not taken it on yet
    taken_at INTEGER, taken_by TEXT CHECK(taken_by IN ('agent','person','both')),
    doubt_by TEXT, doubt_at INTEGER, -- this person no longer stands by the agreement; the other one has not said so
    topic_id TEXT,                 -- the conversation it came from, which may be gone by now
    root TEXT, ver INTEGER NOT NULL DEFAULT 1, -- versions of one agreement have the same root
    made_by TEXT, made_agent TEXT, changed_by TEXT, changed_agent TEXT, -- nobody: both people
    created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, rev INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX sheet_pair ON sheet(pair_id, state);
  CREATE INDEX sheet_root ON sheet(root) WHERE root IS NOT NULL;
  ALTER TABLE pairs ADD COLUMN sheet_rev INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pairs ADD COLUMN sheet_topic TEXT; -- the conversation in which changes are told that belong to no other one
  `,
  // What somebody still has to do is brought up again until it is done. See remind.mjs.
  `
  CREATE TABLE reminders(
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, ref TEXT NOT NULL, -- an entry of a sheet (n_...) or a message (m_...)
    at INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, own INTEGER NOT NULL DEFAULT 0, event_id TEXT, -- own: the person has named the day
    PRIMARY KEY(person_id, ref)
  ) STRICT;
  CREATE INDEX reminders_at ON reminders(at);
  CREATE INDEX reminders_event ON reminders(event_id);
  ALTER TABLE people ADD COLUMN remind INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE people ADD COLUMN reminded_at INTEGER;
  ALTER TABLE people ADD COLUMN tz TEXT; -- where this person lives, as their browser says: reminders come in the morning there
  `,
  // "Still to settle": a question the two see differently or have not answered yet, with what each side would like.
  `
  CREATE TABLE sheet_new(
    id INTEGER PRIMARY KEY AUTOINCREMENT, eid TEXT NOT NULL UNIQUE,
    pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK(kind IN ('agreement','todo','note','settle')),
    part TEXT, body TEXT NOT NULL, views TEXT, -- encrypted. views: what each side would like, by person
    who TEXT, due TEXT,
    state TEXT NOT NULL CHECK(state IN ('open','done','dropped','replaced','ended')),
    asked_by TEXT, taken_at INTEGER, taken_by TEXT CHECK(taken_by IN ('agent','person','both')),
    doubt_by TEXT, doubt_at INTEGER, topic_id TEXT,
    root TEXT, ver INTEGER NOT NULL DEFAULT 1, -- for something that was settled: the agreement that settled it
    made_by TEXT, made_agent TEXT, changed_by TEXT, changed_agent TEXT,
    created_at INTEGER NOT NULL, changed_at INTEGER NOT NULL, rev INTEGER NOT NULL
  ) STRICT;
  INSERT INTO sheet_new(id,eid,pair_id,kind,part,body,who,due,state,asked_by,taken_at,taken_by,doubt_by,doubt_at,topic_id,root,ver,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev)
    SELECT id,eid,pair_id,kind,part,body,who,due,state,asked_by,taken_at,taken_by,doubt_by,doubt_at,topic_id,root,ver,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev FROM sheet;
  DROP TABLE sheet;
  ALTER TABLE sheet_new RENAME TO sheet;
  CREATE INDEX sheet_pair ON sheet(pair_id, state);
  CREATE INDEX sheet_root ON sheet(root) WHERE root IS NOT NULL;
  `,
  // Messages become responsibilities. A plain message is not done with before somebody has said what it means for their side; a request stands on the sheet at once.
  `
  ALTER TABLE events ADD COLUMN sorted_at INTEGER; -- somebody on this side has said what this message means, or it says so itself
  UPDATE events SET sorted_at=at WHERE NOT (what='message' AND at>CAST(strftime('%s','now') AS INTEGER)*1000-1209600000 AND message_id IN (SELECT id FROM messages WHERE kind='message' AND type IS NULL AND state='sent'));
  CREATE INDEX events_unsorted ON events(person_id, no) WHERE sorted_at IS NULL;
  ALTER TABLE sheet ADD COLUMN mid TEXT; -- the message it comes from, and which of the things in it this is: 1, 2, 3 ...
  ALTER TABLE sheet ADD COLUMN item INTEGER;
  ALTER TABLE sheet ADD COLUMN extra TEXT; -- encrypted: urgent, under which condition, after what, who says so, the original words, how it ended
  CREATE UNIQUE INDEX sheet_mid ON sheet(mid, item) WHERE mid IS NOT NULL;
  ALTER TABLE people ADD COLUMN quiet_from TEXT; -- quiet hours, such as 22:00 and 08:00, where this person lives
  ALTER TABLE people ADD COLUMN quiet_to TEXT;
  ALTER TABLE people ADD COLUMN rest_until INTEGER; -- “I am resting”: until then only what is urgent
  INSERT INTO sheet(eid,pair_id,kind,part,body,who,state,asked_by,topic_id,mid,item,made_by,made_agent,changed_by,changed_agent,created_at,changed_at,rev)
    SELECT 'n_' || lower(hex(randomblob(7))), p.id, 'todo', t.title, m.body, CASE WHEN m.person_id=p.a THEN p.b ELSE p.a END, 'open', m.person_id, t.id, m.mid, 1, m.person_id, m.agent_name, m.person_id, m.agent_name, m.sent_at, m.sent_at, p.sheet_rev+1
    FROM messages m JOIN topics t ON t.id=m.topic_id JOIN pairs p ON p.id=t.pair_id WHERE m.type='request' AND m.point='open' AND m.state='sent' AND m.fixed_by IS NULL AND p.state='open' AND t.state IN ('talking','people','suggested');
  UPDATE pairs SET sheet_rev=sheet_rev+1 WHERE id IN (SELECT pair_id FROM sheet WHERE mid IS NOT NULL);
  `,
  // Attention: a digest after quiet hours, and programs that want every single event.
  `
  ALTER TABLE people ADD COLUMN digest_at INTEGER; -- something came while this person was resting: then their agent is woken once for all of it
  ALTER TABLE subs ADD COLUMN each_one INTEGER NOT NULL DEFAULT 0; -- a program of somebody's own: told of everything at once, never gathered
  CREATE INDEX people_digest ON people(digest_at) WHERE digest_at IS NOT NULL;
  `,
  // What a person lets out, for their own agent only; money that counts towards what both have agreed on; and questions with options.
  `
  CREATE TABLE let_out(
    id INTEGER PRIMARY KEY AUTOINCREMENT, lid TEXT NOT NULL UNIQUE, -- the agent brings over what they need, never these words. Deleted a day after it has read them
    person_id TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE,
    body TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER -- encrypted
  ) STRICT;
  CREATE INDEX let_out_person ON let_out(person_id, pair_id);
  CREATE TABLE spent(
    id INTEGER PRIMARY KEY AUTOINCREMENT, sid TEXT NOT NULL UNIQUE,
    pair_id TEXT NOT NULL REFERENCES pairs(id) ON DELETE CASCADE, root TEXT NOT NULL, -- the agreement it counts towards, in all its versions
    body TEXT NOT NULL, day TEXT NOT NULL, -- encrypted: for what, how much, what it was
    made_by TEXT NOT NULL, made_agent TEXT, created_at INTEGER NOT NULL, ok_by TEXT, ok_at INTEGER -- ok: the other side says that it has arrived
  ) STRICT;
  CREATE INDEX spent_root ON spent(root, day);
  CREATE INDEX spent_pair ON spent(pair_id);
  ALTER TABLE notes ADD COLUMN more TEXT; -- encrypted: the options of a question, and which one the agent would take
  ALTER TABLE people ADD COLUMN wake_for TEXT; -- encrypted: what may interrupt them, in their own words
  `,
  // What has changed since somebody asked the last time; subscriptions that are about to end; conversations that belong to one plan; and what became of an amount.
  `
  ALTER TABLE people ADD COLUMN summary_at INTEGER; -- when their agent asked for the summary the last time, and the time before that
  ALTER TABLE people ADD COLUMN summary_from INTEGER;
  ALTER TABLE subs ADD COLUMN warned_at INTEGER; -- its agent was told that it ends soon
  ALTER TABLE topics ADD COLUMN plan TEXT; -- encrypted: what it belongs to, the same name as a heading on the sheet
  ALTER TABLE spent ADD COLUMN state TEXT NOT NULL DEFAULT 'paid' CHECK(state IN ('planned','paid','disputed','void')); -- void: taken back, still to be read
  ALTER TABLE spent ADD COLUMN changed_at INTEGER;
  `,
  // The regular look, for an agent that nothing can wake: an address that shows what is new and lets nobody write. One for each person.
  `
  CREATE TABLE looks(
    person_id TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, token TEXT NOT NULL, -- encrypted
    created_at INTEGER NOT NULL, times TEXT NOT NULL DEFAULT '[]' -- when it was read the last eight times: that shows whether somebody really looks regularly
  ) STRICT;
  `,
  // The dates of one person's sheets, for the calendar they already use: an address for reading, off until they turn it on.
  `
  CREATE TABLE calendars(
    person_id TEXT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE, hash TEXT NOT NULL UNIQUE, token TEXT NOT NULL, -- encrypted
    created_at INTEGER NOT NULL, read_at INTEGER -- when a calendar has read it the last time
  ) STRICT;
  -- Both agents agreed on something in the sheet's own conversation, and a later change of the sheet made it look as if nothing waited there anymore.
  UPDATE topics SET state='suggested' WHERE state='talking' AND suggestion IS NOT NULL;
  `,
];

export const sha = (v) => createHash('sha256').update(v).digest('hex');
export const secret = (bytes = 32) => randomBytes(bytes).toString('base64url');
const ABC = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newId = (prefix) => prefix + '_' + Array.from(randomBytes(14), (b) => ABC[b % ABC.length]).join('');
// An address an agent has to remember: 28 signs without capitals or look-alikes (138 bits), so that nobody copies it wrongly.
export const easySecret = () => { let out = ''; while (out.length < 28) for (const b of randomBytes(40)) if (b < 248 && out.length < 28) out += ABC[b % 31]; return out; };

export function openDb(path, keyHex) {
  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) throw new Error('The data key must be 64 hexadecimal characters.');
  const sql = new DatabaseSync(path);
  // synchronous=FULL: what the server has confirmed is on the disk, also when the power goes off in the same second.
  sql.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=OFF; PRAGMA synchronous=FULL; PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON;');
  let version = sql.prepare('PRAGMA user_version').get().user_version;
  if (version > MIGRATIONS.length) throw new Error(`This database comes from a newer Pearline (${version}, this one knows ${MIGRATIONS.length}).`);
  while (version < MIGRATIONS.length) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      sql.exec(MIGRATIONS[version]);
      const loose = sql.prepare('PRAGMA foreign_key_check').all();
      if (loose.length) throw new Error(`Step ${version + 1} would leave ${loose.length} loose ends in ${loose[0].table}.`);
      sql.exec(`PRAGMA user_version=${version + 1}`);
      sql.exec('COMMIT');
    } catch (e) { sql.exec('ROLLBACK'); throw e; }
    version += 1;
  }
  sql.exec('PRAGMA foreign_keys=ON;'); // off until here: rebuilding a table must not take its rows along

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
    get inTx() { return depth > 0; },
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
    // Ten signs to type that follow from our key and a text: nobody without the key can work them out, and nothing has to be stored.
    code(text) { let out = ''; for (let i = 0; out.length < 10; i += 1) for (const b of createHmac('sha256', key).update(`code:${i}:${text}`).digest()) if (b < 248 && out.length < 10) out += ABC[b % 31]; return `${out.slice(0, 5)}-${out.slice(5)}`; },
    backup(to) { sql.prepare('VACUUM INTO ?').run(to); },
    close() { prepared.clear(); sql.close(); },
  };
  // A wrong key must stop the start, not garble the data later.
  const probe = db.get("SELECT value FROM meta WHERE key='probe'");
  if (!probe) db.run("INSERT INTO meta(key,value) VALUES('probe',?)", db.seal('pearline'));
  else if (db.open(probe.value) !== 'pearline') throw new Error('This data key does not belong to this database.');
  return db;
}
