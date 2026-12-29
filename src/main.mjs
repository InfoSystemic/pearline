// Starts Pearline. Settings come from the environment; see README.md.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { openDb } from './db.mjs';
import { makeApp } from './app.mjs';

const env = process.env;
const base = (env.BASE_URL || 'http://localhost:8787').replace(/\/+$/, ''), url = new URL(base);
const data = env.DATA_DIR || '.local';
mkdirSync(data, { recursive: true, mode: 0o700 });

// The key that encrypts what people write. It should live apart from the database and its backups.
const keyFile = env.DATA_KEY_FILE || join(data, 'data.key');
if (!existsSync(keyFile)) {
  if (url.protocol === 'https:' && !env.MAKE_KEY) { console.error(`No data key at ${keyFile}. Make one first: openssl rand -hex 32`); process.exit(1); }
  writeFileSync(keyFile, randomBytes(32).toString('hex'), { mode: 0o600 });
  chmodSync(keyFile, 0o600);
}

const config = {
  base, origin: url.origin, host: url.host, rpId: url.hostname, secure: url.protocol === 'https:',
  trustProxy: env.TRUST_PROXY === '1', maxPeople: Number(env.MAX_PEOPLE || 2000), keepDays: Number(env.KEEP_DAYS || 30), guestsPerHour: Number(env.GUESTS_PER_HOUR || 400),
  operator: env.OPERATOR || '', contact: env.CONTACT || '', note: env.PRIVACY_NOTE || '', // who runs this copy; shown on /privacy and /terms
  mailDir: env.MAIL_DIR || null,
  smtp: env.SMTP_HOST ? { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 465), user: env.SMTP_USER, pass: env.SMTP_PASS_FILE ? readFileSync(env.SMTP_PASS_FILE, 'utf8').trim() : env.SMTP_PASS, from: env.SMTP_FROM || env.SMTP_USER } : null,
};
const db = openDb(join(data, 'pearline.db'), readFileSync(keyFile, 'utf8').trim());
const app = makeApp({ db, config });

const tidyUp = () => { try { app.core.sweep(); } catch (e) { console.error('sweep failed:', e.message); } };
// A whole copy of the database next to it, so a file backup never catches it half written.
const copy = () => { try { const to = join(data, 'backup.db'), tmp = `${to}.new`; rmSync(tmp, { force: true }); db.backup(tmp); renameSync(tmp, to); } catch (e) { console.error('backup failed:', e.message); } };
tidyUp();
const timers = [setInterval(tidyUp, 60_000), setInterval(copy, 3_600_000)];

// One unexpected mistake must not take everybody's topics offline. Many in a row must, so that the restart helps.
let slips = 0;
setInterval(() => { slips = 0; }, 60_000).unref();
for (const kind of ['uncaughtException', 'unhandledRejection']) process.on(kind, (e) => { console.error(new Date().toISOString(), kind, e?.stack?.split('\n').slice(0, 4).join(' | ')); if ((slips += 1) > 20) process.exit(1); });

const port = Number(env.PORT || 8787), host = env.BIND || '127.0.0.1';
app.server.listen(port, host, () => console.log(`Pearline ${app.version} at ${base} (listening on ${host}:${port})`));
const end = () => { timers.forEach(clearInterval); app.server.close(); app.server.closeAllConnections(); db.close(); process.exit(0); };
process.on('SIGTERM', end); process.on('SIGINT', end);
