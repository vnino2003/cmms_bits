/**
 * integration-v1 runtime contract: the FROZEN folder contracts/integration-v1/ (release 1.0-rc3).
 * Schemas are read from that folder, never copied, and the folder digest must equal the pinned
 * digest or the integration API stays unavailable. The validator is a TypeScript port of the
 * contract's own tools/verify.mjs (same keyword subset), so runtime and fixtures agree.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { SERVER_ROOT } from '../config';

export const CONTRACT_RELEASE = '1.0-rc3';
export const CONTRACT_VERSION = '1.0';
export const CONTRACT_DIGEST = '80ddf8969e5779a2763bfb685ff14b92edddaafaec3baa173b0fd8bb1ffc6a69';
export const CONTRACT_DIR = resolve(process.env.BSP_CONTRACT_DIR || resolve(SERVER_ROOT, '..', 'contracts', 'integration-v1'));

export const COMMANDS = ['service_request.submitted', 'service_request.clarification_response', 'service_request.withdrawal_requested', 'quotation.decision', 'receipt.submitted', 'concern.raised'] as const;
/** What this provider build applies today (sandbox milestone 1). Advertised in capabilities. */
export const SUPPORTED_COMMANDS = ['service_request.submitted'] as const;
export const SUPPORTED_EVENTS = ['service_request.received'] as const;

type Schema = Record<string, any> | boolean;

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));

/** Same algorithm as tools/verify.mjs: per-file sha256 (LF-normalized), sorted, then one digest. */
export function computeDigest(root = CONTRACT_DIR): string {
  const rel = (p: string) => relative(root, p).split(sep).join('/');
  const lines = files(root)
    .map(rel)
    .filter((p) => p !== 'CHECKSUM')
    .sort()
    .map((p) => `${createHash('sha256').update(readFileSync(join(root, p)).toString('utf8').replace(/\r\n/g, '\n')).digest('hex')}  ${p}`);
  return createHash('sha256').update(lines.join('\n') + '\n').digest('hex');
}

let status: { ok: boolean; problem?: string } | null = null;
/** Checked once per process: the folder exists and its digest is exactly the frozen one. */
export function contractStatus(): { ok: boolean; problem?: string } {
  if (status) return status;
  if (!existsSync(join(CONTRACT_DIR, 'schemas', 'envelope.schema.json'))) return (status = { ok: false, problem: `contract folder not found at ${CONTRACT_DIR}` });
  const digest = computeDigest();
  status = digest === CONTRACT_DIGEST ? { ok: true } : { ok: false, problem: `contract digest ${digest} is not the frozen ${CONTRACT_DIGEST}` };
  return status;
}

const cache = new Map<string, any>();
const load = (abs: string) => {
  if (!cache.has(abs)) cache.set(abs, JSON.parse(readFileSync(abs, 'utf8')));
  return cache.get(abs);
};
function deref(ref: string, baseFile: string): { node: Schema; file: string } {
  const [path, pointer = ''] = ref.split('#');
  const file = path ? resolve(dirname(baseFile), path) : baseFile;
  let node = load(file);
  for (const part of pointer.split('/').filter(Boolean)) node = node[part];
  if (node === undefined) throw new Error(`unresolved $ref ${ref}`);
  return { node, file };
}
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);

function validate(schema: Schema, value: unknown, file: string, path = '$'): string[] {
  const errs: string[] = [];
  if (schema === true) return errs;
  if (schema === false) return [`${path}: not allowed`];
  if (schema.$ref) {
    const { node, file: f } = deref(schema.$ref, file);
    errs.push(...validate(node, value, f, path));
  }
  if (schema.type) {
    const t = typeOf(value);
    const ok = schema.type === t || (schema.type === 'number' && (t === 'integer' || t === 'number'));
    if (!ok) return [...errs, `${path}: expected ${schema.type}, got ${t}`];
  }
  if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errs.push(`${path}: must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${path}: ${JSON.stringify(value)} not in enum`);
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && [...value].length < schema.minLength) errs.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && [...value].length > schema.maxLength) errs.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.pattern && !new RegExp(schema.pattern, 'u').test(value)) errs.push(`${path}: does not match ${schema.pattern}`);
  }
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) errs.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errs.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errs.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errs.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => errs.push(...validate(schema.items, v, file, `${path}[${i}]`)));
  }
  if (typeOf(value) === 'object') {
    const obj = value as Record<string, unknown>;
    for (const k of schema.required ?? []) if (!(k in obj)) errs.push(`${path}: missing ${k}`);
    for (const [k, v] of Object.entries(obj)) {
      if (schema.properties && k in schema.properties) errs.push(...validate(schema.properties[k], v, file, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}: unexpected property ${k}`);
      else if (typeof schema.additionalProperties === 'object') errs.push(...validate(schema.additionalProperties, v, file, `${path}.${k}`));
    }
  }
  for (const s of schema.allOf ?? []) errs.push(...validate(s, value, file, path));
  if (schema.anyOf && !schema.anyOf.some((s: Schema) => validate(s, value, file, path).length === 0)) errs.push(`${path}: matches none of anyOf`);
  if (schema.oneOf && schema.oneOf.filter((s: Schema) => validate(s, value, file, path).length === 0).length !== 1) errs.push(`${path}: must match exactly one of oneOf`);
  if (schema.if && validate(schema.if, value, file, path).length === 0 && schema.then) errs.push(...validate(schema.then, value, file, path));
  return errs;
}

/** Validate against a contract schema, e.g. 'envelope' or 'api/capabilities'. Returns problems (empty = valid). */
export function check(schemaName: string, value: unknown): string[] {
  const file = join(CONTRACT_DIR, 'schemas', `${schemaName}.schema.json`);
  return validate(load(file), value, file);
}

/** Outgoing bodies must satisfy the contract too: a violation is a provider bug, never sent. */
export function assertValid(schemaName: string, value: unknown): void {
  const errs = check(schemaName, value);
  if (errs.length) throw new Error(`outgoing ${schemaName} violates integration-v1: ${errs.slice(0, 3).join('; ')}`);
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
/** ULID: 48-bit milliseconds + 80 random bits, Crockford base32 (26 chars). */
export function ulid(at: Date = new Date()): string {
  let t = at.getTime();
  let time = '';
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const rnd = randomBytes(16);
  let rand = '';
  for (let i = 0; i < 16; i++) rand += CROCKFORD[rnd[i]! % 32];
  return time + rand;
}

/** Opaque external id (`ref` pattern), never a database UUID. */
export const opaqueRef = (prefix: string) => `${prefix}-${randomBytes(9).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x')}`;
export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
