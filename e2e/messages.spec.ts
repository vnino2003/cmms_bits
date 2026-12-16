import { expect, test, type Page } from '@playwright/test';
import { apiInPage } from './urls';

/*
 * docs/34 Messages center, through the built UI, in DEMO mode (test sink): a templated message from a record,
 * a simulated client reply matched by In-Reply-To, a threaded reply, and an unmatched e-mail linked from the
 * Unassigned inbox. No real e-mail leaves the machine; all data is fictional.
 * Runs after journey.spec.ts (alphabetical, one worker): it uses the service requests that spec creates.
 */
const PASSWORD = 'E2e-Fictional-Pass-1';
const SHOTS = 'test-results/messages';

async function signIn(page: Page, email: string) {
  await page.goto('/staff/login');
  await page.getByLabel(/^(Work e-mail|Email)$/).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}
const toast = (page: Page, text: string | RegExp) => page.locator('.toast-host', { hasText: text });
const sheet = (page: Page) => page.locator('[role=dialog][data-side=right]');

test('Messages: compose from a template, simulated reply, threaded reply, unassigned e-mail linked', async ({ page }) => {
  test.setTimeout(180_000);
  await signIn(page, 'coord@provider.test');
  await page.goto('/messages');
  // Honest state: this is the demo, not a live Gmail connection.
  await expect(page.locator('[data-mailbox-state]')).toHaveAttribute('data-state', 'demo');
  await expect(page.locator('[data-mailbox-state]')).toContainText('Demo mode');

  // New message: choose the record, then write with a template.
  await page.locator('[data-new-message]').click();
  await sheet(page).locator('[data-record-picker] [role=option]').first().click();
  await expect(sheet(page).locator('[data-composer]')).toBeVisible();
  if (!(await sheet(page).locator('[data-recipient]').count())) {
    await sheet(page).getByLabel('To', { exact: true }).fill('frontdesk@hospital.example');
    await sheet(page).getByLabel('To', { exact: true }).press('Enter');
  }
  await sheet(page).getByLabel('Template').selectOption({ label: 'Follow-up' });
  await expect(sheet(page).getByLabel('Subject')).toHaveValue(/Following up on /);
  await expect(sheet(page).getByText('still has [bracketed] text')).toBeVisible();
  await sheet(page).getByLabel('Message').fill('Dear client, we are following up on the schedule for this request. (fictional e2e)');
  await page.screenshot({ path: `${SHOTS}/01-composer.png` });
  await sheet(page).getByRole('button', { name: 'Review and send…' }).click();
  await expect(sheet(page).locator('[data-send-summary]')).toContainText('not that the client received or read it');
  await sheet(page).getByRole('button', { name: 'Send now' }).click();
  await expect(toast(page, 'Queued in the company outbox.')).toBeVisible();

  // Sent folder: wait for the outbox (every 30 s on the server) to hand it to the test sink.
  await page.locator('[data-folder=sent]').click();
  const row = page.locator('[data-message-row^="Following up on"]').first();
  await row.click();
  const id = new URL(page.url()).searchParams.get('id')!;
  await expect.poll(async () => (await apiInPage(page, 'GET', `/api/v1/communications/${id}`)).body.status, { timeout: 75_000, intervals: [3000] }).toBe('sent');
  await page.reload();
  await expect(page.locator('[data-message-detail]')).toContainText('Accepted by the mail service');

  // Demo: the client replies; the reply is matched by In-Reply-To, not by the subject.
  await page.locator('[data-simulate-reply]').click();
  await page.getByLabel('Reply text').fill('Monday 9:00 works for us. We approve the quotation. (fictional demo reply)');
  await page.getByRole('button', { name: 'Receive reply' }).click();
  await expect(toast(page, 'Simulated reply received (demo)')).toBeVisible();
  await expect(page.locator('[data-match-note]')).toContainText('In-Reply-To');
  await expect(page.locator('[data-message-detail]')).toContainText('Simulated (demo)');
  await page.screenshot({ path: `${SHOTS}/02-reply-in-inbox.png` });

  // Reply from the center: a threaded draft in the same conversation.
  await page.locator('[data-reply]').click();
  await expect(sheet(page)).toContainText('Reply');
  await expect(sheet(page).getByLabel('Subject')).toHaveValue(/^Re: /);
  await sheet(page).getByText('Close', { exact: true }).click();

  // Unassigned: a new e-mail with no identifiers waits to be linked by staff.
  await page.locator('[data-folder=unassigned]').click();
  await page.getByRole('button', { name: 'Simulate a new client e-mail (demo)' }).click();
  await page.getByPlaceholder(/Subject/).fill('Question about our biomedical equipment');
  await page.getByPlaceholder('Message', { exact: true }).fill('Can you also check our defibrillator? (fictional)');
  await page.getByRole('button', { name: 'Receive' }).click();
  await expect(page.locator('[data-message-detail]')).toContainText('Not linked to a record');
  await page.locator('[data-link]').click();
  await page.locator('[data-record-picker] [role=option]').first().click();
  await page.getByRole('button', { name: 'Link message' }).click();
  await expect(toast(page, 'Linked.')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/03-linked.png` });

  // Phone layout: one column at a time.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/messages?folder=all');
  await expect(page.locator('[data-message-search]')).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/04-mobile-list.png` });
});
