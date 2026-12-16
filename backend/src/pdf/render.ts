import PDFDocument from 'pdfkit';

/**
 * Server-side PDF rendering for controlled documents (pdfkit, MIT licence, built-in Helvetica so
 * no font files ship with the app). Layout (docs/17-INFORMATION-LAYOUT.md, template revision 2):
 *
 *  - Running header on every page: provider block left; document title, number, revision and issue
 *    state right. Running footer: template label and "No. · Rev · Page x of y".
 *  - Identity block on page 1: the record's key facts in a ruled two-column grid.
 *  - Optional result box (overall outcome) directly under the identity block, so the conclusion is
 *    found without reading the tables (ISO/IEC 17025 §7.8 asks for clear, unambiguous results).
 *  - Sections with a shaded heading bar; a heading is never left alone at the foot of a page.
 *  - Tables wrap cell text, repeat their header (with "continued") after a page break, and keep a
 *    row whole. Numeric columns can be right-aligned.
 *  - Statements, then a signature block that is kept together on one page with signature lines.
 *  - Drafts carry a diagonal watermark and are never stored. Issued PDFs are stored as files with
 *    their SHA-256 and never re-rendered, so a change here only affects documents issued afterwards.
 */

type Align = 'left' | 'right' | 'center';
export type Section =
  | { heading: string; kind: 'kv'; rows: [string, string][] }
  | { heading: string; kind: 'table'; columns: { label: string; width: number; align?: Align }[]; rows: string[][]; empty?: string }
  | { heading: string; kind: 'text'; text: string }
  | { heading: string; kind: 'totals'; rows: [string, string][]; emphasizeLast?: boolean };

export interface DocModel {
  title: string;
  number: string;
  revision: number;
  draft: boolean;
  issuedAt: Date | null;
  provider: { name: string; address: string; contact: string };
  meta: [string, string][];
  /** Optional headline result, e.g. overall outcome; tone only changes the box border. */
  result?: { label: string; value: string; detail?: string; tone?: 'pass' | 'fail' | 'neutral' };
  sections: Section[];
  notes: string[];
  signatures: { role: string; name: string; detail: string }[];
  templateLabel: string;
  /** Optional (docs/28): a printed form that is not an issued document — its own header state, no revision, own signature heading. */
  stateLabel?: string;
  noRevision?: boolean;
  signatureHeading?: string;
  /** Template key (e.g. CAL-TPL) whose company-maintained content applies; derived from the label when absent. */
  templateKey?: string;
  /** Company identity printed in the running header (docs/33): set from the active BRAND template. */
  brand?: { accent?: string; logo?: Buffer | null; tagline?: string };
}

/** Helvetica (WinAnsi) cannot draw every Unicode character: map the common ones, replace the rest visibly. */
export function pdfSafe(s: string): string {
  return s
    .replace(/≤/g, '<=')
    .replace(/≥/g, '>=')
    .replace(/Ω/g, 'Ohm')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[^\u0009\u000a\u000d -~ -ÿ–—•…€]/g, '?');
}

const A4 = { w: 595.28, h: 841.89 };
const M = { left: 48, right: 48, top: 100, bottom: 64 };
const CONTENT_W = A4.w - M.left - M.right;
const BOTTOM = A4.h - M.bottom;
const C = { ink: '#111111', ink2: '#444444', ink3: '#6b6b6b', rule: '#b9b9b9', ruleStrong: '#333333', shade: '#eef0ee', zebra: '#f8f9f8', accent: '#1f6b2a', bad: '#a32020' };

/** Inline PDF response for generated (not stored) printouts. */
export function pdfResponse(pdf: Buffer, filename: string): Response {
  return new Response(new Uint8Array(pdf), {
    headers: { 'content-type': 'application/pdf', 'content-disposition': `inline; filename="${filename}"`, 'content-security-policy': "default-src 'none'", 'cache-control': 'no-store' },
  });
}

const dash = (s: string | null | undefined) => (s == null || String(s).trim() === '' ? '—' : String(s));

export async function renderPdf(model: DocModel): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margins: M,
    bufferPages: true,
    info: {
      Title: pdfSafe(`${model.title} ${model.number}${model.revision ? ` Rev ${model.revision}` : ''}`),
      Author: pdfSafe(model.provider.name),
      Producer: 'Biomedical service-provider platform',
      Creator: 'Biomedical service-provider platform',
      CreationDate: model.issuedAt ?? new Date(0),
      ModDate: model.issuedAt ?? new Date(0),
    },
  });
  const chunks: Buffer[] = [];
  doc.on('data', (b: Buffer) => chunks.push(b));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));

  const ensure = (h: number) => {
    if (doc.y + h > BOTTOM) doc.addPage();
  };
  const textH = (s: string, width: number, font: string, size: number) => {
    doc.font(font).fontSize(size);
    return doc.heightOfString(pdfSafe(s), { width });
  };

  const accent = /^#[0-9a-f]{6}$/i.test(model.brand?.accent ?? '') ? model.brand!.accent! : C.accent;
  doc.font('Helvetica').fillColor(C.ink);
  doc.y = M.top;

  /* Identity block: key facts in a ruled two-column grid (one column when there are few). */
  if (model.meta.length) {
    const cols = model.meta.length > 3 ? 2 : 1;
    const colW = CONTENT_W / cols;
    const labelW = cols === 2 ? 82 : 130;
    const pad = 5;
    const rows: [string, string][][] = [];
    for (let i = 0; i < model.meta.length; i += cols) rows.push(model.meta.slice(i, i + cols));
    const top = doc.y;
    let y = top;
    for (const row of rows) {
      const h = Math.max(...row.map(([k, v]) => Math.max(textH(k, labelW - pad, 'Helvetica-Bold', 7.5), textH(dash(v), colW - labelW - pad * 2, 'Helvetica', 9)))) + pad * 2;
      if (y + h > BOTTOM) {
        doc.addPage();
        y = doc.y;
      }
      row.forEach(([k, v], i) => {
        const x = M.left + i * colW;
        doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink3).text(pdfSafe(k), x + pad, y + pad + 1, { width: labelW - pad });
        doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(pdfSafe(dash(v)), x + labelW, y + pad, { width: colW - labelW - pad * 2 });
      });
      doc.moveTo(M.left, y + h).lineTo(M.left + CONTENT_W, y + h).lineWidth(0.4).stroke(C.rule);
      y += h;
    }
    doc.moveTo(M.left, top).lineTo(M.left + CONTENT_W, top).lineWidth(0.8).stroke(C.ruleStrong);
    if (cols === 2) doc.moveTo(M.left + colW, top).lineTo(M.left + colW, y).lineWidth(0.4).stroke(C.rule);
    doc.y = y + 12;
  }

  /* Headline result. */
  if (model.result) {
    const r = model.result;
    const border = r.tone === 'pass' ? C.accent : r.tone === 'fail' ? C.bad : C.ruleStrong;
    const innerW = CONTENT_W - 20;
    const h = 10 + textH(r.label, innerW, 'Helvetica-Bold', 7.5) + 2 + textH(r.value, innerW, 'Helvetica-Bold', 12) + (r.detail ? 3 + textH(r.detail, innerW, 'Helvetica', 8.5) : 0) + 10;
    ensure(h + 8);
    const y = doc.y;
    doc.rect(M.left, y, CONTENT_W, h).lineWidth(1.2).stroke(border);
    doc.rect(M.left, y, 4, h).fill(border);
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink3).text(pdfSafe(r.label.toUpperCase()), M.left + 14, y + 10, { width: innerW, characterSpacing: 0.4 });
    doc.font('Helvetica-Bold').fontSize(12).fillColor(r.tone === 'fail' ? C.bad : C.ink).text(pdfSafe(r.value), M.left + 14, doc.y + 2, { width: innerW });
    if (r.detail) doc.font('Helvetica').fontSize(8.5).fillColor(C.ink2).text(pdfSafe(r.detail), M.left + 14, doc.y + 3, { width: innerW });
    doc.fillColor(C.ink);
    doc.y = y + h + 14;
  }

  const heading = (text: string, firstBlock: number) => {
    // Keep the heading with at least the first part of its content.
    ensure(20 + Math.min(firstBlock, 120));
    const y = doc.y;
    doc.rect(M.left, y, CONTENT_W, 17).fill(C.shade);
    doc.rect(M.left, y, 3, 17).fill(accent);
    doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(pdfSafe(text.toUpperCase()), M.left + 6, y + 5, { width: CONTENT_W - 12, characterSpacing: 0.3, lineBreak: false });
    doc.y = y + 22;
  };

  for (const s of model.sections) {
    if (s.kind === 'text' && s.text && !s.text.trim()) {
      const lines = Math.max(3, (s.text.match(/\n/g) ?? []).length);
      heading(s.heading, lines * 20);
      for (let i = 0; i < lines; i++) {
        ensure(20);
        const y = doc.y + 18;
        doc.moveTo(M.left + 6, y).lineTo(M.left + CONTENT_W - 6, y).lineWidth(0.4).stroke(C.rule);
        doc.y = y + 2;
      }
    } else if (s.kind === 'text') {
      const empty = !s.text || !String(s.text).trim() || String(s.text).trim() === '—';
      const body = empty ? 'None stated.' : String(s.text);
      const h = textH(body, CONTENT_W - 12, 'Helvetica', 9);
      heading(s.heading, Math.min(h, 40));
      doc.font(empty ? 'Helvetica-Oblique' : 'Helvetica').fontSize(9).fillColor(empty ? C.ink3 : C.ink).text(pdfSafe(body), M.left + 6, doc.y, { width: CONTENT_W - 12, lineGap: 1.5 });
      doc.fillColor(C.ink);
    } else if (s.kind === 'kv') {
      const labelW = 150;
      const first = s.rows[0] ? textH(dash(s.rows[0][1]), CONTENT_W - labelW - 12, 'Helvetica', 9) + 8 : 0;
      heading(s.heading, first);
      for (const [k, v] of s.rows) {
        const h = Math.max(textH(k, labelW - 10, 'Helvetica-Bold', 8.5), textH(dash(v), CONTENT_W - labelW - 12, 'Helvetica', 9)) + 6;
        ensure(h);
        const y = doc.y;
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor(C.ink2).text(pdfSafe(k), M.left + 6, y + 3, { width: labelW - 10 });
        doc.font('Helvetica').fontSize(9).fillColor(C.ink).text(pdfSafe(dash(v)), M.left + labelW, y + 3, { width: CONTENT_W - labelW - 12 });
        doc.moveTo(M.left, y + h).lineTo(M.left + CONTENT_W, y + h).lineWidth(0.3).stroke('#dddddd');
        doc.y = y + h;
      }
    } else if (s.kind === 'totals') {
      const boxW = 230;
      const x = M.left + CONTENT_W - boxW;
      ensure(s.rows.length * 16 + 10);
      s.rows.forEach(([k, v], i) => {
        const last = i === s.rows.length - 1 && s.emphasizeLast !== false;
        const y = doc.y;
        if (last) {
          doc.moveTo(x, y).lineTo(x + boxW, y).lineWidth(0.8).stroke(C.ruleStrong);
        }
        doc.font(last ? 'Helvetica-Bold' : 'Helvetica').fontSize(last ? 10 : 9).fillColor(C.ink);
        doc.text(pdfSafe(k), x, y + 4, { width: boxW * 0.55 });
        doc.text(pdfSafe(v), x + boxW * 0.55, y + 4, { width: boxW * 0.45 - 4, align: 'right' });
        doc.y = y + (last ? 18 : 15);
      });
    } else {
      heading(s.heading, 36);
      drawTable(doc, s);
    }
    doc.y += 12;
  }

  // Statements and signatures read as one closing block: if both fit on a fresh page but not on the
  // rest of this one, start them on a new page so the signatures are never alone without the statements.
  const sigCount = Math.min(model.signatures.length, 3);
  const closingH = (model.notes.length ? 30 + model.notes.reduce((a, n) => a + textH(n, CONTENT_W - 18, 'Helvetica', 8) + 3, 0) : 0) + (sigCount ? 120 : 0);
  if (closingH < BOTTOM - M.top - 30 && doc.y + closingH > BOTTOM) doc.addPage();

  if (model.notes.length) {
    const first = textH(model.notes[0]!, CONTENT_W - 18, 'Helvetica', 8);
    heading('Statements', first);
    for (const n of model.notes) {
      const h = textH(n, CONTENT_W - 18, 'Helvetica', 8) + 3;
      ensure(h);
      const y = doc.y;
      doc.font('Helvetica').fontSize(8).fillColor(C.ink2).text('•', M.left + 6, y, { width: 8 });
      doc.text(pdfSafe(n), M.left + 16, y, { width: CONTENT_W - 18, lineGap: 1 });
      doc.y = Math.max(doc.y, y + h);
    }
    doc.fillColor(C.ink);
    doc.y += 12;
  }

  /* Signature block, kept together: role, signature line, name, detail. */
  if (model.signatures.length) {
    const sigs = model.signatures.slice(0, 3);
    const gap = 14;
    const colW = Math.min(230, (CONTENT_W - gap * (sigs.length - 1)) / sigs.length);
    const detailH = Math.max(...sigs.map((sg) => textH(sg.detail?.trim() || 'Signature and date', colW, 'Helvetica', 7.5) + textH(sg.name?.trim() || ' ', colW, 'Helvetica-Bold', 9) - 10));
    const roleH = Math.max(...sigs.map((sg) => textH(sg.role, colW, 'Helvetica-Bold', 7.5)));
    const blockH = 22 + roleH + 34 + 14 + detailH + 6;
    ensure(blockH);
    heading(model.signatureHeading ?? 'Authorization', blockH);
    const y = doc.y;
    sigs.forEach((sg, i) => {
      const x = M.left + i * (colW + gap);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink3).text(pdfSafe(sg.role.toUpperCase()), x, y, { width: colW, characterSpacing: 0.2 });
      const lineY = y + roleH + 30;
      doc.moveTo(x, lineY).lineTo(x + colW, lineY).lineWidth(0.6).stroke(C.ruleStrong);
      // A single space marks a field the client fills in by hand: it stays blank, even on drafts.
      const name = sg.name === ' ' ? '' : sg.name?.trim() ? sg.name : model.draft ? '(not yet issued)' : '';
      doc.font('Helvetica-Bold').fontSize(9).fillColor(C.ink).text(pdfSafe(name || ' '), x, lineY + 4, { width: colW });
      const nameH = textH(name || ' ', colW, 'Helvetica-Bold', 9);
      const detail = sg.detail?.trim() ? sg.detail : name ? 'Signature and date' : '';
      doc.font('Helvetica').fontSize(7.5).fillColor(C.ink2).text(pdfSafe(detail), x, lineY + 6 + nameH, { width: colW });
    });
    doc.fillColor(C.ink);
    doc.y = y + blockH - 22;
  }

  /* Running header, footer and watermark on every page. */
  const range = doc.bufferedPageRange();
  const logo = model.brand?.logo ?? null;
  const rev = model.noRevision ? '' : ` Rev ${model.revision}`;
  const issueState = model.stateLabel ? model.stateLabel : model.draft ? 'DRAFT — NOT ISSUED' : model.issuedAt ? `Issued ${new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium' }).format(model.issuedAt)}` : '';
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const saveY = doc.y;
    doc.page.margins.bottom = 0;
    doc.page.margins.top = 0;
    doc.rect(0, 0, A4.w, 5).fill(accent);
    let px = M.left;
    if (logo) {
      try {
        // Scale to at most 110 × 44 pt, keeping the aspect ratio; the name starts right after the drawn image.
        const img = (doc as unknown as { openImage: (b: Buffer) => { width: number; height: number } }).openImage(logo);
        const k = Math.min(110 / img.width, 44 / img.height);
        doc.image(logo, M.left, 22, { width: img.width * k, height: img.height * k });
        px = M.left + img.width * k + 12;
      } catch {
        /* an unreadable logo is left out rather than failing the document */
      }
    }
    const leftW = CONTENT_W * 0.55 - (px - M.left);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(C.ink).text(pdfSafe(model.provider.name), px, 26, { width: leftW, height: 30, ellipsis: true, lineGap: 0 });
    const sub = [model.brand?.tagline, model.provider.address, model.provider.contact].filter((x) => x && x.trim() && x !== 'Address not set');
    if (sub.length) doc.font('Helvetica').fontSize(7.3).fillColor(C.ink2).text(pdfSafe(sub.join('\n')), px, Math.min(doc.y + 1, 44), { width: leftW, height: 30, ellipsis: true, lineGap: 0.3 });
    // Title: largest size (13 → 9) that fits one line; otherwise two lines at 10.
    const rightW = CONTENT_W * 0.44;
    const rightX = M.left + CONTENT_W - rightW;
    const title = pdfSafe(model.title.toUpperCase());
    let size = 13;
    doc.font('Helvetica-Bold');
    while (size > 9 && doc.fontSize(size).widthOfString(title) > rightW) size -= 0.5;
    const oneLine = doc.fontSize(size).widthOfString(title) <= rightW;
    if (!oneLine) size = 10;
    doc.fontSize(size).fillColor(C.ink).text(title, rightX, 26, { width: rightW, align: 'right', height: oneLine ? size + 4 : 2 * size + 6, ellipsis: true });
    const ny = oneLine ? 45 : 51;
    doc.font('Helvetica').fontSize(8.5).fillColor(C.ink).text(pdfSafe(model.noRevision ? `No. ${model.number}` : `No. ${model.number}   ·   Rev ${model.revision}`), rightX, ny, { width: rightW, align: 'right', lineBreak: false });
    if (issueState) doc.font(model.draft ? 'Helvetica-Bold' : 'Helvetica').fontSize(8).fillColor(model.draft ? C.bad : C.ink2).text(pdfSafe(issueState), rightX, ny + 12, { width: rightW, align: 'right', lineBreak: false });
    doc.moveTo(M.left, 78).lineTo(M.left + CONTENT_W, 78).lineWidth(1).stroke(C.ruleStrong);
    if (i > range.start) doc.font('Helvetica').fontSize(7).fillColor(C.ink3).text(pdfSafe(`${model.title} ${model.number}${rev} (continued)`), M.left, 84, { width: CONTENT_W, lineBreak: false });

    const fy = A4.h - 46;
    doc.moveTo(M.left, fy - 6).lineTo(M.left + CONTENT_W, fy - 6).lineWidth(0.4).stroke(C.rule);
    doc.font('Helvetica').fontSize(6.8).fillColor(C.ink3).text(pdfSafe(model.templateLabel), M.left, fy, { width: CONTENT_W * 0.66, lineGap: 0.5 });
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink2).text(pdfSafe(`${model.number}${rev} · Page ${i - range.start + 1} of ${range.count}`), M.left + CONTENT_W * 0.66, fy, { width: CONTENT_W * 0.34, align: 'right', lineBreak: false });
    if (model.draft) {
      doc.save();
      doc.rotate(-35, { origin: [A4.w / 2, A4.h / 2] });
      doc.font('Helvetica-Bold').fontSize(64).fillColor('#cc0000').opacity(0.13).text('DRAFT - NOT ISSUED', 40, A4.h / 2 - 40, { width: A4.w - 80, align: 'center', lineBreak: false });
      doc.restore();
      doc.opacity(1);
    }
    doc.fillColor(C.ink);
    doc.y = saveY;
  }
  doc.end();
  return done;
}

function drawTable(doc: PDFKit.PDFDocument, s: Extract<Section, { kind: 'table' }>) {
  const total = s.columns.reduce((a, c) => a + c.width, 0);
  const widths = s.columns.map((c) => (c.width / total) * CONTENT_W);
  const pad = 4;
  // A right-aligned (numeric) column keeps a gutter before the next column so values never run into it.
  const cell = (t: string) => (t === ' ' ? '' : dash(t));
  const gutter = (i: number) => (s.columns[i]?.align === 'right' && i < s.columns.length - 1 ? 8 : 0);
  const size = s.columns.length > 7 ? 7.5 : 8;
  const cellH = (t: string, i: number, bold: boolean) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size);
    return doc.heightOfString(pdfSafe(cell(t)), { width: widths[i]! - pad * 2 - gutter(i) });
  };
  const rowHeight = (cells: string[], bold: boolean) => Math.max(...cells.map((t, i) => cellH(t, i, bold))) + pad * 2 + (cells.every((t) => t === ' ') ? 10 : 0);
  const drawRow = (cells: string[], opts: { bold?: boolean; fill?: string; color?: string } = {}) => {
    const h = rowHeight(cells, !!opts.bold);
    const y = doc.y;
    if (opts.fill) doc.rect(M.left, y, CONTENT_W, h).fill(opts.fill);
    let x = M.left;
    cells.forEach((t, i) => {
      // A failing result is printed bold in red so it is not missed in a long table.
      const fail = !opts.bold && /^result$/i.test(s.columns[i]?.label ?? '') && /^fail/i.test(String(t ?? ''));
      doc.font(opts.bold || fail ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(fail ? C.bad : (opts.color ?? C.ink)).text(pdfSafe(cell(t)), x + pad, y + pad, { width: widths[i]! - pad * 2 - gutter(i), align: s.columns[i]?.align ?? 'left' });
      x += widths[i]!;
    });
    doc.moveTo(M.left, y + h).lineTo(M.left + CONTENT_W, y + h).lineWidth(opts.bold ? 0.8 : 0.3).stroke(opts.bold ? C.ruleStrong : C.rule);
    doc.y = y + h;
  };
  const header = s.columns.map((c) => c.label);
  const drawHeader = () => drawRow(header, { bold: true, fill: C.shade });
  if (doc.y + rowHeight(header, true) + 18 > BOTTOM) doc.addPage();
  drawHeader();
  if (!s.rows.length) {
    const y = doc.y;
    doc.font('Helvetica-Oblique').fontSize(size).fillColor(C.ink3).text(pdfSafe(s.empty ?? 'None recorded'), M.left + pad, y + pad, { width: CONTENT_W - pad * 2 });
    doc.y = y + rowHeight([s.empty ?? 'None recorded'], false) + 2;
    doc.moveTo(M.left, doc.y).lineTo(M.left + CONTENT_W, doc.y).lineWidth(0.3).stroke(C.rule);
    doc.fillColor(C.ink);
    return;
  }
  s.rows.forEach((r, idx) => {
    const h = rowHeight(r, false);
    // A row is kept whole: if it does not fit, continue on a new page under a repeated header.
    if (doc.y + h > BOTTOM) {
      doc.addPage();
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(C.ink3).text(pdfSafe(`${s.heading.toUpperCase()} (CONTINUED)`), M.left, doc.y, { width: CONTENT_W });
      doc.y += 3;
      drawHeader();
    }
    drawRow(r, { fill: idx % 2 === 1 ? C.zebra : undefined });
  });
  doc.fillColor(C.ink);
}
