import { expect, test, type Page } from '@playwright/test';
import { PUBLIC_URL, apiInPage } from './urls';

/*
 * Internal-first journeys (docs/09). Only provider staff sign in; hospital people are contacts.
 * Fictional e2e accounts; e-mail goes to the local test sink only (nothing leaves the machine).
 */
const PASSWORD = 'E2e-Fictional-Pass-1';
const SHOTS = 'test-results/journey';
/** A tiny valid PDF, used as a fictional scanned document. */
const PDF = { name: 'scan-fictional.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n') };

async function signIn(page: Page, email: string) {
  await page.goto('/staff/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}
async function signOut(page: Page) {
  // Sign out is in the account menu of the top bar.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
}
const okText = (page: Page, text: string | RegExp) => page.locator('p.text-ok', { hasText: text });

test('staff-encoded request → quotation sent by e-mail → client decision recorded with evidence creates jobs', async ({ page }) => {
  // Coordinator encodes a phone request for a recorded client (no client account involved)
  await signIn(page, 'coord@provider.test');
  await page.goto('/requests/new');
  await page.locator('select').filter({ hasText: 'Hospital A (fictional)' }).first().selectOption({ label: 'Hospital A (fictional)' });
  await page.getByPlaceholder('Name and position of the person who asked').fill('Rene Requester, Head Nurse ICU (fictional)');
  await page.getByPlaceholder(/Call 10:15/).fill('Call 09:40 from ICU, fictional e2e');
  const site = page.locator('select').filter({ hasText: 'Main Campus' }).first();
  await site.selectOption({ label: 'Main Campus' });
  await page.locator('textarea').first().fill('E2E: calibrate two infusion pumps');
  await page.getByPlaceholder('Search serial, asset tag, model…').fill('IPA-0001');
  await page.locator('label', { hasText: 'IPA-0001' }).locator('input[type=checkbox]').check();
  await page.getByPlaceholder('Search serial, asset tag, model…').fill('IPA-0002');
  await page.locator('label', { hasText: 'IPA-0002' }).locator('input[type=checkbox]').check();
  await page.locator('select').filter({ hasText: 'Calibration' }).first().selectOption('calibration');
  await page.locator('select').filter({ hasText: 'Calibration' }).nth(1).selectOption('calibration');
  await page.getByRole('button', { name: 'Submit request' }).click();
  await page.waitForURL(/\/requests\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('SR-');
  const requestUrl = page.url();
  await page.getByRole('button', { name: 'Confirm scope' }).click();
  await expect(okText(page, 'Scope confirmed')).toBeVisible();
  // Notes on a request are internal only
  await expect(page.getByRole('heading', { name: /Internal notes/ })).toContainText('never e-mailed');
  await signOut(page);

  // A second Service coordinator prepares the quotation and, within the pricing policy, issues it
  // directly (docs/18 §4), then sends it from the conversation panel
  await signIn(page, 'sales@provider.test');
  await page.goto(requestUrl);
  await page.getByRole('button', { name: /Prepare quotation/ }).click();
  await expect(page.getByText(/Draft Rev 0/)).toBeVisible();
  for (const input of await page.locator('input[inputmode=decimal]').all()) await input.fill('2500.00');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(okText(page, 'Draft saved')).toBeVisible();
  await page.getByRole('button', { name: 'Issue', exact: true }).first().click();
  await expect(okText(page, /^Issued/)).toBeVisible();
  await page.waitForURL(/\/quotations\/[0-9a-f-]{36}$/);
  const quotationUrl = page.url();

  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'Conversation with the client' }) });
  // docs/34: the record's button opens the shared composer (a side sheet) with the record's client and documents.
  await panel.getByRole('button', { name: 'New message' }).click();
  const sheet = page.locator('[role=dialog][data-side=right]');
  await expect(sheet.locator('[data-composer]')).toBeVisible();
  if (!(await sheet.locator('[data-recipient]').count())) {
    await sheet.getByLabel('To', { exact: true }).fill('paz@hospital.example');
    await sheet.getByLabel('To', { exact: true }).press('Enter');
  }
  await sheet.getByLabel('Message').fill('Dear Paz, please find the quotation attached. (fictional e2e)');
  await sheet.locator('[data-attach-doc] input[type=checkbox]').first().check();
  // A draft never sends
  await sheet.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.locator('.toast-host', { hasText: 'Draft saved. Nothing was sent.' })).toBeVisible();
  await expect(panel.getByText('Draft · not sent')).toBeVisible();
  await sheet.getByRole('button', { name: 'Review and send…' }).click();
  await expect(sheet.locator('[data-send-summary]')).toContainText('It cannot be unsent');
  await sheet.getByRole('button', { name: 'Send now' }).click();
  await expect(page.locator('.toast-host', { hasText: 'Queued in the company outbox.' })).toBeVisible();
  await expect(panel.getByText(/Attached: QTN-/)).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/01-quotation-sent.png`, fullPage: true });

  // The client accepted by PO: recorded on their behalf, with the designated approver and evidence
  const form = page.locator('form', { has: page.getByRole('heading', { name: "Record the client's decision" }) });
  await expect(form.getByRole('button', { name: 'Record decision…' })).toBeDisabled();
  await form.getByLabel('Upload the PO, signed quotation or written approval').setInputFiles(PDF);
  await expect(form.getByText('Evidence uploaded to this revision.')).toBeVisible();
  const approver = form.getByLabel('Client contact');
  await approver.selectOption({ index: 1 });
  await form.getByLabel('PO number').fill('PO-E2E-0001');
  await form.getByRole('button', { name: 'Record decision…' }).click();
  await expect(form.getByRole('alertdialog')).toContainText('authorizes the work');
  await form.getByRole('button', { name: 'Yes, record it' }).click();
  await expect(okText(page, 'Client acceptance recorded')).toBeVisible();
  await expect(page.getByText(/Client decision:.*Paz Approver/)).toBeVisible();
  await page.goto(requestUrl);
  // The request's Jobs panel lists each job once (the lines link to them too).
  await expect(page.locator('[data-request-jobs]').getByRole('link', { name: /^JOB-/ })).toHaveCount(2);
  await signOut(page);
  expect(quotationUrl).toMatch(/quotations/);
});

test('service sheet signed on site → technical work → review → issue → sent → close (docs/28)', async ({ page }) => {
  await signIn(page, 'coord@provider.test');
  await page.goto('/jobs?queue=unassigned');
  await page.getByRole('link', { name: /^JOB-/ }).first().click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}$/);
  const jobUrl = page.url();
  // Preparation panel (docs/25 §1): the technician row opens the assignment dialog.
  await page.locator('[data-prep="technician"] [data-assign]').click();
  const assign = page.locator('#as-to');
  await assign.selectOption((await assign.locator('option', { hasText: 'Tomas' }).getAttribute('value'))!);
  await page.getByRole('button', { name: 'Assign', exact: true }).click();
  await expect(okText(page, 'Assigned')).toBeVisible();
  // docs/35: an on-site sheet needs a technician and a CONFIRMED visit. The coordinator plans both jobs of the request in
  // its workspace (opened from the job's context bar): bulk assign, then one visit today, confirmed on the provider schedule.
  const jobNumber = /JOB-\d{4}-\d{5}/.exec((await page.locator('h1').first().textContent())!)![0];
  await page.locator('[data-parent-request]').click();
  await page.getByLabel('Select every open job in Not on a visit yet').check();
  await page.locator('[data-bulk="assign"]').click();
  const sheet = page.locator('[data-plan-sheet]');
  const tech = sheet.getByLabel('Technician');
  await tech.selectOption((await tech.locator('option', { hasText: 'Tomas' }).getAttribute('value'))!);
  await page.locator('[data-plan-check]').click();
  await expect(sheet.locator('[data-plan-preview]')).toContainText('2 of 2 can take this');
  await page.locator('[data-plan-apply]').click();
  await expect(sheet.locator('[data-plan-results]')).toContainText('Assigned');
  await page.locator('footer').getByRole('button', { name: 'Close', exact: true }).click();
  await page.locator('[data-bulk="schedule"]').click();
  await sheet.getByLabel(/Confirm this visit now/).check();
  await page.locator('[data-plan-check]').click();
  await expect(sheet.locator('[data-plan-preview]')).toContainText('2 of 2 can take this');
  await page.locator('[data-plan-apply]').click();
  await expect(sheet.locator('[data-plan-results]')).toContainText('(confirmed)');
  await page.locator('footer').getByRole('button', { name: 'Close', exact: true }).click();
  const group = page.locator('[data-plan-group]').filter({ has: page.locator(`[data-plan-job="${jobNumber}"]`) }).first();
  await expect(group.locator('[data-visit-state]')).toHaveText('Confirmed');
  await page.goto(jobUrl);
  // Office, before the visit (docs/28, docs/31): the coordinator prepares and prints the paper service sheet.
  await page.getByRole('tab', { name: /Documents & (completion|closure)/ }).click();
  const prep = page.locator('section', { has: page.getByRole('heading', { name: /Service sheet \(signed on site\)|Signed Service Sheet/ }) });
  await prep.getByRole('button', { name: 'Prepare service sheet…' }).click();
  // docs/31: the other open job of the same request and visit is offered too (one paper for work done together); this
  // journey keeps its own paper, so the other job is left out.
  const thisJob = jobUrl.split('/').pop()!;
  await expect(prep.locator('[data-sheet-candidates] input:checked')).toHaveCount(2);
  for (const box of await prep.locator('[data-sheet-candidates] input:checked').all()) if ((await box.getAttribute('value')) !== thisJob) await box.uncheck();
  await prep.getByRole('button', { name: /Prepare sheet for 1 job/ }).click();
  await expect(prep.getByText('Service sheet prepared')).toBeVisible();
  await expect(prep.getByRole('link', { name: /^Print sheet SS-\S+ \(PDF\)$/ })).toBeVisible();
  await signOut(page);

  // Technician (docs/31): the job opens with what to do, the unit and Start work; no sheet to prepare or print.
  await signIn(page, 'tech1@provider.test');
  await page.goto(jobUrl);
  await expect(page.locator('[data-job-brief]')).toBeVisible();
  await expect(page.locator('[data-prepare-block]')).toHaveCount(0);
  // Technician (docs/21): the service checklist was attached by the office; the technician follows it.
  await expect(page.getByRole('heading', { name: 'Steps', exact: true })).toBeVisible();
  await expect(page.getByText('DEMO-CAL-IP v1').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Attach' })).toHaveCount(0);
  // Calibration: reference instruments are a step that can be done before starting.
  // The list of steps opens on request (one line of progress by default); it stays open for this job.
  await page.locator('[data-show-steps]').click();
  await page.locator('[data-step="instruments"]').click();
  // Instruments that do not fit (or cannot be used) are grouped behind a toggle (docs/24) and stay unselectable.
  await page.getByRole('button', { name: /Show instruments not suitable or not usable/ }).click();
  await expect(page.locator('[data-instrument="ESA-01"] input[type=checkbox]')).toBeDisabled();
  await page.locator('[data-instrument="IDA-01"] input[type=checkbox]').check();
  await expect(page.locator('[data-save-state]')).toHaveText(/^Saved /, { timeout: 10_000 });
  await page.getByRole('button', { name: 'All steps' }).click();
  await expect(page.locator('[data-step="instruments"]')).toHaveAttribute('data-state', 'done');
  await page.getByRole('button', { name: 'Start work' }).click();
  await expect(page.getByRole('heading', { name: 'Your steps' })).toBeVisible();
  // One step at a time.
  await page.locator('[data-step="checklist"]').click();
  for (const group of await page.locator('#wf-checklist').getByRole('radiogroup').all()) await group.getByRole('radio', { name: 'Pass' }).click();
  // Calibration (docs/24): measurement points with the measured quantity, its unit and the instrument per point.
  await page.getByRole('button', { name: 'Next: Measurement points' }).click();
  await page.getByRole('button', { name: 'Add measurement point' }).click();
  await page.getByLabel('Point 1 name').fill('Flow rate');
  await page.getByLabel('Measured quantity').selectOption('flow_rate');
  await page.locator('#m-0-unit').selectOption('mL/h');
  await page.locator('#m-0-nominal').fill('100');
  await page.getByLabel('Point 1 value').fill('99.5');
  await page.getByLabel('Point 1 as left').fill('99.5');
  await page.locator('#m-0-limit').fill('per approved method');
  // A reading starts unassessed (docs/16): nothing is preselected.
  await expect(page.getByText('· not assessed yet')).toBeVisible();
  await page.getByRole('radio', { name: 'Point 1: Pass' }).click();
  await page.getByRole('button', { name: 'Next: Findings and work' }).click();
  await page.getByLabel('Condition as received').fill('Unit operational');
  await page.getByRole('button', { name: 'All steps' }).click();
  // The signed sheet is a step of the work: the client representative signs; the technician uploads it before submitting.
  await page.locator('[data-step="sheet"]').click();
  const sh = page.locator('[data-work-sheet]');
  await sh.getByLabel('Upload the complete signed scan of this service sheet').setInputFiles(PDF);
  await expect(sh.getByText('Scan uploaded. Now record who signed.')).toBeVisible();
  await sh.getByLabel('Signed by').selectOption({ label: 'Remy Receiver · Biomedical Engineer' });
  await sh.getByLabel('Capacity as written').fill('Biomedical Engineer (fictional)');
  await expect(sh.locator('[data-backup-note]')).toHaveCount(0);
  await sh.getByRole('button', { name: 'Submit for review' }).click();
  await expect(sh.getByText('A different authorized person must review it')).toBeVisible();
  await expect(sh).toContainText(/Awaiting (Signed Service Sheet )?review/);
  await page.getByRole('button', { name: 'All steps' }).click();
  await page.locator('[data-step="finish"]').click();
  // The overall result is chosen explicitly; submit stays disabled until it is.
  await expect(page.getByRole('button', { name: 'Submit for technical review' })).toBeDisabled();
  await page.getByLabel('Overall result').selectOption('pass');
  await page.getByRole('button', { name: 'Submit for technical review' }).click();
  // After submitting, the technician sees the review state; the result itself is under Results.
  await expect(page.locator('[data-submission-state]')).toHaveText('Your part is done · waiting for technical review');
  await expect(page.locator('[data-lifecycle]')).toHaveAttribute('data-key', 'submitted');
  await page.getByRole('tab', { name: /^Results/ }).click();
  await expect(page.getByRole('heading', { name: /^Result version 1/ })).toBeVisible();
  // Submitted work leaves the active list; it is "your part done", not "closed".
  await page.goto('/jobs');
  await page.locator('details', { hasText: 'Submitted · your part done' }).locator('summary').click();
  await expect(page.locator('[data-life="submitted"]').first()).toContainText('Next: Technical reviewer');
  await signOut(page);

  // The Service manager reviews the signed sheet on its own, before the technical review (no forced order).
  await signIn(page, 'ops@provider.test');
  await page.goto(jobUrl);
  await page.getByRole('tab', { name: /Documents & (completion|closure)/ }).click();
  await expect(page.locator('[data-completion-state]')).toHaveAttribute('data-stage', 'for_review');
  const msh = page.locator('section', { has: page.getByRole('heading', { name: /Service sheet \(signed on site\)|Signed Service Sheet/ }) });
  const acceptSheet = msh.getByRole('button', { name: 'Accept signed sheet' });
  await msh.getByLabel('The scan shows the complete page (nothing cut off)').check();
  await msh.getByLabel(/The number on the scan is SS-/).check();
  await msh.getByLabel('A signature, printed name and date are present').check();
  await expect(acceptSheet).toBeDisabled(); // the jobs-and-equipment check is still open
  await msh.getByLabel(/The jobs and equipment are the ones listed/).check();
  await acceptSheet.click();
  await expect(msh.getByText(/Signed service sheet accepted|Signed Service Sheet review done: accepted/)).toBeVisible();
  await expect(page.locator('[data-completion-state]')).toHaveAttribute('data-stage', 'not_ready');
  await signOut(page);

  await signIn(page, 'reviewer@provider.test');
  await page.goto(jobUrl);
  await page.getByRole('button', { name: 'Approve result' }).click();
  await expect(okText(page, 'Approved')).toBeVisible();
  await signOut(page);
  await signIn(page, 'signatory@provider.test');
  await page.goto(jobUrl);
  await page.getByRole('button', { name: 'Issue document' }).click();
  await expect(okText(page, 'Document issued')).toBeVisible();
  await signOut(page);

  // Coordinator: the signed sheet is accepted; the issued certificate still has to reach the client (Messages).
  await signIn(page, 'coord@provider.test');
  await page.goto(jobUrl);
  await page.getByRole('tab', { name: /Documents & (completion|closure)/ }).click();
  await expect(page.locator('[data-completion-state]')).toHaveAttribute('data-stage', 'follow_up');
  await expect(page.getByText(/Open: Send CAL-\S+ Rev 0 to the client/)).toBeVisible();
  // Sending is the Messages workflow; here the draft and send go through the same API the page uses.
  const jobId = jobUrl.split('/').pop()!;
  const job = (await apiInPage(page, 'GET', `/api/v1/jobs/${jobId}`)).body;
  const draft = await apiInPage(page, 'POST', '/api/v1/correspondence', { request_id: job.job.request_id, to: ['requester@hospital-a.test'], subject: 'Calibration certificate (fictional)', body: 'Attached.', document_ids: job.documents.filter((x: any) => x.status === 'issued').map((x: any) => x.id) });
  expect(draft.status).toBe(201);
  expect((await apiInPage(page, 'POST', `/api/v1/correspondence/${draft.body.id}/send`)).status).toBe(200);
  // Queued is not sent: the outbox runs every 30 s (test sink, nothing leaves this computer).
  await expect.poll(async () => (await apiInPage(page, 'GET', `/api/v1/jobs/${jobId}`)).body.closure_gaps.length, { timeout: 75_000, intervals: [3_000] }).toBe(0);
  await signOut(page);

  // The Service manager closes: every obligation is met.
  await signIn(page, 'ops@provider.test');
  await page.goto(jobUrl);
  await page.getByRole('tab', { name: /Documents & (completion|closure)/ }).click();
  await expect(page.locator('[data-completion-state]')).toHaveAttribute('data-stage', 'ready_to_close');
  await page.screenshot({ path: `${SHOTS}/02-completion-accepted.png`, fullPage: true });
  await page.getByRole('button', { name: 'Close job', exact: true }).click();
  await expect(okText(page, 'Job closed')).toBeVisible();
  await expect(page.locator('[data-lifecycle]')).toHaveAttribute('data-key', 'closed');
});

test('public inquiry → inbox owner and next action → convert with an explicit client; training registration → desk', async ({ page }) => {
  // A visitor with no account sends a two-line quotation request from the PUBLIC website's landing page
  await page.goto(`${PUBLIC_URL}/`);
  await page.getByRole('banner').getByRole('link', { name: 'Request a quote' }).click();
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
  await page.getByLabel('Hospital, clinic or organization').fill('Hospital A (typed by visitor)');
  await page.getByLabel('Your name').fill('Ella Engineer');
  await page.getByLabel('Work e-mail').fill('ella@hospital-a.test');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Which equipment needs service?' })).toBeFocused();
  await page.getByLabel('Equipment for line 1').fill('Infusion pump');
  await page.getByLabel('Quantity for line 1').fill('2');
  await page.getByRole('button', { name: 'Add equipment line' }).click();
  await page.getByLabel('Service for line 2').selectOption('repair');
  await page.getByLabel('Equipment for line 2').fill('Suction machine');
  await page.getByLabel('Problem for line 2').fill('Weak suction');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('2 line(s), 3 unit(s)')).toBeVisible();
  await page.getByLabel(/may use these details/).check();
  await page.waitForTimeout(3500); // the form refuses submissions made faster than a person could type
  await page.getByRole('button', { name: 'Send inquiry' }).click();
  await expect(page.getByRole('heading', { name: 'Request received' })).toBeVisible();
  const reference = (await page.getByTestId('reference').textContent())!.trim();
  expect(reference).toMatch(/^INQ-/);

  expect(page.url().startsWith(PUBLIC_URL)).toBe(true);

  // Coordinator, in the STAFF application (another origin): inbox, owner and next action, then convert
  await signIn(page, 'coord@provider.test');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Inquiries & quotes' }).click();
  await page.getByRole('link', { name: reference }).click();
  await expect(page.getByText('Weak suction')).toBeVisible();
  await page.getByLabel('Owner').selectOption({ index: 1 });
  await page.getByLabel('Next action').fill('Call back to confirm model numbers');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(okText(page, 'Owner and next action saved')).toBeVisible();
  await expect(page.getByRole('heading', { name: /Internal notes and status/ })).toContainText('never e-mailed');
  await page.getByLabel('Verified client', { exact: true }).selectOption({ label: 'Hospital A (fictional)' });
  await page.getByLabel('Site', { exact: true }).selectOption({ label: 'Main Campus' });
  await page.getByLabel('Verification note').fill('Called Hospital A trunk line on file; BME head confirmed');
  await page.screenshot({ path: `${SHOTS}/03-inquiry-convert.png`, fullPage: true });
  await page.getByRole('button', { name: 'Convert to service request' }).click();
  await page.waitForURL(/\/requests\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('SR-');
  // The History section links the inquiry too; the first link is the one in the record header.
  await expect(page.getByRole('link', { name: reference }).first()).toBeVisible();
  await expect(page.getByText('Weak suction')).toBeVisible();
  await signOut(page);

  // Public training registration (no account): pending until the training desk confirms it
  await page.goto(`${PUBLIC_URL}/training`);
  const item = page.getByTestId('training-list').locator('li').first();
  await item.getByRole('link', { name: 'Details & register' }).click();
  await page.getByLabel('Your name').fill('Tina Trainee (fictional)');
  await page.locator('#t-ce').fill('tina.e2e@example.test');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel(/may use these details for this registration/).check();
  await page.waitForTimeout(3500);
  await page.getByRole('button', { name: 'Send registration' }).click();
  await expect(page.getByRole('heading', { name: 'Registration received' })).toBeVisible();
  const bookingRef = (await page.getByTestId('reference').textContent())!.trim();

  await signIn(page, 'coord@provider.test');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Training' }).click();
  await page.getByTestId('training-sessions').getByRole('link').first().click();
  await page.getByTestId('training-bookings').getByRole('button', { name: bookingRef }).click();
  await page.getByLabel('Confirm seat').check();
  await page.getByRole('button', { name: 'Save decision' }).click();
  await expect(okText(page, 'Saved. The registrant e-mail is in the outbox.')).toBeVisible(); // the toast repeats it (docs/29 §15)
  await expect(page.getByTestId('training-bookings').locator('tr', { hasText: bookingRef })).toContainText('confirmed');
  await page.screenshot({ path: `${SHOTS}/04-training-confirmed.png`, fullPage: true });
  await signOut(page);

  // Administrator: e-mail settings show the test sink outbox; secrets are never displayed
  await signIn(page, 'admin@provider.test');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Company e-mail' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Company e-mail & outbox');
  await expect(page.getByText('Not authorized', { exact: true })).toBeVisible();
  await expect(page.getByTestId('outbox')).toContainText(bookingRef);
});
