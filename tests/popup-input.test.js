const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function element(value = '') {
  const listeners = new Map();
  return {
    value,
    listeners,
    parentElement: { querySelector: () => null },
    classList: { add() {}, remove() {}, toggle() { return true; } },
    addEventListener(type, listener) { listeners.set(type, listener); },
    setAttribute() {},
    getBoundingClientRect() { return { top: 0 }; }
  };
}

function popupContext({ stored = {}, url = 'https://example.com' } = {}) {
  const elements = {
    boostSummary: element(),
    boostEditor: element(),
    boostSpeed: element('3'),
    boostKey: element('X'),
    boostSpeedUp: element(),
    boostSpeedDown: element(),
    boostKeyToast: element(),
    boostEditorKeyDisplay: element(),
    boostSummarySpeed: element(),
    boostSummaryKey: element(),
    speedUp: element(),
    speedDown: element(),
    customSpeed: element('1'),
    setCustomSpeed: element(),
    playingSpeed: element(),
    preset: Object.assign(element(), { dataset: { speed: '2' } })
  };
  const storageWrites = [];
  let load;
  let hide;
  const context = vm.createContext({
    chrome: {
      storage: {
        onChanged: { addListener() {} },
        sync: {
          async get() { return structuredClone(stored); },
          async set(value) {
            storageWrites.push(value);
            Object.assign(stored, structuredClone(value));
          }
        }
      },
      tabs: {
        async query() { return [{ id: 1, url }]; },
        async sendMessage() { return { success: true }; }
      }
    },
    document: {
      activeElement: null,
      documentElement: {},
      addEventListener(type, listener) { if (type === 'DOMContentLoaded') load = listener; },
      getElementById(id) { return elements[id] || null; },
      querySelectorAll(selector) { return selector === '.speed-button' ? [elements.preset] : []; }
    },
    URL,
    navigator: {},
    window: {
      innerHeight: 800,
      addEventListener(type, listener) { if (type === 'pagehide') hide = listener; }
    },
    VideoSpeedShortcuts: { getShortcutConfig: () => ({}) },
    VideoSpeedLocalization: {
      formatNumberForInput: String,
      formatPlaybackRate: speed => `${speed}x`
    },
    console,
    setTimeout: (callback, delay) => setTimeout(callback, delay).unref(),
    clearTimeout
  });

  vm.runInContext(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'), context);
  vm.runInContext('setupEventListeners()', context);
  return { context, elements, storageWrites, load: () => load(), close: () => hide() };
}

test('dismissing the custom speed keyboard applies the entered speed', () => {
  const { context, elements } = popupContext();
  elements.customSpeed.value = '2.25';
  elements.customSpeed.listeners.get('input')();

  elements.customSpeed.listeners.get('blur')();

  assert.equal(vm.runInContext('currentSpeed', context), 2.25);
  assert.equal(elements.customSpeed.value, '2.25');
});

test('dismissing the temporary boost keyboard commits and formats its entered speed', async () => {
  const { context, elements, storageWrites } = popupContext();
  elements.boostSpeed.value = '4.25';

  elements.boostSpeed.listeners.get('blur')();
  await Promise.resolve();

  assert.equal(vm.runInContext('boostSpeed', context), 4.25);
  assert.equal(elements.boostSpeed.value, '4.25');
  assert.equal(storageWrites.at(-1).temporaryBoostSpeed, 4.25);
});

async function openPopup(options) {
  const popup = popupContext({
    ...options,
    stored: Object.assign(options.stored, { hasSeenPinSuggestion: true })
  });
  await popup.load();
  return popup;
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('a set custom speed stays in the box for its site after choosing a preset', async () => {
  const stored = {};
  const a = await openPopup({ stored, url: 'https://www.a.com/watch' });
  a.elements.customSpeed.value = '1.75';
  a.elements.customSpeed.listeners.get('input')();
  a.elements.setCustomSpeed.listeners.get('click')();
  a.elements.preset.listeners.get('click')();
  await settle();
  assert.equal(vm.runInContext('currentSpeed', a.context), 2);
  assert.equal(a.elements.customSpeed.value, '1.75');

  // Merely focusing and leaving the box keeps the preset playing.
  a.elements.customSpeed.listeners.get('blur')();
  assert.equal(vm.runInContext('currentSpeed', a.context), 2);

  const b = await openPopup({ stored, url: 'https://b.com' });
  b.elements.customSpeed.value = '1.25';
  b.elements.customSpeed.listeners.get('input')();
  b.elements.setCustomSpeed.listeners.get('click')();
  await settle();
  assert.deepEqual(stored.customSpeeds, { 'a.com': 1.75, 'b.com': 1.25 });

  stored.domainSpeeds = { 'a.com': 2 };
  const reopened = await openPopup({ stored, url: 'https://a.com' });
  assert.equal(reopened.elements.customSpeed.value, '1.75');
  assert.equal(vm.runInContext('currentSpeed', reopened.context), 2);
  reopened.elements.setCustomSpeed.listeners.get('click')();
  assert.equal(vm.runInContext('currentSpeed', reopened.context), 1.75);
});

test('the arrows step and save the custom speed, not the playing preset', async () => {
  const stored = { customSpeeds: { 'a.com': 1.75 }, domainSpeeds: { 'a.com': 2 } };
  const { context, elements } = await openPopup({ stored, url: 'https://a.com' });
  elements.speedUp.listeners.get('click')();
  await settle();
  assert.equal(vm.runInContext('currentSpeed', context), 1.8);
  assert.equal(elements.customSpeed.value, '1.8');
  assert.equal(stored.customSpeeds['a.com'], 1.8);
});

test('rapid steps are saved in few writes, and closing the popup keeps the last one', async () => {
  const stored = { customSpeeds: { 'a.com': 1.75, 'b.com': 3 } };
  const { elements, storageWrites, close } = await openPopup({ stored, url: 'https://a.com' });
  for (let step = 0; step < 50; step++) elements.speedUp.listeners.get('click')();
  assert.equal(storageWrites.length, 1);
  close();
  close();
  assert.equal(storageWrites.length, 2);
  assert.deepEqual(stored.customSpeeds, { 'a.com': 4.25, 'b.com': 3 });
});

test('a speed no control shows is displayed apart from the custom speed', async () => {
  const stored = { customSpeeds: { 'a.com': 1.75 }, domainSpeeds: { 'a.com': 2.15 } };
  const { elements } = await openPopup({ stored, url: 'https://a.com' });
  assert.equal(elements.playingSpeed.hidden, false);
  assert.equal(elements.playingSpeed.textContent, '2.15x');
  assert.equal(elements.customSpeed.value, '1.75');
  elements.preset.listeners.get('click')();
  assert.equal(elements.playingSpeed.hidden, true);
  elements.setCustomSpeed.listeners.get('click')();
  assert.equal(elements.playingSpeed.hidden, true);
});

test('leaving an unedited box never changes the speed, even if its value went stale', async () => {
  const stored = { customSpeeds: { 'a.com': 3 }, domainSpeeds: { 'a.com': 2 } };
  const { context, elements } = await openPopup({ stored, url: 'https://a.com' });
  elements.customSpeed.value = '2.5';
  elements.customSpeed.listeners.get('blur')();
  assert.equal(vm.runInContext('currentSpeed', context), 2);
  assert.equal(elements.customSpeed.value, '3');
});
