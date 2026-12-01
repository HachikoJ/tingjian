// One next programme per listening session. A late response never revives a cancelled job.
export function createProgrammePreloader(load, now = Date.now) {
  let entry = null;
  function cancel({ keepReady = false } = {}) {
    if (keepReady && entry?.status === 'ready') {
      // The foreground may have cancelled its preparation announcement after
      // the network job completed. Keep the data with a fresh consumer token.
      if (entry.controller.signal.aborted) entry.controller = new AbortController();
      return;
    }
    entry?.controller.abort();
    entry = null;
  }
  function get(key) {
    if (entry && (entry.key !== key || entry.status === 'ready' && now() - entry.readyAt >= 15 * 60 * 1000)) cancel();
    return entry;
  }
  function start(key, body) {
    const existing = get(key);
    if (existing?.status === 'loading' || existing?.status === 'ready') return existing;
    if (existing?.status === 'failed' && existing.retryAt > now()) return existing;
    const job = { key, prefetch: body.prefetch === true, controller: new AbortController(), status: 'loading', data: null, error: null, retryAt: 0 };
    entry = job;
    job.promise = Promise.resolve().then(() => load(body, job.controller)).then(data => {
      if (entry !== job || job.controller.signal.aborted) throw new DOMException('Cancelled programme', 'AbortError');
      job.data = data; job.status = 'ready'; job.readyAt = now();
      return data;
    }).catch(error => {
      if (entry === job && (!job.controller.signal.aborted || job.controller.signal.reason === 'timeout')) {
        job.status = 'failed'; job.error = error;
        const retry = Number(error.retry_after);
        job.retryAt = now() + (retry > 0 && Number.isFinite(retry) ? Math.max(1000, retry * 1000) : 15000);
      }
      throw error;
    });
    // Background work may finish before a foreground consumer attaches.
    job.promise.catch(() => {});
    return job;
  }
  function take(key) {
    const job = get(key);
    if (job?.status !== 'ready') return null;
    entry = null;
    return job.data;
  }
  return { get, start, take, cancel };
}
