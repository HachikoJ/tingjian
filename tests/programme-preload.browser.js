async page => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const check = (ok, message) => { if (!ok) throw new Error(message); };
  const errors = [], results = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    const realNow = Date.now;
    window.testNow = 0;
    Date.now = () => realNow() + window.testNow;
    window.plays = []; window.aborts = [];
    window.holdAnnouncement = false;
    const fetch = window.fetch;
    window.fetch = (url, options = {}) => {
      options.signal?.addEventListener('abort', () => window.aborts.push({ url: String(url), body: options.body }), { once: true });
      return fetch(url, options);
    };
    const media = HTMLMediaElement.prototype;
    Object.defineProperty(media, 'paused', { get() { return this._paused !== false; } });
    Object.defineProperty(media, 'duration', { get() { return 180; } });
    Object.defineProperty(media, 'currentTime', { get() { return this._time || 0; }, set(value) { this._time = value; } });
    const src = Object.getOwnPropertyDescriptor(media, 'src');
    Object.defineProperty(media, 'src', { get() { return src.get.call(this); }, set(value) { src.set.call(this, value); this._paused = true; } });
    media.pause = function () { this._paused = true; this.dispatchEvent(new Event('pause')); };
    media.load = function () { this._time = 0; };
    media.play = function () {
      const url = this.src;
      this._paused = false; window.plays.push(url);
      queueMicrotask(() => { this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('playing')); });
      if (url.includes('/announcement/') && !window.holdAnnouncement || url.includes('/cooldown/')) {
        setTimeout(() => { if (this.src === url && !this.paused) this.dispatchEvent(new Event('ended')); }, 150);
      }
      return Promise.resolve();
    };
  });
  const base = 'http://127.0.0.1:8131';
  const fixture = await (await page.request.get(`${base}/assets/demo-chimes.wav`)).body();
  let initial = [], next = [], calls = [], held = [], hold = false, failure = null;
  const song = id => ({ kind: 'song', title: id, source: 'netease', id, url: `/music/s/netease/${id}.mp3` });
  await page.route('**/api/show', async route => {
    const body = route.request().postDataJSON();
    const ids = [...(body.prefetch ? next : initial)], fail = body.prefetch ? failure : null;
    calls.push(body);
    if (body.prefetch && hold) await new Promise(resolve => held.push(resolve));
    await route.fulfill(fail
      ? { status: 429, headers: { 'Retry-After': '640' }, json: { detail: { status: 'limited', retry_after: 640 } } }
      : { json: { meta: { theme: body.theme }, items: ids.map(song) } }).catch(() => {});
  });
  await page.route('**/api/playback/availability', route => route.fulfill({ json: { status: 'ready', remaining: 45, retry_after: 0 } }));
  await page.route('**/api/playback/announcement/**', route => route.fulfill({ contentType: 'audio/wav', body: fixture }));
  await page.route('**/api/playback/cooldown/**', route => route.fulfill(route.request().url().endsWith('.json')
    ? { json: { items: [{ id: 'mood1', title: '准备期间的陪伴', text: '聊一会儿', period: 'any', url: '/api/playback/cooldown/v1-test/mood1.mp3' }] } }
    : { contentType: 'audio/wav', body: fixture }));
  await page.route('**/api/visits', route => route.fulfill({ json: { today: 1, total: 1 } }));
  await page.route('**/music/lyrics/**', route => route.fulfill({ json: { lyric: '[00:00]测试歌词' } }));
  await page.route('**/music/s/**', route => route.fulfill({ contentType: 'audio/wav', body: fixture }));
  const release = () => { const pending = held; held = []; pending.forEach(done => done()); };
  const reset = async (ids, options = {}) => {
    release(); hold = options.hold || false; failure = options.failure || null;
    initial = ids; next = ['next-a', 'next-b', 'next-c']; calls = [];
    await page.goto(base);
    await page.evaluate(() => { document.querySelector('#auto').checked = true; });
    await page.locator('#generate').click();
    await page.waitForFunction(id => document.querySelector('#audio').src.includes(`/${id}.mp3`) && !document.querySelector('#audio').paused, ids[0]);
  };
  const backgroundCalls = () => calls.filter(body => body.prefetch).length;
  const playing = id => page.waitForFunction(value => document.querySelector('#audio').src.includes(`/${value}.mp3`) && !document.querySelector('#audio').paused, id);
  const tick = () => page.locator('#audio').dispatchEvent('timeupdate');
  const jump = async i => {
    await page.locator('a[href="#queue-section"]').click();
    await page.locator('#queue button').nth(i).click();
  };
  const end = () => page.locator('#audio').dispatchEvent('ended');
  const stop = () => page.locator('#stop').click();

  // A background request never changes the current audio or disables its controls.
  await reset(['one', 'two', 'three', 'four', 'five', 'six'], { hold: true });
  check(backgroundCalls() === 0, 'long programmes do not prefetch at the start');
  await jump(4); await playing('five');
  await page.waitForFunction(() => window.performance.getEntriesByType('resource').length > 0);
  await page.waitForTimeout(100);
  check(backgroundCalls() === 1 && !await page.locator('#generate').isDisabled(), 'only one background job leaves controls usable');
  check(await page.locator('#notice').isHidden(), 'background work has no waiting notice');
  await page.locator('#next').evaluate(button => { for (let i = 0; i < 8; i++) button.click(); document.querySelector('#audio').dispatchEvent(new Event('ended')); });
  await playing('six');
  check(backgroundCalls() === 1, 'rapid next and a stale ended event advance once');
  await page.waitForTimeout(200); await end();
  await page.waitForFunction(() => !document.querySelector('#cancel-generate').hidden);
  check(calls.length === 2, 'reaching the end joins the existing prefetch');
  await page.waitForTimeout(250);
  check(!await page.evaluate(() => window.plays.some(url => url.includes('/cooldown/'))), 'slow generation does not loop spoken companionship');
  release(); await playing('next-a');
  check(calls.length === 2 && await page.locator('#notice').isHidden(), 'the pending programme is consumed once and clears preparation');
  check(initial.every(title => calls[1].exclude.includes(title)), 'prefetch excludes the entire current programme');
  results.push('rapid next, stale ended, pending handoff, nonblocking background, waiting audio');

  // A ready buffer survives pause/resume and needs no extra generation or announcement.
  await reset(['one', 'two', 'three']);
  await jump(1); await playing('two'); await page.waitForTimeout(150);
  check(backgroundCalls() === 1, 'penultimate song prepares the next programme');
  await page.locator('#play').click();
  check(!(await page.locator('#audio').getAttribute('src')), 'pause releases current audio');
  await page.locator('#play').click(); await playing('two');
  check(backgroundCalls() === 1, 'resume retains an already prepared programme');
  const announcements = await page.evaluate(() => window.plays.filter(url => url.includes('/announcement/')).length);
  await jump(2); await end(); await playing('next-a');
  check(calls.length === 2 && await page.evaluate(count => window.plays.filter(url => url.includes('/announcement/')).length === count, announcements), 'ready handoff makes no extra request or preparation announcement');
  results.push('ready handoff, pause/resume cache, no duplicate generation');

  // Cancelling a pending task must win over a late server response.
  await reset(['one', 'two'], { hold: true }); await page.waitForTimeout(100);
  await page.locator('#play').click(); release(); await page.waitForTimeout(150);
  check(await page.evaluate(() => window.aborts.some(item => item.url === '/api/show' && JSON.parse(item.body).prefetch)), 'pause aborts in-flight prefetch');
  check(!(await page.locator('#audio').getAttribute('src')), 'late prefetch cannot restart a paused player');
  await page.locator('#play').click(); await playing('one'); await page.waitForTimeout(100);
  check(backgroundCalls() === 2, 'resume can prepare a fresh next programme');
  await jump(1); await end(); await page.waitForFunction(() => !document.querySelector('#cancel-generate').hidden);
  await stop(); release(); await page.waitForTimeout(150);
  check(!(await page.locator('#audio').getAttribute('src')) && await page.locator('#queue button').count() === 0, 'stop wins over a late promoted response');
  results.push('pause abort, resume retry, stop during pending handoff, stale responses');

  // Theme changes invalidate background work while current playback continues.
  await reset(['one', 'two'], { hold: true }); await page.waitForTimeout(100);
  next = ['new-theme-a', 'new-theme-b', 'new-theme-c'];
  await page.locator('a[href="#themes"]').click();
  await page.locator('.theme-card:not(.selected)').first().click(); await tick(); await page.waitForTimeout(100);
  check(backgroundCalls() === 2, 'theme selection replaces old background work once');
  check(calls[1].theme !== calls[2].theme, 'new prefetch uses the selected theme');
  check(await page.evaluate(() => document.querySelector('#audio').src.includes('/one.mp3') && !document.querySelector('#audio').paused), 'theme selection preserves the current song');
  release(); await page.waitForTimeout(100); await jump(1); await end(); await playing('new-theme-a');
  results.push('theme invalidation and old response exclusion');

  // Preference changes invalidate a ready buffer, including while a song is playing.
  await reset(['one', 'two']); await page.waitForTimeout(150);
  next = ['personal-a', 'personal-b', 'personal-c'];
  await page.locator('#personalize').evaluate(input => { input.checked = true; input.dispatchEvent(new Event('change', { bubbles: true })); });
  await tick(); await page.waitForTimeout(150);
  check(backgroundCalls() === 2 && calls[2].recommendation.personalize, 'new preferences replace the ready buffer');
  await jump(1); await end(); await playing('personal-a');
  results.push('preference invalidation');

  // A long upstream cooldown remains silent during playback and is not polled early.
  await reset(['one', 'two'], { failure: 'limited' }); await page.waitForTimeout(150);
  for (let i = 0; i < 8; i++) await tick();
  check(backgroundCalls() === 1 && await page.locator('#notice').isHidden(), 'limited prefetch does not interrupt playback or retry early');
  failure = null; await page.evaluate(() => { window.testNow += 640001; }); await tick(); await page.waitForTimeout(150);
  check(backgroundCalls() === 2, 'prefetch retries only after the full server cooldown');
  await jump(1); await end(); await playing('next-a');
  results.push('640-second retry_after, quiet background failures');

  // The reserved foreground allowance remains usable after background admission fails.
  await reset(['one', 'two'], { failure: 'limited' }); await page.waitForTimeout(150);
  initial = ['priority-a', 'priority-b', 'priority-c'];
  await jump(1); await end(); await playing('priority-a');
  check(calls.length === 3 && !calls[2].prefetch, 'a failed background job gets one foreground attempt instead of a false global cooldown');
  await reset(['one', 'two'], { hold: true, failure: 'limited' }); await page.waitForTimeout(100);
  initial = ['priority-a', 'priority-b', 'priority-c'];
  await jump(1); await end(); await page.waitForFunction(() => !document.querySelector('#cancel-generate').hidden);
  release(); await playing('priority-a');
  check(calls.length === 3 && !calls[2].prefetch, 'a promoted background failure also yields to foreground priority once');
  results.push('foreground budget after cached or promoted background failure');

  // Data can arrive while the preparation announcement is still playing.
  release(); hold = false; failure = null; initial = ['ready-before-pause']; calls = [];
  await page.goto(base);
  await page.evaluate(() => { document.querySelector('#auto').checked = false; window.holdAnnouncement = true; });
  await page.locator('#generate').click(); await page.waitForTimeout(150);
  await page.locator('#play').click();
  await page.evaluate(() => { window.holdAnnouncement = false; });
  await page.locator('#play').click(); await playing('ready-before-pause');
  check(calls.length === 1, 'pause after data arrives preserves a consumable ready result');
  results.push('pause between network completion and announcement completion');

  // A natural end racing a click is coalesced in either event order.
  await reset(['one', 'two', 'three', 'four']);
  await page.locator('#audio').evaluate(audio => { audio.dispatchEvent(new Event('ended')); document.querySelector('#next').click(); });
  await playing('two');
  check(await page.locator('#track-title').textContent() === 'two', 'ended followed by next does not skip two songs');
  results.push('ended-before-next race');

  // Disabling automatic playback stops speculative work; explicit next still works.
  await reset(['one', 'two'], { hold: true }); await page.waitForTimeout(100);
  await page.locator('#auto').evaluate(input => { input.checked = false; input.dispatchEvent(new Event('change')); });
  release(); await tick(); await page.waitForTimeout(100);
  check(backgroundCalls() === 1, 'auto off cancels prefetch without scheduling another');
  initial = ['manual-a', 'manual-b', 'manual-c'];
  await jump(1); await page.locator('#next').click(); await playing('manual-a');
  check(calls.length === 3 && !calls[2].prefetch, 'manual next at the end generates once even with auto off');
  results.push('auto off and explicit manual continuation');

  await stop(); release();
  check(errors.length === 0, `page errors: ${errors.join(', ')}`);
  return { results, errors };
}
