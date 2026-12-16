<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { api, apiUrl } from '@bsp/ui/api';
import CorrespondencePanel from '../components/CorrespondencePanel.vue';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import type { Tone } from '@bsp/ui/components/ui/tone';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime } from '@bsp/ui/format';

/*
 * One training session (docs/09 §6): the registrations, the seats, and the post-session record.
 * Rules (enforced by the server, explained here):
 *  - Confirming checks capacity under a lock; a full session keeps the registration waitlisted.
 *  - Waitlisting and cancelling need a reason; the registrant is e-mailed only if "notify" is ticked.
 *  - Paid needs a receipt or payment reference. Attendance only for confirmed seats, from day one.
 *  - Completion needs full attendance. Nothing here issues a certificate.
 */
const route = useRoute();
const id = String(route.params.id);
const d = ref<any | null>(null);
const { busy, error, ok, run } = useAction();
const sel = ref<string | null>(null);
const act = reactive({ status: '', reason: '', notify: true });
const pay = reactive({ payment_status: 'not_recorded', payment_note: '' });
const note = ref('');
const rec = reactive<Record<string, { attendance: string; completion: string; completion_note: string }>>({});
const edit = reactive({ capacity: 0, registration_deadline: '', venue: '', schedule_text: '', fee_text: '', instructions: '' });
const cancel = reactive({ open: false, reason: '', notify: true });
const phone = reactive({ open: false, channel: 'phone', booking_type: 'individual', organization_name: '', contact_name: '', contact_email: '', contact_phone: '', notes: '', participants: '' });

const load = async () => {
  d.value = await api.get(`/training/sessions/${id}`);
  const s = d.value.session;
  Object.assign(edit, { capacity: s.capacity, registration_deadline: s.registration_deadline, venue: s.venue, schedule_text: s.schedule_text, fee_text: s.fee_text, instructions: s.instructions });
  for (const b of d.value.bookings) for (const p of b.participants) rec[p.id] = { attendance: p.attendance, completion: p.completion, completion_note: p.completion_note ?? '' };
};
onMounted(load);
const s = computed(() => d.value?.session);
const live = computed(() => s.value && !['cancelled', 'completed'].includes(s.value.status));
const started = computed(() => d.value && d.value.today >= s.value.starts_on);
const booking = computed(() => d.value?.bookings.find((b: any) => b.id === sel.value));
const left = computed(() => (d.value ? d.value.session.capacity - d.value.seats.confirmed : 0));

const B_TONE: Record<string, Tone> = { pending: 'warn', confirmed: 'ok', waitlisted: 'info', cancelled: 'neutral' };
const S_TONE: Record<string, Tone> = { draft: 'neutral', open: 'ok', closed: 'warn', cancelled: 'bad', completed: 'info' };
const S_LABEL: Record<string, string> = { draft: 'Draft · not public', open: 'Open for registration', closed: 'Registration closed', cancelled: 'Cancelled', completed: 'Completed' };
const PAY: Record<string, string> = { not_recorded: 'Not recorded', awaiting: 'Awaiting payment', paid: 'Paid', waived: 'Waived', not_applicable: 'Not applicable' };

function pick(b: any) {
  sel.value = sel.value === b.id ? null : b.id;
  Object.assign(act, { status: '', reason: '', notify: true });
  Object.assign(pay, { payment_status: b.payment_status, payment_note: b.payment_note ?? '' });
  note.value = '';
}
async function setStatus() {
  let queued = false;
  if (await run(async () => {
    queued = (await api.post(`/training/bookings/${sel.value}/status`, act)).email_queued;
    await load();
  })) ok.value = queued ? 'Saved. The registrant e-mail is in the outbox.' : 'Saved. No e-mail was sent.';
}
const savePay = () => run(async () => {
  await api.post(`/training/bookings/${sel.value}/payment`, pay);
  await load();
}, 'Payment status recorded');
const addNote = () => run(async () => {
  await api.post(`/training/bookings/${sel.value}/notes`, { body: note.value });
  note.value = '';
}, 'Internal note added (never e-mailed)');
const saveRec = (pid: string) => run(async () => {
  await api.post(`/training/participants/${pid}/record`, rec[pid]);
  await load();
}, 'Attendance recorded');
const patch = (input: Record<string, unknown>, msg: string) => run(async () => {
  await api.patch(`/training/sessions/${id}`, input);
  await load();
}, msg);
const saveEdit = () => patch({ ...edit, capacity: Number(edit.capacity) }, 'Session updated');
const doCancel = () => patch({ status: 'cancelled', reason: cancel.reason, notify_participants: cancel.notify }, 'Session cancelled');
async function remind() {
  let n = 0;
  if (await run(async () => (n = (await api.post(`/training/sessions/${id}/remind`)).queued))) ok.value = `${n} reminder(s) queued in the outbox.`;
}
const addPhone = () => run(async () => {
  const people = phone.participants.split('\n').map((l) => l.split(/[,;\t]/).map((x) => x.trim())).filter((x) => x[0]);
  const participants = phone.booking_type === 'individual' || !people.length ? [{ full_name: phone.contact_name, email: phone.contact_email, profession: '' }] : people.map(([full_name, email, profession]) => ({ full_name, email: email ?? '', profession: profession ?? '' }));
  await api.post(`/training/sessions/${id}/bookings`, { ...phone, participants });
  Object.assign(phone, { open: false, organization_name: '', contact_name: '', contact_email: '', contact_phone: '', notes: '', participants: '' });
  await load();
}, 'Registration recorded as pending');
</script>

<template>
  <div v-if="d" class="space-y-4">
    <div class="detail-head">
      <RouterLink to="/training-desk" class="link text-sm">← Training desk</RouterLink>
      <div class="page-title mt-1"><p class="record-eyebrow">{{ s.code }}</p><h1 class="h1">{{ s.title }} <StatusBadge :label="S_LABEL[s.status] ?? s.status" :tone="S_TONE[s.status]" /></h1></div>
      <p class="muted">{{ date(s.starts_on) }}<span v-if="s.ends_on !== s.starts_on"> – {{ date(s.ends_on) }}</span><span v-if="s.schedule_text"> · {{ s.schedule_text }}</span> · {{ s.venue || 'Venue to be announced' }} · register by {{ date(s.registration_deadline) }}</p>
      <p v-if="s.status_reason" class="text-sm text-ink-2">Reason: {{ s.status_reason }}</p>
    </div>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div class="grid gap-3 sm:grid-cols-4">
      <div class="card"><p class="text-xs text-ink-3">Confirmed</p><p class="text-2xl font-semibold">{{ d.seats.confirmed }} <span class="text-sm font-normal text-ink-3">of {{ s.capacity }}</span></p></div>
      <div class="card"><p class="text-xs text-ink-3">Seats left</p><p class="text-2xl font-semibold">{{ Math.max(left, 0) }}</p></div>
      <div class="card"><p class="text-xs text-ink-3">Pending review</p><p class="text-2xl font-semibold">{{ d.seats.pending }}</p></div>
      <div class="card"><p class="text-xs text-ink-3">Waitlisted</p><p class="text-2xl font-semibold">{{ d.seats.waitlisted }}</p></div>
    </div>

    <div v-if="live" class="card flex flex-wrap items-center gap-2">
      <button v-if="s.status === 'draft' || s.status === 'closed'" class="btn btn-primary" :disabled="busy" @click="patch({ status: 'open' }, 'Session open for registration')">Open for registration</button>
      <button v-if="s.status === 'open'" class="btn" :disabled="busy" @click="patch({ status: 'closed' }, 'Registration closed')">Close registration</button>
      <button v-if="started" class="btn" :disabled="busy" @click="patch({ status: 'completed' }, 'Session marked completed')">Mark session completed</button>
      <button v-if="s.status === 'open' || s.status === 'closed'" class="btn" :disabled="busy" @click="remind">E-mail reminders to confirmed</button>
      <a class="btn" :href="apiUrl(`/training/sessions/${id}/participants.csv`)">Export participants (CSV)</a>
      <button class="btn" type="button" @click="phone.open = !phone.open">Record a phone / walk-in registration</button>
      <button class="btn text-bad" type="button" @click="cancel.open = !cancel.open">Cancel session…</button>
    </div>
    <a v-else class="btn" :href="apiUrl(`/training/sessions/${id}/participants.csv`)">Export participants (CSV)</a>

    <form v-if="cancel.open && live" class="card space-y-2 border-bad/30" @submit.prevent="doCancel">
      <h2 class="h2">Cancel this session</h2>
      <label class="block text-sm">Reason (shown to registrants if notified) * <textarea v-model="cancel.reason" class="input" rows="2" required maxlength="1000" /></label>
      <label class="inline-flex items-center gap-1.5 text-sm"><input v-model="cancel.notify" type="checkbox" /> E-mail everyone with a live registration</label>
      <div class="flex gap-2"><button class="btn btn-primary" :disabled="busy || !cancel.reason.trim()">Cancel session</button><button class="btn" type="button" @click="cancel.open = false">Keep it</button></div>
    </form>

    <form v-if="phone.open && live" class="card grid gap-2 md:grid-cols-3" @submit.prevent="addPhone">
      <h2 class="h2 md:col-span-3">Registration received by phone, e-mail or in person</h2>
      <label class="text-sm">Received by <select v-model="phone.channel" class="input"><option value="phone">Phone</option><option value="email">E-mail</option><option value="walk_in">Walk-in</option></select></label>
      <label class="text-sm">Type <select v-model="phone.booking_type" class="input"><option value="individual">Individual</option><option value="organization">Organization</option></select></label>
      <label v-if="phone.booking_type === 'organization'" class="text-sm">Organization * <input v-model="phone.organization_name" class="input" required maxlength="200" /></label>
      <label class="text-sm">Contact name * <input v-model="phone.contact_name" class="input" required maxlength="200" /></label>
      <label class="text-sm">Contact e-mail * <input v-model="phone.contact_email" class="input" type="email" required maxlength="200" /></label>
      <label class="text-sm">Phone <input v-model="phone.contact_phone" class="input" maxlength="50" /></label>
      <label v-if="phone.booking_type === 'organization'" class="text-sm md:col-span-3">Participants, one per line: name, e-mail, profession <textarea v-model="phone.participants" class="input font-mono text-[13px]" rows="3" /></label>
      <label class="text-sm md:col-span-3">Notes <input v-model="phone.notes" class="input" maxlength="2000" /></label>
      <div class="flex gap-2 md:col-span-3"><button class="btn btn-primary" :disabled="busy">Record as pending</button><button class="btn" type="button" @click="phone.open = false">Cancel</button></div>
    </form>

    <section class="card overflow-x-auto p-0" aria-labelledby="reg-h">
      <h2 id="reg-h" class="h2 px-4 pt-4">Registrations</h2>
      <table v-stack class="tbl mt-2" data-testid="training-bookings">
        <thead><tr><th>Reference</th><th>Contact</th><th>Participants</th><th>Status</th><th>Payment</th><th>Received</th></tr></thead>
        <tbody>
          <template v-for="b in d.bookings" :key="b.id">
            <tr :class="sel === b.id ? 'bg-accent-soft/40' : ''">
              <td><button class="link font-mono font-medium" type="button" :aria-expanded="sel === b.id" @click="pick(b)">{{ b.reference }}</button></td>
              <td class="col-name">{{ b.contact_name }}<div class="text-xs text-ink-3">{{ b.contact_email }}<span v-if="b.organization_name"> · {{ b.organization_name }}</span></div></td>
              <td>{{ b.participants.filter((p: any) => !p.cancelled).length }}</td>
              <td><StatusBadge :label="b.status" :tone="B_TONE[b.status]" /><div v-if="b.status_reason" class="max-w-48 truncate text-xs text-ink-3" :title="b.status_reason">{{ b.status_reason }}</div></td>
              <td>{{ PAY[b.payment_status] ?? b.payment_status }}</td>
              <td class="col-date">{{ dateTime(b.created_at) }}<div class="text-xs text-ink-3">{{ b.channel === 'web' ? 'Public page' : `Recorded (${b.channel})` }}</div></td>
            </tr>
            <tr v-if="sel === b.id">
              <td colspan="6" class="bg-canvas">
                <div class="grid gap-4 p-2 lg:grid-cols-2">
                  <div class="space-y-3">
                    <form v-if="b.status !== 'cancelled' && live" class="space-y-2" @submit.prevent="setStatus">
                      <p class="text-sm font-medium">Decision</p>
                      <div class="flex flex-wrap gap-3 text-sm">
                        <label v-for="x in ['confirmed', 'waitlisted', 'cancelled']" :key="x" class="inline-flex items-center gap-1.5"><input v-model="act.status" type="radio" :value="x" :disabled="b.status === x" /> {{ x === 'confirmed' ? 'Confirm seat' : x === 'waitlisted' ? 'Waitlist' : 'Cancel registration' }}</label>
                      </div>
                      <input v-if="act.status && act.status !== 'confirmed'" v-model="act.reason" class="input" maxlength="1000" required placeholder="Reason (included in the e-mail) *" aria-label="Reason" />
                      <label class="inline-flex items-center gap-1.5 text-sm"><input v-model="act.notify" type="checkbox" /> E-mail the registrant</label>
                      <div><button class="btn btn-primary" :disabled="busy || !act.status">Save decision</button></div>
                    </form>
                    <form class="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end" @submit.prevent="savePay">
                      <label class="text-sm">Payment <select v-model="pay.payment_status" class="input"><option v-for="(l, k) in PAY" :key="k" :value="k">{{ l }}</option></select></label>
                      <label class="text-sm">Receipt / reference <input v-model="pay.payment_note" class="input" maxlength="500" :required="pay.payment_status === 'paid'" /></label>
                      <button class="btn" :disabled="busy">Save</button>
                    </form>
                    <form class="flex gap-2" @submit.prevent="addNote">
                      <input v-model="note" class="input" maxlength="4000" placeholder="Internal note (never e-mailed)" aria-label="Internal note" />
                      <button class="btn" :disabled="busy || !note.trim()">Add</button>
                    </form>
                  </div>
                  <div>
                    <p class="text-sm font-medium">Participants</p>
                    <p v-if="b.status === 'confirmed' && !started" class="text-[12.5px] text-ink-3">Attendance can be recorded from {{ date(s.starts_on) }}.</p>
                    <ul class="mt-1 space-y-2">
                      <li v-for="p in b.participants" :key="p.id" class="rounded-lg border border-line bg-surface p-2 text-sm" :class="p.cancelled ? 'opacity-60' : ''">
                        <p class="font-medium">{{ p.full_name }} <span class="font-normal text-ink-3">· {{ p.email }}<span v-if="p.profession"> · {{ p.profession }}</span></span><StatusBadge v-if="p.cancelled" label="Cancelled" class="ml-1" /></p>
                        <form v-if="b.status === 'confirmed' && !p.cancelled && started && rec[p.id]" class="mt-1.5 grid gap-2 sm:grid-cols-[auto_auto_1fr_auto] sm:items-end" @submit.prevent="saveRec(p.id)">
                          <select v-model="rec[p.id]!.attendance" class="input" aria-label="Attendance"><option value="not_recorded">Attendance: not recorded</option><option value="attended">Attended in full</option><option value="partial">Partial</option><option value="absent">Absent</option></select>
                          <select v-model="rec[p.id]!.completion" class="input" aria-label="Completion"><option value="not_recorded">Completion: not recorded</option><option value="completed" :disabled="rec[p.id]!.attendance !== 'attended'">Completed</option><option value="not_completed">Not completed</option></select>
                          <input v-model="rec[p.id]!.completion_note" class="input" maxlength="1000" placeholder="Note" aria-label="Completion note" />
                          <button class="btn" :disabled="busy">Save</button>
                        </form>
                        <p v-else-if="p.attendance !== 'not_recorded'" class="text-xs text-ink-3">Attendance {{ p.attendance }} · completion {{ p.completion }}</p>
                      </li>
                    </ul>
                  </div>
                </div>
                <CorrespondencePanel class="m-2" :parent="{ training_booking_id: b.id }" :default-to="b.contact_email" :default-subject="`Training registration ${b.reference}`" />
              </td>
            </tr>
          </template>
          <tr v-if="!d.bookings.length"><td colspan="6" class="muted">No registrations yet.</td></tr>
        </tbody>
      </table>
    </section>

    <form v-if="live" class="card grid gap-2 md:grid-cols-3" @submit.prevent="saveEdit">
      <h2 class="h2 md:col-span-3">Session details</h2>
      <label class="text-sm">Capacity <input v-model.number="edit.capacity" class="input" type="number" :min="Math.max(1, d.seats.confirmed)" max="1000" /></label>
      <label class="text-sm">Register by <input v-model="edit.registration_deadline" class="input" type="date" /></label>
      <label class="text-sm">Schedule <input v-model="edit.schedule_text" class="input" maxlength="300" /></label>
      <label class="text-sm">Venue <input v-model="edit.venue" class="input" maxlength="300" /></label>
      <label class="text-sm md:col-span-2">Fees and payment <input v-model="edit.fee_text" class="input" maxlength="1000" /></label>
      <label class="text-sm md:col-span-3">Instructions <textarea v-model="edit.instructions" class="input" rows="2" maxlength="4000" /></label>
      <div class="md:col-span-3"><button class="btn" :disabled="busy">Save details</button></div>
    </form>
  </div>
  <p v-else class="muted">Loading…</p>
</template>
