#!/usr/bin/env node
// integration-v1 self-check (1.0-rc3 candidate). No dependencies, so both projects run the identical file:
//   node contracts/integration-v1/tools/verify.mjs            validate fixtures + check CHECKSUM
//   node contracts/integration-v1/tools/verify.mjs --write    (contract editors only) rewrite CHECKSUM
// The validator implements the JSON Schema 2020-12 keywords this contract uses: type, enum, const,
// pattern, minLength, maxLength, minimum, maximum, minItems, maxItems, items, properties, required,
// additionalProperties, $ref (relative file + #/$defs/...), allOf, anyOf, oneOf, if/then.
// Adapters should still use a full validator (e.g. Ajv) in their own contract tests.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]));
const rel = (p) => relative(ROOT, p).split(sep).join('/');

// ---- schema loading ---------------------------------------------------------------------------
const cache = new Map();
const load = (abs) => {
  if (!cache.has(abs)) cache.set(abs, JSON.parse(readFileSync(abs, 'utf8')));
  return cache.get(abs);
};
function deref(ref, baseFile) {
  const [path, pointer = ''] = ref.split('#');
  const file = path ? resolve(dirname(baseFile), path) : baseFile;
  let node = load(file);
  for (const part of pointer.split('/').filter(Boolean)) node = node[part];
  if (node === undefined) throw new Error(`unresolved $ref ${ref} from ${rel(baseFile)}`);
  return { node, file };
}

// ---- validator ------------------------------------------------------------------------------
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : Number.isInteger(v) ? 'integer' : typeof v);
function validate(schema, value, file, path = '$') {
  const errs = [];
  if (schema === true) return errs;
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
  if (schema.enum && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${path}: ${JSON.stringify(value)} not in enum`);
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
    for (const k of schema.required ?? []) if (!(k in value)) errs.push(`${path}: missing ${k}`);
    for (const [k, v] of Object.entries(value)) {
      if (schema.properties && k in schema.properties) errs.push(...validate(schema.properties[k], v, file, `${path}.${k}`));
      else if (schema.additionalProperties === false) errs.push(`${path}: unexpected property ${k}`);
      else if (typeof schema.additionalProperties === 'object') errs.push(...validate(schema.additionalProperties, v, file, `${path}.${k}`));
    }
  }
  for (const s of schema.allOf ?? []) errs.push(...validate(s, value, file, path));
  if (schema.anyOf && !schema.anyOf.some((s) => validate(s, value, file, path).length === 0)) errs.push(`${path}: matches none of anyOf`);
  if (schema.oneOf && schema.oneOf.filter((s) => validate(s, value, file, path).length === 0).length !== 1) errs.push(`${path}: must match exactly one of oneOf`);
  if (schema.if && validate(schema.if, value, file, path).length === 0 && schema.then) errs.push(...validate(schema.then, value, file, path));
  return errs;
}

// ---- fixtures -------------------------------------------------------------------------------
const ENVELOPE = join(ROOT, 'schemas', 'envelope.schema.json');
const schemaFor = (fixture) => (fixture.includes('/api/') ? join(ROOT, 'schemas', 'api', fixture.split('/').pop().replace('.json', '.schema.json')) : ENVELOPE);
let failed = 0;
const all = files(join(ROOT, 'fixtures')).map(rel).sort();
// fixtures/business/*: { description, after[], given?, message, expect }. The message must be schema-VALID.
// After replaying `after` in order (plus provider state stated in `given`, which no event shows), the
// receiver must answer exactly `expect`: either { http, code } (a contract error) or
// { http: 200, result, duplicate, set_status_after?, events_after? } (a defined success).
// Adapters drive their handlers with these; this tool checks only shape, references and codes.
const ERROR_CODES = load(join(ROOT, 'schemas', 'api', 'error.schema.json')).properties.error.properties.code.enum;
const RESULTS = load(join(ROOT, 'schemas', 'api', 'message-result.schema.json')).properties.result.enum;
for (const f of all.filter((x) => x.startsWith('fixtures/business/'))) {
  const b = JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
  const e = b.expect ?? {};
  const isError = 'code' in e;
  const errs = [
    ...validate(load(ENVELOPE), b.message, ENVELOPE),
    ...(b.after ?? []).filter((a) => !all.includes(a)).map((a) => `after: missing ${a}`),
    ...(isError
      ? (ERROR_CODES.includes(e.code) ? [] : [`expect.code ${e.code} is not a contract error code`])
      : [...(e.http === 200 ? [] : ['expect.http must be 200 for a success']), ...(RESULTS.includes(e.result) ? [] : [`expect.result ${e.result} is not a message result`]), ...(typeof e.duplicate === 'boolean' ? [] : ['expect.duplicate missing'])]),
    ...(typeof b.description === 'string' && b.description ? [] : ['description missing']),
  ];
  if (errs.length) { failed++; console.log(`FAIL  ${f}\n      ${errs.join('\n      ')}`); }
  else console.log(`ok    ${f}  (schema-valid; receiver must answer ${e.http} ${isError ? e.code : `${e.result}${e.duplicate ? ' duplicate' : ''}`})`);
}
for (const f of all.filter((x) => !x.startsWith('fixtures/business/'))) {
  const schemaFile = schemaFor(f);
  const errs = validate(load(schemaFile), JSON.parse(readFileSync(join(ROOT, f), 'utf8')), schemaFile);
  const expectValid = f.startsWith('fixtures/valid/');
  if (expectValid && errs.length) { failed++; console.log(`FAIL  ${f}\n      ${errs.join('\n      ')}`); }
  else if (!expectValid && !errs.length) { failed++; console.log(`FAIL  ${f} was accepted but must be rejected`); }
  else console.log(`ok    ${f}${expectValid ? '' : `  (rejected: ${errs[0]})`}`);
}
// Every schema file parses and every $ref resolves.
for (const s of files(join(ROOT, 'schemas')).filter((p) => p.endsWith('.json'))) {
  const walk = (node) => { if (node && typeof node === 'object') { if (typeof node.$ref === 'string') deref(node.$ref, s); Object.values(node).forEach(walk); } };
  walk(load(s));
}

// ---- checksum -------------------------------------------------------------------------------
// One line per file (sorted, LF, path relative to the contract folder), then the digest of those lines.
const content = files(ROOT).map(rel).filter((p) => p !== 'CHECKSUM').sort()
  .map((p) => `${createHash('sha256').update(readFileSync(join(ROOT, p)).toString('utf8').replace(/\r\n/g, '\n')).digest('hex')}  ${p}`);
const total = createHash('sha256').update(content.join('\n') + '\n').digest('hex');
const checksum = `${content.join('\n')}\n\nintegration-v1 contract sha256: ${total}\n`;
if (process.argv.includes('--write')) {
  writeFileSync(join(ROOT, 'CHECKSUM'), checksum);
  console.log(`CHECKSUM written: ${total}`);
} else {
  let stored = '';
  try { stored = readFileSync(join(ROOT, 'CHECKSUM'), 'utf8').replace(/\r\n/g, '\n'); } catch { /* missing */ }
  if (stored !== checksum) { failed++; console.log('FAIL  CHECKSUM does not match the folder (a file changed, was added or removed)'); }
  else console.log(`ok    CHECKSUM ${total}`);
}
console.log(failed ? `\n${failed} problem(s)` : `\nintegration-v1: ${all.length} fixtures and checksum OK`);
process.exit(failed ? 1 : 0);
