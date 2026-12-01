async page => {
  await page.clock.install();
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.clipPlays = [];
    const media = HTMLMediaElement.prototype;
    const source = Object.getOwnPropertyDescriptor(media, 'src');
    Object.defineProperty(media, 'src', { get() { return source.get.call(this); }, set(value) { source.set.call(this, value); this._paused = true; } });
    Object.defineProperty(media, 'paused', { get() { return this._paused !== false; } });
    Object.defineProperty(media, 'duration', { get() { return 12; } });
    Object.defineProperty(media, 'currentTime', { get() { return this._time || 0; }, set(value) { this._time = value; } });
    media.load = function () { this._time = 0; };
    media.pause = function () { this._paused = true; this.dispatchEvent(new Event('pause')); };
    media.play = function () {
      this._paused = false;
      window.clipPlays.push(this.src);
      if (this.src.includes('/announcement/limited.mp3')) window.limitClip = this;
      else if (this.src.includes('/announcement/')) setTimeout(() => this.dispatchEvent(new Event('ended')), 5);
      queueMicrotask(() => { this.dispatchEvent(new Event('loadedmetadata')); this.dispatchEvent(new Event('playing')); });
      return Promise.resolve();
    };
  });
  const fixture = await (await page.request.get('http://127.0.0.1:8131/assets/demo-chimes.wav')).body();
  await page.route('**/music/s/**', route => route.fulfill({contentType:'audio/wav', body:fixture}));
  await page.route('**/api/playback/announcement/**', route => route.fulfill({contentType:'audio/wav', body:fixture}));
  let checks = 0, shows = 0, cached = 0, resolves = 0, held = null;
  let holdCache = false;
  let returnCachedProgramme = false;
  let availabilityReady = false;
  const cacheBodies = [];
  const song = id => ({ kind: 'song', title: id, source: 'netease', id, cached: true, url: `/music/s/netease/${id}.mp3?cached=1` });
  await page.route('**/api/show', route => {
    shows++;
    if (returnCachedProgramme) return route.fulfill({ json: {
      meta: { theme: '午后咖啡', recommendation: { limited: true, retry_after: 300 } },
      items: [song('cache-c')]
    } });
    return route.fulfill({ status: 429, headers: { 'Retry-After': '300' }, json: { detail: { status: 'limited', retry_after: 300 } } });
  });
  await page.route('**/api/playback/availability', route => { checks++; return route.fulfill({ json: availabilityReady ? { status: 'ready', remaining: 45, retry_after: 0 } : { status: 'limited', retry_after: 300 } }); });
  await page.route('**/api/playback/cached', async route => {
    cached++; cacheBodies.push(route.request().postDataJSON());
    if (holdCache) await new Promise(resolve => { held = resolve; });
    return route.fulfill({ json: { status: 'limited', retry_after: 300, items: cached === 1 ? [song('cache-a'), song('cache-b')] : [] } }).catch(() => {});
  });
  await page.route('**/api/playback/resolve', route => { resolves++; return route.fulfill({ json: { status: 'limited', retry_after: 300 } }); });
  await page.route('**/api/visits', route => route.fulfill({ json: { today: 1, total: 1 } }));
  await page.route('**/music/lyrics/**', route => route.fulfill({ json: { lyric: '' } }));
  await page.goto('http://127.0.0.1:8131');
  await page.locator('#generate').click();
  await page.waitForFunction(() => Boolean(window.limitClip));
  check(checks === 0, 'no availability check before the reminder approaches its end');
  await page.evaluate(() => {
    window.limitClip.currentTime = 10.5;
    window.limitClip.dispatchEvent(new Event('timeupdate'));
    window.limitClip.dispatchEvent(new Event('timeupdate'));
  });
  await page.waitForTimeout(80);
  check(checks === 1, 'the near-end reminder check is coalesced');
  await page.evaluate(() => window.limitClip.dispatchEvent(new Event('ended')));
  await page.waitForFunction(() => document.querySelector('#audio').src.includes('/cache-a.mp3'));
  check(cached === 1 && shows === 1, 'continued limiting switches to cached music without generating again');
  check(await page.evaluate(() => window.clipPlays.filter(url => url.includes('/announcement/limited.mp3')).length) === 1, 'one reminder in the limiting cycle');
  check(!await page.evaluate(() => window.clipPlays.some(url => url.includes('/cooldown/'))), 'no looping speech fillers');
  await page.locator('#audio').dispatchEvent('error');
  await page.waitForFunction(() => document.querySelector('#audio').src.includes('/cache-b.mp3'));
  check(resolves === 0, 'cached audio errors do not refresh or resolve through the limited API');
  await page.locator('#play').click();
  await page.waitForTimeout(80);
  check(await page.locator('#audio').evaluate(audio => audio.paused), 'pause retains control during cached playback');
  await page.locator('#play').click();
  await page.waitForFunction(() => !document.querySelector('#audio').paused);
  await page.waitForTimeout(200);
  returnCachedProgramme = true;
  availabilityReady = true;
  await page.clock.fastForward(300001);
  await page.locator('#audio').dispatchEvent('timeupdate');
  await page.waitForTimeout(100);
  await page.locator('#audio').dispatchEvent('ended');
  await page.waitForFunction(() => document.querySelector('#audio').src.includes('/cache-c.mp3'));
  await page.waitForTimeout(250);
  returnCachedProgramme = false;
  availabilityReady = false;
  check(shows === 2, 'a cached programme can load while quota remains limited');
  holdCache = true;
  await page.locator('#audio').dispatchEvent('ended');
  await page.waitForFunction(() => document.body.dataset.playbackState === 'waiting');
  await page.waitForTimeout(80);
  check(cached === 2, 'exhausted cache starts one bounded request');
  check(shows === 2, 'a limited cached programme preserves its retry deadline');
  check(await page.evaluate(() => window.clipPlays.filter(url => url.includes('/announcement/limited.mp3')).length) === 1, 'a cached programme does not reset the single reminder cycle');
  check(cacheBodies[1].exclude.includes('cache-a') && cacheBodies[1].exclude.includes('cache-b'), 'the cycle excludes played and failed cache tracks');
  await page.locator('#stop').click();
  held?.();
  await page.waitForTimeout(100);
  check(!await page.locator('#audio').evaluate(audio => !audio.paused && audio.src.includes('/cache-')), 'late cached responses cannot revive stopped playback');
  check(errors.length === 0, errors.join(', '));
  return { checks, shows, cached, resolves, errors };
}
