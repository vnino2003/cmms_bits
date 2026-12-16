<script setup lang="ts">
import RecordHistory from '../components/record/RecordHistory.vue';
import { CASE_STAGE_LABEL, SERVICE_LOCATIONS, SERVICE_TYPE_LABEL, type CaseStage, type ServiceType } from '@bsp/shared';
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api } from '@bsp/ui/api';
import Badge from '@bsp/ui/components/Badge.vue';
import ErrorBox from '@bsp/ui/components/ErrorBox.vue';
import CorrespondencePanel from '../components/CorrespondencePanel.vue';
import FileList from '../components/FileList.vue';
import FactList from '../components/record/FactList.vue';
import NextStep from '../components/record/NextStep.vue';
import RecordHeader from '../components/record/RecordHeader.vue';
import RecordSection from '../components/record/RecordSection.vue';
import { inquiryNext } from '../lib/nextStep';
import StatusBadge from '@bsp/ui/components/ui/StatusBadge.vue';
import { useAction } from '@bsp/ui/components/useAsync';
import { date, dateTime, equipmentName, label, peso } from '@bsp/ui/format';

const route = useRoute();
const router = useRouter();
const id = route.params.id as string;
const d = ref<any>(null);
const clients = ref<any[]>([]);
const sites = ref<any[]>([]);
const equipment = ref<any[]>([]);
const { busy, error, ok, run } = useAction();
const note = ref('');
const reason = ref('');
const cv = reactive({ client_org_id: '', site_id: '', verification_note: '', service_location: '', requester_contact_id: '' });
const contacts = ref<any[]>([]);
/* New client from the inquiry (no retyping): prefilled from what was submitted, edited by staff. */
const newClient = ref(false);
const nc = reactive({ code: '', name: '', kind: 'hospital', site_name: '', address: '' });
const own = reactive({ owner_user_id: '', next_action: '', next_action_due: '' });
const links = reactive<Record<string, string[]>>({});
const load = async () => {
  d.value = await api.get(`/inquiries/${id}`);
  for (const l of d.value.lines) links[l.id] ??= [];
  const x = d.value.inquiry;
  Object.assign(own, { owner_user_id: x.owner_user_id ?? '', next_action: x.next_action ?? '', next_action_due: x.next_action_due ? String(x.next_action_due).slice(0, 10) : '' });
  Object.assign(nc, { name: nc.name || x.organization_name, site_name: nc.site_name || x.site_name || 'Main', address: nc.address || x.address || '' });
};
onMounted(async () => {
  await load();
  clients.value = (await api.get('/clients')).items;
});
// Links are per site: changing the site clears them.
watch(
  () => cv.site_id,
  () => {
    for (const k of Object.keys(links)) links[k] = [];
  },
);
watch(
  () => cv.client_org_id,
  async (org) => {
    cv.site_id = '';
    cv.requester_contact_id = '';
    const detail = org ? await api.get(`/clients/${org}`) : null;
    sites.value = detail ? detail.sites.filter((s: any) => s.is_active !== false) : [];
    contacts.value = detail?.contacts ?? [];
    equipment.value = org ? (await api.get(`/equipment?client_org_id=${org}&page_size=100&sort=model`)).items : [];
  },
);
const siteUnits = computed(() => equipment.value.filter((e) => e.site_id === cv.site_id));
const i = computed(() => d.value?.inquiry);
const open = computed(() => i.value && !['converted', 'closed'].includes(i.value.status));
const step = computed(() => (i.value ? inquiryNext(i.value) : null));
const general = computed(() => i.value?.kind === 'general');
const STAGE_TONE: Record<string, 'neutral' | 'info' | 'warn' | 'ok' | 'bad' | 'accent'> = { new: 'info', under_review: 'accent', clarification: 'warn', quotation_preparation: 'accent', awaiting_client_decision: 'warn', authorized: 'ok', declined: 'bad', closed: 'neutral' };
async function convert() {
  let res: any = null;
  const done = await run(async () => {
    res = await api.post(`/inquiries/${id}/convert`, newClient.value
      ? { new_client: nc, verification_note: cv.verification_note, service_location: cv.service_location || undefined }
      : { client_org_id: cv.client_org_id, site_id: cv.site_id, verification_note: cv.verification_note, service_location: cv.service_location || undefined, links, requester_contact_id: cv.requester_contact_id || null });
  });
  if (done) await router.push(`/requests/${res.request_id}`);
}
const setStatus = (status: string) => run(async () => {
  await api.post(`/inquiries/${id}/status`, { status, reason: reason.value });
  reason.value = '';
  await load();
}, 'Status updated');
const assign = () => run(async () => {
  await api.post(`/inquiries/${id}/assign`, { owner_user_id: own.owner_user_id || null, next_action: own.next_action, next_action_due: own.next_action_due || null });
  await load();
}, 'Owner and next action saved');
const addNote = () => run(async () => {
  await api.post(`/inquiries/${id}/notes`, { body: note.value });
  note.value = '';
  await load();
}, 'Note added');
</script>
<template>
  <div v-if="d">
    <RecordHeader :type="general ? 'Contact message (public site)' : 'Quotation request (public site)'" :title="i.reference">
      <template #badges><StatusBadge :label="CASE_STAGE_LABEL[i.stage as CaseStage] ?? i.stage" :tone="STAGE_TONE[i.stage]" /></template>
      <template #subtitle>
        <span class="font-medium text-ink">{{ i.organization_name }}</span><span v-if="i.site_name"> · {{ i.site_name }}</span>
        <span class="block text-[13px] text-ink-3">Received {{ dateTime(i.created_at) }} · unverified until our team confirms it with the sender. A quotation request is not authorization.</span>
      </template>
      <template #next>
        <NextStep :step="step">
          <template v-if="i.request_id" #actions><RouterLink class="btn" :to="`/requests/${i.request_id}`">Open {{ i.request_number }}</RouterLink></template>
        </NextStep>
      </template>
    </RecordHeader>
    <p v-if="i.status_reason" class="callout mb-3 border-warn/30 bg-warn-soft text-warn">{{ i.status_reason }}</p>
    <ErrorBox :error="error" />
    <p v-if="ok" class="sr-only text-ok">{{ ok }}</p>

    <div class="record-grid">
      <aside class="record-aside">
        <RecordSection title="As submitted" description="Typed by the sender; not verified.">
          <FactList
            :facts="[
              { label: 'Organization', value: i.organization_name, sub: i.address || 'No address given' },
              { label: 'Site', value: i.site_name || '—' },
              { label: 'Contact', value: i.contact_name, sub: i.contact_position },
              { label: 'E-mail', value: i.contact_email },
              { label: 'Phone', value: i.contact_phone || 'Not given' },
              { label: 'Location', value: label(i.preferred_location), hidden: general },
              { label: 'Schedule', value: i.preferred_schedule || '—', hidden: general },
              { label: 'Converted', value: i.request_number, to: i.request_id ? `/requests/${i.request_id}` : null, sub: i.request_id ? `${i.client_name} · by ${i.handled_by_name}` : null, hidden: !i.request_id },
            ]"
          />
        </RecordSection>
        <RecordSection title="Owner and follow-up">
          <div><label class="label" for="inq-owner">Owner</label><select id="inq-owner" v-model="own.owner_user_id" class="input"><option value="">Unassigned</option><option v-for="x in d.staff" :key="x.id" :value="x.id">{{ x.full_name }}</option></select></div>
          <div><label class="label" for="inq-next">Next action</label><input id="inq-next" v-model="own.next_action" class="input" maxlength="500" placeholder="e.g. Call back to confirm model numbers" /></div>
          <div><label class="label" for="inq-due">Due</label><input id="inq-due" v-model="own.next_action_due" class="input" type="date" /></div>
          <div class="form-actions"><button class="btn btn-primary" :disabled="busy" @click="assign">Save</button></div>
        </RecordSection>
      </aside>

      <div class="record-main">
        <RecordSection v-if="i.message" title="Message">
          <p class="text-[14px] whitespace-pre-line">{{ i.message }}</p>
        </RecordSection>

        <RecordSection v-if="!general" title="Equipment lines" :count="d.lines.length" :description="open && cv.site_id ? 'Link registered units at the chosen site; the rest stay as unlisted units to register later.' : undefined">
          <ul class="divide-y divide-line">
            <li v-for="l in d.lines" :key="l.id" class="py-2.5 first:pt-0 last:pb-0">
              <p class="text-[14px] break-words"><span class="font-semibold">{{ l.qty }} × {{ l.equipment_description }}</span> <span class="text-ink-2">· {{ SERVICE_TYPE_LABEL[l.service_type as ServiceType] }}</span></p>
              <p v-if="l.manufacturer || l.model || l.serial_no" class="text-[12.5px] text-ink-3">{{ [l.manufacturer, l.model, l.serial_no].filter(Boolean).join(' · ') }}</p>
              <p v-if="l.problem" class="mt-0.5 text-[13.5px] whitespace-pre-line text-ink-2">{{ l.problem }}</p>
              <div v-if="open && cv.site_id" class="mt-2">
                <label class="label" :for="`links-${l.id}`">Registered units (up to {{ l.qty }})</label>
                <select :id="`links-${l.id}`" v-model="links[l.id]" multiple class="input h-24" :aria-label="`Units for ${l.equipment_description}`">
                  <option v-for="e in siteUnits" :key="e.id" :value="e.id">{{ equipmentName(e) }}</option>
                </select>
              </div>
            </li>
          </ul>
        </RecordSection>

        <RecordSection v-if="open && !general" id="convert" title="Convert to a service request" action description="The lines are carried over; nothing is retyped. The client and the requester contact are chosen explicitly, never matched by a typed name or e-mail domain.">
          <div class="flex flex-wrap gap-4 text-sm" role="radiogroup" aria-label="Client">
            <label class="inline-flex items-center gap-1.5"><input v-model="newClient" type="radio" :value="false" /> Existing verified client</label>
            <label class="inline-flex items-center gap-1.5"><input v-model="newClient" type="radio" :value="true" /> New client from these details</label>
          </div>
          <div v-if="!newClient" class="grid gap-3 md:grid-cols-3">
            <select v-model="cv.client_org_id" class="input" aria-label="Verified client"><option value="">Verified client…</option><option v-for="c in clients" :key="c.id" :value="c.id">{{ c.name }}</option></select>
            <select v-model="cv.site_id" class="input" aria-label="Site" :disabled="!cv.client_org_id"><option value="">Site…</option><option v-for="x in sites" :key="x.id" :value="x.id">{{ x.name }}</option></select>
            <select v-model="cv.requester_contact_id" class="input" aria-label="Requester contact" :disabled="!cv.client_org_id"><option value="">Requester: as named in the inquiry</option><option v-for="x in contacts" :key="x.id" :value="x.id">{{ x.full_name }}{{ x.email ? ' · ' + x.email : '' }}</option></select>
          </div>
          <div v-else class="grid gap-3 md:grid-cols-4">
            <input v-model="nc.code" class="input" placeholder="Client code (e.g. SGH) *" maxlength="20" aria-label="Client code" @input="nc.code = nc.code.toUpperCase()" />
            <input v-model="nc.name" class="input md:col-span-2" placeholder="Organization name *" maxlength="200" aria-label="Organization name" />
            <select v-model="nc.kind" class="input" aria-label="Kind"><option value="hospital">Hospital</option><option value="clinic">Clinic</option><option value="laboratory">Laboratory</option><option value="other">Other</option></select>
            <input v-model="nc.site_name" class="input" placeholder="Site *" maxlength="200" aria-label="Site" />
            <input v-model="nc.address" class="input md:col-span-3" placeholder="Address" maxlength="500" aria-label="Address" />
          </div>
          <div class="grid gap-3 md:grid-cols-3">
            <select v-model="cv.service_location" class="input" aria-label="Service location"><option value="">Location as requested</option><option v-for="x in SERVICE_LOCATIONS" :key="x" :value="x">{{ label(x) }}</option></select>
            <input v-model="cv.verification_note" class="input md:col-span-2" maxlength="1000" placeholder="How was this verified? (who you called, on which known number, what they confirmed) *" aria-label="Verification note" />
          </div>
          <div class="form-actions"><button class="btn btn-primary" :disabled="busy || !cv.verification_note || (newClient ? !nc.code || !nc.name || !nc.site_name : !cv.client_org_id || !cv.site_id)" @click="convert">Convert to service request</button></div>
        </RecordSection>

        <CorrespondencePanel :parent="{ inquiry_id: id }" :default-to="i.contact_email" :default-subject="`Your ${general ? 'message' : 'quotation request'} ${i.reference}`" />

        <RecordSection title="Internal notes and status" :count="d.notes.length">
          <template #badges><span class="text-[12px] font-normal text-ink-3">· never e-mailed</span></template>
          <ul v-if="d.notes.length" class="space-y-2 text-[13.5px]"><li v-for="n in d.notes" :key="n.id" class="rounded-md bg-canvas px-3 py-2"><p class="text-[12px] text-ink-3">{{ n.author }} · {{ dateTime(n.created_at) }}</p><p class="whitespace-pre-line">{{ n.body }}</p></li></ul>
          <div class="flex gap-2"><input v-model="note" class="input" placeholder="Add an internal note" maxlength="4000" aria-label="Internal note" /><button class="btn" :disabled="busy || !note" @click="addNote">Add</button></div>
          <div v-if="open" class="form-group">
            <label class="label" for="inq-reason">Reason / what was asked</label>
            <input id="inq-reason" v-model="reason" class="input" maxlength="2000" />
            <div class="form-actions">
              <button class="btn" :disabled="busy" @click="setStatus('in_review')">Mark in review</button>
              <button class="btn" :disabled="busy || !reason" @click="setStatus('clarification')">Needs clarification</button>
              <button class="btn btn-danger" :disabled="busy || !reason" @click="setStatus('closed')">Close</button>
            </div>
          </div>
        </RecordSection>
        <RecordSection id="history" title="History">
          <RecordHistory kind="inquiry" :id="id" :refresh-key="d" />
        </RecordSection>
      </div>

      <aside class="record-related" aria-label="Related records">
        <RecordSection v-if="d.quotations?.length" title="Quotations" :count="d.quotations.length">
          <ul class="divide-y divide-line text-[13.5px]">
            <li v-for="q in d.quotations" :key="q.id + q.rev_no" class="py-2 first:pt-0 last:pb-0">
              <div class="flex flex-wrap items-center justify-between gap-1.5"><RouterLink class="link font-mono text-[13px]" :to="`/quotations/${q.id}`">{{ q.number }} Rev {{ q.rev_no }}</RouterLink><Badge :value="q.status" /></div>
              <p class="text-ink-2 tnum">{{ peso(q.total_cents) }} · valid until {{ date(q.valid_until) }}</p>
            </li>
          </ul>
        </RecordSection>
        <RecordSection title="Possible existing clients" description="Name hint only, never linked automatically. Confirm by calling the hospital on a number you already hold, not one from this form.">
          <ul v-if="d.candidates.length" class="space-y-1 text-[13.5px]"><li v-for="c in d.candidates" :key="c.id">{{ c.name }} <span class="text-[12px] text-ink-3">{{ c.code }}</span></li></ul>
          <p v-else class="muted">No similar client names.</p>
          <p v-if="open && !general" class="hint">No match? Choose “New client from these details” when converting.</p>
        </RecordSection>
        <RecordSection title="Attachments (unverified)" :count="d.files.length">
          <FileList :files="d.files" />
        </RecordSection>
      </aside>
    </div>
  </div>
</template>
