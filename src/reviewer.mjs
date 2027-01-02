// Makes the account for those who check Pearline for a directory: sample people, sample messages, a name and a password. Run it next to a running
// Pearline:  node src/reviewer.mjs LOGIN     Prints the password once. Running it again gives the same account a new password and a fresh stage.
import { randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeCore } from './core.mjs';
import { easySecret, newId, openDb } from './db.mjs';
import { makeDemo } from './demo.mjs';
import { makeTools } from './tools.mjs';

const env = process.env, data = env.DATA_DIR || '.local', file = env.REVIEW_FILE || join(data, 'review.json'), login = (process.argv[2] ?? '').trim().toLowerCase();
if (!/^[a-z0-9-]{3,40}$/.test(login)) { console.error('Usage: node src/reviewer.mjs LOGIN   (3 to 40 small letters, digits or hyphens)'); process.exit(2); }
const base = (env.BASE_URL || 'http://localhost:8787').replace(/\/+$/, ''), config = { base, path: new URL(base).pathname.replace(/\/+$/, ''), keepDays: 30, maxPeople: 1e9 };
const db = openDb(join(data, 'pearline.db'), readFileSync(env.DATA_KEY_FILE || join(data, 'data.key'), 'utf8').trim()), core = makeCore({ db, config }), demo = makeDemo({ db, core, tools: makeTools({ core, db, config }), config });
const all = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}; let id = all[login]?.person;
if (!id || !core.person(id)) { id = newId('p'); db.run('INSERT INTO people(id,name,email,created_at,seen_at) VALUES(?,?,?,?,?)', id, 'Maya', `review:${login}`, Date.now(), Date.now()); } // the mark keeps the account: nobody can sign in with it
demo.stage(id);
const password = `${easySecret().slice(0, 6)}-${easySecret().slice(0, 6)}-${easySecret().slice(0, 6)}`, salt = randomBytes(16).toString('hex');
all[login] = { person: id, salt, hash: scryptSync(password, Buffer.from(salt, 'hex'), 32).toString('hex') };
writeFileSync(`${file}.new`, JSON.stringify(all), { mode: 0o600 }); renameSync(`${file}.new`, file); demo.stop(); db.close();
console.log(JSON.stringify({ login, password, sign_in: `${base}/app`, person: 'Maya' }));
