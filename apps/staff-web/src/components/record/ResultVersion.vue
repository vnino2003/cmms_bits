<script setup lang="ts">
import { ASSESSMENT_CONCLUSION_LABEL, OUTCOME_LABEL, VERIFICATION_STATUS_LABEL, readingKind, serviceProfile } from '@bsp/shared';
import { computed } from 'vue';
import Badge from '@bsp/ui/components/Badge.vue';
import { date, dateTime, label } from '@bsp/ui/format';
import FactList from './FactList.vue';

/*
 * One technician-entered result version (docs/16–17): who and when, outcome, findings and work, the
 * readings or tests, checklist, reference instruments, verification, concerns and the review trail.
 * Readings keep their columns and scroll inside the section on narrow screens.
 */
const props = defineProps<{ r: any; isTest: boolean; current: boolean; serviceType?: string }>();
const scoped = computed(() => props.r.readings.some((x: any) => x.scope_item_label));
/** Shown as what was recorded (docs/24); results before docs/24 take the kind of their service. */
const st = computed(() => props.serviceType ?? (props.isTest ? 'electrical_safety' : 'calibration'));
const kind = computed(() => (props.r.readings[0] ? readingKind(props.r.readings[0], st.value) : serviceProfile(st.value).kind));
const hasInstr = computed(() => props.r.readings.some((x: any) => x.instrument_tag));
const labels = computed(() => serviceProfile(st.value).labels);
const provenance = computed(() =>
  props.r.status === 'approved'
    ? 'Technician-entered result, technically reviewed and approved.'
    : props.r.status === 'returned'
      ? 'Technician-entered result, returned for correction (kept as history).'
      : 'Technician-entered result, not yet reviewed.',
);
</script>
<template>
  <section :class="['rsection', current ? '' : 'opacity-95']" :aria-label="`Result version ${r.version}`">
    <div class="rsection-head">
      <div class="min-w-0">
        <h3 class="rsection-title">Result version {{ r.version }} <Badge :value="r.status" /> <Badge :value="r.outcome" /></h3>
        <p class="rsection-desc">{{ provenance }} The official result is the issued report or certificate.</p>
      </div>
    </div>
    <div class="rsection-body space-y-4">
      <FactList
        :facts="[
          { label: 'Performed by', value: r.performer_name },
          { label: 'Service date', value: date(r.service_date), sub: r.backdate_reason ? `Late entry: ${r.backdate_reason}` : null },
          { label: 'Submitted', value: dateTime(r.submitted_at) },
          { label: 'Service checklist', value: r.procedure_label || 'Not stated' },
          { label: 'Outcome', value: r.assessment ? `Assessment: ${ASSESSMENT_CONCLUSION_LABEL[r.assessment.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL]}` : OUTCOME_LABEL[r.outcome as keyof typeof OUTCOME_LABEL] },
          { label: 'Decision rule', value: r.decision_rule, hidden: !r.decision_rule },
        ]"
      />
      <p v-if="r.safety_concern" class="callout border-bad/30 bg-bad-soft text-bad"><strong>Safety concern:</strong>&nbsp;{{ r.safety_concern }}</p>

      <div class="grid gap-4 md:grid-cols-2">
        <div><h4 class="label">{{ labels.findings }}</h4><p class="text-[14px] whitespace-pre-line">{{ r.findings || '—' }}</p></div>
        <div><h4 class="label">{{ labels.work }}</h4><p class="text-[14px] whitespace-pre-line">{{ r.work_performed || '—' }}</p></div>
      </div>
      <p v-if="r.limitations" class="text-[14px]"><strong>Limitations:</strong> {{ r.limitations }}</p>

      <div v-if="r.readings.length">
        <h4 class="label">{{ kind === 'safety_test' ? 'Tests' : kind === 'calibration_point' ? 'Measurement points' : 'Measurements taken' }} ({{ r.readings.length }})</h4>
        <div class="table-region rounded-lg border border-line">
          <table class="tbl tbl-fit">
            <thead>
              <tr>
                <th>{{ kind === 'safety_test' ? 'Test' : 'Measurement' }}</th>
                <th v-if="kind === 'calibration_point'" class="text-right">Setting</th>
                <th class="text-right">{{ kind === 'calibration_point' ? 'As found' : kind === 'safety_test' ? 'Measured' : 'Value' }}</th>
                <th v-if="kind === 'calibration_point'" class="text-right">As left</th>
                <th>Unit</th>
                <th v-if="kind === 'calibration_point'">Uncertainty</th>
                <th>Limit</th>
                <th>{{ kind === 'check' ? 'Assessment' : 'Result' }}</th>
                <th v-if="hasInstr">Instrument</th>
                <th v-if="scoped">Accredited scope</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(x, i) in r.readings" :key="i" :data-reading-row="x.parameter">
                <td class="col-text min-w-44">{{ x.parameter }}<span v-if="x.point_key" class="block text-[12px] text-ink-3">{{ x.required ? 'Required by the checklist' : 'Optional checklist point' }}</span></td>
                <td v-if="kind === 'calibration_point'" class="col-num">{{ x.nominal || '—' }}</td>
                <td class="col-num">{{ x.result === 'na' && !x.as_found ? `N/A: ${x.na_reason || ''}` : x.as_found || '—' }}</td>
                <td v-if="kind === 'calibration_point'" class="col-num">{{ x.as_left || '—' }}</td>
                <td class="nowrap">{{ x.unit }}</td>
                <td v-if="kind === 'calibration_point'" class="nowrap">{{ x.uncertainty || 'not stated' }}</td>
                <td class="col-name min-w-32">{{ x.limit_text || '—' }}</td>
                <td class="col-status"><template v-if="x.result">{{ kind === 'check' ? { pass: 'Within limit', fail: 'Outside limit', na: 'Not judged' }[x.result as 'pass'] : '' }}<Badge v-if="kind !== 'check'" :value="x.result" /></template><span v-else class="text-warn">Not assessed</span></td>
                <td v-if="hasInstr" class="min-w-36">
                  {{ x.instrument_tag || '—' }}
                  <span v-if="x.suitability" class="block text-[12px]" :class="x.suitability.exception ? 'text-warn' : x.suitability.status === 'suitable' ? 'text-ok' : 'text-warn'" data-suitability>
                    {{ x.suitability.exception ? `Exception: ${x.suitability.exception}` : x.suitability.status === 'suitable' ? 'Suitable per records' : `To confirm: ${x.suitability.reasons.join('; ')}` }}
                  </span>
                </td>
                <td v-if="scoped">{{ x.scope_item_label || 'Not covered' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <div v-if="r.checklist_answers.length">
        <h4 class="label">Checklist</h4>
        <ul class="grid gap-x-6 gap-y-1 text-[13.5px] sm:grid-cols-2">
          <li v-for="a in r.checklist_answers" :key="a.key" class="flex justify-between gap-3 border-b border-line py-1"><span class="min-w-0">{{ a.label ?? label(a.key) }}</span><span class="shrink-0 font-medium">{{ label(a.value) }}</span></li>
        </ul>
      </div>

      <div v-if="r.verification">
        <h4 class="label">Post-service verification</h4>
        <p class="text-[14px]"><strong>{{ VERIFICATION_STATUS_LABEL[r.verification.status as keyof typeof VERIFICATION_STATUS_LABEL] }}</strong><span v-if="r.verification.method"> · {{ r.verification.method }}</span></p>
        <p class="text-[14px] text-ink-2">{{ r.verification.status === 'performed' ? r.verification.summary : r.verification.reason }}</p>
      </div>

      <div v-if="r.parts?.length">
        <h4 class="label">Parts used</h4>
        <ul class="text-[13.5px]"><li v-for="(p, i) in r.parts" :key="i">{{ p.qty }} × {{ p.description }}</li></ul>
      </div>

      <div>
        <h4 class="label">{{ serviceProfile(st).instruments === 'required' ? 'Reference instruments' : 'Test instruments' }} (as recorded on submission)</h4>
        <ul v-if="r.references.length" class="space-y-1 text-[13.5px]">
          <li v-for="ref in r.references" :key="ref.id"><span class="font-medium">{{ ref.instrument_tag }}</span> {{ ref.instrument_label }} · cert {{ ref.cert_no }} ({{ ref.issuer }}) · calibrated {{ date(ref.calibration_date) }}, due {{ date(ref.effective_due) }}</li>
        </ul>
        <p v-else class="muted">None recorded.</p>
      </div>

      <p v-if="r.recommendation" class="text-[14px]"><strong>Recommendation:</strong> {{ r.recommendation }}</p>
      <div v-if="r.assessment" class="rounded-lg border border-line p-3 text-[14px]" data-assessment-result>
        <p><strong>Conclusion:</strong> {{ ASSESSMENT_CONCLUSION_LABEL[r.assessment.conclusion as keyof typeof ASSESSMENT_CONCLUSION_LABEL] }}</p>
        <p v-if="r.assessment.recommended_work"><strong>Recommended work:</strong> {{ r.assessment.recommended_work }}</p>
        <p v-if="r.assessment.parts_needed?.length"><strong>Parts needed (not fitted):</strong> {{ r.assessment.parts_needed.map((p: any) => `${p.qty} × ${p.description}`).join('; ') }}</p>
        <p><strong>Limitations:</strong> {{ r.assessment.limitations || '—' }}</p>
      </div>

      <div v-if="r.reviews.length" class="border-t border-line pt-3">
        <h4 class="label">Technical review</h4>
        <ul class="space-y-1 text-[13.5px]">
          <li v-for="(rv, i) in r.reviews" :key="i"><Badge :value="rv.decision" /> by {{ rv.reviewer }} · {{ dateTime(rv.at) }}<span v-if="rv.reason"> · “{{ rv.reason }}”</span> <span v-if="rv.self_review_exception" class="text-warn">(same-person exception: {{ rv.self_review_exception }})</span><span v-if="rv.instrument_confirmation" class="block text-ink-2">Instruments confirmed: {{ rv.instrument_confirmation }}</span></li>
        </ul>
      </div>
    </div>
  </section>
</template>
