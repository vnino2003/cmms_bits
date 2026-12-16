<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api } from '@bsp/ui/api';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import { date } from '@bsp/ui/format';

/*
 * Training desk (docs/09 §6). Replaces the external registration form: programs, sessions with
 * capacity and deadline, and the registrations that arrive from the public training page. A session
 * is visible to the public only while it is "open". Nothing here issues a certificate.
 */
const programs = ref<any[]>([]);
const sessions = ref<any[]>([]);
const status = ref('');
const { busy, error, ok, run } = useAction();
const showProgram = ref(false);
const showSession = ref(false);
const p = reactive({ code: '', title: '', description: '', audience: '', prerequisites: '' });
const blankSession = () => ({ program_id: '', starts_on: '', ends_on: '', schedule_text: '', venue: '', delivery_mode: 'in_person', capacity: 20, registration_deadline: '', fee_text: '', instructions: '', status: 'draft' });
const s = reactive(blankSession());

const load = async () => {
  [programs.value, sessions.value] = await Promise.all([api.get('/training/programs').then((r) => r.items), api.get(`/training/sessions?status=${status.value}`).then((r) => r.items)]);
};
onMounted(load);
const activePrograms = computed(() => programs.value.filter((x) => x.is_active));
const SESSION_TONE: Record<string, Tone> = { draft: 'neutral', open: 'ok', closed: 'warn', cancelled: 'bad', completed: 'info' };
const SESSION_LABEL: Record<string, string> = { draft: 'Draft · not public', open: 'Open for registration', closed: 'Registration closed', cancelled: 'Cancelled', completed: 'Completed' };
const mode = (m: string) => ({ in_person: 'In person', online: 'Online', hybrid: 'Hybrid' })[m] ?? m;

const addProgram = () => run(async () => {
  await api.post('/training/programs', p);
  Object.assign(p, { code: '', title: '', description: '', audience: '', prerequisites: '' });
  showProgram.value = false;
  await load();
}, 'Program added');
const toggleProgram = (x: any) => run(async () => {
  await api.patch(`/training/programs/${x.id}`, { is_active: !x.is_active });
  await load();
}, x.is_active ? 'Program archived' : 'Program reactivated');
const addSession = () => run(async () => {
  await api.post('/training/sessions', { ...s, ends_on: s.ends_on || s.starts_on, capacity: Number(s.capacity) });
  Object.assign(s, blankSession());
  showSession.value = false;
  await load();
}, 'Session created');
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <div class="page-title"><p class="record-eyebrow">Training</p><h1 class="h1">Training desk</h1></div>
        <p class="muted">Programs and sessions. Registrations from the public training page arrive here as <em>pending</em>; confirming a seat, payment, attendance and completion are separate steps recorded by staff.</p>
      </div>
      <div class="flex gap-2">
        <button class="btn" type="button" @click="showProgram = !showProgram; showSession = false">New program</button>
        <button class="btn btn-primary" type="button" :disabled="!activePrograms.length" @click="showSession = !showSession; showProgram = false">New session</button>
      </div>
    </div>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <form v-if="showProgram" class="card grid gap-2 md:grid-cols-4" @submit.prevent="addProgram">
      <h2 class="h2 md:col-span-4">New program</h2>
      <label class="text-sm">Code * <input v-model="p.code" class="input" required maxlength="20" placeholder="e.g. BMET-101" @input="p.code = p.code.toUpperCase()" /></label>
      <label class="text-sm md:col-span-3">Title * <input v-model="p.title" class="input" required maxlength="200" /></label>
      <label class="text-sm md:col-span-4">Description <textarea v-model="p.description" class="input" rows="3" maxlength="4000" /></label>
      <label class="text-sm md:col-span-2">Intended for <input v-model="p.audience" class="input" maxlength="1000" placeholder="e.g. Biomedical technicians" /></label>
      <label class="text-sm md:col-span-2">Prerequisites <input v-model="p.prerequisites" class="input" maxlength="1000" /></label>
      <p class="text-[12.5px] text-ink-3 md:col-span-4">Describe only what the course actually covers. Do not state accreditation, certification or recognition that has not been granted.</p>
      <div class="flex gap-2 md:col-span-4"><button class="btn btn-primary" :disabled="busy">Add program</button><button class="btn" type="button" @click="showProgram = false">Cancel</button></div>
    </form>

    <form v-if="showSession" class="card grid gap-2 md:grid-cols-4" @submit.prevent="addSession">
      <h2 class="h2 md:col-span-4">New session</h2>
      <label class="text-sm md:col-span-2">Program * <select v-model="s.program_id" class="input" required><option value="">Choose…</option><option v-for="x in activePrograms" :key="x.id" :value="x.id">{{ x.code }} · {{ x.title }}</option></select></label>
      <label class="text-sm">Starts * <input v-model="s.starts_on" class="input" type="date" required /></label>
      <label class="text-sm">Ends <input v-model="s.ends_on" class="input" type="date" :min="s.starts_on" /></label>
      <label class="text-sm">Register by * <input v-model="s.registration_deadline" class="input" type="date" required /></label>
      <label class="text-sm">Capacity * <input v-model.number="s.capacity" class="input" type="number" min="1" max="1000" required /></label>
      <label class="text-sm">Delivery <select v-model="s.delivery_mode" class="input"><option value="in_person">In person</option><option value="online">Online</option><option value="hybrid">Hybrid</option></select></label>
      <label class="text-sm">Schedule <input v-model="s.schedule_text" class="input" maxlength="300" placeholder="e.g. 8:00 AM – 5:00 PM" /></label>
      <label class="text-sm md:col-span-2">Venue <input v-model="s.venue" class="input" maxlength="300" /></label>
      <label class="text-sm md:col-span-2">Fees and payment <input v-model="s.fee_text" class="input" maxlength="1000" placeholder="Shown to registrants as written" /></label>
      <label class="text-sm md:col-span-4">Instructions for participants <textarea v-model="s.instructions" class="input" rows="2" maxlength="4000" /></label>
      <fieldset class="flex gap-4 text-sm md:col-span-4">
        <legend class="sr-only">Visibility</legend>
        <label class="inline-flex items-center gap-1.5"><input v-model="s.status" type="radio" value="draft" /> Save as draft (not public)</label>
        <label class="inline-flex items-center gap-1.5"><input v-model="s.status" type="radio" value="open" /> Open for registration now</label>
      </fieldset>
      <div class="flex gap-2 md:col-span-4"><button class="btn btn-primary" :disabled="busy">Create session</button><button class="btn" type="button" @click="showSession = false">Cancel</button></div>
    </form>

    <section class="card overflow-x-auto p-0" aria-labelledby="sess-h">
      <div class="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
        <h2 id="sess-h" class="h2">Sessions</h2>
        <select v-model="status" class="lt-select" aria-label="Session status" @change="load"><option value="">All sessions</option><option v-for="(l, k) in SESSION_LABEL" :key="k" :value="k">{{ l }}</option></select>
      </div>
      <table v-stack class="tbl mt-2" data-testid="training-sessions">
        <thead><tr><th>Session</th><th>Dates</th><th>Seats</th><th>To review</th><th>Status</th></tr></thead>
        <tbody>
          <tr v-for="x in sessions" :key="x.id">
            <td class="col-text"><RouterLink class="link font-medium" :to="`/training-desk/sessions/${x.id}`">{{ x.title }}</RouterLink><div class="text-xs text-ink-3">{{ x.code }} · {{ mode(x.delivery_mode) }}<span v-if="x.venue"> · {{ x.venue }}</span></div></td>
            <td class="col-date">{{ date(x.starts_on) }}<span v-if="x.ends_on !== x.starts_on"> – {{ date(x.ends_on) }}</span><div class="text-xs text-ink-3">register by {{ date(x.registration_deadline) }}</div></td>
            <td>{{ x.seats.confirmed }} / {{ x.capacity }} confirmed<div class="text-xs text-ink-3">{{ x.seats.pending }} pending · {{ x.seats.waitlisted }} waitlisted</div></td>
            <td><StatusBadge v-if="x.pending_bookings" :label="`${x.pending_bookings} registration(s)`" tone="warn" /><span v-else class="text-ink-3">None</span></td>
            <td><StatusBadge :label="SESSION_LABEL[x.status] ?? x.status" :tone="SESSION_TONE[x.status]" /></td>
          </tr>
          <tr v-if="!sessions.length"><td colspan="5" class="muted">No sessions yet.</td></tr>
        </tbody>
      </table>
    </section>

    <section class="card" aria-labelledby="prog-h">
      <h2 id="prog-h" class="h2">Programs</h2>
      <ul class="mt-2 divide-y divide-line text-sm">
        <li v-for="x in programs" :key="x.id" class="flex flex-wrap items-start justify-between gap-2 py-2.5">
          <div class="min-w-0">
            <p class="font-medium text-ink"><span class="font-mono">{{ x.code }}</span> · {{ x.title }} <StatusBadge v-if="!x.is_active" label="Archived" /></p>
            <p v-if="x.audience" class="text-ink-3">For: {{ x.audience }}</p>
            <p class="text-xs text-ink-3">{{ x.session_count }} session(s)</p>
          </div>
          <button class="btn" type="button" :disabled="busy" @click="toggleProgram(x)">{{ x.is_active ? 'Archive' : 'Reactivate' }}</button>
        </li>
        <li v-if="!programs.length" class="py-2 text-ink-3">No programs yet. Add one to schedule sessions.</li>
      </ul>
    </section>
  </div>
</template>
