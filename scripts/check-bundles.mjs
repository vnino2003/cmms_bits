// Checks the BUILT web apps (run `npm run build:public` / `npm run build:staff` first):
//  - the public bundle contains no staff code: no sign-in or session call, no protected API path,
//    no workspace shell, navigation or assistant;
//  - neither bundle contains a backend secret or a server-only environment variable name.
// Exit code 1 lists every finding. Used by `npm run check:bundles` and the e2e suite.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const read = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const n of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, n.name);
      if (n.isDirectory()) walk(p);
      else if (/\.(js|html|css|map)$/.test(n.name)) out.push([p, readFileSync(p, 'utf8')]);
    }
  };
  walk(dir);
  return out;
};

const STAFF_API = 'auth/login|auth/logout|me|inquiries|quotations|quotation-revisions|jobs|visits|receipts|complaints|documents|files|billing|admin|clients|equipment|instruments|procedures|catalog|requests|dashboard|workspace|notifications|integrations|email|correspondence|completion|inventory|lab|training/(programs|sessions|bookings)';
/** Strings only staff code contains. API paths are matched where a call starts (a quote, then the path). */
const STAFF_ONLY = [
  new RegExp('["\'`]/(' + STAFF_API + ')(?![A-Za-z0-9_-])'),
  /TrainingDeskView|must_change_password|Sign out|AppShell|CalAssistant|BiomedMascot|integrations[.]manage|settings[.]manage/,
];
/** Never in any browser bundle: server-only variable names and secret VALUE patterns (field labels are fine). */
const SECRETS = [/BSP_SECRET_KEY|DATABASE_URL|BSP_DB_PASSWORD|BSP_DEMO_PASSWORD|BSP_EMAIL_|E2e-Fictional|BEGIN [A-Z ]*PRIVATE KEY|GOCSPX-/];

const problems = [];
// --only=staff-web checks one app (the Vercel staff build, which does not build the public site).
const only = process.argv.find((x) => x.startsWith('--only='))?.slice(7);
for (const app of ['public-web', 'staff-web'].filter((x) => !only || x === only)) {
  const dist = join(root, 'apps', app, 'dist');
  if (!existsSync(join(dist, 'index.html'))) {
    problems.push(`${app}: not built (apps/${app}/dist/index.html missing)`);
    continue;
  }
  for (const [file, text] of read(dist)) {
    for (const re of SECRETS) {
      const m = text.match(re);
      if (m) problems.push(`${app}: ${file} contains "${m[0]}"`);
    }
    if (app !== 'public-web') continue;
    for (const re of STAFF_ONLY) {
      const m = text.match(re);
      if (m) problems.push(`public-web: ${file} contains staff-only "${m[0]}"`);
    }
  }
}
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Bundles OK: the public bundle has no staff code; no secrets in either bundle.');
