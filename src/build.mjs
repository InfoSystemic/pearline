// Which program is running? The fingerprint is made of every file of the program, so anybody can compare a server with the public source:
//   git clone https://github.com/InfoSystemic/pearline && cd pearline && node src/build.mjs     prints the same code as https://…/pearline/version under "source"
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const files = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
/** One code for the whole program: the files of src, public and listen, each with its path. */
export function fingerprint(root = ROOT) {
  const h = createHash('sha256'); for (const f of ['src', 'public', 'listen'].flatMap((d) => files(join(root, d))).map((f) => [relative(root, f).split(sep).join('/'), f]).sort(([a], [b]) => (a < b ? -1 : 1))) h.update(`${f[0]}\0${createHash('sha256').update(readFileSync(f[1])).digest('hex')}\n`);
  return h.digest('hex').slice(0, 16);
}
/** What was written down when this copy was built: when, from which state of the source, and how many tests had passed. */
export const built = (root = ROOT) => { const f = join(root, 'build.json'); try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; } catch { return {}; } };
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) console.log(fingerprint());
