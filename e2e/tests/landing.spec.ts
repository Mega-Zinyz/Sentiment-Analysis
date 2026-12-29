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

test('the demo guide walks a visitor through the whole app', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await page.getByRole('button', { name: 'Coba Demo' }).click();

  const guide = page.getByRole('region', { name: 'Panduan demo' });
  const next = guide.getByRole('button', { name: 'Lanjut' });
  const highlighted = page.locator('.guide-highlight');
  const expectStep = async (title: string) => {
    await expect(guide.getByRole('heading')).toHaveText(title, { timeout: 60_000 });
    await expect(highlighted).toBeVisible();
  };

  // Bagian 1: membaca hasil yang sudah ada
  const results = [
    'Riwayat analisis', 'Ringkasan sentimen', 'Grafik', 'Kata yang sering muncul', 'Statistik', 'Pasangan kata',
    'Seberapa baik modelnya', 'Dibandingkan dengan model lain', 'Diperiksa oleh manusia'
  ];
  for (const title of results) {
    await expectStep(title);
    await next.click();
  }

  // Bagian 2: analisis baru dari data contoh; panduan maju sendiri setelah tiap proses selesai
  await expectStep('Pilih sumber data');
  await next.click();
  const tasks = [
    'Isi data contoh', 'Unggah', 'Buka sesinya', 'Bersihkan data',
    'Pilih cara melabeli', 'Labeli otomatis', 'Latih dan prediksi'
  ];
  for (const title of tasks) {
    await expectStep(title);
    await guide.getByRole('button', { name: 'Lakukan' }).click();
  }
  await expectStep('Hasilnya jadi');
  await next.click();

  // Bagian 3: fitur lain
  await expectStep('Crawler');
  await next.click();
  await expectStep('Data latih');
  await guide.getByRole('button', { name: 'Selesai' }).click();
  await expect(guide).toHaveCount(0);
  await expect(highlighted).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Panduan demo' })).toBeVisible();
});
