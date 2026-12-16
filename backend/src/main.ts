import { serve } from '@hono/node-server';
import { createApp } from './app';
import { loadConfig, startupBlockers } from './config';
import { migrate, openDb } from './db/migrate';
import { housekeeping } from './modules/receipts';
import { syncMailbox } from './core/gmail-sync';
import { processOutbox } from './core/mail';

const log = (msg: string, extra: Record<string, unknown> = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), msg, ...extra }));

async function main() {
  const config = loadConfig();
  const blockers = startupBlockers(config);
  if (blockers.length) {
    for (const b of blockers) log('startup blocked', { problem: b });
    process.exit(1);
  }
  const db = await openDb(config, log);
  const ran = await migrate(db, (m) => log(m));
  log('database ready', { kind: db.kind, file: config.localDbFile, migrations_applied: ran.length, profile: config.profile });
  const app = createApp({ config, db, log, now: () => new Date() });
  const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => log('api listening', { port: info.port, host: config.host }));
  // One scheduler per process: reminders and quotation expiry. Run more than one API process only with an external scheduler.
  const timer = setInterval(() => void housekeeping(db, new Date()).then((r) => (r.receipt_reminders || r.expired_quotations ? log('housekeeping', r) : undefined)).catch((e) => log('housekeeping failed', { error: (e as Error).message })), 15 * 60_000);
  // Company e-mail outbox: due messages every 30 s (test sink by default outside production).
  let sending = false;
  const mailTimer = setInterval(() => {
    if (sending) return;
    sending = true;
    void processOutbox(db, config, new Date())
      .then((r) => (r.picked ? log('outbox', r) : undefined))
      .catch((e) => log('outbox failed', { error: (e as Error).message }))
      .finally(() => (sending = false));
  }, 30_000);
  // docs/34: client replies from the connected Gmail mailbox, every minute (does nothing in demo mode or sending-only).
  let syncing = false;
  const syncTimer = setInterval(() => {
    if (syncing) return;
    syncing = true;
    void syncMailbox(db, config)
      .then((r) => (r.ran && (r.imported || r.error) ? log('mailbox sync', { ...r }) : undefined))
      .catch((e) => log('mailbox sync failed', { error: (e as Error).message }))
      .finally(() => (syncing = false));
  }, 60_000);
  const stop = async () => {
    clearInterval(timer);
    clearInterval(mailTimer);
    clearInterval(syncTimer);
    server.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
