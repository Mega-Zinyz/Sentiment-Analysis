/**
 * Satu pintu untuk menjalankan skrip Python.
 * Dipakai oleh analisis sentimen, insight, dan evaluasi kamus kata.
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

const BATCH_SCRIPT = path.join(__dirname, '..', 'python', 'sentiment_analysis_batch.py');

// PYTHON_PATH menimpa bawaan, misalnya untuk virtualenv di Windows.
const pythonPath = process.env.PYTHON_PATH || (os.platform() === 'win32' ? 'python' : 'python3');

// Python gagal membaca environment yang berisi karakter non-ASCII pada sebagian locale.
function getPythonEnv() {
  const env = Object.fromEntries(
    Object.entries(process.env).map(([key, value]) => [key, value.replace(/[^\x00-\x7F]/g, '')])
  );
  return {
    ...env,
    PYTHONIOENCODING: 'utf-8',
    PYTHONUNBUFFERED: '1',
    LC_ALL: 'en_US.UTF-8',
    LANG: 'en_US.UTF-8'
  };
}

function runScript(args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonPath, args, { env: getPythonEnv(), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);

    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error(`Python melewati batas waktu ${timeoutMs / 1000} detik`));
      if (code !== 0) return reject(new Error(stderr.trim() || `Python berhenti dengan kode ${code}`));
      resolve();
    });
  });
}

/**
 * Latih dan evaluasi model, lalu prediksi `texts`.
 * Berjalan asinkron supaya server tetap melayani request lain.
 * @param {{text: string, label: string}[]} trainingData
 */
async function runBatchAnalysis(trainingData, { texts = [], testSplit = 0.2, timeoutMs = 120000 } = {}) {
  const base = path.join(os.tmpdir(), `sentiment_${crypto.randomUUID()}`);
  const files = { train: `${base}_train.json`, predict: `${base}_predict.json`, output: `${base}_output.json` };

  try {
    await fs.writeFile(files.train, JSON.stringify(trainingData));
    await fs.writeFile(files.predict, JSON.stringify(texts));
    await runScript([
      BATCH_SCRIPT,
      '--train-file', files.train,
      '--predict-file', files.predict,
      '--output-file', files.output,
      '--test-split', String(testSplit)
    ], timeoutMs);

    const output = JSON.parse(await fs.readFile(files.output, 'utf-8'));
    return {
      predictions: output.predictions || [],
      trainingMetrics: output.training_metrics || null,
      testMetrics: output.test_metrics || null,                 // ComplementNB (utama)
      baselineTestMetrics: output.baseline_test_metrics || null // MultinomialNB (pembanding)
    };
  } finally {
    await Promise.all(Object.values(files).map((file) => fs.rm(file, { force: true })));
  }
}

module.exports = { pythonPath, getPythonEnv, runBatchAnalysis };
