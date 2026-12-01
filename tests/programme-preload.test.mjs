import test from 'node:test';
import assert from 'node:assert/strict';
import { createProgrammePreloader } from '../backend/static/programme-preload.js';

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

test('background and foreground share one job and consume its result once', async () => {
  const pending = deferred(); let calls = 0;
  const buffer = createProgrammePreloader(() => { calls++; return pending.promise; });
  const first = buffer.start('theme', { prefetch: true });
  assert.equal(buffer.start('theme', { prefetch: false }), first);
  await Promise.resolve(); assert.equal(calls, 1);
  pending.resolve({ items: ['song'] }); await first.promise;
  assert.deepEqual(buffer.take('theme'), { items: ['song'] });
  assert.equal(buffer.take('theme'), null);
});

test('late success after cancellation or changed preferences cannot replace the next job', async () => {
  const first = deferred(), second = deferred(); let calls = 0;
  const buffer = createProgrammePreloader(() => (++calls === 1 ? first : second).promise);
  const old = buffer.start('old', {}); await Promise.resolve();
  const fresh = buffer.start('new', {}); await Promise.resolve();
  assert.equal(old.controller.signal.aborted, true);
  second.resolve('new programme'); await fresh.promise;
  first.resolve('old programme'); await assert.rejects(old.promise, { name: 'AbortError' });
  assert.equal(buffer.take('new'), 'new programme');
});

test('server retry_after survives repeated checks without another request', async () => {
  let time = 0, calls = 0;
  const error = Object.assign(new Error('limited'), { status: 'limited', retry_after: 640 });
  const buffer = createProgrammePreloader(() => { calls++; throw error; }, () => time);
  const failed = buffer.start('theme', {}); await assert.rejects(failed.promise);
  time = 639999;
  assert.equal(buffer.start('theme', {}), failed); assert.equal(calls, 1);
  time = 640000;
  assert.notEqual(buffer.start('theme', {}), failed);
  await assert.rejects(buffer.get('theme').promise); assert.equal(calls, 2);
});

test('pause cancels in-flight work but retains a prepared programme for resume', async () => {
  const pending = deferred();
  const buffer = createProgrammePreloader(() => pending.promise);
  const job = buffer.start('theme', {}); await Promise.resolve();
  buffer.cancel({ keepReady: true });
  pending.resolve('late'); await assert.rejects(job.promise, { name: 'AbortError' });
  assert.equal(buffer.get('theme'), null);
  const ready = buffer.start('theme', {}); await ready.promise;
  buffer.cancel({ keepReady: true }); assert.equal(buffer.take('theme'), 'late');
});

test('short server cooldowns resume when due without an extra client delay', async () => {
  let time = 0, calls = 0;
  const buffer = createProgrammePreloader(() => {
    calls++;
    throw Object.assign(new Error('limited'), { retry_after: 2 });
  }, () => time);
  const first = buffer.start('theme', {}); await assert.rejects(first.promise);
  time = 1999; assert.equal(buffer.start('theme', {}), first);
  time = 2000;
  const second = buffer.start('theme', {}); await assert.rejects(second.promise);
  assert.equal(calls, 2);
});

test('prepared programmes expire and explicit stop clears ready work', async () => {
  let time = 0;
  const buffer = createProgrammePreloader(async () => 'programme', () => time);
  await buffer.start('theme', {}).promise;
  time = 15 * 60 * 1000; assert.equal(buffer.take('theme'), null);
  await buffer.start('theme', {}).promise;
  buffer.cancel(); assert.equal(buffer.take('theme'), null);
});

test('pause after data arrives renews the ready consumer token', async () => {
  const buffer = createProgrammePreloader(async () => 'programme');
  const ready = buffer.start('theme', {}); await ready.promise;
  ready.controller.abort(); buffer.cancel({ keepReady: true });
  assert.equal(buffer.get('theme').controller.signal.aborted, false);
  assert.equal(buffer.take('theme'), 'programme');
});

test('network timeout becomes a retryable failure rather than a stuck loading job', async () => {
  const buffer = createProgrammePreloader(async (_, controller) => {
    controller.abort('timeout'); throw new Error('timeout');
  });
  const job = buffer.start('theme', {}); await assert.rejects(job.promise);
  assert.equal(buffer.get('theme').status, 'failed');
  assert.ok(job.retryAt > Date.now());
});
