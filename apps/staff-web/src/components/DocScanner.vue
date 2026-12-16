<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref } from 'vue';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';

/*
 * docs/34: document capture like a phone scanner app, in the browser, no external library.
 *   1. take a photo of the paper (rear camera on phones) or pick an image;
 *   2. the paper's four corners are guessed (bright region against the background) and can be dragged;
 *   3. the page is straightened (perspective correction) and cleaned (document: grey, high contrast; or photo);
 *   4. the result is handed back as a JPEG file — the caller uploads it like any other file.
 * Nothing leaves the device until the person uploads; the original photo is not kept.
 */
const props = defineProps<{ open: boolean; title?: string }>();
const emit = defineEmits<{ close: []; done: [file: File] }>();

type P = { x: number; y: number };
const stage = ref<'pick' | 'adjust' | 'result'>('pick');
const img = ref<HTMLImageElement | null>(null);
const box = ref<HTMLElement | null>(null);
const view = reactive({ w: 0, h: 0, scale: 1 });
const corners = ref<P[]>([]); // in image pixels: tl, tr, br, bl
const mode = ref<'document' | 'photo'>('document');
const out = ref<{ url: string; blob: Blob } | null>(null);
const busy = ref(false);
const error = ref('');
const fileInput = ref<HTMLInputElement | null>(null);
let dragging = -1;

function reset() {
  stage.value = 'pick';
  if (out.value) URL.revokeObjectURL(out.value.url);
  out.value = null;
  img.value = null;
  error.value = '';
}
onBeforeUnmount(reset);

async function pick(e: Event) {
  const f = (e.target as HTMLInputElement).files?.[0];
  (e.target as HTMLInputElement).value = '';
  if (!f) return;
  if (!f.type.startsWith('image/')) { error.value = 'Choose a photo (JPG, PNG or WebP). A PDF is uploaded as it is.'; return; }
  busy.value = true;
  error.value = '';
  try {
    const url = URL.createObjectURL(f);
    const im = new Image();
    im.src = url;
    await im.decode();
    // Very large camera photos are reduced first (enough for a readable A4 page, quicker on phones).
    const max = 2400;
    const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(im.naturalWidth * k);
    c.height = Math.round(im.naturalHeight * k);
    c.getContext('2d')!.drawImage(im, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    const small = new Image();
    small.src = c.toDataURL('image/jpeg', 0.92);
    await small.decode();
    img.value = small;
    corners.value = guessCorners(c);
    stage.value = 'adjust';
    await nextTick();
    layout();
  } catch {
    error.value = 'The photo could not be read. Try again.';
  } finally {
    busy.value = false;
  }
}

function layout() {
  if (!img.value || !box.value) return;
  const W = box.value.clientWidth;
  const H = Math.min(window.innerHeight * 0.58, 640);
  view.scale = Math.min(W / img.value.width, H / img.value.height);
  view.w = img.value.width * view.scale;
  view.h = img.value.height * view.scale;
}

/** The paper is usually the largest bright area: threshold (Otsu), keep the biggest blob, take its extreme corners. */
function guessCorners(c: HTMLCanvasElement): P[] {
  const S = 220;
  const k = S / Math.max(c.width, c.height);
  const w = Math.max(1, Math.round(c.width * k)), h = Math.max(1, Math.round(c.height * k));
  const t = document.createElement('canvas');
  t.width = w; t.height = h;
  const g = t.getContext('2d')!;
  g.drawImage(c, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const lum = new Uint8Array(w * h);
  const hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) { const v = (px[i * 4]! * 0.299 + px[i * 4 + 1]! * 0.587 + px[i * 4 + 2]! * 0.114) | 0; lum[i] = v; hist[v]++; }
  // Otsu threshold
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, th = 160;
  for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = w * h - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF; const v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; th = i; } }
  // Largest bright connected region (4-neighbour flood fill).
  const lab = new Int32Array(w * h).fill(-1);
  let bestId = -1, bestN = 0;
  const stack: number[] = [];
  for (let i = 0, id = 0; i < w * h; i++) {
    if (lab[i] !== -1 || lum[i]! <= th) continue;
    let n = 0; stack.push(i); lab[i] = id;
    while (stack.length) {
      const p = stack.pop()!; n++;
      const x = p % w, y = (p / w) | 0;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) if (q >= 0 && lab[q] === -1 && lum[q]! > th) { lab[q] = id; stack.push(q); }
    }
    if (n > bestN) { bestN = n; bestId = id; }
    id++;
  }
  const inset = () => { const m = 0.06; return [{ x: c.width * m, y: c.height * m }, { x: c.width * (1 - m), y: c.height * m }, { x: c.width * (1 - m), y: c.height * (1 - m) }, { x: c.width * m, y: c.height * (1 - m) }]; };
  // A region that is tiny, or the whole frame, is not a page on a background: fall back to a margin.
  if (bestId < 0 || bestN < w * h * 0.12 || bestN > w * h * 0.97) return inset();
  let tl = [1e9, 0, 0], br = [-1e9, 0, 0], tr = [-1e9, 0, 0], bl = [1e9, 0, 0];
  for (let i = 0; i < w * h; i++) {
    if (lab[i] !== bestId) continue;
    const x = i % w, y = (i / w) | 0;
    if (x + y < tl[0]!) tl = [x + y, x, y];
    if (x + y > br[0]!) br = [x + y, x, y];
    if (x - y > tr[0]!) tr = [x - y, x, y];
    if (x - y < bl[0]!) bl = [x - y, x, y];
  }
  const P = (a: number[]) => ({ x: a[1]! / k, y: a[2]! / k });
  return [P(tl), P(tr), P(br), P(bl)];
}

/* Dragging the corners (pointer events: mouse and touch alike). */
function down(i: number, e: PointerEvent) { dragging = i; (e.target as Element).setPointerCapture(e.pointerId); }
function move(e: PointerEvent) {
  if (dragging < 0 || !box.value || !img.value) return;
  const r = (box.value.querySelector('.ds-stage') as HTMLElement).getBoundingClientRect();
  const x = Math.min(Math.max(0, (e.clientX - r.left) / view.scale), img.value.width);
  const y = Math.min(Math.max(0, (e.clientY - r.top) / view.scale), img.value.height);
  corners.value = corners.value.map((p, j) => (j === dragging ? { x, y } : p));
}
function up() { dragging = -1; }
/** Keyboard: arrows move the focused corner (accessibility). */
function key(i: number, e: KeyboardEvent) {
  const d = (e.shiftKey ? 20 : 4) / view.scale;
  const m: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
  const v = m[e.key]; if (!v) return;
  e.preventDefault();
  corners.value = corners.value.map((p, j) => (j === i ? { x: p.x + v[0], y: p.y + v[1] } : p));
}
const poly = computed(() => corners.value.map((p) => `${p.x * view.scale},${p.y * view.scale}`).join(' '));

/** Homography mapping the output rectangle onto the chosen quadrilateral (solved as an 8×8 linear system). */
function homography(src: P[], dst: P[]) {
  const A: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i]!, { x: u, y: v } = dst[i]!;
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r]![c]!) > Math.abs(A[p]![c]!)) p = r;
    [A[c], A[p]] = [A[p]!, A[c]!];
    for (let r = 0; r < 8; r++) if (r !== c) { const f = A[r]![c]! / A[c]![c]!; for (let k = c; k < 9; k++) A[r]![k]! -= f * A[c]![k]!; }
  }
  return [...A.map((row, i) => row[8]! / row[i]!), 1];
}
const dist = (a: P, b: P) => Math.hypot(a.x - b.x, a.y - b.y);

async function straighten() {
  if (!img.value) return;
  busy.value = true;
  await new Promise((r) => setTimeout(r, 30));
  try {
    const [tl, tr, br, bl] = corners.value as [P, P, P, P];
    let W = Math.max(dist(tl, tr), dist(bl, br));
    let H = Math.max(dist(tl, bl), dist(tr, br));
    const lim = 1800 / Math.max(W, H);
    if (lim < 1) { W *= lim; H *= lim; }
    W = Math.round(W); H = Math.round(H);
    const s = document.createElement('canvas');
    s.width = img.value.width; s.height = img.value.height;
    const sg = s.getContext('2d')!;
    sg.drawImage(img.value, 0, 0);
    const sp = sg.getImageData(0, 0, s.width, s.height).data;
    const o = document.createElement('canvas');
    o.width = W; o.height = H;
    const og = o.getContext('2d')!;
    const od = og.createImageData(W, H);
    const h = homography([{ x: 0, y: 0 }, { x: W, y: 0 }, { x: W, y: H }, { x: 0, y: H }], [tl, tr, br, bl]);
    const sw = s.width, sh = s.height;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const z = h[6]! * x + h[7]! * y + 1;
        const X = (h[0]! * x + h[1]! * y + h[2]!) / z;
        const Y = (h[3]! * x + h[4]! * y + h[5]!) / z;
        const xi = Math.min(sw - 1, Math.max(0, X | 0)), yi = Math.min(sh - 1, Math.max(0, Y | 0));
        const si = (yi * sw + xi) * 4, di = (y * W + x) * 4;
        od.data[di] = sp[si]!; od.data[di + 1] = sp[si + 1]!; od.data[di + 2] = sp[si + 2]!; od.data[di + 3] = 255;
      }
    }
    if (mode.value === 'document') enhance(od.data);
    og.putImageData(od, 0, 0);
    const blob: Blob = await new Promise((r) => o.toBlob((b) => r(b!), 'image/jpeg', 0.88));
    if (out.value) URL.revokeObjectURL(out.value.url);
    out.value = { url: URL.createObjectURL(blob), blob };
    stage.value = 'result';
  } finally {
    busy.value = false;
  }
}
/** Document look: grey, background whitened, ink darkened (contrast stretch between the 2nd and 92nd percentile). */
function enhance(d: Uint8ClampedArray) {
  const n = d.length / 4;
  const hist = new Array(256).fill(0);
  const g = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const v = (d[i * 4]! * 0.299 + d[i * 4 + 1]! * 0.587 + d[i * 4 + 2]! * 0.114) | 0; g[i] = v; hist[v]++; }
  const at = (q: number) => { let a = 0; for (let i = 0; i < 256; i++) { a += hist[i]; if (a >= n * q) return i; } return 255; };
  const lo = at(0.02), hi = Math.max(lo + 1, at(0.92));
  for (let i = 0; i < n; i++) {
    const v = Math.min(255, Math.max(0, ((g[i]! - lo) * 255) / (hi - lo)));
    const c = v > 235 ? 255 : v; // paper becomes white
    d[i * 4] = c; d[i * 4 + 1] = c; d[i * 4 + 2] = c;
  }
}
function use() {
  if (!out.value) return;
  const name = `scan-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}.jpg`;
  emit('done', new File([out.value.blob], name, { type: 'image/jpeg' }));
  close();
}
function close() { reset(); emit('close'); }
defineExpose({ reset });
</script>

<template>
  <UiDialog :open="props.open" :title="title ?? 'Scan a document'" :description="stage === 'pick' ? 'Take a photo of the paper on a darker surface, from above. You then adjust the corners; the page is straightened and cleaned before upload.' : stage === 'adjust' ? 'Drag the four corners onto the corners of the paper.' : 'Check that every line, signature and date is readable.'" wide @close="close">
    <div ref="box" class="space-y-3" data-doc-scanner :data-stage="stage" @pointermove="move" @pointerup="up" @pointercancel="up">
      <template v-if="stage === 'pick'">
        <div class="flex flex-wrap gap-2">
          <label class="btn btn-primary btn-lg cursor-pointer" :class="busy ? 'pointer-events-none opacity-70' : ''">
            <svg class="size-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
            {{ busy ? 'Reading…' : 'Take a photo' }}
            <input type="file" class="sr-only" accept="image/*" capture="environment" data-scan-camera @change="pick" />
          </label>
          <label class="btn btn-lg cursor-pointer">
            Choose an image
            <input ref="fileInput" type="file" class="sr-only" accept="image/*" data-scan-file @change="pick" />
          </label>
        </div>
        <p v-if="error" class="text-[13px] text-bad" role="alert">{{ error }}</p>
      </template>

      <template v-else-if="stage === 'adjust' && img">
        <div class="ds-stage relative mx-auto touch-none select-none" :style="{ width: `${view.w}px`, height: `${view.h}px` }">
          <img :src="img.src" alt="Photo of the document" class="block h-full w-full rounded-md" draggable="false" />
          <svg class="pointer-events-none absolute inset-0" :width="view.w" :height="view.h" aria-hidden="true">
            <polygon :points="poly" fill="rgba(34,139,84,0.18)" stroke="#16a34a" stroke-width="2" />
          </svg>
          <button v-for="(p, i) in corners" :key="i" type="button" class="ds-handle" :style="{ left: `${p.x * view.scale}px`, top: `${p.y * view.scale}px` }" :aria-label="['Top-left corner', 'Top-right corner', 'Bottom-right corner', 'Bottom-left corner'][i]" @pointerdown="down(i, $event)" @keydown="key(i, $event)" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <div class="seg" role="radiogroup" aria-label="Look">
            <button type="button" role="radio" :aria-checked="mode === 'document'" @click="mode = 'document'">Document</button>
            <button type="button" role="radio" :aria-checked="mode === 'photo'" @click="mode = 'photo'">Photo</button>
          </div>
          <span class="flex-1" />
          <button type="button" class="btn" @click="reset">Retake</button>
          <button type="button" class="btn btn-primary" :disabled="busy" data-scan-straighten @click="straighten">{{ busy ? 'Working…' : 'Straighten' }}</button>
        </div>
      </template>

      <template v-else-if="stage === 'result' && out">
        <img :src="out.url" alt="Scanned page" class="mx-auto max-h-[60vh] rounded-md border border-line" data-scan-result />
        <div class="flex flex-wrap justify-end gap-2">
          <button type="button" class="btn" @click="stage = 'adjust'; nextTick(layout)">Adjust corners</button>
          <button type="button" class="btn btn-primary" data-scan-use @click="use">Use this scan</button>
        </div>
      </template>
    </div>
  </UiDialog>
</template>

<style scoped>
.ds-handle { position: absolute; width: 28px; height: 28px; margin: -14px 0 0 -14px; border-radius: 999px; border: 3px solid #16a34a; background: rgb(255 255 255 / 0.85); box-shadow: 0 1px 4px rgb(0 0 0 / 0.35); cursor: grab; touch-action: none; }
.ds-handle:focus-visible { outline: 3px solid var(--color-accent); outline-offset: 2px; }
.seg { display: inline-flex; border: 1px solid var(--color-line); border-radius: 8px; overflow: hidden; }
.seg button { padding: 6px 12px; font-size: 13.5px; }
.seg button[aria-checked='true'] { background: var(--color-accent-soft); color: var(--color-accent-ink); font-weight: 600; }
</style>
