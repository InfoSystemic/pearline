// A stand-in for the web proxy: HTTPS in front of a local Pearline, so a test browser can use the real address.
// Usage: node tls.mjs PORT TARGET_PORT KEY CERT
import { createServer } from 'node:https';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
const [port, target, key, cert] = process.argv.slice(2);
createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (q, r) => {
  const p = request({ host: '127.0.0.1', port: target, path: q.url, method: q.method, headers: { ...q.headers, 'x-real-ip': '203.0.113.7' } }, (a) => { r.writeHead(a.statusCode, a.headers); a.pipe(r); });
  p.on('error', () => r.destroy()); r.on('close', () => p.destroy()); q.pipe(p);
}).listen(Number(port), '127.0.0.1');
