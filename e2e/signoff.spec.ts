import { expect, test, type Page } from '@playwright/test';

/*
 * docs/35: the standalone Service completion and Receipt sets pages are gone. Their work lives on Jobs
 * (Sign-off & closure), Equipment intake & return (Signed return form), Issued documents (To send / hand over)
 * and each job's Documents & closure tab (docs/34). Old links still land on the right place.
 * Runs after journey.spec.ts (alphabetical, one worker), which leaves reviewed and closed jobs behind. Fictional data.
 */
const PASSWORD = 'E2e-Fictional-Pass-1';
const SHOTS = 'test-results/signoff';

async function signIn(page: Page, email: string) {
  await page.goto('/staff/login');
  await page.getByLabel(/^(Work e-mail|Email)$/).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible();
}

test('sign-off & closure on Jobs, return acknowledgment on intake, old pages redirect', async ({ page }) => {
  // Service manager: no standalone pages in the menu; the shortcut opens the Jobs queue.
  await signIn(page, 'ops@provider.test');
  const nav = page.locator('nav').filter({ hasText: 'Jobs' }).first();
  await expect(nav.getByRole('link', { name: 'Service completion' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Receipt sets' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Sign-off & closure' }).first().click();
  await expect(page).toHaveURL(/\/jobs\?.*queue=completion/);
  await expect(page.locator('[data-completion-queue]')).toBeVisible();
  await expect(page.locator('[data-stage-chip=ready_to_close]')).toBeVisible();
  await page.locator('[data-stage-chip=open]').click();
  await expect(page).toHaveURL(/stage=open/);
  await page.screenshot({ path: `${SHOTS}/01-jobs-signoff.png`, fullPage: true });

  // Old addresses (bookmarks, notifications already sent) land where the work is now.
  await page.goto('/completion?stage=for_review');
  await expect(page).toHaveURL(/\/jobs\?.*queue=completion.*stage=for_review|\/jobs\?.*stage=for_review.*queue=completion/);
  await expect(page.locator('[data-completion-queue]')).toBeVisible();
  await page.goto('/receipts?set_kind=unit_return');
  await expect(page).toHaveURL(/\/intake\?state=acknowledge/);
  await expect(page.getByRole('tab', { name: /Signed return form/ })).toHaveAttribute('aria-selected', 'true');
  await page.goto('/receipts?set_kind=documents');
  await expect(page).toHaveURL(/\/documents\?status=to_deliver/);

  // docs/34: a job's Documents & closure tab names the real obligations; optional receipts are not shown as outstanding.
  await page.goto('/jobs?queue=all');
  await page.getByRole('link', { name: /^JOB-/ }).first().click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}/);
  await page.getByRole('tab', { name: /Documents & closure/ }).click();
  await expect(page.locator('[data-documents-tab]')).not.toContainText(/Completion form|Completion check|Client acknowledgments|Receipt sets/);

  // Coordinator: the delivery shortcut opens Issued documents on the To send queue; phone layout keeps the queue usable.
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await signIn(page, 'coord@provider.test');
  await page.getByRole('link', { name: 'Documents to send' }).first().click();
  await expect(page).toHaveURL(/\/documents\?status=to_deliver/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/jobs?queue=completion');
  await expect(page.locator('[data-completion-queue]')).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: `${SHOTS}/02-mobile-signoff.png`, fullPage: true });
  await page.goto('/intake?state=acknowledge');
  await expect(page.getByRole('tab', { name: /Signed return form/ })).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: `${SHOTS}/03-mobile-return-ack.png`, fullPage: true });
});
