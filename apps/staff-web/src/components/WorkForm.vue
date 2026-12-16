<script setup lang="ts">
import NavIcon from '@bsp/ui/components/ui/NavIcon.vue';
import { ASSESSMENT_CONCLUSION_LABEL, ASSESSMENT_CONCLUSIONS, FILE_KIND_LABEL, OUTCOME_LABEL, OUTCOMES, QUANTITIES, SERVICE_TYPE_LABEL, VERIFICATION_STATUS_LABEL, VERIFICATION_STATUSES, instrumentSuitability, serviceProfile } from '@bsp/shared';
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { usePageContext } from '../stores/pageContext';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import { date, dateTime, equipmentName, label, today } from '@bsp/ui/format';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import FileList from './FileList.vue';
import InstrumentPicker from './InstrumentPicker.vue';
import MeasurementRow from './MeasurementRow.vue';
import Uploader from './Uploader.vue';

/**
 * The technician's work page for one job (docs/19 §4), built for a phone at the hospital.
 *
 * A short list of steps with a tick for each, and one step open at a time, so the technician never faces
 * the whole form at once. The steps and fields follow the service profile (docs/24, shared/src/services.ts):
 * a PM asks for the maintenance done and its verification, a repair for the diagnosis and corrective work, a
 * calibration for measurement points with as-found/as-left and the reference used, a safety test for each test
 * against its limit. Measurements during other work are optional and recorded as simple checks. The procedure (worklist) is set by the office on the request;
 * the technician follows it and tells the office when it is wrong.
 *
 * What the technician types here are technician-entered results. An attached analyzer file is evidence
 * kept unchanged; it is never read into the results. Readings and the outcome start unassessed.
 *
 * Saving: changes are saved to the SERVER automatically a moment after typing stops, and on demand.
 * Nothing is kept offline on the device; when a save fails the page says so plainly and retries.
 */
const props = defineProps<{ job: any; lastResult: any | null; files?: any[]; started: boolean; busyOuter?: boolean; issues?: any[]; planned?: any[]; exceptions?: any[]; assessment?: any; sheetStep?: boolean }>();
const emit = defineEmits<{ submitted: []; uploaded: []; start: []; reported: [] }>();
const { busy, error, run } = useAction();
const route = useRoute();
const router = useRouter();
const j = computed(() => props.job);
// docs/31: the work bar owns the bottom edge on phones; the mobile navigation steps aside while this form is shown.
const pageCtx = usePageContext();
onMounted(() => pageCtx.setOwnsBottom(true));
onBeforeUnmount(() => pageCtx.setOwnsBottom(false));
/** docs/28 §2a: what still stops the submit on a standalone on-site job (from the server; the server enforces it). */
const sheetBlock = computed<string>(() => (props.job?.submit_blockers ?? [])[0] ?? '');
const checklist = computed<any[]>(() => props.job.procedure_checklist ?? []);
const prev = props.lastResult;
const returned = computed(() => (props.job.status === 'returned_for_correction' && prev ? [...(prev.reviews ?? [])].reverse().find((r: any) => r.decision === 'return') ?? null : null));
const serviceLabel = computed(() => SERVICE_TYPE_LABEL[props.job.service_type as keyof typeof SERVICE_TYPE_LABEL]);

const f = reactive({
  service_date: today(),
  backdate_reason: '',
  findings: prev?.findings ?? '',
  work_performed: prev?.work_performed ?? '',
  parts: (prev?.parts ?? []) as { description: string; qty: number }[],
  answers: Object.fromEntries((prev?.checklist_answers ?? []).map((a: any) => [a.key, a.value])) as Record<string, string>,
  readings: (prev?.readings ?? []) as any[],
  // An assessment states findings and a conclusion, never pass/fail (docs/23).
  outcome: (props.job.service_type === 'assessment' ? 'measurements_only' : (prev?.outcome ?? '')) as string,
  asm: {
    conclusion: (prev?.assessment?.conclusion ?? '') as string,
    recommended_work: (prev?.assessment?.recommended_work ?? '') as string,
    parts_needed: (prev?.assessment?.parts_needed ?? []) as { description: string; qty: number }[],
    limitations: (prev?.assessment?.limitations ?? '') as string,
  },
  decision_rule: prev?.decision_rule ?? props.job.procedure_decision_rule ?? '',
  environment: prev?.environment ?? '',
  recommendation: prev?.recommendation ?? '',
  limitations: prev?.limitations ?? '',
  safety_concern: prev?.safety_concern ?? '',
  verification: { status: prev?.verification?.status ?? 'performed', method: prev?.verification?.method ?? '', summary: prev?.verification?.summary ?? '', reason: prev?.verification?.reason ?? '' },
});
/** What this service records (docs/24). One profile drives this page, the server's checks and the report. */
const profile = computed(() => serviceProfile(props.job.service_type));
const isTest = computed(() => props.job.service_type === 'electrical_safety');
const isAssessment = computed(() => props.job.service_type === 'assessment');
const asmTerms = computed(() => props.assessment?.terms ?? null);
/** Calibration and electrical safety are measured against certified references; for other work they are optional. */
const needsReferences = computed(() => profile.value.instruments === 'required');
const metrology = computed(() => profile.value.conformity);
const needsVerification = computed(() => profile.value.verification);

/* ---- Measurement points the attached checklist asks for: the values are entered here, once */
const points = computed<any[]>(() => props.job.procedure_points ?? []);
const rowFor = (p: any) => ({ point_key: p.key, required: p.required, kind: profile.value.kind, quantity: p.quantity, parameter: p.label, unit: p.unit, nominal: p.nominal ?? '', limit_text: p.limit_text ?? '', as_found: '', as_left: '', uncertainty: '', result: '', na_reason: '', instrument_id: '', scope_item_id: '' });
/** Rows for template points not yet in the form (a fresh job, or a template point added since). */
function ensurePoints() {
  for (const p of points.value) if (!f.readings.some((r: any) => r.point_key === p.key)) f.readings.push(rowFor(p));
  for (const r of f.readings) {
    r.kind ??= profile.value.kind;
    r.instrument_id ??= '';
    r.na_reason ??= '';
    const p = points.value.find((x) => x.key === r.point_key);
    if (p) Object.assign(r, { required: p.required, quantity: p.quantity, unit: p.unit });
  }
}
ensurePoints();
/** Quantities the job measures: they decide which instruments fit. */
const needs = computed(() => {
  const qs = [...new Set([...points.value.map((p) => p.quantity), ...f.readings.map((r: any) => r.quantity)].filter((q) => q && q !== 'other'))];
  return qs.map((q) => ({ quantity: q as string, label: (QUANTITIES as Record<string, { label: string }>)[q as string]?.label ?? (q as string) }));
});

/* ---- A draft saved for another service, checklist or unit is reconciled visibly, never silently */
const setAside = reactive({ answers: [] as { key: string; value: string }[], readings: [] as any[], note: '' });
const draftCtx = () => ({ service_type: props.job.service_type, procedure_id: props.job.procedure_id ?? null, equipment_id: props.job.equipment_id ?? null });
function reconcile(form: any, ctx: any) {
  const now = draftCtx();
  const changed = ctx ? ['service_type', 'procedure_id', 'equipment_id'].filter((k) => ctx[k] != null && ctx[k] !== (now as any)[k]) : [];
  const keys = new Set(checklist.value.map((c) => c.key));
  const answers = Object.entries(form.answers ?? {}).filter(([k, v]) => String(v ?? '').trim() && !keys.has(k));
  const pk = new Set(points.value.map((p) => p.key));
  const readings = (form.readings ?? []).filter((r: any) => (r.point_key && !pk.has(r.point_key)) || (r.kind && r.kind !== profile.value.kind));
  if (!answers.length && !readings.length) return form;
  setAside.answers.push(...answers.map(([key, value]) => ({ key, value: String(value) })));
  setAside.readings.push(...readings);
  setAside.note = changed.length ? `Saved when the job had a different ${changed.map((k) => ({ service_type: 'service', procedure_id: 'checklist', equipment_id: 'unit' })[k]).join(' and ')}.` : 'Saved for a different checklist.';
  return { ...form, answers: Object.fromEntries(Object.entries(form.answers ?? {}).filter(([k]) => keys.has(k))), readings: (form.readings ?? []).filter((r: any) => !readings.includes(r)) };
}
const discardSetAside = () => Object.assign(setAside, { answers: [], readings: [], note: '' });
const validDate = () => /^\d{4}-\d{2}-\d{2}$/.test(f.service_date);
const backdated = computed(() => validDate() && (new Date(today()).getTime() - new Date(f.service_date).getTime()) / 86400000 > 2);

/* ---- Reference data that depends on the service date */
const scopeItems = ref<any[]>([]);
const instruments = ref<any[]>([]);
const chosen = ref<string[]>([]);
async function loadForDate() {
  if (!validDate()) return;
  const [s, i] = await Promise.all([
    api.get(`/accreditation/applicable?service_type=${props.job.service_type}&date=${f.service_date}`).catch(() => ({ items: [] })),
    api.get(`/instruments/selectable?service_date=${f.service_date}`).catch(() => ({ items: [] })),
  ]);
  scopeItems.value = s.items;
  instruments.value = i.items;
  // A scope item or certificate that is not valid on the new date is dropped.
  for (const r of f.readings) if (r.scope_item_id && !scopeItems.value.some((x) => x.id === r.scope_item_id)) r.scope_item_id = '';
  chosen.value = chosen.value.filter((id) => instruments.value.some((x) => x.instrument_id === id && x.usable));
}
// An instrument un-ticked is no longer the one a measurement was taken with. For a calibration or safety test, a row
// without an instrument gets the one ticked instrument that can measure it, if there is exactly one (never a guess).
watch(chosen, (ids) => {
  for (const r of f.readings) if (r.instrument_id && !ids.includes(r.instrument_id)) r.instrument_id = '';
  if (!needsReferences.value) return;
  for (const r of f.readings) {
    if (r.instrument_id || !r.quantity) continue;
    const fits = instruments.value.filter((i) => ids.includes(i.instrument_id) && instrumentSuitability({ instrument: { tag: i.tag, capabilities: i.capabilities ?? [] }, coveredQuantities: i.covered_quantities ?? null, measurement: { quantity: r.quantity } }).status !== 'unsuitable');
    if (fits.length === 1) r.instrument_id = fits[0].instrument_id;
  }
});
watch(() => f.service_date, loadForDate);
const chosenInstruments = computed(() => instruments.value.filter((i) => chosen.value.includes(i.instrument_id)));
/** docs/26: why an instrument other than the planned one was used (kept on the result beside the plan). */
const replaceWhy = reactive<Record<string, string>>({});
const preselected = ref(false);
const plannedIds = computed(() => (props.planned ?? []).map((i: any) => i.id));
const unplanned = computed(() => (plannedIds.value.length ? chosenInstruments.value.filter((i) => !plannedIds.value.includes(i.instrument_id)) : []));
const plannedNotUsable = computed(() => (props.planned ?? []).filter((p: any) => !instruments.value.some((x) => x.instrument_id === p.id && x.usable)).map((p: any) => p.tag));
const showOptionalInstruments = ref(false);

const CHOICES = [
  { v: 'pass', t: 'Pass' },
  { v: 'fail', t: 'Fail' },
  { v: 'na', t: 'N/A' },
] as const;
const addReading = async () => {
  // Unassessed until the technician chooses; no quantity, value or instrument is assumed.
  f.readings.push({ point_key: null, required: false, kind: profile.value.kind, quantity: '', parameter: '', unit: '', nominal: '', as_found: '', as_left: '', uncertainty: '', limit_text: '', result: '', na_reason: '', instrument_id: chosen.value.length === 1 ? chosen.value[0] : '', scope_item_id: '' });
  await nextTick();
  document.getElementById(`m-${f.readings.length - 1}-name`)?.focus();
};
const blank = (v: unknown) => !String(v ?? '').trim();
/** A template row left empty and optional is not a measurement. */
const isEmptyOptional = (r: any) => r.point_key && !r.required && blank(r.as_found) && !r.result;

/* ---- Files: the analyzer's original output sits with the measurements; the rest in its own step */
const outputs = computed(() => (props.files ?? []).filter((x) => x.kind === 'instrument_output'));
const otherFiles = computed(() => (props.files ?? []).filter((x) => x.kind !== 'instrument_output'));
const fileKind = ref<'photo' | 'worksheet' | 'supporting'>('photo');
const FILE_KINDS = ['photo', 'worksheet', 'supporting'] as const;

/* ---- What is still open (hints only: the server decides on submit) */
const answered = (c: any) => String(f.answers[c.key] ?? '').trim() !== '';
const requiredOpen = computed(() => checklist.value.filter((c) => c.required && !answered(c)));
const readingsDone = computed(() => f.readings.filter((r: any) => r.parameter && !isEmptyOptional(r)));
const gaps = computed(() => {
  const g: { sec: string; text: string }[] = [];
  if (needsReferences.value && !chosen.value.length) g.push({ sec: 'instruments', text: 'No reference instrument chosen' });
  if (unplanned.value.some((i) => !(replaceWhy[i.instrument_id] ?? '').trim())) g.push({ sec: 'instruments', text: 'Say why an instrument other than the planned one was used' });
  if (!props.started) return g;
  if (requiredOpen.value.length) g.push({ sec: 'checklist', text: `${requiredOpen.value.length} required checklist item${requiredOpen.value.length === 1 ? '' : 's'} unanswered` });
  if (profile.value.measurements === 'required' && !readingsDone.value.length) g.push({ sec: 'readings', text: isTest.value ? 'No safety test recorded' : 'No measurement recorded' });
  const naNoReason = readingsDone.value.filter((r: any) => r.result === 'na' && blank(r.as_found) && blank(r.na_reason)).length;
  if (naNoReason) g.push({ sec: 'readings', text: `${naNoReason} not-applicable measurement(s) need the reason` });
  const reqOpen = readingsDone.value.filter((r: any) => r.required && blank(r.as_found) && r.result !== 'na').length;
  if (reqOpen) g.push({ sec: 'readings', text: `${reqOpen} required measurement(s) not recorded` });
  if (readingsDone.value.some((r: any) => (r.result === 'pass' || r.result === 'fail') && blank(r.limit_text))) g.push({ sec: 'readings', text: 'A measurement judged pass/fail has no limit' });
  if (profile.value.kind !== 'check' && chosen.value.length > 1 && readingsDone.value.some((r: any) => !r.instrument_id && !(r.result === 'na' && blank(r.as_found)))) g.push({ sec: 'readings', text: 'Say which instrument measured each value' });
  if (setAside.answers.length || setAside.readings.length) g.push({ sec: '', text: 'Entries set aside from an earlier draft: review or discard them' });
  if (props.job.procedure_requires_output && !outputs.value.length) g.push({ sec: 'readings', text: `Analyzer's original file (required by ${props.job.procedure_code})` });
  const unassessed = readingsDone.value.filter((r) => !r.result).length;
  if (unassessed) g.push({ sec: 'readings', text: `${unassessed} ${unassessed === 1 ? 'measurement is' : 'measurements are'} not assessed (Pass / Fail / N/A)` });
  if (!f.findings.trim()) g.push({ sec: 'notes', text: 'What you found' });
  if (isAssessment.value) {
    if (!f.asm.conclusion) g.push({ sec: 'finish', text: 'Conclusion of the assessment not chosen' });
    if (f.asm.conclusion === 'repair_recommended' && !f.asm.recommended_work.trim()) g.push({ sec: 'notes', text: 'Recommended repair' });
    if (!f.asm.limitations.trim()) g.push({ sec: 'notes', text: 'Limitations (what was not checked), or “None”' });
  }
  if (needsVerification.value && (f.verification.status === 'performed' ? !f.verification.summary.trim() : !f.verification.reason.trim())) g.push({ sec: 'verification', text: 'Check after the work: result or reason' });
  if (backdated.value && !f.backdate_reason.trim()) g.push({ sec: 'finish', text: 'Reason for late entry' });
  if (!f.outcome) g.push({ sec: 'finish', text: 'Overall result not chosen' });
  // docs/31: on site the signed Service Sheet is uploaded before submitting (the server checks it too).
  if (props.sheetStep && (props.job.submit_blockers ?? []).length) g.push({ sec: 'sheet', text: 'Signed service sheet not uploaded yet' });
  return g;
});

/* ---- Steps: a short list with a tick each; one open at a time (?step=… so the phone's Back returns to the list) */
type State = 'done' | 'todo' | 'optional' | 'locked';
interface Step { key: string; title: string; status: string; state: State; beforeStart?: boolean }
const gapCount = (key: string) => gaps.value.filter((x) => x.sec === key).length;
/*
 * docs/29 §15: the measurements step is listed only when this service measures (calibration, safety test), the
 * checklist has measurement points, values are already recorded, or the technician chooses to add one. The
 * service rules (shared/services.ts) are unchanged: a required measurement still blocks submission.
 */
const wantReadings = ref(false);
const showReadings = computed(() => profile.value.measurements === 'required' || points.value.length > 0 || f.readings.length > 0 || wantReadings.value || gapCount('readings') > 0);
async function addMeasuredValue() {
  wantReadings.value = true;
  await openStep('readings');
}
const steps = computed<Step[]>(() => {
  const locked = !props.started;
  const st = (key: string, optional: boolean, touched: boolean): State => (locked ? 'locked' : gapCount(key) ? 'todo' : optional && !touched ? 'optional' : 'done');
  const list: (Step | null)[] = [
    needsReferences.value
      ? { key: 'instruments', title: 'Reference instruments', beforeStart: true, status: chosen.value.length ? `${chosen.value.length} chosen` : 'Choose what you bring', state: chosen.value.length ? 'done' : 'todo' }
      : null,
    checklist.value.length
      ? { key: 'checklist', title: 'Checklist', status: `${checklist.value.filter(answered).length} of ${checklist.value.length} answered`, state: st('checklist', false, true) }
      : null,
    !showReadings.value ? null : {
      key: 'readings',
      title: profile.value.labels.readingsStep,
      status: readingsDone.value.length
        ? `${readingsDone.value.length} recorded${points.value.length ? ` of ${points.value.length} in the checklist` : ''}`
        : points.value.some((p) => p.required) ? 'Required by the checklist' : profile.value.measurements === 'required' ? 'None yet' : 'Only if you measured something',
      state: st('readings', profile.value.measurements === 'optional' && !points.value.some((p) => p.required), readingsDone.value.length > 0 || chosen.value.length > 0),
    },
    { key: 'notes', title: isAssessment.value ? 'Findings, recommendation and parts needed' : props.job.service_type === 'repair' ? 'Diagnosis, repair and parts' : props.job.service_type === 'pm' ? 'Condition, maintenance and parts' : props.job.service_type === 'inspection' ? 'Observations and checks' : 'Findings and work', status: f.findings.trim() ? `Written${f.parts.filter((p) => p.description).length ? ` · ${f.parts.filter((p) => p.description).length} part(s)` : ''}` : 'Not written yet', state: st('notes', false, true) },
    needsVerification.value ? { key: 'verification', title: 'Check after the work', status: gapCount('verification') ? 'Not recorded yet' : label(f.verification.status), state: st('verification', false, true) } : null,
    { key: 'files', title: 'Photos and files', status: otherFiles.value.length ? `${otherFiles.value.length} attached` : 'Optional', state: st('files', true, otherFiles.value.length > 0) },
    props.sheetStep ? { key: 'sheet', title: 'Signed service sheet', status: (props.job.submit_blockers ?? []).length ? 'Upload the copy the client signed' : 'Uploaded', state: st('sheet', false, true) } : null,
    { key: 'finish', title: isAssessment.value ? 'Conclusion and submit' : 'Result and submit', status: isAssessment.value ? (f.asm.conclusion ? ASSESSMENT_CONCLUSION_LABEL[f.asm.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL] : 'Not chosen yet') : f.outcome ? OUTCOME_LABEL[f.outcome as keyof typeof OUTCOME_LABEL] : 'Not chosen yet', state: st('finish', false, true) },
  ];
  return list.filter((x): x is Step => Boolean(x));
});
const openKey = computed(() => {
  const k = String(route.query.step ?? '');
  const s = steps.value.find((x) => x.key === k);
  return s && (props.started || s.beforeStart) ? k : '';
});
const openIdx = computed(() => steps.value.findIndex((x) => x.key === openKey.value));
const nextStep = computed(() => steps.value[openIdx.value + 1] ?? null);
const prevStep = computed(() => (openIdx.value > 0 ? steps.value[openIdx.value - 1] ?? null : null));
/* The full list opens on request (remembered per job on this device while working). */
const STEPS_KEY = `wf.steps.${props.job?.id}`;
const showSteps = ref(sessionStorage.getItem(STEPS_KEY) === '1');
const toggleSteps = () => { showSteps.value = !showSteps.value; sessionStorage.setItem(STEPS_KEY, showSteps.value ? '1' : '0'); };
const doneCount = computed(() => steps.value.filter((x) => x.state === 'done' || x.state === 'optional').length);
/** The step the big button continues with: the first one still to do. */
const firstTodo = computed(() => steps.value.find((x) => x.state === 'todo') ?? steps.value[steps.value.length - 1]!);
const reduceMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
async function openStep(key: string) {
  if (openKey.value) await router.replace({ query: { ...route.query, step: key || undefined } });
  else await router.push({ query: { ...route.query, step: key || undefined } });
  await nextTick();
  document.getElementById('work-top')?.scrollIntoView({ block: 'start', behavior: reduceMotion() ? 'auto' : 'smooth' });
  document.getElementById(key ? 'step-h' : 'steps-h')?.focus({ preventScroll: true });
}
const backToList = () => (window.history.state?.back && openKey.value ? router.back() : openStep(''));
watch(openKey, (k, old) => {
  if (old && save.dirty) void saveDraft(); // leaving a step saves it
  if (!k) nextTick(() => document.getElementById('steps-h')?.focus({ preventScroll: true }));
});

/* ---- Work in progress, saved on the server automatically */
const save = reactive({ state: 'idle' as 'idle' | 'saving' | 'saved' | 'failed', at: null as string | null, error: '', dirty: false });
let loaded = false;
/** What was last loaded or saved: only a real difference counts as a change (not a re-assignment of the same values). */
let baseline = '';
const snapshot = () => JSON.stringify({ f, chosen: chosen.value, setAside, replaceWhy });
let timer: ReturnType<typeof setTimeout> | null = null;
const schedule = (ms: number) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void saveDraft(), ms);
};
watch(
  [f, chosen, setAside, replaceWhy],
  () => {
    if (!loaded || snapshot() === baseline) return;
    save.dirty = true;
    schedule(2500);
  },
  { deep: true },
);
async function saveDraft() {
  if (timer) clearTimeout(timer);
  if (save.state === 'saving') return schedule(1000);
  save.state = 'saving';
  save.dirty = false;
  const sent = snapshot();
  try {
    const r = await api.put(`/jobs/${props.job.id}/draft`, { v: 3, ctx: draftCtx(), form: JSON.parse(JSON.stringify(f)), chosen: chosen.value, replace_why: { ...replaceWhy }, set_aside: JSON.parse(JSON.stringify(setAside)) });
    baseline = sent;
    Object.assign(save, { state: 'saved', at: r.saved_at, error: '', dirty: snapshot() !== sent });
  } catch (e) {
    Object.assign(save, { state: 'failed', error: (e as Error).message, dirty: true });
    schedule(15000); // retry; the page keeps saying it is not saved until it is
  }
}
const onHide = () => document.visibilityState === 'hidden' && save.dirty && void saveDraft();
const onLeave = (e: BeforeUnloadEvent) => {
  if (save.dirty || save.state === 'saving') e.preventDefault();
};
onMounted(async () => {
  try {
    const { draft } = await api.get(`/jobs/${props.job.id}/draft`);
    if (draft?.payload?.form) {
      if (draft.payload.set_aside) Object.assign(setAside, draft.payload.set_aside);
      const form = reconcile(draft.payload.form, draft.payload.ctx ?? null);
      Object.assign(f, { ...form, asm: form.asm ?? f.asm, limitations: form.limitations ?? '' });
      ensurePoints();
      if (isAssessment.value) f.outcome = 'measurements_only';
      chosen.value = draft.payload.chosen ?? [];
      Object.assign(replaceWhy, draft.payload.replace_why ?? {});
      Object.assign(save, { state: 'saved', at: draft.saved_at });
    }
    // A correction starts from the instruments this technician confirmed in the previous version.
    if (!draft?.payload?.chosen?.length && prev?.references?.length) {
      chosen.value = prev.references.map((r: any) => r.instrument_id);
      for (const r of prev.references) if (r.replacement_reason) replaceWhy[r.instrument_id] = r.replacement_reason;
    }
  } catch {
    /* no draft or not readable: start from the job */
  }
  if (!f.decision_rule) f.decision_rule = props.job.procedure_decision_rule ?? '';
  await loadForDate();
  // docs/26: the office's planned instruments start ticked when the records show them usable on the date; the
  // technician confirms or changes them, and only what stays ticked is recorded as used.
  if (!chosen.value.length && plannedIds.value.length && needsReferences.value) {
    chosen.value = plannedIds.value.filter((pid) => instruments.value.some((x) => x.instrument_id === pid && x.usable));
    preselected.value = chosen.value.length > 0;
  }
  showOptionalInstruments.value = !needsReferences.value && chosen.value.length > 0;
  await nextTick();
  baseline = snapshot();
  loaded = true;
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('beforeunload', onLeave);
});
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
  if (save.dirty) void saveDraft();
  document.removeEventListener('visibilitychange', onHide);
  window.removeEventListener('beforeunload', onLeave);
});

/** No job starts without the service checklist the office attached, or while a reported problem is open (docs/21). */
const openIssue = computed(() => (props.issues ?? []).find((r: any) => r.status === 'open' && r.kind === 'job_issue') ?? null);
const blockedByProcedure = computed(() => !props.job.procedure_id || props.job.procedure_status === 'draft' || (!props.started && Boolean(openIssue.value)));
/** Something wrong with the assigned checklist: tell the office (the technician never edits it). */
const report = reactive({ open: false, text: '' });
const reportProblem = () =>
  run(async () => {
    await api.post('/procedures/requests', { kind: 'job_issue', job_id: props.job.id, reason: report.text });
    Object.assign(report, { open: false, text: '' });
    emit('reported');
  });
const plannedNames = computed(() => (props.planned ?? []).map((i: any) => i.tag).join(', '));

const exceptions = computed(() => props.exceptions ?? []);
async function startWork() {
  await saveDraft();
  emit('start');
}

async function submit() {
  const payload = {
    service_date: f.service_date,
    backdate_reason: f.backdate_reason,
    procedure_id: props.job.procedure_id ?? null,
    findings: f.findings,
    work_performed: f.work_performed,
    parts: isAssessment.value ? [] : f.parts.filter((p) => p.description),
    checklist_answers: Object.entries(f.answers).map(([key, value]) => ({ key, value: String(value ?? '') })),
    readings: f.readings
      .filter((r: any) => r.parameter && !isEmptyOptional(r))
      .map(({ scope_item_label: _l, suitability: _s, instrument_tag: _t, required: _q, ...r }: any) => ({ ...r, scope_item_id: r.scope_item_id || null, instrument_id: r.instrument_id || null, quantity: r.quantity || null })),
    limitations: isAssessment.value ? '' : f.limitations,
    outcome: f.outcome,
    decision_rule: f.decision_rule,
    environment: f.environment,
    recommendation: f.recommendation,
    safety_concern: f.safety_concern,
    verification: needsVerification.value ? { ...f.verification } : null,
    references: chosenInstruments.value.map((i) => ({ instrument_id: i.instrument_id, certificate_id: i.certificate_id, replacement_reason: unplanned.value.includes(i) ? (replaceWhy[i.instrument_id] ?? '') : '' })),
    assessment: isAssessment.value ? { ...f.asm, parts_needed: f.asm.parts_needed.filter((p) => p.description) } : null,
  };
  if (await run(() => api.post(`/jobs/${props.job.id}/submit`, payload))) {
    save.dirty = false;
    await router.replace({ query: { ...route.query, step: undefined } });
    emit('submitted');
  }
}
const saveText = computed(() => {
  if (save.state === 'saving') return 'Saving…';
  if (save.state === 'failed') return `Not saved: ${save.error}. Keep this page open; trying again…`;
  if (save.dirty) return 'Not saved yet…';
  if (save.at) return `Saved ${dateTime(save.at)}`;
  return 'Saves automatically to the server (not offline)';
});
</script>

<template>
  <section id="work-top" class="work scroll-mt-20" :class="{ 'is-step': openKey }" aria-labelledby="work-title">
    <!-- The job at a glance: what, where, which checklist -->
    <!-- On a step screen the job shrinks to one line, so the step gets the screen -->
    <header v-if="openKey" class="job-line">
      <p class="truncate text-[13.5px]"><span class="font-semibold text-ink">{{ [j.manufacturer, j.model].filter(Boolean).join(' ') || equipmentName(j) }}</span><span class="text-ink-3"> · SN {{ j.serial_no || '—' }} · {{ j.site_name }}<template v-if="j.department_name"> · {{ j.department_name }}</template></span></p>
      <p class="text-[12px] text-ink-3">{{ j.number }} · {{ serviceLabel }}<template v-if="j.procedure_code"> · {{ j.procedure_code }} v{{ j.procedure_revision }}</template></p>
    </header>
    <header v-else class="job-card" data-job-brief>
      <p class="eyebrow">{{ serviceLabel }} · {{ label(j.service_location) }} · <span class="font-mono tracking-normal normal-case">{{ j.number }}</span></p>
      <!-- What to do, in the office's words -->
      <p class="job-todo" data-job-todo>{{ j.scope_text || `${serviceLabel} of this unit` }}</p>
      <!-- The unit, as it reads on its labels -->
      <div class="job-unit-box">
        <h2 id="work-title" class="job-unit">{{ [j.manufacturer, j.model].filter(Boolean).join(' ') || equipmentName(j) }}</h2>
        <dl class="job-facts">
          <div><dt>Serial no.</dt><dd class="font-mono font-semibold">{{ j.serial_no || '—' }}</dd></div>
          <div><dt>Asset tag</dt><dd class="font-mono">{{ j.asset_tag || '—' }}</dd></div>
          <div><dt>Location</dt><dd>{{ j.site_name }}<template v-if="j.department_name"> · {{ j.department_name }}</template></dd></div>
          <div><dt>Client</dt><dd>{{ j.client_name }}</dd></div>
          <div><dt>Visit</dt><dd>{{ j.visit_number ? date(j.planned_date) : 'Date not agreed yet' }}</dd></div>
          <div><dt>Checklist</dt><dd v-if="j.procedure_id">{{ j.procedure_code }} v{{ j.procedure_revision }}</dd><dd v-else class="text-warn">Not attached yet</dd></div>
        </dl>
      </div>
      <div v-if="isAssessment" class="job-scope rounded-lg border border-warn/30 bg-warn-soft p-3" data-assessment-scope>
        <p class="font-semibold">Diagnosis / assessment only: do not repair or fit parts under this job</p>
        <p v-if="asmTerms" class="mt-1"><span class="text-ink-3">Authorized checks:</span> {{ asmTerms.scope_conditions }}</p>
        <p v-if="asmTerms"><span class="text-ink-3">Disassembly:</span> <strong>{{ asmTerms.disassembly_allowed ? 'permitted within these checks' : 'not permitted' }}</strong></p>
        <p class="mt-1 text-[13px] text-ink-2">Record what is wrong, what you recommend and the parts needed. The office quotes the repair after technical review; the client decides.</p>
      </div>
      <p v-if="j.arrangements" class="job-scope" data-arrangements><span class="text-ink-3">From the office:</span> <span class="whitespace-pre-line">{{ j.arrangements }}</span></p>
      <details v-if="j.procedure_body" class="mt-2 text-[13.5px]"><summary class="cursor-pointer font-medium">Instructions ({{ j.procedure_code }} v{{ j.procedure_revision }}){{ j.procedure_title ? ' · ' + j.procedure_title : '' }}</summary><p class="mt-1 whitespace-pre-line text-ink-2">{{ j.procedure_body }}</p></details>
      <!-- The way forward, right in the card (no scrolling to find it) -->
      <div class="mt-3" data-work-action>
        <template v-if="!started">
          <button type="button" class="btn btn-primary btn-xl w-full" :disabled="busyOuter || blockedByProcedure" data-start-work @click="startWork">Start work</button>
          <p v-if="needsReferences" class="mt-1.5 text-[12.5px] text-ink-3">Choose the reference instruments you bring (step 1) before or after you start.</p>
          <p v-if="blockedByProcedure && !openIssue" class="mt-2 text-[13px] text-warn">The office has not attached the service checklist yet. Call the coordinator; you can start once it is attached.</p>
        </template>
        <button v-else type="button" class="btn btn-primary btn-xl w-full" @click="openStep(firstTodo.key)">
          {{ gaps.length ? `Continue: ${firstTodo.title}` : 'Review and submit' }}
        </button>
      </div>
    </header>

    <!-- A problem with the assigned checklist goes to the office; the technician never edits it. -->
    <div v-if="openIssue" class="mt-3 rounded-lg border border-warn/40 bg-warn-soft p-3 text-[13.5px]" role="note" data-checklist-reported>
      <p class="font-semibold">You reported a problem with the checklist</p><p class="mt-0.5 whitespace-pre-line">{{ openIssue.reason }}</p>
      <p class="mt-1 text-[12.5px] text-ink-2">The office is correcting it.{{ started ? ' You can keep recording what you did.' : ' You can start once it is answered.' }}</p>
    </div>

    <!-- Returned for correction: the reviewer's reason first -->
    <div v-if="returned" class="mt-3 rounded-lg border border-warn/40 bg-warn-soft p-3 text-[13.5px]" role="note">
      <p class="font-semibold">Returned for correction by {{ returned.reviewer }} · {{ dateTime(returned.at) }}</p>
      <p class="mt-1 whitespace-pre-line">{{ returned.reason }}</p>
      <p class="mt-1 text-[12.5px] text-ink-2">Your previous entries are filled in. Submitting creates version {{ (prev?.version ?? 0) + 1 }}; version {{ prev?.version }} is kept.</p>
    </div>

    <!-- A draft saved for another checklist, service or unit: what no longer fits is shown, kept and never submitted -->
    <div v-if="setAside.answers.length || setAside.readings.length" class="mt-3 rounded-lg border border-warn/40 bg-warn-soft p-3 text-[13.5px]" role="note" data-set-aside>
      <p class="font-semibold">Entries set aside from your earlier draft (not submitted)</p>
      <p class="mt-0.5">{{ setAside.note }} These do not fit the current checklist or service:</p>
      <ul class="mt-1 list-disc pl-5">
        <li v-for="a in setAside.answers" :key="a.key">Checklist item “{{ a.key }}”: {{ a.value }}</li>
        <li v-for="(r, i) in setAside.readings" :key="i">{{ r.parameter || '(unnamed)' }}: {{ r.as_found || '—' }} {{ r.unit }}</li>
      </ul>
      <p class="mt-1 text-[12.5px] text-ink-2">Re-enter what still applies in the current steps, then discard the rest.</p>
      <button type="button" class="btn mt-2" data-discard-set-aside @click="discardSetAside">Discard set-aside entries</button>
    </div>

    <!-- ============ THE LIST OF STEPS ============ -->
    <div v-if="!openKey" class="mt-4">
      <!-- One line of progress, then the steps as a list (one opens at a time) -->
      <div class="flex items-center gap-3" data-steps-progress>
        <h3 id="steps-h" class="shrink-0 text-[15px] font-semibold outline-none" tabindex="-1">{{ started ? 'Your steps' : 'Steps' }}</h3>
        <span class="wf-progress my-0! min-w-0 flex-1" aria-hidden="true"><span v-for="x in steps" :key="x.key" :data-state="x.state === 'done' || x.state === 'optional' ? 'done' : 'todo'" /></span>
        <span class="shrink-0 text-[12.5px] text-ink-3 tnum">{{ started ? `${doneCount}/${steps.length} done` : 'After you start' }}</span>
        <button type="button" class="link shrink-0 text-[13px] font-medium" :aria-expanded="showSteps" aria-controls="wf-steps" data-show-steps @click="toggleSteps">{{ showSteps ? 'Hide' : 'View all' }}</button>
      </div>
      <ol v-show="showSteps" id="wf-steps" class="step-list" aria-label="Work steps">
        <li v-for="(x, i) in steps" :key="x.key">
          <button type="button" class="step-row" :data-step="x.key" :data-state="x.state" :disabled="x.state === 'locked' && !x.beforeStart" @click="openStep(x.key)">
            <span class="step-mark" aria-hidden="true">
              <svg v-if="x.state === 'done'" viewBox="0 0 20 20" class="size-4"><path d="M5 10.5l3.2 3L15 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              <template v-else>{{ i + 1 }}</template>
            </span>
            <span class="min-w-0 flex-1 text-left">
              <span class="block text-[15px] font-medium text-ink">{{ x.title }}</span>
              <span class="block text-[13px] text-ink-3">{{ x.state === 'locked' && !x.beforeStart ? 'Opens when you start' : x.status }}</span>
            </span>
            <span class="sr-only">{{ { done: 'done', todo: 'to do', optional: 'optional', locked: 'locked' }[x.state] }}</span>
            <svg v-if="x.state !== 'locked' || x.beforeStart" viewBox="0 0 20 20" class="size-4 shrink-0 text-ink-3" aria-hidden="true"><path d="M8 5l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
          </button>
        </li>
      </ol>
      <div v-if="j.procedure_id && !openIssue" class="mt-3 text-center">
        <button v-if="!report.open" type="button" class="link text-[13.5px]" @click="report.open = true">Checklist wrong for this unit? Tell the office</button>
        <div v-else class="space-y-2 text-left">
          <label class="label" for="wf-report">What is wrong with {{ j.procedure_code }} v{{ j.procedure_revision }} for this unit</label>
          <textarea id="wf-report" v-model="report.text" class="input input-lg" rows="3" />
          <div class="flex gap-2"><button type="button" class="btn btn-ghost" @click="report.open = false">Cancel</button><button type="button" class="btn btn-primary flex-1" :disabled="busy || !report.text.trim()" @click="reportProblem">Send to the office</button></div>
        </div>
      </div>
    </div>

    <!-- ============ ONE STEP AT A TIME ============ -->
    <div v-else class="mt-3">
      <div class="flex items-center justify-between gap-2">
        <button type="button" class="btn btn-ghost -ml-2 h-10! px-2!" @click="backToList"><svg viewBox="0 0 20 20" class="size-4" aria-hidden="true"><path d="M12 5l-5 5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>All steps</button>
        <p class="text-[13px] text-ink-3">Step {{ openIdx + 1 }} of {{ steps.length }}</p>
      </div>
      <div class="wf-progress" aria-hidden="true"><span v-for="(x, i) in steps" :key="x.key" :data-state="i === openIdx ? 'current' : x.state" /></div>
      <h3 id="step-h" class="step-title" tabindex="-1">{{ steps[openIdx]?.title }}</h3>

      <!-- Reference instruments (calibration, electrical safety) -->
      <section v-if="openKey === 'instruments'" aria-labelledby="step-h" class="space-y-3">
        <div><label class="label" for="wf-date">Date of the work</label><input id="wf-date" v-model="f.service_date" type="date" class="input input-lg" :max="today()" /></div>
        <p v-if="plannedNames" class="text-[13.5px] text-ink-2" data-planned-note>Planned by the office: {{ plannedNames }}.<template v-if="preselected"> Ticked for you from the plan:</template> confirm what you actually use — untick anything you did not use. The result records only what stays ticked.</p>
        <p v-if="plannedNotUsable.length" class="callout callout-warn text-[13.5px]">{{ plannedNotUsable.join(', ') }} cannot be used on {{ date(f.service_date) }} (status or certificate). Choose another suitable instrument and say why.</p>
        <InstrumentPicker v-model="chosen" :instruments="instruments" :service-date="f.service_date" :needs="needs" :planned="plannedIds" :exceptions="exceptions" />
        <div v-for="i in unplanned" :key="i.instrument_id" class="rounded-lg border border-warn/40 bg-warn-soft p-3" data-replacement-reason>
          <label class="label" :for="`why-${i.instrument_id}`">Why {{ i.tag }} instead of the planned {{ plannedNames }}?</label>
          <input :id="`why-${i.instrument_id}`" v-model="replaceWhy[i.instrument_id]" class="input" maxlength="500" placeholder="e.g. Planned analyzer out for calibration; same range and certificate coverage" />
          <p class="hint">Kept on the result beside the plan. The Technical reviewer still checks the instrument is suitable.</p>
        </div>
      </section>

      <!-- The assigned service checklist -->
      <section v-else-if="openKey === 'checklist'" id="wf-checklist" aria-labelledby="step-h">
        <p class="step-help">Assigned checklist {{ j.procedure_code }} v{{ j.procedure_revision }}. Tap Pass, Fail or N/A for each item. Your answers belong to this job only.</p>
        <div class="space-y-2.5">
          <div v-for="c in checklist" :key="c.key" class="tile" :data-check="c.key">
            <p :id="`ck-${c.key}`" class="text-[15px] font-medium">{{ c.label }} <span v-if="c.required" class="text-bad" aria-label="required">*</span> <span v-if="c.unit" class="text-[12.5px] font-normal text-ink-3">({{ c.unit }})</span></p>
            <div v-if="c.kind === 'check'" role="radiogroup" :aria-labelledby="`ck-${c.key}`" class="mt-2 grid grid-cols-3 gap-2">
              <button v-for="o in CHOICES" :key="o.v" type="button" role="radio" :aria-checked="f.answers[c.key] === o.v" class="choice" :data-v="o.v" @click="f.answers[c.key] = f.answers[c.key] === o.v ? '' : o.v">{{ o.t }}</button>
            </div>
            <input v-else v-model="f.answers[c.key]" class="input input-lg mt-2" :inputmode="c.kind === 'reading' ? 'decimal' : undefined" :aria-labelledby="`ck-${c.key}`" />
          </div>
        </div>
      </section>

      <!-- Measurements / safety tests -->
      <section v-else-if="openKey === 'readings'" id="wf-readings" aria-labelledby="step-h">
        <p class="step-help">{{ profile.labels.help }}<template v-if="points.length"> The checklist {{ j.procedure_code }} v{{ j.procedure_revision }} lists the points below; values are recorded here only.</template></p>
        <!-- Other work: instruments are recorded only when something was measured with one -->
        <div v-if="!needsReferences" class="mb-3">
          <button v-if="!showOptionalInstruments" type="button" class="link text-[14px]" @click="showOptionalInstruments = true">Measured with a test instrument? Tick it first</button>
          <div v-else class="space-y-2">
            <p class="label">Test instruments used (optional)</p>
            <InstrumentPicker v-model="chosen" :instruments="instruments" :service-date="f.service_date" :needs="needs" :planned="plannedIds" :exceptions="exceptions" />
          </div>
        </div>
        <div class="space-y-3">
          <MeasurementRow v-for="(r, i) in f.readings" :key="i" v-model="f.readings[i]" :index="i" :kind="profile.kind" :instruments="chosenInstruments" :scope-items="scopeItems" :exceptions="exceptions" @remove="f.readings.splice(i, 1)" />
          <button type="button" class="btn btn-lg w-full sm:w-auto" @click="addReading">{{ profile.labels.add }}</button>
          <p v-if="scopeItems.length && f.readings.length && profile.kind !== 'check'" class="text-[12.5px] text-ink-3">Choose a scope item only when the value is within that item's parameter and range. Only those results print as accredited.</p>
        </div>

        <div v-if="metrology || f.readings.length || outputs.length" class="mt-4 rounded-lg border border-line bg-canvas p-3">
          <p class="text-[13.5px] font-semibold">Analyzer's original output <span v-if="j.procedure_requires_output" class="font-normal text-warn">(required by {{ j.procedure_code }})</span><span v-else class="font-normal text-ink-3">(optional)</span></p>
          <p class="mt-0.5 text-[12.5px] text-ink-2">If the analyzer or its software gave you a file, attach it as exported (no need to print or scan). It is kept unchanged as internal evidence and is <strong>not read into the values above</strong>: the values you type are the record.</p>
          <FileList v-if="outputs.length" class="mt-2" :files="outputs" />
          <div class="mt-2"><Uploader owner-kind="job" :owner-id="job.id" kind="instrument_output" accept=".pdf,.jpg,.jpeg,.png,.webp,.csv,.txt" label="Attach original output (PDF, image, CSV or TXT)" @uploaded="emit('uploaded')" /></div>
        </div>

      </section>

      <!-- Findings, work and parts -->
      <section v-else-if="openKey === 'notes'" id="wf-notes" aria-labelledby="step-h" class="space-y-4">
        <div v-if="j.service_type === 'repair' && j.scope_text" class="rounded-lg border border-line bg-canvas p-3 text-[13.5px]" data-reported-fault><p class="text-[12px] text-ink-3">Reported fault</p><p class="whitespace-pre-line">{{ j.scope_text }}</p></div>
        <div><label class="label" for="wf-findings-t">{{ profile.labels.findings }}</label><textarea id="wf-findings-t" v-model="f.findings" class="input text-[16px]" rows="4" :placeholder="profile.labels.findingsHint" /></div>
        <div><label class="label" for="wf-work">{{ profile.labels.work }}</label><textarea id="wf-work" v-model="f.work_performed" class="input text-[16px]" rows="4" /></div>
        <p v-if="!showReadings" class="text-[13.5px] text-ink-3">Measured something, such as a battery voltage? <button type="button" class="link" data-add-measured-value @click="addMeasuredValue">Add a measured value</button> (optional for this service).</p>
        <template v-if="isAssessment">
          <div><label class="label" for="wf-asm-rec">Recommended work</label><textarea id="wf-asm-rec" v-model="f.asm.recommended_work" class="input text-[16px]" rows="3" placeholder="e.g. Replace the occlusion sensor and the door latch; verify flow afterwards" /></div>
          <div>
            <p class="label">Parts needed (not fitted)</p>
            <div class="space-y-2.5">
              <div v-for="(p, i) in f.asm.parts_needed" :key="i" class="flex items-end gap-2">
                <div class="min-w-0 flex-1"><label class="label" :for="`need-${i}`">Part {{ i + 1 }}</label><input :id="`need-${i}`" v-model="p.description" class="input input-lg" /></div>
                <div class="w-20"><label class="label" :for="`need-${i}-qty`">Qty</label><input :id="`need-${i}-qty`" v-model.number="p.qty" type="number" min="1" inputmode="numeric" class="input input-lg" /></div>
                <button type="button" class="btn btn-lg text-bad" :aria-label="`Remove needed part ${i + 1}`" @click="f.asm.parts_needed.splice(i, 1)">×</button>
              </div>
              <button type="button" class="btn btn-lg w-full sm:w-auto" @click="f.asm.parts_needed.push({ description: '', qty: 1 })">Add part needed</button>
            </div>
          </div>
          <div><label class="label" for="wf-asm-lim">Limitations: what was not checked or could not be confirmed</label><textarea id="wf-asm-lim" v-model="f.asm.limitations" class="input text-[16px]" rows="2" placeholder="e.g. Battery capacity not tested; or “None”" /></div>
        </template>
        <div v-if="profile.parts !== 'none'">
          <p class="label">{{ profile.parts === 'replaced' ? 'Parts replaced (if any)' : 'Parts fitted (if any)' }}</p>
          <div class="space-y-2.5">
            <div v-for="(p, i) in f.parts" :key="i" class="flex items-end gap-2">
              <div class="min-w-0 flex-1"><label class="label" :for="`part-${i}`">Part {{ i + 1 }}</label><input :id="`part-${i}`" v-model="p.description" class="input input-lg" /></div>
              <div class="w-20"><label class="label" :for="`part-${i}-qty`">Qty</label><input :id="`part-${i}-qty`" v-model.number="p.qty" type="number" min="1" inputmode="numeric" class="input input-lg" /></div>
              <button type="button" class="btn btn-lg text-bad" :aria-label="`Remove part ${i + 1}`" @click="f.parts.splice(i, 1)">×</button>
            </div>
            <button type="button" class="btn btn-lg w-full sm:w-auto" @click="f.parts.push({ description: '', qty: 1 })">Add part</button>
          </div>
        </div>
        <div v-if="profile.limitations !== 'none'"><label class="label" for="wf-lim">Limitations (optional): what could not be checked, corrected or confirmed</label><textarea id="wf-lim" v-model="f.limitations" class="input text-[16px]" rows="2" /></div>
      </section>

      <!-- Post-service verification (repair, PM) -->
      <section v-else-if="openKey === 'verification'" id="wf-verification" aria-labelledby="step-h" class="space-y-3">
        <p class="step-help">The functional or safety check you did after the work, before the unit goes back to use.</p>
        <div><label class="label" for="ver-status">Check after the work</label><select id="ver-status" v-model="f.verification.status" class="input input-lg"><option v-for="v in VERIFICATION_STATUSES" :key="v" :value="v">{{ VERIFICATION_STATUS_LABEL[v] }}</option></select></div>
        <div v-if="f.verification.status === 'performed'"><label class="label" for="ver-summary">Result of the check</label><textarea id="ver-summary" v-model="f.verification.summary" class="input text-[16px]" rows="3" placeholder="e.g. Ran at three settings, alarms tested, works normally" /></div>
        <div v-else><label class="label" for="ver-reason">Why it was not done</label><input id="ver-reason" v-model="f.verification.reason" class="input input-lg" /></div>
        <div><label class="label" for="ver-method">How you checked (optional)</label><input id="ver-method" v-model="f.verification.method" class="input input-lg" /></div>
      </section>

      <!-- Photos and files -->
      <section v-else-if="openKey === 'files'" id="wf-files" aria-labelledby="step-h">
        <p class="step-help">Optional. Files are attached to the job as soon as you add them.</p>
        <FileList :files="otherFiles" />
        <fieldset class="mt-3">
          <legend class="label">This file is</legend>
          <div class="grid gap-2 sm:grid-cols-3">
            <label v-for="k in FILE_KINDS" :key="k" class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-[14px]" :class="fileKind === k ? 'border-brand-700 bg-surface font-medium' : ''">
              <input v-model="fileKind" type="radio" name="wf-file-kind" :value="k" /> {{ FILE_KIND_LABEL[k] }}
            </label>
          </div>
        </fieldset>
        <div class="mt-2"><Uploader :key="fileKind" owner-kind="job" :owner-id="job.id" :kind="fileKind" :capture="fileKind === 'photo' ? 'environment' : undefined" :label="fileKind === 'photo' ? 'Take or choose a photo' : `Attach: ${FILE_KIND_LABEL[fileKind]}`" @uploaded="emit('uploaded')" /></div>
      </section>

      <!-- Result and submit -->
      <section v-else-if="openKey === 'sheet'" id="wf-sheet" aria-labelledby="step-h" data-work-sheet>
        <p class="step-help">The office printed the sheet for this visit. Have the client representative sign it after the work, then upload the complete page here.</p>
        <slot name="sheet" />
      </section>
      <section v-else-if="openKey === 'finish'" id="wf-finish" aria-labelledby="step-h" class="space-y-3">
        <div v-if="isAssessment"><label class="label" for="wf-conclusion">Conclusion</label><select id="wf-conclusion" v-model="f.asm.conclusion" class="input input-lg"><option value="" disabled>Choose…</option><option v-for="o in ASSESSMENT_CONCLUSIONS" :key="o" :value="o">{{ ASSESSMENT_CONCLUSION_LABEL[o] }}</option></select><p class="hint">A conclusion is not a pass/fail result and not a repair. The client decides on any repair after the quotation.</p></div>
        <div v-else><label class="label" for="wf-outcome">Overall result</label><select id="wf-outcome" v-model="f.outcome" class="input input-lg"><option value="" disabled>Not assessed: choose…</option><option v-for="o in OUTCOMES" :key="o" :value="o">{{ OUTCOME_LABEL[o] }}</option></select></div>
        <div v-if="!isAssessment"><label class="label" for="wf-rec">{{ j.service_type === 'inspection' ? 'Recommendations' : 'Recommendation to the client' }} (optional)</label><textarea id="wf-rec" v-model="f.recommendation" class="input text-[16px]" rows="2" /></div>
        <div><label class="label" for="wf-safety">Safety concern (optional; tells the office right away)</label><textarea id="wf-safety" v-model="f.safety_concern" class="input text-[16px]" rows="2" /></div>
        <div class="grid gap-3 sm:grid-cols-2">
          <div v-if="!needsReferences"><label class="label" for="wf-date">Date of the work</label><input id="wf-date" v-model="f.service_date" type="date" class="input input-lg" :max="today()" /></div>
          <div v-if="backdated"><label class="label" for="wf-late">Reason for late entry (required)</label><input id="wf-late" v-model="f.backdate_reason" class="input input-lg" /></div>
          <div v-if="metrology"><label class="label" for="wf-env">Environment (temp. / humidity if relevant)</label><input id="wf-env" v-model="f.environment" class="input input-lg" /></div>
        </div>
        <div v-if="metrology"><label class="label" for="wf-rule">Decision rule applied</label><input id="wf-rule" v-model="f.decision_rule" class="input input-lg" /><p class="hint">Filled in from the assigned checklist. Change it only if the method says so.</p></div>

        <div class="rounded-lg border border-line bg-canvas p-3 text-[13.5px]">
          <p class="font-semibold">{{ gaps.length ? 'Still to do' : 'Ready to submit' }}</p>
          <ul class="mt-1 space-y-1">
            <li v-for="g in gaps" :key="g.text" class="text-warn"><button type="button" class="underline underline-offset-2" @click="openStep(g.sec)">{{ g.text }}</button></li>
            <li v-if="!gaps.length" class="text-ok">Everything is filled in. The system still checks the rules when you submit.</li>
          </ul>
        </div>
        <!-- docs/28 §2a: on site, the client-signed Service Sheet is uploaded before the results are submitted -->
        <div v-if="sheetBlock" class="rounded-lg border border-warn/40 bg-warn-soft/50 p-3 text-[13.5px]" role="status" data-sheet-gate>
          <p class="font-semibold">Signed service sheet needed first</p>
          <p class="mt-0.5 text-ink-2">{{ sheetBlock }}</p>
          <button v-if="sheetStep" type="button" class="btn btn-sm mt-2" @click="openStep('sheet')">Upload the signed sheet</button>
          <p class="mt-1 text-[12.5px] text-ink-3">Your entries are saved as a draft meanwhile.</p>
        </div>
        <ErrorBox :error="error" />
        <button type="button" class="btn btn-primary btn-xl w-full" :disabled="busy || !f.outcome || (isAssessment && !f.asm.conclusion) || Boolean(sheetBlock)" @click="submit">Submit for technical review</button>
        <p class="hint">Your entries go to technical review. The issued report or certificate is the official result.</p>
      </section>

    </div>

    <!-- Honest save state and the way forward, always within thumb reach (docs/29 §3.7) -->
    <div class="work-bar">
      <div class="flex items-center gap-2">
        <span class="save-dot" :data-s="save.state === 'failed' ? 'bad' : save.dirty || save.state === 'saving' ? 'busy' : 'ok'" aria-hidden="true" />
        <p class="min-w-0 flex-1 text-[12.5px] leading-snug" role="status" :class="save.state === 'failed' ? 'font-medium text-bad' : 'text-ink-3'" data-save-state>{{ saveText }}</p>
        <button type="button" class="btn shrink-0" :disabled="save.state === 'saving'" data-save @click="saveDraft"><NavIcon name="save" :size="16" />Save now<span class="sr-only"> to the server</span></button>
      </div>
      <div v-if="openKey" class="mt-2 flex gap-2">
        <button v-if="prevStep && (started || prevStep.beforeStart)" type="button" class="btn btn-lg shrink-0" data-step-back :aria-label="`Back: ${prevStep.title}`" @click="openStep(prevStep.key)"><NavIcon name="back" :size="17" />Back</button>
        <template v-if="openKey !== 'finish'">
          <button v-if="nextStep && (started || nextStep.beforeStart)" type="button" class="btn btn-primary btn-lg min-w-0 flex-1" @click="openStep(nextStep.key)"><span class="truncate">Next: {{ nextStep.title }}</span><NavIcon name="arrow" :size="17" /></button>
          <button v-else type="button" class="btn btn-primary btn-lg flex-1" @click="backToList">Done</button>
        </template>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wf-progress { display: flex; gap: 3px; margin: 0.25rem 0 0.75rem; }
.wf-progress > span { height: 4px; flex: 1; border-radius: 9999px; background: var(--color-line); }
.wf-progress > span[data-state='done'] { background: var(--color-accent); }
.wf-progress > span[data-state='current'] { background: color-mix(in srgb, var(--color-accent) 45%, transparent); }
.work.is-step { display: flex; flex-direction: column; min-height: calc(100dvh - 5.5rem); }
.work.is-step .work-bar { margin-top: auto; }
.work :is(input, textarea, select, button):focus { scroll-margin-top: 96px; scroll-margin-bottom: 80px; }
.job-line { border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); padding: 8px 12px; }
.job-card { border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); padding: 14px 16px; }
.eyebrow { font-size: 12px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; color: var(--color-ink-3); }
.job-unit { margin-top: 2px; font-size: 19px; font-weight: 650; line-height: 1.25; color: var(--color-ink); overflow-wrap: anywhere; }
.job-where { margin-top: 4px; font-size: 14px; color: var(--color-ink-2); }
.job-facts { margin-top: 10px; display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; border-top: 1px solid var(--color-line); padding-top: 10px; font-size: 14px; }
.job-facts dt { font-size: 12px; color: var(--color-ink-3); }
.job-facts dd { overflow-wrap: anywhere; }
.job-scope { margin-top: 8px; font-size: 13.5px; white-space: pre-line; }
.job-todo { margin-top: 6px; font-size: 16px; font-weight: 600; line-height: 1.35; color: var(--color-ink); white-space: pre-line; overflow-wrap: anywhere; }
.job-unit-box { margin-top: 10px; border-radius: 10px; background: var(--color-canvas); padding: 10px 12px; }
.job-unit-box .job-unit { margin-top: 0; font-size: 15.5px; }
.job-unit-box .job-facts { margin-top: 8px; border-top: 0; padding-top: 0; grid-template-columns: repeat(2, minmax(0, 1fr)); font-size: 13.5px; }
@media (min-width: 640px) { .job-unit-box .job-facts { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.step-list { margin-top: 10px; border: 1px solid var(--color-line); border-radius: 10px; background: var(--color-surface); overflow: hidden; }
.step-list li + li { border-top: 1px solid var(--color-line); }
.step-row { display: flex; width: 100%; align-items: center; gap: 12px; min-height: 56px; padding: 8px 14px; text-align: left; transition: background-color 0.12s; }
.step-row:not(:disabled):hover { background: var(--color-canvas); }
.step-row:focus-visible { outline: 2px solid var(--color-accent); outline-offset: -2px; }
.step-row:disabled { cursor: default; }
.step-row:disabled .step-mark, .step-row:disabled .text-ink { opacity: 0.55; }
.step-mark {
  display: grid; place-items: center; flex: none; width: 30px; height: 30px; border-radius: 999px; font-size: 13.5px; font-weight: 600;
  border: 1.5px solid var(--color-line-strong); color: var(--color-ink-2); background: var(--color-surface); font-variant-numeric: tabular-nums;
}
.step-row[data-state='done'] .step-mark { background: var(--color-accent); border-color: var(--color-accent); color: #fff; }
.step-row[data-state='todo'] .step-mark { border-color: var(--color-ink-3); color: var(--color-ink); }
.step-title { margin: 4px 0 10px; font-size: 20px; font-weight: 650; outline: none; }
.step-help { margin: -4px 0 12px; font-size: 13.5px; color: var(--color-ink-3); }
.tile { border: 1px solid var(--color-line); border-radius: 10px; padding: 12px; background: var(--color-surface); }
.choice {
  min-height: 48px; border: 1.5px solid var(--color-line-strong); border-radius: 10px; background: var(--color-surface);
  font-size: 15px; font-weight: 600; color: var(--color-ink-2); transition: background-color 0.12s, border-color 0.12s;
}
.choice:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.choice[aria-checked='true'][data-v='pass'] { background: var(--color-ok-soft, #e6f4ec); border-color: var(--color-ok); color: var(--color-ok); }
.choice[aria-checked='true'][data-v='fail'] { background: var(--color-bad-soft); border-color: var(--color-bad); color: var(--color-bad); }
.choice[aria-checked='true'][data-v='na'] { background: var(--color-sunken, #eef1ef); border-color: var(--color-ink-3); color: var(--color-ink); }
.input-lg { min-height: 44px; font-size: 16px; }
.btn-lg { min-height: 44px; padding-inline: 16px; }
.btn-xl { min-height: 50px; font-size: 15.5px; justify-content: center; }
.work-bar {
  position: sticky; bottom: 0; z-index: 5;
  margin: 16px -16px 0; padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
  border-top: 1px solid var(--color-line); background: color-mix(in srgb, var(--color-surface) 96%, transparent); backdrop-filter: blur(8px);
  box-shadow: 0 -8px 16px -14px rgb(15 23 18 / 0.25);
}
@media (min-width: 640px) { .work-bar { margin-inline: 0; border: 1px solid var(--color-line); border-radius: 10px; bottom: 12px; } }
.save-dot { width: 8px; height: 8px; border-radius: 999px; flex: none; background: var(--color-ok); }
.save-dot[data-s='busy'] { background: var(--color-warn); }
.save-dot[data-s='bad'] { background: var(--color-bad); }
@media (prefers-reduced-motion: reduce) {
  .choice, .step-row { transition: none; }
}
</style>
