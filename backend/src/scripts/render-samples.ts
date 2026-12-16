/**
 * docs/33: renders SAMPLE documents (short and long content) for every template key into a folder, for layout
 * review. Uses no database and no real record.  Usage: tsx src/scripts/render-samples.ts <outDir> [accent]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TEMPLATE_CATALOG, applyTemplate, sampleModel } from '../core/docTemplates';
import { renderPdf } from '../pdf/render';

const out = process.argv[2];
if (!out) throw new Error('Usage: render-samples.ts <outDir> [accent]');
mkdirSync(out, { recursive: true });
const brand = { accent: process.argv[3] ?? '#1f6b2a', tagline: 'Biomedical engineering services (sample tagline)', logo: null };
const provider = { name: 'Provider name (sample)', address: 'Street, City (sample address)', contact: 'Phone · e-mail (sample)' };
const keys = process.argv[4] ? process.argv[4].split(',') : TEMPLATE_CATALOG.map((t) => t.key);
for (const key of keys) {
  for (const long of [false, true]) {
    const m = { ...sampleModel(key, long), provider };
    const t = { revision: 1, content: { extra_statements: ['Sample company statement added from the template editor.'], form_ref: long ? '' : 'SAMPLE-QF-01 rev A', footer_note: '' } };
    writeFileSync(join(out, `${key}-${long ? 'long' : 'short'}.pdf`), await renderPdf(applyTemplate(m, brand, t, key)));
  }
}
console.log(`Rendered ${keys.length * 2} sample PDFs to ${out}`);
