import { test, expect } from '@playwright/test';

test.describe('Landing page', () => {
  test('a visitor sees the project first, not a login form', async ({ page }) => {
    await page.goto('/');

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByLabel('Kata Sandi')).toHaveCount(0);
  });

  test('the demo opens with a finished analysis, without registering', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Coba Demo' }).click();

    await page.waitForURL('**/analysis-history');
    await expect(page.getByRole('heading', { name: 'Indonesia Emas 2045' })).toBeVisible();

    // A signed-in user goes straight to the app
    await page.goto('/');
    await page.waitForURL('**/analysis');
  });
});
