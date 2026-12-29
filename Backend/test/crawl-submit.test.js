const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (path, exports) => {
  const id = require.resolve(path);
  require.cache[id] = { id, filename: id, loaded: true, exports };
};

const enqueued = [];
stub('bull', class { add(_, { jobId }) { enqueued.push(jobId); return Promise.resolve(); } });

let saved, waiting, failAtInsert;
const conn = {
  async beginTransaction() { this.pending = []; },
  async commit() { saved.push(...this.pending); },
  async rollback() { this.pending = []; },
  release() {},
  async execute(sql, params) {
    if (sql.includes('batchId')) return [saved.filter((job) => job.batchId === params[1])];
    if (sql.includes('COUNT(*)')) return [[{ total: waiting, mine: waiting }]];
    if (sql.includes('INSERT INTO crawler_jobs')) {
      if (this.pending.length + 1 === failAtInsert) throw new Error('koneksi database putus');
      this.pending.push({ job_id: params[0], batchId: JSON.parse(params[4]).batchId });
    }
    return [[]];
  }
};
stub('../config/mysql-database', { getDb: () => ({ getConnection: async () => conn }) });
const { submitCrawlJobs } = require('../utils/job-queue');

const months = (n) => Array.from({ length: n }, () => ({ sinceDate: '2025-01-01', untilDate: '2025-01-31' }));
const submit = (n, batchId) => submitCrawlJobs(1, 'uji', 100, { ranges: months(n), collectionId: 'c', batchId });

test.beforeEach(() => { saved = []; waiting = 0; failAtInsert = 0; enqueued.length = 0; });

test('a seven-year range is accepted in one request', async () => {
  const { jobIds, created } = await submit(84, 'batch-0001');
  assert.equal(created, true);
  assert.equal(saved.length, 84);
  assert.deepEqual(enqueued, jobIds);
});

test('resending the same batch returns the same jobs without duplicates', async () => {
  const first = await submit(3, 'batch-0001');
  const second = await submit(3, 'batch-0001');
  assert.deepEqual(second, { jobIds: first.jobIds, created: false });
  assert.equal(enqueued.length, 3);
});

test('a failure halfway leaves no jobs behind', async () => {
  failAtInsert = 5;
  await assert.rejects(submit(10, 'batch-0001'), /koneksi database putus/);
  assert.equal(saved.length + enqueued.length, 0);
});

test('a range over the limit is refused whole', async () => {
  waiting = 100;
  await assert.rejects(submit(30, 'batch-0001'), { code: 'TOO_MANY_JOBS' });
  assert.equal(saved.length + enqueued.length, 0);
});
