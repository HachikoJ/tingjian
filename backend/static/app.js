import { createLyricsExperience } from './lyrics.js?v=20260912-1';
import { createRecommendationExperience } from './recommendations.js?v=20260911-6';
import { createQuietLayout } from './layout.js?v=20260912-2';
import { createProgrammePreloader } from './programme-preload.js?v=20261018-1';
const { themes, scheduledTheme } = globalThis.TingjianThemeSchedule;

const $ = id => document.getElementById(id);
const audio = $('audio');
const demo = new URLSearchParams(location.search).get('demo') === '1';
let selected = themes.find(theme => theme.name === document.documentElement.dataset.scheduledTheme) || scheduledTheme(themes);
let activeTheme = selected;
let followSystemTime = true;
const RECENT_LIMIT = 300;
function loadRecentTitles() {
  try {
    const storageKey = demo ? 'tingjian.demo.library.v1' : 'tingjian.library.v1';
    const stored = JSON.parse(localStorage.getItem(storageKey) || 'null');
    const history = Array.isArray(stored?.history) ? stored.history : [];
    return history.slice().reverse()
      .filter(entry => entry && typeof entry.title === 'string' && entry.title.trim())
      .map(entry => entry.title.slice(0, 500))
      .filter((title, i, all) => all.indexOf(title) === i)
      .slice(-RECENT_LIMIT);
  } catch { return []; }
}
let queue = [], index = -1, interrupt = null, recent = loadRecentTitles();
let playing = false, mode = 'none', textPosition = 0, textDuration = 0;
let timer = null, lastTick = 0, nextSeek = 0, mediaGeneration = 0;
let mediaRetryUsed = false, mediaRetryTimer = null, failedGeneration = -1;
let recoveryRequest = null, recoveryState = null, consecutiveUnavailable = 0;
let continuationTimer = null, continuityVersion = 0, availabilityRequest = null;
let announcementAudio = null, finishAnnouncement = null, pausedOffset = 0;
let cachedRequest = null, limitAnnounced = false;
let cachedFailures = [], cachedPlayed = [];
let quotaUntil = 0, continuationFailure = null, pausedWaiting = false;
let generation = null, chatRequest = null, retryAction = null;
let programmeVersion = 0;
let muted = false, volume = .75;
let relayUrl = '', playbackSession = false, autoplayBlocked = false;
let listening, lyrics, recommendations;
let lastRecentItem = null;
let lastAdvance = -Infinity;
const programmePreloader = createProgrammePreloader(async (body, controller) => {
  if (body.prefetch && !demo) {
    const timeout = setTimeout(() => controller.abort('timeout'), 10000);
    try {
      const response = await fetch('/api/playback/availability', { signal: controller.signal });
      if (!response.ok) throw new Error('音源状态暂不可用');
      const state = await response.json();
      if (state.status !== 'ready') {
        throw Object.assign(new Error('正在等待音源额度恢复'), { status: state.status === 'limited' ? 'limited' : 'temporary', retry_after: state.retry_after });
      }
    } finally { clearTimeout(timeout); }
  }
  const data = await request('/api/show', body, controller);
  const items = normalizeItems(data.items);
  if (!items.some(item => item.kind === 'song')) throw new Error('这一期还没有可播放的歌曲');
  return { ...data, items };
});

function programmeKey(seed = '') {
  const preferences = recommendations?.request(seed) || { personalize: false, seed };
  return JSON.stringify({ theme: selected.name, personalize: preferences.personalize, favorites: preferences.favorites, disliked: preferences.disliked, seed });
}
function maybePrepareNext() {
  if (!playbackSession || !playing || generation || chatRequest || interrupt || !current() || !['media', 'text'].includes(mode) || !$('auto').checked) return;
  const key = programmeKey(), pending = programmePreloader.get(key);
  if (pending && (pending.status !== 'failed' || pending.retryAt > Date.now())) return;
  if (quotaUntil > Date.now()) return;
  const remaining = queue.slice(index);
  const songs = remaining.filter(item => item.kind === 'song').length;
  const seconds = remaining.reduce((total, item, i) => total + (i === 0 && mode === 'media' && Number.isFinite(audio.duration) ? Math.max(0, audio.duration - position()) : item.duration || (item.kind === 'song' ? 180 : 10)), 0);
  if (!current().cached && songs > 2 && seconds > 300) return;
  programmePreloader.start(key, { exclude: episodeExclude(), theme: selected.name, recommendation: recommendations?.request(), prefetch: true });
}

function icon(name) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.style.setProperty('--icon', `url(assets/${name}.svg)`);
  span.setAttribute('aria-hidden', 'true');
  return span;
}
function setIcon(id, name) { $(id).style.setProperty('--icon', `url(assets/${name}.svg)`); }
function formatTime(value) {
  const seconds = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
function current() { return interrupt ? interrupt.items[interrupt.index] : queue[index]; }
function episodeExclude() {
  const queued = queue.filter(item => item?.kind === 'song').map(item => item.title);
  return [...new Set([...recent, ...queued])].slice(-500);
}
function position() { return mode === 'text' ? textPosition : audio.currentTime || 0; }
function notify(message, retry = null, retryLabel = '重试') {
  $('notice-text').textContent = message;
  $('notice').hidden = false;
  retryAction = retry;
  $('retry').textContent = retryLabel;
  $('retry').hidden = !retry;
}
function clearNotice() { $('notice').hidden = true; retryAction = null; }
function relaySource() {
  if (!relayUrl) {
    // 0.25 秒全零采样 WAV：点击开始时让主音频元素真的播起来一次，
    // 之后在同一个元素上换源续播，后台标签页也不需要新的用户手势。
    const rate = 8000, frames = rate / 4, bytes = new Uint8Array(44 + frames);
    const view = new DataView(bytes.buffer);
    const tag = (offset, text) => [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    tag(0, 'RIFF'); view.setUint32(4, 36 + frames, true); tag(8, 'WAVE'); tag(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
    tag(36, 'data'); view.setUint32(40, frames, true); bytes.fill(128, 44);
    relayUrl = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  }
  return relayUrl;
}
function stopRelay() { audio.loop = false; }
function releaseAudio() { stopRelay(); audio.pause(); audio.removeAttribute('src'); audio.load(); }
function endPlaybackSession() { playbackSession = false; autoplayBlocked = false; stopRelay(); }
function armRelay() {
  if (!playbackSession) return;
  const relay = relaySource();
  audio.loop = true;
  if (audio.getAttribute('src') !== relay) audio.src = relay;
  if (!audio.paused) return;
  try {
    const pending = audio.play();
    pending?.catch(() => {});
  } catch { /* Older browsers may reject the silent relay synchronously. */ }
}
function primePlayback() {
  playbackSession = true;
  if (mode === 'media' && audio.getAttribute('src')) return;
  armRelay();
}
function normalizeItems(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && ['song', 'talk', 'text'].includes(item.kind)).map(item => ({
    kind: item.kind,
    title: typeof item.title === 'string' && item.title.trim() ? item.title : item.kind === 'song' ? '未命名歌曲' : '小蓝的口播',
    text: typeof item.text === 'string' ? item.text : '',
    url: typeof item.url === 'string' ? item.url : '',
    source: typeof item.source === 'string' ? item.source : '',
    id: item.id == null ? '' : String(item.id),
    artist: typeof item.artist === 'string' ? item.artist : '',
    lyric_id: item.lyric_id == null ? '' : String(item.lyric_id),
    lyric_title: typeof item.lyric_title === 'string' ? item.lyric_title : '',
    requested: item.requested === true,
    cached: item.cached === true,
    recommendation: item.recommendation && typeof item.recommendation.reason === 'string' ? { reason: item.recommendation.reason.slice(0, 300) } : null
  })).filter(item => item.kind !== 'song' || item.url);
}
async function request(path, body, controller) {
  const timeout = setTimeout(() => controller.abort('timeout'), path === '/api/playback/resolve' ? 60000 : path === '/api/playback/cached' ? 10000 : 240000);
  try {
    if (demo) {
      const { respond } = await import('./demo.js?v=20260911-6');
      return await respond(path, body, controller.signal);
    }
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      const detail = failure?.detail;
      const error = new Error(typeof detail?.notice === 'string' ? detail.notice : typeof detail === 'string' ? detail : '服务暂时不可用，将自动继续收听。');
      error.status = detail?.status || (response.status === 429 ? 'limited' : 'temporary');
      const retry = detail?.retry_after ?? response.headers.get('Retry-After');
      error.retry_after = Number.isFinite(Number(retry)) ? Number(retry) : Math.max(0, (Date.parse(retry) - Date.now()) / 1000) || undefined;
      throw error;
    }
    const result = await response.json();
    if (!result || typeof result !== 'object') throw new Error('服务返回的节目格式不正确。');
    return result;
  } catch (error) {
    if (controller.signal.reason === 'timeout') throw new Error('等待服务响应超时，请重试。');
    if (error instanceof SyntaxError) throw new Error('未收到有效节目，请检查主应用是否已启动。');
    if (error instanceof TypeError) throw new Error('无法连接电台服务，请检查网络后重试。');
    throw error;
  } finally { clearTimeout(timeout); }
}
function visitorToken() {
  const key = 'tingjian.visits.v1';
  const random = () => {
    if (globalThis.crypto?.getRandomValues) {
      return [...crypto.getRandomValues(new Uint8Array(16))]
        .map(byte => byte.toString(16).padStart(2, '0')).join('');
    }
    return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
  };
  try {
    const saved = localStorage.getItem(key);
    if (/^[A-Za-z0-9._-]{8,128}$/.test(saved || '')) return saved;
    const token = random();
    localStorage.setItem(key, token);
    return token;
  } catch { return random(); }
}
async function loadVisitStats() {
  const node = $('visit-stats');
  if (demo || !node) return;
  try {
    const response = await fetch('/api/visits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: visitorToken() }),
      cache: 'no-store',
      keepalive: true
    });
    if (!response.ok) return;
    const data = await response.json();
    if (!Number.isFinite(data.today) || !Number.isFinite(data.total)) return;
    const format = new Intl.NumberFormat('zh-CN');
    $('visit-today').textContent = format.format(data.today);
    $('visit-total').textContent = format.format(data.total);
    node.hidden = false;
  } catch { /* 访问统计失败不影响电台。 */ }
}
function renderThemes() {
  $('theme-list').replaceChildren(...themes.map(theme => {
    const button = document.createElement('button');
    button.className = `theme-card${theme === selected ? ' selected' : ''}`;
    button.setAttribute('aria-pressed', String(theme === selected));
    button.setAttribute('aria-label', `选择${theme.name}`);
    const image = document.createElement('img');
    image.src = `assets/${theme.image}.jpg`; image.alt = ''; image.width = 320; image.height = 160;
    const title = document.createElement('strong'); title.textContent = theme.name;
    const subtitle = document.createElement('small'); subtitle.textContent = theme.detail;
    button.append(image, title, subtitle);
    if (theme === selected) { const check = document.createElement('span'); check.className = 'theme-check'; check.append(icon('Check')); button.append(check); }
    button.addEventListener('click', () => selectTheme(theme, true));
    return button;
  }));
}
function selectTheme(theme, manual = false) {
  if (manual) followSystemTime = false;
  if (theme !== selected && !generation) programmePreloader.cancel();
  selected = theme;
  $('cover').src = `assets/${theme.image}.jpg`;
  $('cover').alt = `${theme.name}主题封面`;
  $('show-theme').textContent = theme.name;
  $('show-slogan').textContent = theme.slogan;
  if (theme.washDark) document.documentElement.style.setProperty('--station-wash-dark', theme.washDark);
  if (theme.washLight) document.documentElement.style.setProperty('--station-wash-light', theme.washLight);
  renderThemes(); renderPlayback();
  if (manual && (queue.length || current()) && theme !== activeTheme && !generation) {
    notify(`已选定「${theme.name}」，下一期生效`, () => generateShow({ replace: true }), '立即切换');
  }
}
function syncThemeWithSystemTime() {
  if (!followSystemTime) return;
  const next = scheduledTheme(themes);
  if (next !== selected) selectTheme(next);
}
function renderQueue() {
  const visible = interrupt ? [...interrupt.items.map((item, i) => ({ item, i, inserted: true })), ...queue.map((item, i) => ({ item, i, inserted: false }))] : queue.map((item, i) => ({ item, i, inserted: false }));
  $('queue-empty').hidden = visible.length > 0;
  $('queue-count').textContent = visible.length ? `${queue.filter(item => item.kind === 'song').length} 首歌曲 · ${visible.length} 个片段` : '尚未开播';
  $('queue').replaceChildren(...visible.map(({ item, i, inserted }) => {
    const isCurrent = inserted ? interrupt.index === i : !interrupt && index === i;
    const li = document.createElement('li'); li.className = `queue-item${isCurrent ? ' active' : ''}`;
    const button = document.createElement('button'); button.setAttribute('aria-label', `播放${item.title}`);
    if (isCurrent) button.setAttribute('aria-current', 'true');
    const number = document.createElement('span'); number.className = 'queue-number'; number.textContent = inserted ? '+' : String(i + 1).padStart(2, '0');
    const type = document.createElement('span'); type.className = 'queue-kind'; type.append(icon(item.kind === 'song' ? 'Music2' : 'Mic2'));
    const copy = document.createElement('span'); copy.className = 'queue-copy';
    const title = document.createElement('strong'); title.textContent = item.title;
    const subtitle = document.createElement('small'); subtitle.textContent = item.unavailable ? '音源暂不可用 · 点击重新检索' : inserted ? '互动插播' : item.kind === 'song' ? item.recommendation?.reason || '歌曲' : '小蓝 · 主持人口播'; copy.append(title, subtitle);
    const tail = document.createElement('span'); tail.className = 'queue-tail'; tail.textContent = isCurrent ? playing ? '播放中' : '已暂停' : inserted ? '插播' : String(i + 1).padStart(2, '0');
    button.append(number, type, copy, tail);
    button.addEventListener('click', () => { cancelProgrammeWait(); if (inserted) { interrupt.index = i; } else { interrupt = null; index = i; } activate(); });
    li.append(button); return li;
  }));
}
function renderPlayback() {
  const item = current(), busy = Boolean(generation);
  document.body.classList.toggle('has-programme', queue.length > 0 || Boolean(item));
  document.body.classList.toggle('has-song', item?.kind === 'song');
  document.body.classList.toggle('has-current', Boolean(item));
  document.body.classList.toggle('preparing-programme', busy);
  document.body.dataset.playbackState = busy && !item ? 'preparing' : mode === 'waiting' || pausedWaiting ? 'waiting' : ['recovering', 'announcement'].includes(mode) ? 'recovering' : item && playing ? 'playing' : item ? 'paused' : queue.length ? 'complete' : 'idle';
  $('generate').disabled = busy;
  document.querySelectorAll('.theme-card').forEach(button => { button.disabled = busy; });
  $('cancel-generate').hidden = !busy;
  $('listening').classList.toggle('loading', busy);
  $('generate-label').textContent = busy ? '正在编排…' : queue.length || item ? '换一期' : '开始收听';
  const generateTip = busy ? '正在编排…' : queue.length || item ? '生成新一期' : '开始收听';
  $('generate').dataset.tip = generateTip;
  $('generate').setAttribute('aria-label', generateTip);
  $('generate').querySelector('.icon').style.setProperty('--icon', `url(assets/${busy ? 'LoaderCircle' : queue.length || item ? 'RefreshCw' : 'Play'}.svg)`);
  $('play').disabled = busy && !item && !playing;
  const playLabel = playing ? '暂停' : item || pausedWaiting ? '继续播放' : '开始收听';
  $('play').setAttribute('aria-label', playLabel); $('play').dataset.tip = playLabel;
  setIcon('play-icon', playing ? 'Pause' : 'Play');
  $('previous').disabled = !queue.length && !interrupt;
  $('next').disabled = !item;
  $('stop').disabled = !item && !busy && !playing && !pausedWaiting;
  $('track-title').textContent = item ? item.title : queue.length ? '本期已播完' : '还没有开始播放';
  $('track-kind').textContent = item ? item.kind === 'song' ? `${item.artist || '在线音乐'} · ${activeTheme.name}` : `小蓝 · ${activeTheme.name}` : queue.length ? `小蓝 · 本期已播完` : '小蓝 · 等待开播';
  $('mini-cover').src = `assets/${(item ? activeTheme : selected).image}.jpg`;
  $('transcript').hidden = !item || item.kind === 'song' || !item.text;
  $('transcript-text').textContent = item && item.kind !== 'song' ? item.text : '';
  $('show-status').textContent = busy ? '小蓝正在准备节目' : mode === 'waiting' ? '等待自动续播' : mode === 'announcement' ? '小蓝正在提醒' : item && selected !== activeTheme ? `待切换 · 正在收听${activeTheme.name}` : item ? playing ? interrupt ? '互动插播中' : '正在播放' : '已暂停' : pausedWaiting ? '已暂停自动续播' : queue.length ? '本期已播完' : '准备就绪';
  $('show-theme').textContent = (item ? activeTheme : selected).detail;
  $('status-dot').classList.toggle('playing', playing);
  $('now-title').textContent = item?.title || selected.name;
  $('now-title').title = $('now-title').textContent;
  const subtitle = $('track-subtitle');
  if (subtitle) {
    subtitle.textContent = item
      ? item.kind === 'song'
        ? `${activeTheme.name}${item.artist ? ` · ${item.artist}` : ''}`
        : `小蓝主持 · ${activeTheme.name}`
      : `${selected.detail} · ${selected.slogan}`;
  }
  listening?.render();
  lyrics?.render();
  recommendations?.render();
  renderQueue(); renderProgress();
}
function renderProgress() {
  const active = mode === 'text' || mode === 'media';
  const total = mode === 'text' ? textDuration : mode === 'media' && Number.isFinite(audio.duration) ? audio.duration : 0;
  const elapsed = current() && active ? position() : 0;
  $('elapsed').textContent = formatTime(elapsed); $('duration').textContent = formatTime(current() ? total : 0);
  const seek = $('seek');
  seek.disabled = !current() || mode !== 'media' || !total;
  seek.value = total ? Math.min(1000, elapsed / total * 1000) : 0;
  seek.style.setProperty('--range-fill', `${Number(seek.value) / 10}%`);
  seek.setAttribute('aria-valuetext', `${formatTime(elapsed)} / ${formatTime(total)}`);
  listening?.updatePosition(total, elapsed);
  maybePrepareNext();
}
function cancelRecovery() {
  if (recoveryState && retryAction) clearNotice();
  recoveryRequest?.abort(); recoveryRequest = null; recoveryState = null;
  if (['音源连接中断，正在重新获取可用地址…', '正在检索其他渠道的匹配音源…', '已找到其他渠道音源，正在连接…'].includes($('notice-text').textContent)) clearNotice();
  clearTimeout(mediaRetryTimer); mediaRetryTimer = null;
}
function cancelContinuation() {
  continuityVersion++;
  clearTimeout(continuationTimer); continuationTimer = null;
  availabilityRequest?.abort(); availabilityRequest = null;
  cachedRequest?.abort(); cachedRequest = null;
  finishAnnouncement?.(false);
}
function failureReason(status) {
  return ['unavailable', 'limited'].includes(status) ? status : 'temporary';
}
function rememberFailure(status, retryAfter) {
  status = failureReason(status);
  if (status === 'limited') quotaUntil = Math.max(quotaUntil, Date.now() + Math.max(1, Number(retryAfter) || 300) * 1000);
  continuationFailure = { status, retry_after: retryAfter };
  return status;
}
function announce(reason, message, beforeEnd = null) {
  if (demo) { beforeEnd?.(); return Promise.resolve(true); }
  const token = continuityVersion;
  return new Promise(resolve => {
    let settled = false, fallbackStarted = false, checked = false, timeout;
    const checkBeforeEnd = () => { if (!checked && beforeEnd) { checked = true; beforeEnd(); } };
    const clip = new Audio(`/api/playback/announcement/${reason}.mp3?v=20261110-3`);
    announcementAudio = clip;
    clip.volume = volume; clip.muted = muted;
    const finish = completed => {
      if (settled) return;
      if (completed) checkBeforeEnd();
      settled = true; clearTimeout(timeout);
      clip.onended = null; clip.onerror = null; clip.ontimeupdate = null;
      clip.pause(); clip.removeAttribute('src'); clip.load();
      window.speechSynthesis?.cancel();
      if (announcementAudio === clip) announcementAudio = null;
      if (finishAnnouncement === finish) finishAnnouncement = null;
      resolve(completed && token === continuityVersion);
    };
    finishAnnouncement = finish;
    const fallback = () => {
      if (settled || fallbackStarted) return;
      fallbackStarted = true;
      clip.pause(); clip.removeAttribute('src'); clip.load();
      clearTimeout(timeout);
      timeout = setTimeout(() => finish(true), 20000);
      if (!window.speechSynthesis || !window.SpeechSynthesisUtterance) { finish(true); return; }
      const speech = new SpeechSynthesisUtterance(message);
      speech.lang = 'zh-CN'; speech.volume = muted ? 0 : volume;
      speech.onend = () => finish(true); speech.onerror = () => finish(true);
      window.speechSynthesis.speak(speech);
    };
    clip.ontimeupdate = () => { if (Number.isFinite(clip.duration) && clip.duration - clip.currentTime <= 2) checkBeforeEnd(); };
    clip.onended = () => finish(true); clip.onerror = fallback;
    timeout = setTimeout(fallback, 15000);
    clip.play().catch(fallback);
  });
}
async function checkQuota(token) {
  const controller = new AbortController(); availabilityRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch('/api/playback/availability', { signal: controller.signal });
    if (!response.ok) throw new Error('availability');
    const data = await response.json();
    if (token !== continuityVersion) return null;
    if (data.status === 'limited') rememberFailure('limited', data.retry_after);
    else if (data.status === 'ready') quotaUntil = 0;
    return data;
  } catch { return null; }
  finally { clearTimeout(timeout); if (availabilityRequest === controller) availabilityRequest = null; }
}

async function playCachedMusic(token) {
  const next = queue.findIndex((item, i) => i > index && item.kind === 'song' && !item.unavailable);
  if (next >= 0) { interrupt = null; index = next; activate(); return true; }
  const prepared = programmePreloader.get(programmeKey());
  if (prepared?.status === 'ready') { generateShow({ preparationAnnouncement: false }); return true; }
  if (cachedRequest) return false;
  const controller = new AbortController(); cachedRequest = controller;
  try {
    const data = await request('/api/playback/cached', { exclude: [...new Set([...queue.slice(Math.max(0, index)).filter(item => item.kind === 'song').map(item => item.title), ...cachedPlayed, ...cachedFailures])].slice(-500) }, controller);
    if (token !== continuityVersion || controller.signal.aborted) return false;
    const items = normalizeItems(data.items).filter(item => item.kind === 'song' && !cachedFailures.includes(item.title)).slice(0, 3);
    if (!items.length) return false;
    items.forEach(item => { item.cached = true; });
    interrupt = null; queue = items; index = 0;
    notify('正在播放已缓存的可用歌曲，音源恢复后继续新节目。');
    activate(); return true;
  } catch { return false; }
  finally { if (cachedRequest === controller) cachedRequest = null; }
}

async function failureAndContinue(status, notice, retryAfter) {
  status = rememberFailure(status, retryAfter);
  resetMedia();
  const token = continuityVersion;
  const message = notice || (status === 'limited' ? '音源服务暂时限流，先播放已有可用歌曲。' : status === 'unavailable' ? '未找到可用的匹配音源，将继续下一首推荐。' : '音源服务暂时连接失败，将继续下一首推荐。');
  notify(message);
  if (status !== 'limited' && limitAnnounced) { scheduleRecommendation(); return; }
  if (status === 'limited') {
    if (!limitAnnounced) {
      limitAnnounced = true; addMessage('小蓝', message);
      mode = 'announcement'; playing = true; renderPlayback();
      let check = null;
      const beforeEnd = () => { check ||= checkQuota(token); };
      if (!await announce(status, '音源暂时限流，正在尝试缓存歌曲。', beforeEnd) || token !== continuityVersion) return;
      beforeEnd(); await check;
      if (token !== continuityVersion) return;
    }
    if (quotaUntil <= Date.now()) {
      if (current()) advance(true, true);
      else generateShow({ preparationAnnouncement: false });
      return;
    }
    scheduleRecommendation(); return;
  }
  addMessage('小蓝', message); mode = 'announcement'; playing = true; renderPlayback();
  if (await announce(status, message) && token === continuityVersion) {
    if (current()) advance(true, true);
    else scheduleRecommendation();
  }
}

async function scheduleRecommendation(delay = null) {
  cancelContinuation();
  const token = continuityVersion;
  const status = continuationFailure?.status || 'temporary';
  const remaining = Math.max(0, quotaUntil - Date.now());
  const wait = Math.max(remaining, delay ?? (status === 'unavailable' ? 30000 : status === 'temporary' ? 15000 : 0));
  mode = 'waiting'; playing = true;
  notify(remaining > 0 ? `音源请求额度暂未恢复，约 ${Math.ceil(wait / 1000)} 秒后自动继续。` : `正在等待音源恢复，约 ${Math.max(1, Math.ceil(wait / 1000))} 秒后自动推荐下一首。`);
  renderPlayback();
  continuationTimer = setTimeout(async () => {
    if (token !== continuityVersion) return;
    finishAnnouncement?.(false);
    cachedRequest?.abort(); cachedRequest = null;
    const controller = new AbortController(); availabilityRequest = controller;
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch('/api/playback/availability', { signal: controller.signal });
      if (!response.ok) throw new Error('availability');
      const data = await response.json();
      if (token !== continuityVersion) return;
      if (data.status === 'limited') {
        rememberFailure('limited', data.retry_after);
        notify('音源请求额度暂未恢复，将在允许访问后自动继续。');
        scheduleRecommendation();
      } else if (data.status === 'ready') { quotaUntil = 0; generateShow({ preparationAnnouncement: !limitAnnounced }); }
      else {
        rememberFailure('temporary', data.retry_after);
        scheduleRecommendation(Math.max(15000, (Number(data.retry_after) || 0) * 1000));
      }
    } catch {
      if (token === continuityVersion) scheduleRecommendation(15000);
    } finally {
      clearTimeout(timeout);
      if (availabilityRequest === controller) availabilityRequest = null;
    }
  }, Math.max(1000, wait));
  if (remaining > 0 || limitAnnounced) void playCachedMusic(token);
}
function resetMedia(preserveRecovery = false) {
  if (!preserveRecovery) { cancelRecovery(); cancelContinuation(); }
  mediaGeneration++;
  clearTimeout(mediaRetryTimer); mediaRetryTimer = null;
  clearInterval(timer); timer = null; mode = 'none'; playing = false;
  autoplayBlocked = false;
  if (playbackSession) armRelay();
  else releaseAudio();
}
function startText(item, offset, autoplay) {
  mode = 'text'; textDuration = Math.min(18, Math.max(6, item.text.length / 8)); textPosition = Math.min(offset, textDuration); playing = autoplay;
  lastTick = performance.now();
  timer = setInterval(() => { const now = performance.now(); if (playing) textPosition += (now - lastTick) / 1000; lastTick = now; renderProgress(); if (playing && textPosition >= textDuration) advance(); }, 100);
}
function activate(offset = 0, autoplay = true, recovering = false, refresh = false) {
  // 恢复到暂停状态时不需要静音接力，避免后台无声空转。
  if (!autoplay) endPlaybackSession();
  resetMedia(recovering);
  pausedOffset = offset; pausedWaiting = false;
  lyrics?.resume();
  if (!recovering) mediaRetryUsed = false;
  const item = current();
  if (!item) { renderPlayback(); return; }
  if (item.kind === 'text' || (!item.url && item.kind === 'talk')) {
    startText(item, offset, autoplay);
  } else {
    let url;
    try { url = new URL(item.url, location.href); if (!['http:', 'https:', 'blob:'].includes(url.protocol)) throw new Error(); }
    catch { failureAndContinue('temporary', '这段音频地址无效，将继续下一首推荐。'); return; }
    if (item.kind === 'song' && url.origin === location.origin && /\/s\/[^/]+\/[^/]+\.mp3$/.test(url.pathname)) url.searchParams.set('stream', '1');
    if (item.kind === 'song' && (audio.captureStream || audio.mozCaptureStream)) audio.crossOrigin = 'anonymous';
    else audio.removeAttribute('crossorigin');
    if (refresh) { url.searchParams.set('refresh', '1'); url.searchParams.set('_retry', String(Date.now())); }
    mode = 'media'; nextSeek = offset; stopRelay(); audio.src = url.href;
    updateVolume();
    if (autoplay) playMedia();
  }
  renderPlayback();
}
function playMedia() {
  const token = mediaGeneration;
  playing = true;
  audio.play().then(() => { if (token === mediaGeneration && mode === 'media') { playing = !audio.paused; renderPlayback(); } }).catch(error => {
    if (token !== mediaGeneration || error.name === 'AbortError') return;
    playing = false;
    if (error.name === 'NotAllowedError') {
      autoplayBlocked = true;
      notify('浏览器拦截了自动播放，回到本页会自动重试。');
    }
    else handleMediaError();
    renderPlayback();
  });
}
function pausePlayback() {
  if (mode === 'media' || mode === 'text') pausedOffset = position();
  pausedWaiting = !current() && ['waiting', 'announcement'].includes(mode);
  programmeVersion++;
  generation?.abort(); generation = null;
  programmePreloader.cancel({ keepReady: true });
  chatRequest?.abort(); chatRequest = null;
  endPlaybackSession();
  resetMedia();
  lyrics?.suspend();
  updateChatComposer();
  renderPlayback();
}
function togglePlay() {
  clearNotice();
  if (playing) { pausePlayback(); return; }
  if (pausedWaiting) { pausedWaiting = false; generateShow(); return; }
  if (quotaUntil > Date.now() && !current()) { scheduleRecommendation(0); return; }
  if (!current()) { if (queue.length) { index = 0; activate(); } else generateShow(); return; }
  if (mode === 'text') { playing = !playing; lastTick = performance.now(); renderPlayback(); }
  else if (mode === 'media') { if (playing) pausePlayback(); else playMedia(); }
  else activate(pausedOffset);
}
function advance(allowAuto = true, recovering = false, manual = false) {
  if (!recovering && performance.now() - lastAdvance < 180) return;
  if (!current()) { if (recovering) scheduleRecommendation(); return; }
  lastAdvance = performance.now();
  if (interrupt) {
    interrupt.index++;
    if (interrupt.index < interrupt.items.length) { activate(); return; }
    const saved = interrupt; interrupt = null;
    index = saved.originalIndex;
    activate(saved.position, saved.wasPlaying);
    saved.after.forEach(action => action());
    if (recovering && !current()) scheduleRecommendation();
    return;
  }
  if (current()?.cached && $('auto').checked && programmePreloader.get(programmeKey())?.status === 'ready') {
    index = queue.length; generateShow({ preparationAnnouncement: false }); return;
  }
  index++;
  if (index < queue.length) { activate(); return; }
  const continues = recovering || manual || ($('auto').checked && allowAuto);
  if (!continues) endPlaybackSession();
  resetMedia(); renderPlayback();
  if (generation) { showProgrammePreparation(generation); return; }
  if (recovering && !['ready', 'loading'].includes(programmePreloader.get(programmeKey())?.status)) scheduleRecommendation();
  else if (continues) {
    generateShow({ preparationAnnouncement: true, automatic: !manual });
  }
}
function cancelProgrammeWait() {
  if (!generation) return;
  generation.abort(); generation = null;
  programmePreloader.cancel({ keepReady: true });
}
function previous() {
  cancelProgrammeWait();
  if (interrupt && !queue.length) { interrupt.index = Math.max(0, interrupt.index - 1); activate(); return; }
  interrupt = null;
  if (!queue.length) return;
  index = Math.max(0, Math.min(queue.length - 1, index - 1)); activate();
}
function stop() {
  programmeVersion++;
  generation?.abort(); generation = null; chatRequest?.abort(); chatRequest = null;
  programmePreloader.cancel(); limitAnnounced = false; cachedFailures = []; cachedPlayed = [];
  interrupt = null; queue = []; index = -1; pausedWaiting = false; pausedOffset = 0;
  endPlaybackSession(); resetMedia(); renderPlayback();
  lyrics?.suspend(); updateChatComposer();
}
function insert(items, after) {
  if (!items.length) {
    after();
    // 纯文字回复不会接上播放：结束静音接力，避免音频元素在后台无声空转。
    if (playbackSession && mode === 'none' && !current() && !generation) { endPlaybackSession(); releaseAudio(); renderPlayback(); }
    return;
  }
  if (items.some(item => item.kind === 'song')) programmePreloader.cancel();
  if (interrupt) { interrupt.items.push(...items); interrupt.after.push(after); renderPlayback(); return; }
  interrupt = { items, index: 0, originalIndex: index, position: position(), wasPlaying: playing, after: [after] };
  activate();
}
function handleMediaError() {
  if (mode !== 'media' || !current() || failedGeneration === mediaGeneration) return;
  failedGeneration = mediaGeneration;
  const item = current();
  if (item.kind === 'song' && (item.cached || quotaUntil > Date.now())) {
    item.unavailable = true; cachedFailures = [...new Set([...cachedFailures, item.title])].slice(-500);
    resetMedia(); scheduleRecommendation(); return;
  }
  if (item.kind === 'talk' && item.text) {
    resetMedia(); startText(item, 0, true);
    notify('口播音频暂时不可用，正在显示文稿。');
  } else if (item.kind !== 'song') {
    failureAndContinue('temporary', '这段口播暂时无法播放，将继续下一首推荐。');
  } else {
    const url = new URL(item.url, location.href);
    if (!recoveryState || recoveryState.item !== item) recoveryState = { item, exclude: [], offset: position() };
    else recoveryState.offset = Math.max(recoveryState.offset, position());
    if (!mediaRetryUsed && url.origin === location.origin && /\/s\/[^/]+\/[^/]+\.mp3$/.test(url.pathname)) {
      const offset = position();
      mediaRetryUsed = true;
      resetMedia(true);
      mode = 'recovering'; playing = true;
      notify('音源连接中断，正在重新获取可用地址…');
      mediaRetryTimer = setTimeout(() => activate(offset, true, true, true), 500);
      renderPlayback();
      return;
    }
    recoverSong();
  }
  renderPlayback();
}
function songIdentity(item) {
  if (item.source && item.id) return { source: item.source === 'id' ? 'netease' : item.source, id: item.id };
  try {
    const match = new URL(item.url, location.href).pathname.match(/\/s\/([^/]+)\/([^/]+)\.mp3$/);
    if (match) return { source: match[1] === 'id' ? 'netease' : match[1], id: decodeURIComponent(decodeURIComponent(match[2])) };
  } catch { /* A malformed address still permits recovery by song title. */ }
  return null;
}
async function recoverSong() {
  const item = current();
  if (item?.kind !== 'song' || recoveryRequest) return;
  const state = recoveryState?.item === item ? recoveryState : { item, exclude: [], offset: position() };
  recoveryState = state;
  const identity = songIdentity(item);
  if (identity && !state.exclude.some(candidate => candidate.source === identity.source && candidate.id === identity.id)) state.exclude.push(identity);
  resetMedia(true);
  const token = mediaGeneration, controller = new AbortController(); recoveryRequest = controller;
  mode = 'recovering'; playing = true;
  notify('正在检索其他渠道的匹配音源…'); renderPlayback();
  try {
    const data = await request('/api/playback/resolve', { title: item.title, artist: item.artist, ...identity, exclude: state.exclude }, controller);
    if (controller.signal.aborted || token !== mediaGeneration || current() !== item) return;
    if (data.status === 'available') {
      const replacement = normalizeItems([data.item])[0], replacementId = replacement && songIdentity(replacement);
      if (!replacement || replacement.kind !== 'song' || replacement.url === item.url || (replacementId && state.exclude.some(candidate => candidate.source === replacementId.source && candidate.id === replacementId.id))) {
        await failureAndContinue('temporary', '音源检索暂未完成，将继续下一首推荐。'); return;
      }
      Object.assign(item, replacement, { requested: item.requested || replacement.requested, recommendation: replacement.recommendation || item.recommendation, unavailable: false });
      mediaRetryUsed = true;
      notify('已找到其他渠道音源，正在连接…');
      activate(state.offset, true, true);
    } else if (data.status === 'unavailable') {
      item.unavailable = true; consecutiveUnavailable++;
      await failureAndContinue('unavailable', `《${item.title}》未找到可用的匹配音源，将继续下一首推荐。`);
    } else {
      await failureAndContinue(data.status, data.notice, data.retry_after);
    }
  } catch (error) {
    if (token !== mediaGeneration || current() !== item || (controller.signal.aborted && controller.signal.reason !== 'timeout')) return;
    await failureAndContinue(error.status || 'temporary', error.message, error.retry_after);
  } finally { if (recoveryRequest === controller) recoveryRequest = null; renderPlayback(); }
}
function showProgrammePreparation(controller) {
  if (limitAnnounced) return;
  if (controller.signal.aborted || controller.preparation || current() && playing && ['media', 'text'].includes(mode)) return;
  const reason = queue.length ? 'preparing' : 'starting';
  const message = reason === 'preparing'
    ? '小蓝正在准备下一期，请稍等片刻，音乐马上回来。'
    : '小蓝正在准备这一期节目，请稍等片刻，音乐马上开始。';
  mode = 'announcement'; playing = true;
  notify(message); addMessage('小蓝', message); renderPlayback();
  controller.preparation = announce(reason, message).then(completed => {
    if (completed && generation === controller && programmePreloader.get(controller.programmeKey)?.status === 'loading') { mode = 'waiting'; playing = true; renderPlayback(); }
    return completed;
  });
}
async function generateShow({ replace = false, seed = '', preparationAnnouncement = true, automatic = false } = {}) {
  if (generation && !replace) return;
  if (replace) { cancelProgrammeWait(); programmePreloader.cancel(); }
  const theme = selected, key = programmeKey(seed);
  let job = programmePreloader.get(key);
  // Background work yields a protected budget to foreground playback. Its
  // failure must not impose a global cooldown on a real user request.
  if (job?.status === 'failed' && job.prefetch) { programmePreloader.cancel(); job = null; }
  if (quotaUntil > Date.now() && !['ready', 'loading'].includes(job?.status)) {
    if (current()) await failureAndContinue('limited', '音源请求额度暂未恢复，将尝试下一首可用推荐。', Math.ceil((quotaUntil - Date.now()) / 1000));
    else scheduleRecommendation(0);
    return;
  }
  chatRequest?.abort();
  cancelRecovery(); cancelContinuation();
  programmeVersion++;
  clearNotice();
  if (!job || job.status === 'failed' && job.retryAt <= Date.now()) {
    job = programmePreloader.start(key, { exclude: episodeExclude(), theme: theme.name, recommendation: recommendations?.request(seed), prefetch: false });
  }
  const controller = job.controller;
  controller.programmeKey = key; controller.automatic = automatic;
  generation = controller;
  if (preparationAnnouncement && job.status !== 'ready' && job.status !== 'failed') showProgrammePreparation(controller);
  renderPlayback();
  try {
    if (job.status === 'failed') throw Object.assign(new Error(job.error.message), { status: job.error.status, retry_after: Math.ceil((job.retryAt - Date.now()) / 1000) });
    const data = job.status === 'ready' ? job.data : await job.promise;
    if (controller.signal.aborted || generation !== controller) return;
    if (controller.preparation && !await controller.preparation) return;
    if (controller.signal.aborted || generation !== controller) return;
    if (key !== programmeKey(seed)) {
      generation = null; programmePreloader.cancel();
      return generateShow({ seed, automatic });
    }
    if (!programmePreloader.take(key)) return;
    generation = null;
    if (data.meta?.recommendation?.limited) rememberFailure('limited', data.meta.recommendation.retry_after);
    else { quotaUntil = 0; limitAnnounced = false; cachedFailures = []; cachedPlayed = []; }
    clearNotice();
    programmeVersion++;
    chatRequest?.abort();
    interrupt = null; queue = data.items; index = 0;
    recommendations?.setSummary(data.meta?.recommendation);
    activeTheme = themes.find(item => item.name === data.meta?.theme) || theme;
    selectTheme(activeTheme); activate();
    if (typeof data.notice === 'string' && data.notice) notify(data.notice);
  } catch (error) {
    if (generation !== controller || controller.signal.aborted && controller.signal.reason !== 'timeout') return;
    if (job.prefetch) {
      generation = null; programmePreloader.cancel();
      return generateShow({ seed, automatic, preparationAnnouncement });
    }
    // Release the generation guard before the automatic continuation is armed.
    if (generation === controller) generation = null;
    if (current() && playing && ['media', 'text'].includes(mode)) {
      notify('下一期暂未准备好，当前节目会继续播放。');
    } else await failureAndContinue(error.status || 'temporary', error.message || '节目暂未生成，将自动继续推荐。', error.retry_after);
  } finally { if (generation === controller) generation = null; renderPlayback(); }
}
function addMessage(speaker, text, user = false) {
  const entry = document.createElement('div'); entry.className = `chat-entry${user ? ' user' : speaker === '点歌' ? ' song' : ''}`;
  const name = document.createElement('span'); name.className = 'speaker'; name.textContent = speaker;
  if (!user) name.prepend(icon(speaker === '点歌' ? 'Music2' : 'Mic2'));
  const body = document.createElement('p'); body.textContent = text;
  entry.append(name, body); $('chat-log').append(entry);
  while ($('chat-log').querySelectorAll('.chat-entry').length > 40) $('chat-log').querySelector('.chat-entry').remove();
  $('chat-log').scrollTop = $('chat-log').scrollHeight;
  return name;
}
function updateChatComposer() {
  const input = $('message'), busy = Boolean(chatRequest);
  const count = $('message-count');
  count.textContent = `${input.value.length} / 1000`;
  count.classList.toggle('near-limit', input.value.length >= 700);
  $('send').disabled = busy || !input.value.trim();
  $('chat-form').setAttribute('aria-busy', String(busy));
  const label = busy ? '正在发送' : '发送给小蓝';
  $('send').setAttribute('aria-label', label); $('send').dataset.tip = label;
  setIcon('send-icon', busy ? 'LoaderCircle' : 'Send');
  if (input.clientWidth) {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, parseFloat(getComputedStyle(input).maxHeight))}px`;
  }
}
function applyActions(actions) {
  const theme = actions.find(action => action.type === 'play_theme');
  if (theme) { selectTheme(themes.find(item => item.name === theme.theme) || selected, true); generateShow({ replace: true }); return; }
  for (const action of actions) {
    if (action.type === 'pause') pausePlayback();
    if (action.type === 'resume' && !playing) togglePlay();
    if (action.type === 'next') advance(true, false, true);
    if (action.type === 'prev') previous();
    if (action.type === 'stop') stop();
  }
}
async function sendChat(event, requestedMessage) {
  event?.preventDefault();
  const message = requestedMessage || $('message').value.trim();
  if (!message || chatRequest) return;
  const controller = new AbortController(), version = programmeVersion; chatRequest = controller;
  $('chat-error').hidden = true; $('chat-status').textContent = '小蓝正在回应…';
  updateChatComposer();
  if (requestedMessage) $('library-status').textContent = '小蓝正在处理点播…';
  const label = addMessage('你', message, true);
  try {
    const data = await request('/api/intent', { message, exclude: recent, state: { playing, paused: !playing, current: current()?.title || '', theme: activeTheme.name, auto: $('auto').checked } }, controller);
    if (controller.signal.aborted || version !== programmeVersion) { label.textContent = '你 · 已取消'; return; }
    const items = normalizeItems(data.items), actions = Array.isArray(data.actions) ? data.actions.filter(action => action && typeof action.type === 'string') : [];
    const notice = typeof data.notice === 'string' ? data.notice.trim() : '';
    if (!items.length && !actions.length && !notice) throw new Error('小蓝暂时没有回应，请再试一次。');
    if (!requestedMessage && $('message').value.trim() === message) $('message').value = '';
    updateChatComposer();
    for (const item of items) addMessage(item.kind === 'song' ? '点歌' : '小蓝', item.kind === 'song' ? item.title : item.text || item.title);
    if (notice) {
      if (!['unavailable', 'limited', 'temporary'].includes(data.availability) && !items.some(item => item.kind !== 'song' && item.text === notice)) addMessage('小蓝', notice);
      notify(notice);
    }
    for (const action of actions) if (action.type === 'set_auto') { $('auto').checked = action.on === true; $('auto').dispatchEvent(new Event('change')); }
    if (['unavailable', 'limited', 'temporary'].includes(data.availability)) {
      await failureAndContinue(data.availability, notice, data.retry_after);
    } else insert(items, () => { if (version === programmeVersion) applyActions(actions); });
  } catch (error) {
    label.textContent = controller.signal.aborted && controller.signal.reason !== 'timeout' ? '你 · 已取消' : '你 · 未发送';
    if (controller.signal.aborted && controller.signal.reason !== 'timeout') return;
    $('chat-error').textContent = error.message || '消息发送失败，请重试。'; $('chat-error').hidden = false;
    await failureAndContinue(error.status || 'temporary', error.message || '点播服务暂时连接失败，将继续下一首推荐。', error.retry_after);
  } finally { if (chatRequest === controller) chatRequest = null; updateChatComposer(); $('chat-status').textContent = ''; if (requestedMessage) $('library-status').textContent = ''; }
}

$('today').textContent = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date());
$('demo-badge').hidden = !demo;
$('generate').addEventListener('click', () => { primePlayback(); generateShow(); });
$('cancel-generate').addEventListener('click', pausePlayback);
$('play').addEventListener('click', () => { if (!playing && !audio.getAttribute('src')) primePlayback(); togglePlay(); });
$('previous').addEventListener('click', previous);
$('next').addEventListener('click', () => advance(true, false, true));
$('stop').addEventListener('click', stop);
function showLyrics() {
  window.dispatchEvent(new Event('tingjian:show-lyrics'));
  $('lyrics-lines').focus({ preventScroll: true });
  $('lyrics-follow').checked = true;
  $('lyrics-follow').dispatchEvent(new Event('change'));
}
$('lyrics-toggle').addEventListener('click', showLyrics);
$('player-lyric').addEventListener('click', showLyrics);
$('retry').addEventListener('click', () => { const action = retryAction; clearNotice(); primePlayback(); action?.(); });
$('dismiss-notice').addEventListener('click', clearNotice);
$('auto').addEventListener('change', () => {
  if (!$('auto').checked) {
    if (generation?.automatic) pausePlayback();
    else if (!generation) programmePreloader.cancel({ keepReady: true });
    return;
  }
  primePlayback();
  if (!current() && !generation) generateShow({ automatic: true });
  else maybePrepareNext();
});
$('chat-form').addEventListener('submit', event => { primePlayback(); sendChat(event); });
$('message').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); sendChat(); } });
$('message').addEventListener('input', updateChatComposer);
new ResizeObserver(updateChatComposer).observe($('message').parentElement);
$('volume').addEventListener('input', event => { volume = Number(event.target.value) / 100; muted = volume === 0; updateVolume(); });
$('mute').addEventListener('click', () => { muted = !muted; if (!muted && !volume) volume = .75; updateVolume(); });
function updateVolume() {
  // Narration is mastered to -14 LUFS; trim the louder online music sources.
  audio.volume = volume * (current()?.kind === 'song' ? .85 : 1); audio.muted = muted;
  if (announcementAudio) { announcementAudio.volume = volume; announcementAudio.muted = muted; }
  const slider = $('volume');
  slider.value = muted ? 0 : volume * 100;
  slider.style.setProperty('--range-fill', `${slider.value}%`);
  $('volume-value').textContent = `${Math.round(muted ? 0 : volume * 100)}%`;
  const label = muted ? '取消静音' : '静音'; $('mute').setAttribute('aria-label', label); $('mute').dataset.tip = label;
  setIcon('volume-icon', muted ? 'VolumeX' : 'Volume2');
}
function adjustVolume(delta) {
  if (muted && delta > 0) muted = false;
  else if (!muted) volume = Math.max(0, Math.min(1, volume + delta));
  muted = volume === 0;
  updateVolume();
}
$('seek').addEventListener('input', event => { if (mode === 'media' && Number.isFinite(audio.duration)) { audio.currentTime = audio.duration * Number(event.target.value) / 1000; renderProgress(); } });
audio.addEventListener('loadedmetadata', () => { if (mode !== 'media') return; if (nextSeek && Number.isFinite(audio.duration)) audio.currentTime = Math.min(nextSeek, Math.max(0, audio.duration - .1)); if (current() && Number.isFinite(audio.duration)) current().duration = audio.duration; nextSeek = 0; renderProgress(); });
audio.addEventListener('timeupdate', renderProgress);
audio.addEventListener('ended', () => { if (mode === 'media') advance(); });
audio.addEventListener('error', handleMediaError);
audio.addEventListener('pause', () => { if (mode === 'media' && audio.paused) { playing = false; renderPlayback(); } });
audio.addEventListener('playing', () => {
  if (mode !== 'media' || audio.paused) return;
  playing = true; autoplayBlocked = false;
  const notice = $('notice-text').textContent;
  if (notice === '浏览器拦截了自动播放，回到本页会自动重试。' || mediaRetryUsed && ['音源连接中断，正在重新获取可用地址…', '已找到其他渠道音源，正在连接…'].includes(notice)) clearNotice();
  const item = current();
  if (item?.kind === 'song') {
    consecutiveUnavailable = 0; item.unavailable = false;
    if (item.cached) cachedPlayed = [...new Set([...cachedPlayed, item.title])].slice(-500);
  }
  if (item?.kind === 'song' && item !== lastRecentItem) {
    recent = [...recent.filter(title => title !== item.title), item.title].slice(-RECENT_LIMIT);
    lastRecentItem = item;
  }
  listening?.recordPlay(); renderPlayback();
});
window.addEventListener('pagehide', pausePlayback);
document.querySelectorAll('.nav-link').forEach(link => link.addEventListener('click', () => { document.querySelectorAll('.nav-link').forEach(item => item.classList.toggle('active', item === link)); }));
listening = createListeningExperience({
  demo, icon,
  state: () => ({ item: current(), theme: current() ? activeTheme : selected, playing, mode, busy: Boolean(chatRequest), next: interrupt ? interrupt.items[interrupt.index + 1] || queue[interrupt.originalIndex] : queue[index + 1] }),
  play: () => { if (!playing) togglePlay(); }, pause: pausePlayback, next: () => advance(true, false, true), previous, stop,
  seek: seconds => { if (mode === 'media' && Number.isFinite(audio.duration)) { audio.currentTime = Math.max(0, Math.min(audio.duration, seconds)); renderProgress(); } },
  replay: title => { if (chatRequest) { notify('小蓝正在回应，请稍后再点播。'); return; } sendChat(undefined, `请播放《${title}》`); },
  notify, adjustVolume
});
lyrics = createLyricsExperience({ audio, state: current, demo,
  seek: seconds => { if (mode === 'media' && Number.isFinite(audio.duration)) { audio.currentTime = Math.max(0, Math.min(audio.duration, seconds)); renderProgress(); } }
});
recommendations = createRecommendationExperience({ demo, icon, notify,
  state: () => ({ item: current(), busy: Boolean(generation) }),
  signals: () => listening.recommendationSignals(),
  related: seed => generateShow({ seed })
});
createQuietLayout({ icon });
loadVisitStats();
updateVolume(); selectTheme(selected);
setInterval(syncThemeWithSystemTime, 60000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  syncThemeWithSystemTime();
  // 浏览器若在后台拒绝了真正的音源，回到本页时自动续播，不需要再次点击。
  if (autoplayBlocked && mode === 'media' && current()) { autoplayBlocked = false; playMedia(); }
});
