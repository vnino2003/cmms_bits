<script setup lang="ts">
/**
 * Service checklists (docs/21). Internally these are "procedures" (API /procedures, procedure_id): the name is
 * kept there for compatibility. The Technical reviewer drafts, versions and publishes checklist templates; the
 * office attaches them to jobs; everyone else may ask for a new one or a change, with the reason.
 */
import { QUANTITIES, QUANTITY_KEYS, SERVICE_TYPE_LABEL, SERVICE_TYPES, serviceProfile, unitsOf } from '@bsp/shared';
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import PageHeader from '@bsp/ui/components/ui/PageHeader.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import SideSheet from '../components/SideSheet.vue';
import { api } from '@bsp/ui/api';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime } from '@bsp/ui/format';

const d = ref<any>(null);
const { busy, error, ok, run } = useAction();
const blank = () => ({ id: '', code: '', title: '', service_type: 'calibration', applies: 'any', equipment_category: '', model_id: '', body: '', decision_rule: '', change_note: '', requires_original_output: false, resolves: [] as string[], checklist: [] as { key: string; label: string; kind: string; unit: string; required: boolean }[], points: [] as { key: string; label: string; quantity: string; unit: string; nominal: string; limit_text: string; required: boolean }[] });
/** docs/24: what the measurement points of this service are called on the work order. */
const pointWord = computed(() => ({ calibration_point: 'Calibration points', safety_test: 'Safety tests', check: 'Measurements to take' })[serviceProfile(f.service_type).kind]);
const f = reactive(blank());
const editing = ref(false);
// Unsaved-changes guard for the editor (docs/34 §7): closing never drops work silently.
const snap = ref('');
const confirmClose = ref(false);
const editorDirty = computed(() => editing.value && JSON.stringify(f) !== snap.value);
watch(editing, (v) => { confirmClose.value = false; if (v) void nextTick(() => (snap.value = JSON.stringify(f))); });
const closeEditor = (force = false) => {
  if (!force && editorDirty.value) return void (confirmClose.value = true);
  Object.assign(f, blank());
  editing.value = false;
};
const missing = computed(() => [!f.code.trim() && 'a code', !f.title.trim() && 'a title'].filter(Boolean).join(' and '));
const filter = ref<'current' | 'all'>('current');
const changeFor = ref<string | null>(null);
const changeWhy = ref('');
const answer = reactive<Record<string, string>>({});

const load = async () => (d.value = await api.get('/procedures'));
onMounted(load);
const manage = computed(() => Boolean(d.value?.can_manage));
const q = ref('');
const items = computed(() => {
  const needle = q.value.trim().toLowerCase();
  return (d.value?.items ?? []).filter((p: any) => (filter.value === 'all' || p.status !== 'retired') && (!needle || `${p.code} ${p.title} ${p.equipment_category ?? ''} ${p.model_name ?? ''}`.toLowerCase().includes(needle)));
});
/* One checklist opens in a side sheet, linkable as ?open=<id> (docs/29 §15). */
const route = useRoute();
const router = useRouter();
const viewing = computed(() => (d.value?.items ?? []).find((p: any) => p.id === route.query.open) ?? null);
const versions = computed(() => (viewing.value ? (d.value?.items ?? []).filter((p: any) => p.code === viewing.value.code).sort((a: any, b: any) => b.revision - a.revision) : []));
const hasDraft = (code: string) => (d.value?.items ?? []).some((x: any) => x.code === code && x.status === 'draft');
const openSheet = (p: any) => router.replace({ query: { ...route.query, open: p.id } });
const closeSheet = () => {
  changeFor.value = null;
  router.replace({ query: { ...route.query, open: undefined } });
};
const STATUS_TONE: Record<string, 'warn' | 'ok' | 'neutral'> = { draft: 'warn', active: 'ok', retired: 'neutral' };
const KIND_LABEL: Record<string, string> = { check: 'Pass / fail / N/A', reading: 'Reading', text: 'Text' };
const openRequests = computed(() => (d.value?.requests ?? []).filter((r: any) => r.status === 'open'));
const STATUS: Record<string, { text: string; cls: string }> = { draft: { text: 'Draft', cls: 'text-warn' }, active: { text: 'Published', cls: 'text-ok' }, retired: { text: 'Replaced', cls: 'text-ink-3' } };
const KIND: Record<string, string> = { new: 'New checklist needed', revision: 'Change requested', job_issue: 'Problem found on a job' };
const appliesTo = (p: any) => (p.model_id ? `${p.model_name} (model)` : p.equipment_category || 'Any unit');

function fill(p: any, asNew: boolean) {
  Object.assign(f, blank(), {
    id: asNew ? '' : p.id,
    code: p.code,
    title: p.title,
    service_type: p.service_type,
    applies: p.model_id ? 'model' : p.equipment_category ? 'category' : 'any',
    equipment_category: p.equipment_category ?? '',
    model_id: p.model_id ?? '',
    body: p.body,
    decision_rule: p.decision_rule,
    change_note: asNew ? '' : p.change_note ?? '',
    requires_original_output: Boolean(p.requires_original_output),
    checklist: p.checklist.map((c: any) => ({ unit: '', ...c })),
    points: (p.measurement_points ?? []).map((m: any) => ({ nominal: '', limit_text: '', ...m })),
  });
  editing.value = true;
  if (route.query.open) closeSheet();
}
function startFromRequest(r: any) {
  const p = r.procedure_id ? d.value.items.find((x: any) => x.id === r.procedure_id && x.status === 'active') : null;
  if (p) fill(p, true);
  else Object.assign(f, blank(), { service_type: r.service_type, applies: r.model_id ? 'model' : r.equipment_category ? 'category' : 'any', equipment_category: r.equipment_category, model_id: r.model_id ?? '' });
  f.resolves = [r.id];
  editing.value = true;
}
const payload = () => ({
  title: f.title,
  service_type: f.service_type,
  body: f.body,
  decision_rule: f.decision_rule,
  equipment_category: f.applies === 'category' ? f.equipment_category : '',
  model_id: f.applies === 'model' ? f.model_id || null : null,
  checklist: f.checklist.map((c) => ({ key: c.key.trim(), label: c.label, kind: c.kind, unit: c.unit || undefined, required: c.required })),
  measurement_points: f.points.map((m) => ({ ...m, key: (m.key || keyFrom(m.label)).trim() })),
  change_note: f.change_note,
  requires_original_output: f.requires_original_output,
});
const saveDraft = () =>
  run(async () => {
    if (f.id) await api.put(`/procedures/${f.id}`, payload());
    else f.id = (await api.post('/procedures', { ...payload(), code: f.code })).id;
    snap.value = JSON.stringify(f);
    await load();
  }, 'Draft saved. Nothing uses it until you publish it.');
/** Publish what is on screen: unsaved edits are saved first, so they are never silently left out. */
const saveAndPublish = () =>
  run(async () => {
    if (f.id) await api.put(`/procedures/${f.id}`, payload());
    else f.id = (await api.post('/procedures', { ...payload(), code: f.code })).id;
    await api.post(`/procedures/${f.id}/publish`, { change_note: f.change_note ?? '', resolves: f.resolves });
    Object.assign(f, blank());
    editing.value = false;
    await load();
    if (route.query.open) closeSheet();
  }, 'Published. Jobs that have not started use this version; started work keeps the version it began with.');
const publish = (p: { id: string; change_note?: string }, resolves: string[] = []) =>
  run(async () => {
    const r = await api.post(`/procedures/${p.id}/publish`, { change_note: p.change_note ?? '', resolves });
    Object.assign(f, blank());
    editing.value = false;
    await load();
    if (route.query.open) closeSheet();
    return r;
  }, 'Published. Jobs that have not started use this version; started work keeps the version it began with.');
const requestChange = (p: any) =>
  run(async () => {
    await api.post('/procedures/requests', { kind: 'revision', procedure_id: p.id, reason: changeWhy.value });
    changeFor.value = null;
    changeWhy.value = '';
    await load();
  }, 'Change request sent to the Technical reviewer');
const decline = (r: any) =>
  run(async () => {
    await api.post(`/procedures/requests/${r.id}/resolve`, { decision: 'declined', note: answer[r.id] });
    await load();
  }, 'Answered');
const keyFrom = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 60);
</script>

<template>
  <div v-if="d" class="space-y-4">
    <PageHeader title="Service checklists" :description="manage ? 'Reusable checklist templates per service and kind of equipment. Prepare a draft, then publish it as a new version.' : 'Reusable checklist templates per service and kind of equipment. The Technical reviewer keeps them; open one to ask for a change.'">
      <button v-if="manage" type="button" class="btn btn-primary" data-new-checklist @click="Object.assign(f, blank()); editing = true"><NavIcon name="plus" :size="16" />New checklist</button>
    </PageHeader>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <!-- Requests to the Technical reviewer -->
    <section v-if="openRequests.length" class="card space-y-2" aria-labelledby="req-h">
      <h2 id="req-h" class="h2">Requests <span class="text-ink-3">({{ openRequests.length }} open)</span></h2>
      <div v-for="r in openRequests" :key="r.id" class="rounded-lg border border-line p-3" data-checklist-request>
        <p class="text-[14px] font-medium">{{ KIND[r.kind] }}<template v-if="r.procedure_code"> · {{ r.procedure_code }} v{{ r.procedure_revision }}</template><template v-if="r.job_number"> · {{ r.job_number }}</template></p>
        <p class="text-[13px] text-ink-3">{{ SERVICE_TYPE_LABEL[r.service_type as keyof typeof SERVICE_TYPE_LABEL] }}{{ r.model_name ? ` · ${r.model_name}` : r.equipment_category ? ` · ${r.equipment_category}` : '' }} · {{ r.requested_by_name }}, {{ dateTime(r.created_at) }}</p>
        <p class="mt-1 text-[14px] whitespace-pre-line">{{ r.reason }}</p>
        <div v-if="manage" class="mt-2 flex flex-wrap items-center gap-2">
          <button class="btn btn-primary" :disabled="busy" @click="startFromRequest(r)">{{ r.procedure_id ? 'Start a new version' : 'Prepare a checklist' }}</button>
          <input v-model="answer[r.id]" class="input min-w-48 flex-1" :aria-label="`Answer to request ${r.id}`" placeholder="Or answer without a change: why" />
          <button class="btn" :disabled="busy || !answer[r.id]" @click="decline(r)">Answer, no change</button>
        </div>
      </div>
    </section>

    <div class="lt-views">
      <div class="lt-strip" role="group" aria-label="Which versions">
        <button type="button" class="lt-tab" :aria-pressed="filter === 'current'" @click="filter = 'current'">Current</button>
        <button type="button" class="lt-tab" :aria-pressed="filter === 'all'" @click="filter = 'all'">All versions</button>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-3">
      <label class="relative block w-full sm:w-[22rem]"><span class="sr-only">Search checklists</span><span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-3"><NavIcon name="search" :size="15" /></span><input v-model="q" class="input pl-9" placeholder="Code, title, category or model…" /></label>
      <p class="ml-auto text-[13px] text-ink-3">{{ items.length }} {{ items.length === 1 ? 'checklist' : 'checklists' }}</p>
    </div>
    <div class="card overflow-x-auto p-0">
      <table v-stack class="tbl">
        <thead><tr><th>Checklist</th><th>Version</th><th>Service</th><th>For</th><th>Items</th><th>Status</th><th>Open jobs</th><th aria-label="Open"></th></tr></thead>
        <tbody>
          <tr v-for="p in items" :key="p.id" :data-checklist="p.code" class="cursor-pointer hover:bg-canvas" @click="openSheet(p)">
            <td class="col-text"><button type="button" class="text-left" :aria-label="`Open ${p.code} v${p.revision}`" @click.stop="openSheet(p)"><span class="font-mono text-[13px] text-accent-ink">{{ p.code }}</span><span class="block font-medium text-ink">{{ p.title }}</span></button><span v-if="p.requires_original_output" class="sub text-warn">Analyzer's original file required</span></td>
            <td class="col-num">v{{ p.revision }}<span class="sub">{{ p.published_at ? date(p.published_at) : p.status === 'draft' ? 'not published' : date(p.created_at) }}</span></td>
            <td>{{ SERVICE_TYPE_LABEL[p.service_type as keyof typeof SERVICE_TYPE_LABEL] }}</td>
            <td>{{ appliesTo(p) }}</td>
            <td class="col-num">{{ p.checklist.length }}<span v-if="p.measurement_points?.length" class="sub">+ {{ p.measurement_points.length }} measurement{{ p.measurement_points.length === 1 ? '' : 's' }}</span></td>
            <td><StatusBadge :tone="STATUS_TONE[p.status]" :label="STATUS[p.status]?.text ?? p.status" /></td>
            <td class="col-num">{{ p.open_jobs }}</td>
            <td class="col-actions" data-label=""><NavIcon name="chevron" :size="16" class="text-ink-3" /></td>
          </tr>
        </tbody>
      </table>
      <p v-if="!items.length" class="px-4 py-8 text-center text-[13.5px] text-ink-3">No checklist matches.</p>
    </div>

    <!-- One checklist, opened on its own -->
    <SideSheet :open="!!viewing" :title="viewing ? viewing.title : ''" :eyebrow="viewing ? `${viewing.code} · v${viewing.revision} · ${SERVICE_TYPE_LABEL[viewing.service_type as keyof typeof SERVICE_TYPE_LABEL]}` : ''" @close="closeSheet">
      <template #meta>
        <div v-if="viewing" class="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3"><StatusBadge :tone="STATUS_TONE[viewing.status]" :label="STATUS[viewing.status]?.text ?? viewing.status" /><span>For {{ appliesTo(viewing) }}</span><span>· {{ viewing.open_jobs }} open {{ viewing.open_jobs === 1 ? 'job' : 'jobs' }}</span></div>
      </template>
      <div v-if="viewing" class="space-y-6" data-checklist-sheet>
        <section v-if="viewing.body">
          <h3 class="ck-h">Instructions the technician reads</h3>
          <p class="text-[14px] whitespace-pre-line text-ink-2">{{ viewing.body }}</p>
        </section>
        <section>
          <h3 class="ck-h">Checklist items <span class="font-normal text-ink-3">· {{ viewing.checklist.length }}</span></h3>
          <ol v-if="viewing.checklist.length" class="ck-list">
            <li v-for="(c, i) in viewing.checklist" :key="c.key"><span class="ck-n">{{ Number(i) + 1 }}</span><span class="min-w-0 flex-1">{{ c.label }}<span class="block text-[12px] text-ink-3">{{ KIND_LABEL[c.kind] ?? c.kind }}<template v-if="c.unit"> · {{ c.unit }}</template></span></span><span v-if="c.required" class="tag">Required</span></li>
          </ol>
          <p v-else class="text-[13.5px] text-ink-3">No checklist items.</p>
        </section>
        <section v-if="viewing.measurement_points?.length">
          <h3 class="ck-h">{{ ({ calibration_point: 'Calibration points', safety_test: 'Safety tests', check: 'Measurements to take' } as Record<string, string>)[serviceProfile(viewing.service_type).kind] }} <span class="font-normal text-ink-3">· {{ viewing.measurement_points.length }}</span></h3>
          <ol class="ck-list">
            <li v-for="(m, i) in viewing.measurement_points" :key="m.key"><span class="ck-n">{{ Number(i) + 1 }}</span><span class="min-w-0 flex-1">{{ m.label }}<span class="block text-[12px] text-ink-3">{{ QUANTITIES[m.quantity as keyof typeof QUANTITIES]?.label ?? m.quantity }}<template v-if="m.unit"> · {{ m.unit }}</template><template v-if="m.nominal"> · setting {{ m.nominal }}</template><template v-if="m.limit_text"> · limit {{ m.limit_text }}</template></span></span><span v-if="m.required" class="tag">Required</span></li>
          </ol>
        </section>
        <section v-if="viewing.decision_rule">
          <h3 class="ck-h">Decision rule</h3>
          <p class="text-[14px] text-ink-2">{{ viewing.decision_rule }}</p>
        </section>
        <section>
          <h3 class="ck-h">Versions</h3>
          <ul class="divide-y divide-line rounded-lg border border-line">
            <li v-for="v in versions" :key="v.id" class="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-[13.5px]" :class="{ 'bg-canvas': v.id === viewing.id }">
              <button type="button" class="font-medium text-accent-ink hover:underline" :disabled="v.id === viewing.id" @click="openSheet(v)">v{{ v.revision }}</button>
              <StatusBadge :tone="STATUS_TONE[v.status]" :label="STATUS[v.status]?.text ?? v.status" />
              <span class="text-ink-3">{{ v.published_at ? date(v.published_at) : 'not published' }}</span>
              <span v-if="v.change_note" class="w-full text-[12.5px] text-ink-3">{{ v.change_note }}</span>
            </li>
          </ul>
        </section>
        <section v-if="!manage && viewing.status === 'active' && changeFor === viewing.id" class="space-y-2">
          <label class="label" for="ck-why">What should change, and why</label>
          <textarea id="ck-why" v-model="changeWhy" class="input" rows="3" />
        </section>
      </div>
      <template v-if="viewing" #footer>
        <template v-if="manage">
          <button v-if="viewing.status === 'draft'" class="btn" type="button" @click="fill(viewing, false)">Edit draft</button>
          <button v-if="viewing.status === 'draft'" class="btn btn-primary" type="button" :disabled="busy" @click="publish(viewing)">Publish</button>
          <button v-if="viewing.status === 'active' && !hasDraft(viewing.code)" class="btn btn-primary" type="button" @click="fill(viewing, true)">New version</button>
        </template>
        <template v-else-if="viewing.status === 'active'">
          <button v-if="changeFor !== viewing.id" class="btn" type="button" @click="changeFor = viewing.id">Request a change</button>
          <template v-else><button class="btn btn-ghost" type="button" @click="changeFor = null">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !changeWhy" @click="requestChange(viewing)">Send to the reviewer</button></template>
        </template>
      </template>
    </SideSheet>

    <!-- The reviewer's editor: a draft until published -->
    <SideSheet :open="manage && editing" wide :title="f.id ? `Draft ${f.code}` : f.code ? `New version of ${f.code}` : 'New checklist'" eyebrow="Service checklist · draft until published" @close="closeEditor()">
    <section id="checklist-form" class="space-y-4" aria-label="Checklist editor">
      <p v-if="f.resolves.length" class="hint">Publishing this answers the request it came from.</p>
      <div class="grid gap-3 md:grid-cols-3">
        <div><label class="label" for="c-code">Code</label><input id="c-code" v-model="f.code" class="input" placeholder="e.g. CL-PM-PMON" :disabled="Boolean(f.id) || items.some((x: any) => x.code === f.code && x.status === 'active')" /></div>
        <div class="md:col-span-2"><label class="label" for="c-title">Title</label><input id="c-title" v-model="f.title" class="input" /></div>
        <div><label class="label" for="c-st">Service</label><select id="c-st" v-model="f.service_type" class="input"><option v-for="t in SERVICE_TYPES" :key="t" :value="t">{{ SERVICE_TYPE_LABEL[t] }}</option></select></div>
        <div><label class="label" for="c-applies">For which units</label><select id="c-applies" v-model="f.applies" class="input"><option value="any">Any unit of this service</option><option value="category">One equipment category</option><option value="model">One model (manufacturer instructions)</option></select></div>
        <div v-if="f.applies === 'category'"><label class="label" for="c-cat">Category</label><select id="c-cat" v-model="f.equipment_category" class="input"><option value="">Choose…</option><option v-for="c in d.categories" :key="c" :value="c">{{ c }}</option></select></div>
        <div v-if="f.applies === 'model'"><label class="label" for="c-model">Model</label><select id="c-model" v-model="f.model_id" class="input"><option value="">Choose…</option><option v-for="m in d.models" :key="m.id" :value="m.id">{{ m.manufacturer }} {{ m.name }} ({{ m.category }})</option></select></div>
        <div class="md:col-span-3"><label class="label" for="c-body">Instructions the technician reads</label><textarea id="c-body" v-model="f.body" class="input" rows="4" placeholder="Short instructions, or the reference to the controlled method / manufacturer manual" /></div>
        <div class="md:col-span-3"><label class="label" for="c-rule">Decision rule for pass/fail</label><input id="c-rule" v-model="f.decision_rule" class="input" /></div>
      </div>
      <div>
        <p class="label">Checklist items</p>
        <div v-for="(c, i) in f.checklist" :key="i" class="mb-2 grid gap-2 rounded-lg border border-line p-2 md:grid-cols-[minmax(0,2fr)_10rem_7rem_auto]">
          <input v-model="c.label" class="input" :aria-label="`Item ${i + 1}`" placeholder="What the technician checks" @blur="c.key ||= keyFrom(c.label)" />
          <select v-model="c.kind" class="input" :aria-label="`Item ${i + 1} answer`"><option value="check">Pass / fail / N/A</option><option v-if="c.kind === 'reading'" value="reading">Reading (older templates)</option><option value="text">Text</option></select>
          <input v-model="c.unit" class="input" :aria-label="`Item ${i + 1} unit`" placeholder="Unit" :disabled="c.kind !== 'reading'" />
          <div class="flex items-center gap-2"><label class="text-[13px]"><input v-model="c.required" type="checkbox" /> Required</label><button type="button" class="btn btn-ghost" :aria-label="`Remove item ${i + 1}`" @click="f.checklist.splice(i, 1)">Remove</button></div>
        </div>
        <button class="btn" @click="f.checklist.push({ key: '', label: '', kind: 'check', unit: '', required: true })">Add item</button>
        <p class="hint mt-1">Measured values go in the measurement points below, so they are entered once and checked against the instrument used.</p>
      </div>
      <div data-points-editor>
        <p class="label">{{ pointWord }} <span class="font-normal text-ink-3">({{ serviceProfile(f.service_type).measurements === 'required' ? 'this service is a measurement' : 'only if this service needs measured values' }})</span></p>
        <div v-for="(m, i) in f.points" :key="i" class="mb-2 grid gap-2 rounded-lg border border-line p-2 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_6rem_6rem_minmax(0,1.4fr)_auto]">
          <input v-model="m.label" class="input" :aria-label="`Point ${i + 1}`" placeholder="e.g. Flow at 100 mL/h" @blur="m.key ||= keyFrom(m.label)" />
          <select v-model="m.quantity" class="input" :aria-label="`Point ${i + 1} quantity`" @change="m.unit = unitsOf(m.quantity)[0] ?? ''"><option value="" disabled>Quantity…</option><option v-for="q in QUANTITY_KEYS" :key="q" :value="q">{{ QUANTITIES[q].label }}</option></select>
          <select v-if="unitsOf(m.quantity).length" v-model="m.unit" class="input" :aria-label="`Point ${i + 1} unit`"><option v-for="u in unitsOf(m.quantity)" :key="u" :value="u">{{ u }}</option></select><input v-else v-model="m.unit" class="input" placeholder="Unit" :aria-label="`Point ${i + 1} unit`" />
          <input v-model="m.nominal" class="input" placeholder="Setting" :aria-label="`Point ${i + 1} setting`" />
          <input v-model="m.limit_text" class="input" placeholder="Limit (from the method)" :aria-label="`Point ${i + 1} limit`" />
          <div class="flex items-center gap-2"><label class="text-[13px]"><input v-model="m.required" type="checkbox" /> Required</label><button type="button" class="btn btn-ghost" :aria-label="`Remove point ${i + 1}`" @click="f.points.splice(i, 1)">Remove</button></div>
        </div>
        <button class="btn" @click="f.points.push({ key: '', label: '', quantity: '', unit: '', nominal: '', limit_text: '', required: serviceProfile(f.service_type).measurements === 'required' })">Add measurement point</button>
        <p class="hint mt-1">The quantity decides which instruments are suitable. A required point must be measured on the job, or marked not applicable with the reason.</p>
      </div>
      <label class="flex items-start gap-2 text-[14px]"><input v-model="f.requires_original_output" type="checkbox" class="mt-1" /><span>The approved process requires the analyzer's original file<span class="block text-[12.5px] text-ink-3">Leave unticked unless your process says so: otherwise the typed readings are the record and the file is optional.</span></span></label>
      <div><label class="label" for="c-note">What changed in this version</label><input id="c-note" v-model="f.change_note" class="input" placeholder="Required from version 2" /></div>
    </section>
      <template #footer>
        <template v-if="confirmClose">
          <span class="mr-auto text-[13px] text-ink-2">You have unsaved changes.</span>
          <button type="button" class="btn" @click="confirmClose = false">Keep editing</button>
          <button type="button" class="btn" @click="closeEditor(true)">Discard changes</button>
          <button type="button" class="btn btn-primary" :disabled="busy || Boolean(missing)" @click="saveDraft().then((ok) => ok && closeEditor(true))">Save draft</button>
        </template>
        <template v-else>
          <span class="mr-auto text-[12.5px] text-ink-3">{{ missing ? `Add ${missing} to save.` : editorDirty ? 'Not saved yet' : f.id ? 'Draft saved' : '' }}</span>
          <button type="button" class="btn btn-ghost" @click="closeEditor()">Close</button>
          <button type="button" class="btn" :disabled="busy || Boolean(missing)" @click="saveDraft">Save draft</button>
          <button v-if="f.id || !missing" type="button" class="btn btn-primary" :disabled="busy || Boolean(missing)" :title="editorDirty ? 'Saves your changes, then publishes' : undefined" @click="saveAndPublish">{{ editorDirty ? 'Save and publish' : 'Publish' }}</button>
        </template>
      </template>
    </SideSheet>

    <details v-if="d.requests.some((r: any) => r.status !== 'open')" class="card">
      <summary class="cursor-pointer text-[14px] font-medium">Answered requests (last 30 days)</summary>
      <ul class="mt-2 space-y-1 text-[13.5px]">
        <li v-for="r in d.requests.filter((x: any) => x.status !== 'open')" :key="r.id">{{ KIND[r.kind] }} — {{ r.requested_by_name }}: “{{ r.reason }}” → <span :class="r.status === 'resolved' ? 'text-ok' : 'text-ink-3'">{{ r.status === 'resolved' ? 'done' : 'answered' }}</span> by {{ r.resolved_by_name }}<template v-if="r.result_code"> ({{ r.result_code }} v{{ r.result_revision }})</template>: {{ r.resolution_note }}</li>
      </ul>
    </details>
  </div>
</template>

<style scoped>
.ck-h { margin-bottom: 0.5rem; font-size: 13px; font-weight: 600; color: var(--color-ink); }
.ck-list { overflow: hidden; border-radius: 0.5rem; border: 1px solid var(--color-line); }
.ck-list > li { display: flex; align-items: flex-start; gap: 0.75rem; padding: 0.625rem 0.75rem; font-size: 13.5px; color: var(--color-ink); }
.ck-list > li + li { border-top: 1px solid var(--color-line); }
.ck-n { display: grid; place-items: center; flex-shrink: 0; width: 1.375rem; height: 1.375rem; border-radius: 9999px; background: var(--color-sunken); font-size: 11px; font-weight: 600; color: var(--color-ink-3); }
</style>
