import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../backend/static/listening.js', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../backend/static/app.js', import.meta.url), 'utf8');
const storageKey = 'tingjian.library.v1';
const historyEntry = index => ({ title: `Artist - Song ${index}`, theme: '城市漫游', at: index + 1 });

function listeningWithHistory(history) {
  const storage = new Map([[storageKey, JSON.stringify({ favorites: [], history })]]);
  const node = () => ({
    dataset: {}, style: { setProperty() {} },
    setAttribute() {}, append() {}, replaceChildren() {}, addEventListener() {},
  });
  const state = { item: null, theme: { name: '城市漫游' }, mode: 'media' };
  const context = {
    actions: { demo: false, icon: node, state: () => state },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) },
    navigator: {},
    document: {
      documentElement: { dataset: {} },
      getElementById: node, createElement: node, querySelector: node, addEventListener() {},
    },
  };
  const experience = vm.runInNewContext(`${source}\ncreateListeningExperience(actions);`, context);
  return { experience, state, saved: () => JSON.parse(storage.get(storageKey)) };
}

test('existing saved histories retain 300 tracks and provide oldest-first exclusion signals', () => {
  const history = Array.from({ length: 350 }, (_, index) => historyEntry(349 - index));
  const { experience } = listeningWithHistory(history);
  const signals = Array.from(experience.recommendationSignals().history);
  assert.equal(signals.length, 300);
  assert.equal(signals[0], 'Artist - Song 50');
  assert.equal(signals.at(-1), 'Artist - Song 349');
});

test('legacy 50-track histories grow to 300 and discard the oldest only when full', () => {
  const history = Array.from({ length: 50 }, (_, index) => historyEntry(49 - index));
  const { experience, state, saved } = listeningWithHistory(history);
  for (let index = 50; index <= 300; index++) {
    state.item = { kind: 'song', title: `Artist - Song ${index}` };
    experience.recordPlay();
  }
  assert.equal(saved().history.length, 300);
  assert.equal(saved().history[0].title, 'Artist - Song 300');
  assert.equal(saved().history.at(-1).title, 'Artist - Song 1');
});

test('history records actual song playback once and keeps replayed titles unique', () => {
  const { experience, state, saved } = listeningWithHistory([historyEntry(1)]);
  state.item = { kind: 'song', title: 'Artist - Song 2' };
  state.mode = 'text';
  experience.recordPlay();
  assert.equal(saved().history.length, 1);
  state.mode = 'media';
  state.item = { kind: 'talk', title: 'Host introduction' };
  experience.recordPlay();
  assert.equal(saved().history.length, 1);
  state.item = { kind: 'song', title: 'Artist - Song 2' };
  experience.recordPlay();
  const recordedAt = saved().history[0].at;
  experience.recordPlay();
  assert.equal(saved().history[0].at, recordedAt);
  state.item = { kind: 'song', title: 'Artist - Song 1' };
  experience.recordPlay();
  assert.deepEqual(saved().history.map(entry => entry.title), ['Artist - Song 1', 'Artist - Song 2']);
});

test('programme exclusion restores 300 saved titles and includes the entire current queue', () => {
  const stored = JSON.stringify({ history: Array.from({ length: 350 }, (_, index) => historyEntry(349 - index)) });
  const queue = Array.from({ length: 8 }, (_, index) => ({ kind: 'song', title: `Queued song ${index}` }));
  const definitions = [
    appSource.match(/^const RECENT_LIMIT = .*$/m)[0],
    appSource.match(/function loadRecentTitles\(\) \{[\s\S]*?\n\}/)[0],
    appSource.match(/function episodeExclude\(\) \{[\s\S]*?\n\}/)[0],
  ].join('\n');
  const excluded = Array.from(vm.runInNewContext(`${definitions}\nconst recent = loadRecentTitles(); episodeExclude();`, {
    demo: false, queue, localStorage: { getItem: () => stored },
  }));
  assert.equal(excluded.length, 308);
  assert.equal(excluded[0], 'Artist - Song 50');
  assert.equal(excluded[299], 'Artist - Song 349');
  assert.deepEqual(excluded.slice(-8), queue.map(item => item.title));
});
