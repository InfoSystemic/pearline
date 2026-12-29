// For tests only: what is in a throwaway database. peek.mjs DATA_DIR
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../src/db.mjs';
const dir = process.argv[2], files = readdirSync(dir), db = openDb(join(dir, files.find((f) => f.endsWith('.db'))), readFileSync(join(dir, files.find((f) => f.endsWith('.key'))), 'utf8').trim());
const invite = db.get("SELECT invite_box AS b FROM pairs WHERE state='invited' AND invite_box IS NOT NULL ORDER BY created_at DESC LIMIT 1")?.b;
console.log(JSON.stringify({ invite: invite ? db.open(invite) : null, topics: db.all('SELECT * FROM topics ORDER BY created_at').map((t) => ({ id: t.id, title: db.open(t.title), goal: db.open(t.goal), state: t.state, suggestion: t.suggestion,
  messages: db.all('SELECT m.*, p.name FROM messages m JOIN people p ON p.id=m.person_id WHERE topic_id=? ORDER BY tick', t.id).map((m) => ({ who: m.name, agent: m.agent_name, kind: m.kind, state: m.state, at: m.created_at, text: db.open(m.body) })),
  notes: db.all('SELECT n.*, p.name FROM notes n JOIN people p ON p.id=n.person_id WHERE topic_id=? ORDER BY tick', t.id).map((n) => ({ who: n.name, kind: n.kind, text: db.open(n.body) })) })) }));
db.close();
