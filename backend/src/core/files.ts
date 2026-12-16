import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sha256 } from '../auth/password';
import type { Queryable } from '../db/types';
import { invalid } from '../http/errors';

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Type from content, never from the file name. */
export function sniffMime(buf: Buffer): string | null {
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  return null;
}

/**
 * Plain-text analyzer exports (.csv/.txt), accepted ONLY as original instrument output:
 * - stored byte for byte and served as a download;
 * - never parsed, never rendered.
 */
export function sniffTextOutput(buf: Buffer, name: string): string | null {
  const ext = name.toLowerCase().slice(name.lastIndexOf('.'));
  if (ext !== '.csv' && ext !== '.txt') return null;
  if (buf.includes(0)) return null;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return null;
  }
  return ext === '.csv' ? 'text/csv' : 'text/plain';
}

export interface FileMeta {
  client_org_id: string | null;
  owner_kind: string;
  owner_id: string;
  visibility: 'client' | 'internal';
  kind: string;
  original_name: string;
  uploaded_by: string | null;
  /** Allow .csv/.txt analyzer exports (original instrument output on a job). */
  allowTextOutput?: boolean;
}

export async function saveFile(q: Queryable, uploadDir: string, buf: Buffer, meta: FileMeta): Promise<{ id: string; sha256: string }> {
  if (buf.length === 0) throw invalid('The file is empty');
  if (buf.length > MAX_FILE_BYTES) throw invalid('Files are limited to 10 MB');
  const mime = sniffMime(buf) ?? (meta.allowTextOutput ? sniffTextOutput(buf, meta.original_name) : null);
  if (!mime) throw invalid(meta.allowTextOutput ? 'Only PDF, JPEG, PNG, WebP, or a CSV/TXT export from the instrument, are accepted' : 'Only PDF, JPEG, PNG and WebP files are accepted');
  mkdirSync(uploadDir, { recursive: true });
  const storage = randomBytes(18).toString('hex');
  writeFileSync(join(uploadDir, storage), buf, { flag: 'wx' });
  const hash = sha256(buf);
  const name = meta.original_name.replace(/[\u0000-\u001f"\\/]/g, '_').slice(0, 150) || 'file';
  const [row] = await q.query<{ id: string }>(
    `insert into files (client_org_id, owner_kind, owner_id, visibility, kind, original_name, mime, size_bytes, sha256, storage_name, uploaded_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [meta.client_org_id, meta.owner_kind, meta.owner_id, meta.visibility, meta.kind, name, mime, buf.length, hash, storage, meta.uploaded_by],
  );
  return { id: row!.id, sha256: hash };
}

export function readStored(uploadDir: string, storageName: string): Buffer {
  return readFileSync(join(uploadDir, storageName));
}
