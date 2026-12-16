import { COMPLETION_STAGE_LABEL, type CompletionStage, type LifecycleInfo } from '@bsp/shared';
import type { Tone } from '@bsp/ui/components/ui/tone';

/** docs/27: how each derived completion stage is shown. The stage itself always comes from the server. */
export const STAGE_TONE: Record<CompletionStage, Tone> = {
  not_ready: 'neutral',
  form_to_prepare: 'info',
  awaiting_signed_copy: 'info',
  returned: 'bad',
  for_review: 'warn',
  follow_up: 'warn',
  ready_to_close: 'ok',
  closed: 'neutral',
};
export const STAGE_HELP: Record<CompletionStage, string> = {
  not_ready: 'Technical review, the issued report or certificate, or (workshop only) the return of the unit is still open.',
  form_to_prepare: 'The office prepares and prints the Service Sheet before the visit; the assigned technician is told.',
  awaiting_signed_copy: 'The client representative signs the Service Sheet on site. The assigned technician uploads the scan; the coordinator only when the copy reaches the office.',
  returned: 'The reviewer sent the uploaded copy back with a note: whoever uploaded it uploads a corrected copy.',
  for_review: 'Signed Service Sheet review: a person with closure authority who did not upload it compares the scan with the printed sheet.',
  follow_up: 'An issued document still has to be sent or handed over, a signed return form attached, or a decision recorded.',
  ready_to_close: 'Every required obligation is met. The Service manager checks and closes the job.',
  closed: 'Closed in the last 30 days.',
};
/** docs/28: the job's life stage (technician's part versus report release and closure). */
export const LIFECYCLE_TONE: Record<LifecycleInfo['key'], Tone> = {
  not_started: 'neutral',
  in_progress: 'info',
  on_hold: 'warn',
  submitted: 'info',
  returned: 'bad',
  awaiting_release: 'warn',
  awaiting_completion: 'warn',
  closed: 'ok',
  closed_with_exception: 'neutral',
  cancelled: 'neutral',
};
/** Detailed wording of the Service Sheet stages. */
export const SHEET_STAGE_HELP: Partial<Record<CompletionStage, string>> = {
  form_to_prepare: 'The coordinator or the assigned technician prepares the service sheet before the visit; printing on site is not required.',
  awaiting_signed_copy: 'The client representative signs the sheet on site. The assigned technician uploads the scan (also before any report is issued); the coordinator only when the copy reaches the office.',
  for_review: 'A person with closure authority who did not upload it compares the scan with the printed sheet: complete page, number, jobs and equipment, signature, name and date.',
  follow_up: 'Results corrected after the client signed need a recorded decision, or an issued document still has to be sent to the client.',
};
export const stageLabel = (s: string | null | undefined) => (s ? COMPLETION_STAGE_LABEL[s as CompletionStage] ?? s : 'Not applicable');
