import { test, expect } from '@playwright/test';

test('a new user is guided through a first analysis and can reopen the guide', async ({ page }) => {
  test.setTimeout(150_000);
  const name = `e2e_user_${Date.now()}_g`;
  await page.goto('/register');
  await page.getByLabel('Nama Pengguna').fill(name);
  await page.getByLabel('Email').fill(`${name}@example.com`);
  await page.getByLabel('Kata Sandi', { exact: true }).fill('TestPass123');
  await page.getByLabel('Konfirmasi Kata Sandi').fill('TestPass123');
  await page.getByRole('button', { name: /Buat Akun/ }).click();
  await page.waitForURL('**/analysis');

  const guide = page.getByRole('region', { name: 'Panduan', exact: true });
  const expectStep = async (title: string) => {
    await expect(guide.getByRole('heading')).toHaveText(title, { timeout: 90_000 });
    await expect(page.locator('.guide-highlight')).toBeVisible();
  };

  // Akun kosong: bagian hasil menjelaskan apa yang harus dilakukan dulu
  await expectStep('Pilih sumber data');
  await guide.getByRole('button', { name: 'Baca hasil' }).click();
  await guide.getByRole('button', { name: 'Lanjut' }).click();
  await expect(guide.getByRole('alert')).toContainText('Belum ada analisis');

  await guide.getByRole('button', { name: 'Analisis pertama' }).click();
  await expectStep('Pilih sumber data');
  await guide.getByRole('button', { name: 'Lanjut' }).click();
  for (const title of ['Isi data contoh', 'Unggah', 'Buka sesinya', 'Bersihkan data', 'Pilih cara melabeli', 'Labeli otomatis', 'Latih dan prediksi']) {
    await expectStep(title);
    await guide.getByRole('button', { name: 'Lakukan' }).click();
  }
  await expectStep('Hasilnya jadi');

  for (const title of [
    'Riwayat analisis', 'Ringkasan sentimen', 'Grafik', 'Kata yang sering muncul', 'Statistik', 'Pasangan kata',
    'Seberapa baik modelnya', 'Dibandingkan dengan model lain', 'Diperiksa oleh manusia',
    'Hubungkan akun X', 'Crawler', 'Data latih'
  ]) {
    await guide.getByRole('button', { name: 'Lanjut' }).click();
    await expectStep(title);
  }
  await guide.getByRole('button', { name: 'Selesai' }).click();

  // Tidak muncul lagi setelah dimuat ulang, tetapi bisa dibuka dari menu akun
  await page.reload();
  await expect(page.getByRole('button', { name })).toBeVisible();
  await expect(guide).toBeHidden();
  await page.getByRole('button', { name }).click();
  await page.getByRole('button', { name: 'Panduan' }).click();
  await expectStep('Pilih sumber data');
});
