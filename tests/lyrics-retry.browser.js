async page => {
  // Exercise the real lyric view with controlled failures and virtual time.
  const base = page.url().split('/').slice(0, 3).join('/');
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const errors = [], results = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/app.js?*', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.clock.install({ time: new Date('2026-10-18T12:00:00Z') });
  await page.clock.pauseAt(new Date('2026-10-18T12:00:01Z'));
  let calls = [], replies = [], held = [];
  await page.route('**/music/lyrics/**', async route => {
    calls.push(route.request().url());
    const reply = replies.shift() || { json: { lyric: '[00:00]恢复歌词' } };
    if (reply.hold) {
      await new Promise(resolve => held.push(resolve));
      await route.fulfill({ json: { lyric: '[00:00]旧歌曲歌词' } }).catch(() => {});
    } else if (reply.network) await route.abort('failed');
    else await route.fulfill(reply);
  });
  const settle = async predicate => {
    for (let i = 0; i < 100; i++) {
      if (await predicate()) return;
      await page.waitForTimeout(20);
    }
    throw new Error(`Lyric state did not settle: ${await page.locator('#lyrics-status').textContent()}; calls=${calls.length}, remaining=${replies.length}, completed=${results.join(' | ')}`);
  };
  const status = text => settle(async () => (await page.locator('#lyrics-status').textContent()).includes(text));
  const reset = async responses => {
    held.splice(0).forEach(resolve => resolve());
    calls = []; replies = [...responses];
    await page.goto(base);
    await page.evaluate(async () => {
      const { createLyricsExperience } = await import('/lyrics.js');
      const song = id => ({ kind: 'song', title: id, source: 'netease', url: `/music/s/netease/${id}.mp3` });
      let current = song('one');
      const view = createLyricsExperience({ audio: document.querySelector('#audio'), state: () => current, seek() {}, demo: false });
      window.lyricHarness = {
        view,
        next(id) { current = id ? song(id) : null; view.render(); },
        resume() { view.resume(); view.render(); }
      };
    });
  };
  const advance = ms => page.clock.fastForward(ms);
  const restored = () => status('同步歌词');
  const failure = { status: 502, json: { detail: { status: 'temporary' } } };

  await reset([failure, failure, failure, failure, { json: { lyric: '[00:00]恢复歌词' } }]);
  await status('10 秒后自动重试');
  await page.locator('#lyrics-retry').evaluate(button => { for (let i = 0; i < 8; i++) button.click(); });
  check(calls.length === 1, 'repeated retry clicks cannot bypass an active cooldown');
  for (const [delay, next] of [[10, 20], [20, 40], [40, 60]]) {
    const before = calls.length;
    await advance(delay * 1000 - 1);
    check(calls.length === before, 'no request before backoff expires');
    await advance(1); await status(`${next} 秒后自动重试`);
    check(calls.length === before + 1, 'one retry per deadline');
  }
  await advance(60000); await restored();
  check(await page.locator('#lyrics-retry').evaluate(button => button.hidden), 'successful recovery clears failure controls');
  await advance(120000);
  check(calls.length === 5, 'successful lyrics stop retrying');
  results.push('502 recovery, 10/20/40/60-second backoff, no early or duplicate retry');

  for (const response of [{ network: true }, { contentType: 'application/json', body: 'broken json' }, { json: {} }, { status: 408 }]) {
    await reset([response]); await status('10 秒后自动重试');
    await advance(10000); await restored();
    check(calls.length === 2, 'transient failure recovers automatically');
  }
  results.push('network failure, malformed JSON, invalid payload, HTTP 408');

  await reset([{ hold: true }]);
  await settle(() => calls.length === 1);
  await advance(18000); await status('歌词请求超时');
  await advance(10000); await restored();
  held.splice(0).forEach(resolve => resolve());
  check(calls.length === 2, 'timed-out request retries once');
  results.push('18-second request timeout and automatic recovery');

  await reset([{ status: 429, headers: { 'Retry-After': '640' }, json: { detail: { retry_after: 640 } } }]);
  await status('640 秒后自动重试');
  await advance(100000);
  await page.evaluate(() => window.lyricHarness.view.suspend());
  await advance(200000);
  check(calls.length === 1, 'pause cancels retry activity');
  await page.evaluate(() => window.lyricHarness.resume());
  await status('340 秒后自动重试');
  await advance(339999);
  check(calls.length === 1, 'resume preserves the original cooldown deadline');
  await advance(1); await restored();
  results.push('640-second quota cooldown, pause/resume without early request');

  await reset([{ ...failure, headers: { 'Retry-After': '137' } }]);
  await status('137 秒后自动重试');
  await advance(136999);
  check(calls.length === 1, '503/502 server Retry-After is respected');
  await advance(1); await restored();
  results.push('server cooldown on temporary errors');

  await reset([failure]); await status('10 秒后自动重试');
  await page.evaluate(() => window.lyricHarness.next('two')); await restored();
  await advance(60000);
  check(calls.length === 2 && calls[1].includes('/two.json'), 'track switch cancels the old retry');
  await reset([{ hold: true }]); await settle(() => calls.length === 1);
  await page.evaluate(() => window.lyricHarness.next('two')); await restored();
  held.splice(0).forEach(resolve => resolve());
  await page.waitForTimeout(50);
  check((await page.locator('#lyrics-lines').textContent()).includes('恢复歌词'), 'late old lyrics cannot replace the new song');
  await reset([failure]); await status('10 秒后自动重试');
  await page.evaluate(() => { window.lyricHarness.view.suspend(); window.lyricHarness.next(null); });
  await advance(60000);
  check(calls.length === 1, 'stop cancels retries');
  results.push('track switch, late response, stop cancellation');

  for (const response of [{ json: { lyric: '' } }, { status: 404 }, { status: 451 }]) {
    await reset([response]);
    await settle(() => page.locator('#lyrics-retry').evaluate(button => !button.hidden));
    await advance(120000);
    check(calls.length === 1, 'confirmed missing lyrics and permanent errors do not loop');
    await page.locator('#lyrics-retry').evaluate(button => button.click()); await restored();
  }
  results.push('empty lyrics and permanent errors remain manually retryable');
  check(errors.length === 0, `page errors: ${errors.join('; ')}`);
  await page.clock.resume();
  return { results, pageErrors: errors };
}
