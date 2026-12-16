import type { Queryable } from '../db/types';

/*
 * docs/34 §3: what the server knows about the connected Google account, kept in settings ('gmail_connection').
 * Never holds a secret (the refresh token and client secret are encrypted in `secrets`).
 */
export interface GmailConnection {
  /** Scopes Google actually granted at the last authorization. */
  scopes: string[];
  connected_at: string | null;
  connected_by: string | null;
  /** The mailbox Google reports (only known with a read scope). */
  account_email: string | null;
  /** Set when Google refuses the stored authorization (revoked, expired, password change): reconnect needed. */
  auth_error: string | null;
  auth_error_at: string | null;
  /** Gmail history id the next synchronisation starts from. */
  history_id: string | null;
  last_sync_at: string | null;
  last_sync_error: string | null;
  last_sync_imported: number;
}

export const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
export const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

const EMPTY: GmailConnection = {
  scopes: [],
  connected_at: null,
  connected_by: null,
  account_email: null,
  auth_error: null,
  auth_error_at: null,
  history_id: null,
  last_sync_at: null,
  last_sync_error: null,
  last_sync_imported: 0,
};

export async function getGmailConnection(q: Queryable): Promise<GmailConnection> {
  const [row] = await q.query<{ value: Partial<GmailConnection> }>(`select value from settings where key = 'gmail_connection'`);
  return { ...EMPTY, ...(row?.value ?? {}) };
}

export async function patchGmailConnection(q: Queryable, patch: Partial<GmailConnection>, by: string | null = null): Promise<GmailConnection> {
  const next = { ...(await getGmailConnection(q)), ...patch };
  await q.query(
    `insert into settings (key, value, updated_at, updated_by) values ('gmail_connection', $1, now(), $2)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [JSON.stringify(next), by],
  );
  return next;
}

export const resetGmailConnection = (q: Queryable, by: string | null) => patchGmailConnection(q, { ...EMPTY }, by);

/**
 * The single, honest state shown to administrators and in the communication center:
 *  off · demo (test sink, nothing leaves the machine) · not_configured · configured (credentials saved, not
 *  authorized) · disconnected (Google refused the stored authorization) · sending_only (send scope only) ·
 *  sync_error · synchronized.
 */
export type ConnectionState = 'off' | 'demo' | 'not_configured' | 'configured' | 'disconnected' | 'sending_only' | 'sync_error' | 'synchronized';

export function connectionState(o: { transport: string; client_id: string; secret_set: boolean; token_set: boolean; real_allowed: boolean; conn: GmailConnection; sync_enabled: boolean }): ConnectionState {
  if (o.transport === 'off') return 'off';
  if (o.transport === 'test_sink') return 'demo';
  if (!o.client_id || !o.secret_set) return 'not_configured';
  if (!o.token_set) return 'configured';
  if (o.conn.auth_error) return 'disconnected';
  if (!o.sync_enabled || !o.conn.scopes.includes(GMAIL_READ_SCOPE)) return 'sending_only';
  if (o.conn.last_sync_error) return 'sync_error';
  return 'synchronized';
}
