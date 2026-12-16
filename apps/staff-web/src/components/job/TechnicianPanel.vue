<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { REASSIGNMENT_REASONS, REASSIGNMENT_REASON_LABEL } from '@bsp/shared';
import { api } from '@bsp/ui/api';
import { dateTime } from '@bsp/ui/format';
import UiDialog from '@bsp/ui/components/ui/UiDialog.vue';
import { useAction } from '@bsp/ui/components/useAsync';

/*
 * Who does the work, and how that changes (docs/25 §4):
 *  - before the work starts the office assigns or reassigns (with the current name confirmed, so a concurrent change is refused);
 *  - after it, the Service manager hands the work over with a reason and the remaining work; the first technician's
 *    draft, results, files and history stay theirs;
 *  - the assigned technician (or the office) can ask for a reassignment; nothing changes until the Service manager decides.
 * A temporary obstacle (unit in use, no access) is a hold, not a reassignment.
 */
const props = defineProps<{ job: any; actions: string[]; requests: any[]; handovers: any[]; techs: any[]; meId: string | undefined; compact?: boolean }>();
const emit = defineEmits<{ changed: [] }>();
const { busy, error, ok, run } = useAction();
const has = (a: string) => props.actions.includes(a);
const open = computed(() => props.requests.find((r) => r.status === 'open') ?? null);
const dialog = ref<'' | 'assign' | 'handover' | 'ask' | 'decline'>('');
const f = reactive({ to: '', note: '', reason: '', remaining: '', kind: 'unavailable', ask: '', decline: '' });
const others = computed(() => props.techs.filter((t) => t.id !== props.job.assignee_user_id));
const lastHandover = computed(() => props.handovers[0] ?? null);

function openDialog(kind: typeof dialog.value) {
  Object.assign(f, { to: '', note: '', reason: open.value && kind !== 'ask' ? `${REASSIGNMENT_REASON_LABEL[open.value.reason_kind as keyof typeof REASSIGNMENT_REASON_LABEL]}: ${open.value.reason}` : '', remaining: '', kind: 'unavailable', ask: '', decline: '' });
  dialog.value = kind;
}
const done = async (msg: string) => {
  dialog.value = '';
  emit('changed');
  return msg;
};
const assign = () => run(async () => {
  await api.post(`/jobs/${props.job.id}/assign`, { assignee_user_id: f.to, note: f.note || f.reason, expected_assignee_user_id: props.job.assignee_user_id ?? null });
  await done('');
}, 'Assigned. The technician is notified.');
const handover = () => run(async () => {
  await api.post(`/jobs/${props.job.id}/handover`, { to_user_id: f.to, reason: f.reason, remaining_work: f.remaining, expected_assignee_user_id: props.job.assignee_user_id ?? null });
  await done('');
}, 'Handed over. Both technicians are notified; the first technician’s entries are kept.');
const ask = () => run(async () => {
  await api.post(`/jobs/${props.job.id}/reassignment-requests`, { reason_kind: f.kind, reason: f.ask });
  await done('');
}, 'Request sent to the Service manager. You stay assigned until they decide.');
const decline = () => run(async () => {
  await api.post(`/jobs/${props.job.id}/reassignment-requests/${open.value.id}/decline`, { note: f.decline });
  await done('');
}, 'Declined; the requester is notified.');
const withdraw = () => run(async () => {
  await api.post(`/jobs/${props.job.id}/reassignment-requests/${open.value.id}/withdraw`, {});
  emit('changed');
}, 'Request withdrawn');
const techLabel = (t: any) => `${t.full_name}${t.roles?.some((r: any) => r.role === 'technician') ? '' : ' (Service manager)'}${t.position_title ? ` — ${t.position_title}` : ''}`;
const STATUS: Record<string, string> = { open: 'Waiting for the Service manager', approved: 'Approved', declined: 'Declined', withdrawn: 'Withdrawn' };
</script>

<template>
  <div class="space-y-3" data-technician-panel>
    <p v-if="error" class="text-sm text-bad" role="alert">{{ error }}</p>
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div v-if="open" class="rounded-lg border border-warn/40 bg-warn-soft p-3 text-[13.5px]" data-open-reassignment>
      <p class="font-semibold">Reassignment requested by {{ open.requested_by_name }}<span class="font-normal text-ink-3"> · {{ dateTime(open.created_at) }}</span></p>
      <p>{{ REASSIGNMENT_REASON_LABEL[open.reason_kind as keyof typeof REASSIGNMENT_REASON_LABEL] }}: {{ open.reason }}</p>
      <p class="text-ink-3">{{ job.assignee_name ?? 'No one' }} stays assigned until the Service manager decides.</p>
      <div class="mt-2 flex flex-wrap gap-2">
        <template v-if="has('decide_reassignment')">
          <button v-if="has('handover')" class="btn btn-sm btn-primary" type="button" @click="openDialog('handover')">Approve and hand over…</button>
          <button v-else-if="has('assign')" class="btn btn-sm btn-primary" type="button" @click="openDialog('assign')">Approve and reassign…</button>
          <button class="btn btn-sm" type="button" @click="openDialog('decline')">Decline…</button>
        </template>
        <button v-if="open.requested_by === meId" class="btn btn-sm" type="button" :disabled="busy" @click="withdraw">Withdraw my request</button>
      </div>
    </div>

    <div v-if="!compact" class="flex flex-wrap gap-2">
      <button v-if="has('assign')" class="btn btn-sm" :class="job.assignee_user_id ? '' : 'btn-primary'" type="button" data-assign @click="openDialog('assign')">{{ job.assignee_user_id ? 'Change technician…' : 'Assign technician…' }}</button>
      <button v-if="has('handover') && !open" class="btn btn-sm" type="button" data-handover @click="openDialog('handover')">Hand over to another technician…</button>
      <button v-if="has('request_reassignment') && !open" class="btn btn-sm" type="button" data-ask-reassignment @click="openDialog('ask')">{{ job.assignee_user_id === meId ? 'Ask to be reassigned…' : 'Ask the Service manager to reassign…' }}</button>
    </div>
    <button v-else-if="has('request_reassignment') && !open" class="btn" type="button" data-ask-reassignment @click="openDialog('ask')">Ask to be reassigned…</button>

    <details v-if="handovers.length || requests.some((r) => r.status !== 'open')" class="text-[13px]">
      <summary class="cursor-pointer text-ink-2">Assignment history ({{ handovers.length + requests.filter((r) => r.status !== 'open').length }})</summary>
      <ul class="mt-2 space-y-2">
        <li v-for="h in handovers" :key="h.id" class="rounded-md border border-line px-2.5 py-2" data-handover-record>
          <p class="font-medium">Handed over from {{ h.from_name ?? 'no one' }} to {{ h.to_name }}</p>
          <p class="text-ink-3">{{ dateTime(h.created_at) }} by {{ h.handed_over_by_name }} · work was {{ h.job_status.replace(/_/g, ' ') }} · {{ h.result_versions }} result version{{ h.result_versions === 1 ? '' : 's' }} kept<span v-if="h.outgoing_draft_saved_at"> · draft of {{ dateTime(h.outgoing_draft_saved_at) }} kept with {{ h.from_name }}</span></p>
          <p>Reason: {{ h.reason }}</p>
          <p v-if="h.remaining_work">Remaining: {{ h.remaining_work }}</p>
        </li>
        <li v-for="r in requests.filter((x) => x.status !== 'open')" :key="r.id" class="rounded-md border border-line px-2.5 py-2">
          <p class="font-medium">Request by {{ r.requested_by_name }} · {{ STATUS[r.status] }}</p>
          <p class="text-ink-3">{{ dateTime(r.created_at) }}<template v-if="r.decided_by_name"> · decided by {{ r.decided_by_name }}</template></p>
          <p>{{ r.reason }}</p>
          <p v-if="r.decision_note && r.status === 'declined'">Answer: {{ r.decision_note }}</p>
        </li>
      </ul>
    </details>

    <UiDialog :open="dialog === 'assign'" :title="job.assignee_user_id ? 'Change technician' : 'Assign technician'" description="The work has not started. Assigning does not agree a date: schedule the visit separately." @close="dialog = ''">
      <div><label class="label" for="as-to">Technician</label><select id="as-to" v-model="f.to" class="input"><option value="" disabled>Choose…</option><option v-for="t in others" :key="t.id" :value="t.id">{{ techLabel(t) }}</option></select></div>
      <p v-if="job.assignee_name" class="hint">Now: {{ job.assignee_name }}. They are notified of the change.</p>
      <div><label class="label" for="as-note">Note <span class="font-normal text-ink-3">(optional)</span></label><input id="as-note" v-model="f.note" class="input" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.to" @click="assign">Assign</button></template>
    </UiDialog>

    <UiDialog :open="dialog === 'handover'" title="Hand over started work" description="For when the work cannot continue with the current technician. A temporary obstacle is a hold instead." wide @close="dialog = ''">
      <dl class="factlist">
        <div><dt>From</dt><dd>{{ job.assignee_name ?? 'No one (account deactivated)' }}</dd></div>
        <div><dt>Status</dt><dd>{{ job.status.replace(/_/g, ' ') }}</dd></div>
        <div><dt>What is kept</dt><dd>Submitted result versions, files and history stay as recorded, with their author. {{ job.assignee_name ?? 'The first technician' }}’s draft stays theirs; the new technician can read it and copy it into their own work.</dd></div>
      </dl>
      <div><label class="label" for="ho-to">Hand over to</label><select id="ho-to" v-model="f.to" class="input"><option value="" disabled>Choose…</option><option v-for="t in others" :key="t.id" :value="t.id">{{ techLabel(t) }}</option></select></div>
      <div><label class="label" for="ho-reason">Reason</label><input id="ho-reason" v-model="f.reason" class="input" /></div>
      <div><label class="label" for="ho-left">Remaining work and anything the next technician must know</label><textarea id="ho-left" v-model="f.remaining" class="input" rows="3" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.to || !f.reason.trim()" @click="handover">Hand over</button></template>
    </UiDialog>

    <UiDialog :open="dialog === 'ask'" title="Ask for reassignment" description="The Service manager decides. Until then the job stays assigned as it is. Unit in use or no access? Put the job on hold instead." @close="dialog = ''">
      <div><label class="label" for="ask-kind">Why</label><select id="ask-kind" v-model="f.kind" class="input"><option v-for="k in REASSIGNMENT_REASONS" :key="k" :value="k">{{ REASSIGNMENT_REASON_LABEL[k] }}</option></select></div>
      <div><label class="label" for="ask-text">Details</label><textarea id="ask-text" v-model="f.ask" class="input" rows="3" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.ask.trim()" @click="ask">Send request</button></template>
    </UiDialog>

    <UiDialog :open="dialog === 'decline'" title="Decline the reassignment request" description="Explain the decision: the requester sees your answer." @close="dialog = ''">
      <div><label class="label" for="dec-note">Answer</label><textarea id="dec-note" v-model="f.decline" class="input" rows="3" /></div>
      <template #footer><button class="btn" type="button" @click="dialog = ''">Cancel</button><button class="btn btn-primary" type="button" :disabled="busy || !f.decline.trim()" @click="decline">Decline</button></template>
    </UiDialog>
  </div>
</template>
