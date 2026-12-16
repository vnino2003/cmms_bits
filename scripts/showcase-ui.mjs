// SHOWCASE demo (fictional data only; docs/13-ROLE-WORKSPACES.md). Separate from the normal demo.
//   API  http://127.0.0.1:8793  database backend/data/provider-showcase.db.gz (create it with
//        `npm run demo:showcase`; accounts and password are in backend/data/showcase-credentials.txt)
//   UI   http://staff.localhost:5190  (staff app, Vite dev)
// Leaves the normal demo (public 5174 / staff 5175 / API 8788), its database and uploads alone.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer as createTcpServer, connect as tcpConnect } from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
if (!existsSync(`${root}backend/data/provider-showcase.db.gz`)) {
  console.error('Showcase database missing. Create it first: npm run demo:showcase');
  process.exit(1);
}
/*
 * --lan (npm run showcase:lan): open the staff app to phones on the same Wi-Fi at http://<this PC's LAN address>:5190.
 * Only the staff app listens on the network; the API stays on 127.0.0.1 behind the app's own proxy. Plain http, so
 * phone cameras are not available there (browsers allow the camera only on https or localhost): type the code instead.
 */
const lan = process.argv.includes('--lan');
function lanAddress() {
  const all = Object.entries(networkInterfaces()).flatMap(([name, xs]) => (xs ?? []).filter((x) => x.family === 'IPv4' && !x.internal).map((x) => ({ name, address: x.address })));
  const wifi = all.find((x) => /wi-?fi|wlan|wireless/i.test(x.name) && /^(192\.168|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address));
  return (process.env.SHOWCASE_LAN_IP || wifi?.address || all.find((x) => !/vmware|vethernet|virtual|wsl/i.test(x.name))?.address || '').trim();
}
const lanIp = lan ? lanAddress() : '';
if (lan && !lanIp) {
  console.error('No LAN address found. Set SHOWCASE_LAN_IP to this PC\'s Wi-Fi IPv4 address.');
  process.exit(1);
}
// With a certificate in backend/data/lan-tls (self-signed, git-ignored), the LAN app runs on https so phone cameras work.
const tls = { cert: `${root}backend/data/lan-tls/cert.pem`, key: `${root}backend/data/lan-tls/key.pem` };
const lanHttps = lan && existsSync(tls.cert) && existsSync(tls.key);
const scheme = lanHttps ? 'https' : 'http';
const ORIGINS = { BSP_STAFF_WEB_ORIGIN: lan ? `${scheme}://${lanIp}:5190` : 'http://staff.localhost:5190', BSP_PUBLIC_WEB_ORIGIN: 'http://public.localhost:5191', ...(lanHttps ? { BSP_DEV_TLS_CERT: tls.cert, BSP_DEV_TLS_KEY: tls.key } : {}) };
if (lan) console.log(`\n  Staff app on this network: ${scheme}://${lanIp}:5190/  (open the same address on the PC and on the phone${lanHttps ? '; self-signed certificate: accept the browser warning once' : ''})\n`);
const env = (extra) => ({ ...process.env, ...ORIGINS, ...extra });
const procs = [
  spawn('npx tsx src/main.ts', {
    cwd: `${root}backend`,
    shell: true,
    stdio: 'inherit',
    env: env({ BSP_PROFILE: 'development', BSP_PORT: '8793', BSP_LOCAL_DB: 'data/provider-showcase.db.gz', BSP_UPLOAD_DIR: 'data/showcase-uploads' }),
  }),
  // --bypass-lock: the normal staff app may run from the same folder on 5175.
  // LAN over https: Vite listens on 127.0.0.1:5188; the port switch below owns 5190 on the network.
  spawn(lanHttps ? 'npx vite --bypass-lock --host 127.0.0.1' : lan ? 'npx vite --bypass-lock --host 0.0.0.0' : 'npx vite --bypass-lock', { cwd: `${root}apps/staff-web`, shell: true, stdio: 'inherit', env: env({ BSP_STAFF_WEB_PORT: lanHttps ? '5188' : '5190', BSP_API_PROXY: 'http://127.0.0.1:8793', ...(lanHttps ? { BSP_DEV_HMR_CLIENT_PORT: '5190' } : {}) }) }),
];
/*
 * LAN over https: one port (5190) for both schemes. A TLS handshake is passed to Vite; a plain http request (a phone
 * that typed the address without https://) gets a redirect to the https address. The target host is this PC's LAN
 * address (fixed), never taken from the request.
 */
if (lanHttps) {
  const sw = createTcpServer((sock) => {
    sock.on('error', () => sock.destroy());
    sock.once('data', (buf) => {
      if (buf[0] === 0x16) {
        const up = tcpConnect(5188, '127.0.0.1', () => { up.write(buf); sock.pipe(up).pipe(sock); });
        up.on('error', () => sock.destroy());
        sock.on('close', () => up.destroy());
        return;
      }
      const path = /^[A-Z]+ (\/[^\s]*) HTTP/.exec(buf.toString('latin1'))?.[1] ?? '/';
      const safe = path.startsWith('//') ? '/' : path;
      sock.end(`HTTP/1.1 301 Moved Permanently\r\nLocation: https://${lanIp}:5190${safe}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    });
  });
  sw.listen(5190, '0.0.0.0');
  process.on('exit', () => sw.close());
}
// Stop the whole process tree (on Windows the shell wrapper alone would leave node running).
const stop = () => procs.forEach((p) => (process.platform === 'win32' ? spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' }) : p.kill()));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const p of procs) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
