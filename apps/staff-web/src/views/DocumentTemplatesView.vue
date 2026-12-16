<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { api } from '@bsp/ui/api';
import { useAction } from '@bsp/ui/components/useAsync';
import { dateTime } from '@bsp/ui/format';
import { useRoute } from 'vue-router';
import { usePageContext } from '../stores/pageContext';

/*
 * Document templates (docs/33). Administrators (settings.manage) change the company content of generated documents
 * without code: letterhead (colour, tagline, logo), extra statements, company form reference, footer note.
 * Publishing creates a NEW revision; earlier revisions stay readable and documents already issued never change
 * (they are stored PDFs, and each records the content revision it used). Preview renders SAMPLE data only.
 */
const d = ref<any | null>(null);
const { busy, error, ok, run } = useAction();
const sel = ref('BRAND');
const brand = reactive({ accent: '#1f6b2a', tagline: '', logo: null as null | { mime: 'image/png' | 'image/jpeg'; data: string } });
const tpl = reactive({ statements: '', form_ref: '', footer_note: '' });
const note = ref('');
const old = ref<any | null>(null);

const load = async () => {
  d.value = await api.get('/document-templates');
  pick(sel.value);
};
const route = useRoute();
const pageCtx = usePageContext();
onMounted(() => {
  pageCtx.setRecord(route.path, { label: 'Document templates' });
  void run(load);
});

const current = computed(() => (sel.value === 'BRAND' ? d.value?.brand : d.value?.templates.find((t: any) => t.key === sel.value)));
function pick(key: string) {
  sel.value = key;
  old.value = null;
  note.value = '';
  if (!d.value) return;
  if (key === 'BRAND') Object.assign(brand, { ...d.value.brand.content });
  else {
    const c = current.value.content;
    Object.assign(tpl, { statements: (c.extra_statements ?? []).join('\n'), form_ref: c.form_ref ?? '', footer_note: c.footer_note ?? '' });
  }
}
const content = () =>
  sel.value === 'BRAND'
    ? { accent: brand.accent, tagline: brand.tagline, logo: brand.logo }
    : { extra_statements: tpl.statements.split('\n').map((x) => x.trim()).filter(Boolean), form_ref: tpl.form_ref, footer_note: tpl.footer_note };
const dirty = computed(() => {
  if (!current.value) return false;
  return JSON.stringify(content()) !== JSON.stringify(sel.value === 'BRAND' ? { accent: current.value.content.accent, tagline: current.value.content.tagline, logo: current.value.content.logo } : current.value.content);
});

const logoError = ref('');
async function onLogo(e: Event) {
  logoError.value = '';
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  if (!['image/png', 'image/jpeg'].includes(file.type)) return (logoError.value = 'Use a PNG or JPEG image.');
  if (file.size > 400 * 1024) return (logoError.value = 'The logo must be at most 400 KB.');
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  brand.logo = { mime: file.type as 'image/png' | 'image/jpeg', data: btoa(bin) };
}
const logoSrc = computed(() => (brand.logo ? `data:${brand.logo.mime};base64,${brand.logo.data}` : ''));

/** Opens a SAMPLE preview (DRAFT watermark) of the content on screen, in a new tab. Nothing is stored. */
async function preview(long: boolean) {
  const win = window.open('', '_blank');
  await run(async () => {
    const res = await fetch(`/api/v1/document-templates/${sel.value}/preview`, {
      method: 'POST',
      headers: { 'X-BSP-Request': '1', 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ content: content(), ...(sel.value !== 'BRAND' ? { brand: { accent: brand.accent, tagline: brand.tagline, logo: brand.logo } } : {}), long }),
    });
    if (!res.ok) {
      win?.close();
      throw new Error((await res.json().catch(() => null))?.error?.message ?? `Preview failed (${res.status})`);
    }
    const url = URL.createObjectURL(await res.blob());
    if (win) win.location.href = url;
    else window.location.href = url;
  });
}

const publish = () =>
  run(async () => {
    const r = await api.post(`/document-templates/${sel.value}`, { content: content(), note: note.value });
    await load();
    return `Published revision ${r.revision}. Documents generated from now on use it; issued documents are unchanged.`;
  });

const viewOld = (rev: number) => run(async () => (old.value = await api.get(`/document-templates/${sel.value}/revisions/${rev}`)));
</script>

<template>
  <div class="space-y-4" data-doc-templates>
    <div>
      <div class="page-title"><p class="record-eyebrow"><RouterLink to="/settings" class="hover:underline">Settings</RouterLink></p><h1 class="h1">Document templates</h1></div>
      <p class="muted max-w-3xl">The company content printed on generated documents. Each change is published as a new revision with a reason; earlier revisions stay on record, and documents already issued never change.</p>
    </div>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="rounded-lg border border-ok/40 bg-ok/5 p-2.5 text-sm text-ok" role="status">{{ ok }}</p>

    <div v-if="d" class="grid gap-4 lg:grid-cols-[17rem_1fr]">
      <nav class="card p-2" aria-label="Templates">
        <button type="button" class="tpl-item" :class="{ on: sel === 'BRAND' }" data-tpl="BRAND" @click="pick('BRAND')">
          <span class="font-medium">Letterhead</span><span class="sub">All documents · rev {{ d.brand.revision || 'default' }}</span>
        </button>
        <p class="px-2.5 pt-3 pb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Issued documents</p>
        <button v-for="t in d.templates.filter((x: any) => x.issued)" :key="t.key" type="button" class="tpl-item" :class="{ on: sel === t.key }" :data-tpl="t.key" @click="pick(t.key)">
          <span class="font-medium">{{ t.label }}</span><span class="sub">{{ t.key }} · rev {{ t.revision || 'default' }}</span>
        </button>
        <p class="px-2.5 pt-3 pb-1 text-[11.5px] font-semibold tracking-wide text-ink-3 uppercase">Forms and printouts</p>
        <button v-for="t in d.templates.filter((x: any) => !x.issued)" :key="t.key" type="button" class="tpl-item" :class="{ on: sel === t.key }" :data-tpl="t.key" @click="pick(t.key)">
          <span class="font-medium">{{ t.label }}</span><span class="sub">{{ t.key }} · rev {{ t.revision || 'default' }}</span>
        </button>
      </nav>

      <section class="card space-y-4">
        <!-- Letterhead -->
        <template v-if="sel === 'BRAND'">
          <div>
            <h2 class="h2">Letterhead</h2>
            <p class="hint">Printed at the top of every document. The company name, address and contact line come from <RouterLink to="/settings" class="link">Settings</RouterLink>: {{ d.provider.name }}{{ d.provider.address ? ' · ' + d.provider.address : '' }}.</p>
          </div>
          <div class="grid gap-4 md:grid-cols-2">
            <label class="space-y-1"><span class="label">Accent colour</span>
              <span class="flex items-center gap-2"><input v-model="brand.accent" type="color" class="h-9 w-12 rounded border border-line" aria-label="Pick the accent colour" /><input v-model="brand.accent" class="input font-mono" maxlength="7" data-brand-accent /></span>
              <span class="hint">Top band and section marks. Pass/fail colours do not change.</span>
            </label>
            <label class="space-y-1"><span class="label">Tagline <span class="font-normal text-ink-3">(optional)</span></span><input v-model="brand.tagline" class="input" maxlength="120" placeholder="e.g. Biomedical engineering services" data-brand-tagline /></label>
          </div>
          <div class="space-y-1">
            <p class="label">Logo <span class="font-normal text-ink-3">(PNG or JPEG, up to 400 KB)</span></p>
            <div class="flex flex-wrap items-center gap-3">
              <img v-if="logoSrc" :src="logoSrc" alt="Current logo" class="h-12 max-w-40 rounded border border-line bg-white object-contain p-1" />
              <label class="btn btn-sm cursor-pointer">{{ brand.logo ? 'Replace logo' : 'Add a logo' }}<input type="file" accept="image/png,image/jpeg" class="sr-only" data-brand-logo @change="onLogo" /></label>
              <button v-if="brand.logo" type="button" class="btn btn-sm btn-ghost" @click="brand.logo = null">Remove</button>
            </div>
            <p v-if="logoError" class="text-xs text-bad">{{ logoError }}</p>
          </div>
        </template>

        <!-- One document template -->
        <template v-else-if="current">
          <div>
            <h2 class="h2">{{ current.label }}</h2>
            <p class="hint">Template {{ current.key }}. The layout and every field drawn from the record are fixed, so documents stay consistent and correct.</p>
          </div>
          <div class="rounded-lg border border-line bg-sunken/60 p-3 text-[13px]">
            <p class="font-medium">Fixed statements (always printed)</p>
            <ul class="mt-1 list-disc space-y-0.5 pl-5 text-ink-2"><li v-for="x in current.fixed" :key="x">{{ x }}</li></ul>
            <p class="mt-1.5 text-[12px] text-ink-3">These depend on the recorded data (decision rule, accreditation scope, amendments) and cannot be removed here.</p>
          </div>
          <label class="block space-y-1"><span class="label">Additional company statements <span class="font-normal text-ink-3">(one per line, up to 8)</span></span>
            <textarea v-model="tpl.statements" class="input min-h-28" maxlength="3400" placeholder="e.g. Please keep this document with the equipment history file." data-tpl-statements />
            <span class="hint">Printed after the fixed statements. Accreditation wording is refused: it is printed only from the recorded scope.</span>
          </label>
          <div class="grid gap-4 md:grid-cols-2">
            <label class="space-y-1"><span class="label">Company form reference <span class="font-normal text-ink-3">(when approved)</span></span><input v-model="tpl.form_ref" class="input" maxlength="60" placeholder="e.g. BITS-QF-07 rev A" data-tpl-formref /><span class="hint">Replaces “reference baseline layout, pending company approval” in the footer.</span></label>
            <label class="space-y-1"><span class="label">Footer note <span class="font-normal text-ink-3">(optional)</span></span><input v-model="tpl.footer_note" class="input" maxlength="160" data-tpl-footer /></label>
          </div>
        </template>

        <div class="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <button type="button" class="btn" :disabled="busy" data-tpl-preview @click="preview(false)">Preview (sample)</button>
          <button type="button" class="btn btn-ghost" :disabled="busy" data-tpl-preview-long @click="preview(true)">Preview with long content</button>
          <span class="text-[12px] text-ink-3">Sample data, DRAFT watermark, nothing saved.</span>
        </div>
        <div class="space-y-2 rounded-lg border border-line p-3">
          <label class="block space-y-1"><span class="label">What changed and why</span><input v-model="note" class="input" maxlength="500" placeholder="e.g. New logo approved by management, 12 Dec" data-tpl-note /></label>
          <button type="button" class="btn btn-primary" :disabled="busy || !dirty || note.trim().length < 5" data-tpl-publish @click="publish">Publish as revision {{ (current?.revision ?? 0) + 1 }}</button>
          <p v-if="!dirty" class="text-[12px] text-ink-3">No changes from the current revision.</p>
        </div>

        <div v-if="current?.history?.length">
          <h3 class="text-[13px] font-semibold">History</h3>
          <ul class="mt-1 divide-y divide-line text-[13px]" data-tpl-history>
            <li v-for="h in current.history" :key="h.revision" class="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5">
              <span class="font-mono">rev {{ h.revision }}</span><span class="text-ink-2">{{ h.note }}</span><span class="text-ink-3">{{ h.created_by_name }} · {{ dateTime(h.created_at) }}</span>
              <button type="button" class="link ml-auto text-[12.5px]" @click="viewOld(h.revision)">View content</button>
            </li>
          </ul>
          <pre v-if="old" class="mt-2 max-h-60 overflow-auto rounded-md bg-sunken p-2 text-[12px] whitespace-pre-wrap">rev {{ old.revision }} · {{ JSON.stringify({ ...old.content, logo: old.content.logo ? '(image)' : old.content.logo }, null, 2) }}</pre>
        </div>
        <p v-else class="text-[12.5px] text-ink-3">No revision published yet: documents use the system defaults.</p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.tpl-item { display: flex; width: 100%; flex-direction: column; gap: 1px; border-radius: 8px; padding: 7px 10px; text-align: left; font-size: 13.5px; }
.tpl-item:hover { background: var(--color-sunken); }
.tpl-item.on { background: var(--color-sunken); box-shadow: inset 3px 0 0 var(--color-accent, #1f6b2a); }
.tpl-item .sub { font-size: 11.5px; color: var(--color-ink-3); }
</style>
