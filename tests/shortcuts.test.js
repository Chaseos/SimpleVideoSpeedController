const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const shortcuts = require('../shortcuts.js');

const macConfig = shortcuts.getShortcutConfig({ platform: 'MacIntel' });
const windowsConfig = shortcuts.getShortcutConfig({
  userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'
});

function keyboardEvent(code, modifiers = {}) {
  return {
    code,
    repeat: false,
    ctrlKey: false,
    shiftKey: false,
    metaKey: false,
    altKey: false,
    getModifierState: name => name === 'AltGraph' && modifiers.altGraph === true,
    ...modifiers
  };
}

function permutations(values) {
  if (values.length === 1) return [values];
  return values.flatMap((value, index) =>
    permutations(values.filter((_, candidateIndex) => candidateIndex !== index))
      .map(rest => [value, ...rest])
  );
}

test('selects Command + Option on macOS and Ctrl + Shift elsewhere', () => {
  assert.deepEqual(macConfig.requiredModifierPrefixes, ['Meta', 'Alt']);
  assert.equal(macConfig.primaryLabel, '⌘');
  assert.equal(macConfig.secondaryLabel, '⌥');

  assert.deepEqual(windowsConfig.requiredModifierPrefixes, ['Control', 'Shift']);
  assert.deepEqual(windowsConfig.forbiddenModifierPrefixes, ['Meta', 'Alt']);
  assert.equal(windowsConfig.primaryLabel, 'Ctrl');
  assert.equal(windowsConfig.secondaryLabel, 'Shift');

  const linuxConfig = shortcuts.getShortcutConfig({ platform: 'Linux x86_64' });
  assert.deepEqual(linuxConfig.requiredModifierPrefixes, ['Control', 'Shift']);
});

test('matches platform modifiers and rejects the former Windows chord and AltGr', () => {
  assert.equal(shortcuts.matchesOneShotModifiers(
    keyboardEvent('Digit1', { metaKey: true, altKey: true }),
    macConfig
  ), true);
  assert.equal(shortcuts.matchesOneShotModifiers(
    keyboardEvent('Digit1', { ctrlKey: true, shiftKey: true }),
    windowsConfig
  ), true);
  assert.equal(shortcuts.matchesOneShotModifiers(
    keyboardEvent('Digit1', { metaKey: true, altKey: true }),
    windowsConfig
  ), false);
  assert.equal(shortcuts.matchesOneShotModifiers(
    keyboardEvent('Digit1', { ctrlKey: true, shiftKey: true, altKey: true }),
    windowsConfig
  ), false);
  assert.equal(shortcuts.matchesOneShotModifiers(
    keyboardEvent('Digit1', { ctrlKey: true, shiftKey: true, altGraph: true }),
    windowsConfig
  ), false);
});

test('keeps one-shot shortcuts modifier-first', () => {
  const actionFirst = [
    keyboardEvent('Equal'),
    keyboardEvent('ControlLeft', { ctrlKey: true }),
    keyboardEvent('ShiftLeft', { ctrlKey: true, shiftKey: true })
  ];
  assert.equal(actionFirst.some(event =>
    shortcuts.resolveOneShot(event, 1, null, windowsConfig) !== null
  ), false);

  assert.deepEqual(
    shortcuts.resolveOneShot(
      keyboardEvent('Equal', { ctrlKey: true, shiftKey: true }),
      1,
      null,
      windowsConfig
    ),
    { nextSpeed: 1.05, preMaxSpeed: null }
  );
});

test('preserves tuning, reset, number cycling, repeat, and 16x behavior', () => {
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Equal', false, 1, null, windowsConfig),
    { nextSpeed: 1.05, preMaxSpeed: null }
  );
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Minus', false, 0.1, null, windowsConfig),
    { nextSpeed: 0.1, preMaxSpeed: null }
  );
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Backspace', false, 3, null, windowsConfig),
    { nextSpeed: 1, preMaxSpeed: null }
  );
  assert.equal(
    shortcuts.resolveSpeedShortcut('Delete', false, 3, null, windowsConfig),
    null
  );
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Delete', false, 3, null, macConfig),
    { nextSpeed: 1, preMaxSpeed: null }
  );

  assert.equal(shortcuts.resolveSpeedShortcut('Digit2', false, 1, null, windowsConfig).nextSpeed, 2);
  assert.equal(shortcuts.resolveSpeedShortcut('Digit2', false, 2, null, windowsConfig).nextSpeed, 2.5);
  assert.equal(shortcuts.resolveSpeedShortcut('Digit2', false, 2.5, null, windowsConfig).nextSpeed, 2);
  assert.equal(shortcuts.resolveSpeedShortcut('Digit2', true, 1, null, windowsConfig).nextSpeed, null);

  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Digit0', false, 1.25, null, windowsConfig),
    { nextSpeed: 16, preMaxSpeed: 1.25 }
  );
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Digit0', false, 16, 1.25, windowsConfig),
    { nextSpeed: 1.25, preMaxSpeed: null }
  );
  assert.deepEqual(
    shortcuts.resolveSpeedShortcut('Digit0', false, 16, null, windowsConfig),
    { nextSpeed: 1, preMaxSpeed: null }
  );
});

test('Temporary Boost activates in every key order and ends after any required release', () => {
  const platformCases = [
    { config: windowsConfig, requiredCodes: ['ControlLeft', 'ShiftRight', 'KeyX'] },
    { config: macConfig, requiredCodes: ['MetaRight', 'AltLeft', 'KeyX'] }
  ];

  for (const { config, requiredCodes } of platformCases) {
    for (const order of permutations(requiredCodes)) {
      const pressed = new Set();
      for (const code of order) pressed.add(code);
      assert.equal(
        shortcuts.isBoostChordPressed(pressed, 'KeyX', config),
        true,
        `expected activation for ${order.join(', ')}`
      );

      for (const releasedCode of requiredCodes) {
        const afterRelease = new Set(pressed);
        afterRelease.delete(releasedCode);
        assert.equal(
          shortcuts.isBoostChordPressed(afterRelease, 'KeyX', config),
          false,
          `expected release of ${releasedCode} to end boost`
        );
      }
    }
  }
});

test('Temporary Boost rejects legacy, extra modifier, AltRight, AltGraph, and stale action keys', () => {
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['MetaLeft', 'AltLeft', 'KeyX']),
    'KeyX',
    windowsConfig
  ), false);
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['ControlLeft', 'ShiftLeft', 'MetaLeft', 'KeyX']),
    'KeyX',
    windowsConfig
  ), false);
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['ControlLeft', 'ShiftLeft', 'AltRight', 'KeyX']),
    'KeyX',
    windowsConfig
  ), false);
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['ControlLeft', 'ShiftLeft', 'KeyX']),
    'KeyX',
    windowsConfig,
    true
  ), false);
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['ControlLeft', 'ShiftLeft', 'KeyX']),
    'KeyY',
    windowsConfig
  ), false);
});

test('macOS Temporary Boost remains compatible with Option modifier reporting', () => {
  assert.equal(shortcuts.isBoostChordPressed(
    new Set(['MetaLeft', 'AltLeft', 'KeyX']),
    'KeyX',
    macConfig,
    true
  ), true);
});

function createContentHarness(platform = 'Win32', uiLocale = '', savedSpeed = 1, options = {}) {
  const documentListeners = new Map();
  const windowListeners = new Map();
  const storageListeners = [];
  let queryCount = 0;
  let toastElement;
  class HTMLMediaElement {
    constructor() {
      this.playbackRate = 1;
      this.isConnected = true;
      this.listeners = new Map();
    }
    addEventListener(type, listener) { this.listeners.set(type, listener); }
  }
  const makeVideo = () => new HTMLMediaElement();
  const video = Object.assign(makeVideo(), options.video);
  const videos = [video];
  const timers = new Map();
  const intervals = [];
  let timerID = 0;
  let mutationCallback;
  let messageCallback;
  const makeElement = () => ({
    id: '',
    textContent: '',
    style: {},
    appendChild() {}
  });
  const document = {
    hidden: false,
    documentElement: { lang: '' },
    head: { appendChild() {} },
    body: {
      appendChild(element) {
        if (element.id === 'speed-toast') toastElement = element;
      }
    },
    createElement: makeElement,
    querySelector: () => null,
    querySelectorAll: selector => {
      queryCount++;
      return selector === 'video, audio' ? videos : [];
    },
    addEventListener(type, listener) {
      documentListeners.set(type, listener);
    }
  };
  const window = {
    location: { hostname: 'example.com' },
    addEventListener(type, listener) {
      windowListeners.set(type, listener);
    }
  };
  window.top = window;

  const context = vm.createContext({
    chrome: {
      i18n: {
        getMessage: name => name === '@@ui_locale' ? uiLocale : ''
      },
      runtime: {
        onMessage: { addListener(listener) { messageCallback = listener; } },
        sendMessage: () => Promise.resolve({ success: true })
      },
      storage: {
        onChanged: { addListener: listener => storageListeners.push(listener) },
        sync: {
          get: async () => ({
            domainSpeeds: { 'example.com': savedSpeed },
            temporaryBoostSpeed: 3,
            temporaryBoostKey: 'X'
          }),
          set: async () => {}
        }
      }
    },
    console: { log() {}, error() {} },
    document,
    window,
    HTMLElement: class {},
    HTMLMediaElement,
    navigator: { platform },
    MutationObserver: class {
      constructor(callback) { mutationCallback = callback; }
      observe() {}
    },
    URL,
    setInterval: callback => intervals.push(callback),
    setTimeout(callback, delay) {
      timers.set(++timerID, { callback, delay });
      return timerID;
    },
    clearTimeout(id) { timers.delete(id); }
  });

  const projectRoot = path.resolve(__dirname, '..');
  vm.runInContext(fs.readFileSync(path.join(projectRoot, 'localization.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(projectRoot, 'shortcuts.js'), 'utf8'), context);
  if (!options.safari) {
    vm.runInContext(fs.readFileSync(path.join(projectRoot, 'media-receiver.js'), 'utf8'), context);
  } else {
    vm.runInContext(fs.readFileSync(path.join(projectRoot, 'dist/safari/playback-policy.js'), 'utf8'), context);
  }
  vm.runInContext(fs.readFileSync(path.join(projectRoot, options.safari ? 'dist/safari/content.js' : 'content.js'), 'utf8'), context);

  return {
    video,
    videos,
    makeMedia: properties => Object.assign(makeVideo(), properties),
    queryCount: () => queryCount,
    announce: relatedTarget =>
      documentListeners.get('simple-video-speed-controller:played-media')({ relatedTarget }),
    flushTimers(delay) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay === delay) {
          timers.delete(id);
          timer.callback();
        }
      }
    },
    tick: () => intervals.forEach(callback => callback()),
    insertVideo(properties = {}) {
      const added = Object.assign(makeVideo(), properties);
      videos.push(added);
      mutationCallback([{ type: 'childList', addedNodes: [added] }]);
      return added;
    },
    message: request => messageCallback(request, {}, () => {}),
    toast: toastElement,
    storageListeners,
    keydown: event => documentListeners.get('keydown')(event),
    keyup: event => documentListeners.get('keyup')(event),
    blur: () => windowListeners.get('blur')()
  };
}

function dispatchedEvent(code, modifiers = {}) {
  return {
    ...keyboardEvent(code, modifiers),
    preventDefault() {},
    stopPropagation() {}
  };
}

test('Temporary Boost restores speed after release and focus loss and follows preference changes', async () => {
  const harness = createContentHarness();
  await new Promise(resolve => setImmediate(resolve));

  harness.keydown(dispatchedEvent('ControlLeft', { ctrlKey: true }));
  harness.keydown(dispatchedEvent('ShiftLeft', { ctrlKey: true, shiftKey: true }));
  harness.keydown(dispatchedEvent('Digit2', { ctrlKey: true, shiftKey: true }));
  assert.equal(harness.video.playbackRate, 2);

  harness.keydown(dispatchedEvent('KeyX', { ctrlKey: true, shiftKey: true }));
  assert.equal(harness.video.playbackRate, 3);
  assert.equal(harness.toast.textContent, '3x');
  harness.keyup(dispatchedEvent('KeyX', { ctrlKey: true, shiftKey: true }));
  assert.equal(harness.video.playbackRate, 2);
  assert.equal(harness.toast.textContent, '2x');

  harness.keydown(dispatchedEvent('KeyX', { ctrlKey: true, shiftKey: true }));
  harness.storageListeners[0]({ temporaryBoostSpeed: { newValue: 4 } }, 'sync');
  assert.equal(harness.video.playbackRate, 4);
  harness.blur();
  assert.equal(harness.video.playbackRate, 2);

  harness.keydown(dispatchedEvent('ControlLeft', { ctrlKey: true }));
  harness.keydown(dispatchedEvent('ShiftLeft', { ctrlKey: true, shiftKey: true }));
  harness.keydown(dispatchedEvent('KeyX', { ctrlKey: true, shiftKey: true }));
  assert.equal(harness.video.playbackRate, 4);
  harness.storageListeners[0]({ temporaryBoostKey: { newValue: 'Y' } }, 'sync');
  assert.equal(harness.video.playbackRate, 2);
});

test('content toasts use the active UI locale for playback rates', async () => {
  const harness = createContentHarness('Win32', 'de_DE');
  await new Promise(resolve => setImmediate(resolve));

  harness.keydown(dispatchedEvent('ControlLeft', { ctrlKey: true }));
  harness.keydown(dispatchedEvent('ShiftLeft', { ctrlKey: true, shiftKey: true }));
  harness.keydown(dispatchedEvent('Equal', { ctrlKey: true, shiftKey: true }));

  assert.equal(harness.toast.textContent, '1,05x');
});

test('macOS content handling preserves Command + Option one-shots and order-independent boost', async () => {
  const harness = createContentHarness('MacIntel');
  await new Promise(resolve => setImmediate(resolve));

  harness.keydown(dispatchedEvent('Digit2', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 2);

  harness.keydown(dispatchedEvent('Equal', {
    metaKey: true,
    altKey: true,
    shiftKey: true
  }));
  assert.equal(harness.video.playbackRate, 2.05);

  harness.keydown(dispatchedEvent('KeyX'));
  harness.keydown(dispatchedEvent('AltLeft', { altKey: true }));
  harness.keydown(dispatchedEvent('MetaRight', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 3);
  harness.keyup(dispatchedEvent('AltLeft', { metaKey: true }));
  assert.equal(harness.video.playbackRate, 2.05);

  harness.keydown(dispatchedEvent('Delete', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 1);
});

test('non-macOS content handling ignores the former Windows + Alt chord', async () => {
  const harness = createContentHarness('Win32');
  await new Promise(resolve => setImmediate(resolve));

  harness.keydown(dispatchedEvent('Digit4', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 1);

  harness.keydown(dispatchedEvent('KeyX'));
  harness.keydown(dispatchedEvent('MetaLeft', { metaKey: true }));
  harness.keydown(dispatchedEvent('AltLeft', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 1);
});

test('content applies stored and popup speeds to multiple and dynamically inserted videos', async () => {
  const harness = createContentHarness('MacIntel', 'en', 1.75);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.video.playbackRate, 1.75);
  const added = harness.insertVideo();
  harness.flushTimers(100);
  assert.equal(added.playbackRate, 1.75);
  for (const speed of [0.1, 1, 2.35, 16]) {
    harness.message({ action: 'setSpeed', speed });
    assert.deepEqual(harness.videos.map(video => video.playbackRate), [speed, speed]);
  }
});

test('speed lock recovers when a player changes playbackRate or starts playback again', async () => {
  const harness = createContentHarness('MacIntel');
  await new Promise(resolve => setImmediate(resolve));
  harness.message({ action: 'setSpeed', speed: 2 });
  harness.video.playbackRate = 1;
  harness.video.listeners.get('ratechange')({ target: harness.video });
  assert.equal(harness.video.playbackRate, 2);
  harness.video.playbackRate = 1;
  harness.video.listeners.get('play').call(harness.video);
  assert.equal(harness.video.playbackRate, 2);
  harness.message({ action: 'applyTemporaryBoost', sessionId: 'fixture', speed: 4 });
  const added = harness.insertVideo();
  harness.flushTimers(100);
  assert.equal(added.playbackRate, 4);
  harness.message({ action: 'clearTemporaryBoost', sessionId: 'fixture' });
  assert.deepEqual(harness.videos.map(video => video.playbackRate), [2, 2]);
});

test('media played outside the document keeps the speed after moving, without a page search', async () => {
  const harness = createContentHarness('MacIntel', 'en', 1.5);
  await new Promise(resolve => setImmediate(resolve));

  // Both announced while off the page; neither is ever found by the search,
  // as after a move into a closed shadow root.
  const offPage = harness.makeMedia({ isConnected: false });
  const closedShadow = harness.makeMedia({ isConnected: false });
  const queriesBefore = harness.queryCount();
  harness.announce(offPage);
  harness.announce(offPage);
  harness.announce(closedShadow);
  assert.equal(harness.queryCount(), queriesBefore);
  assert.deepEqual([offPage.playbackRate, closedShadow.playbackRate], [1.5, 1.5]);

  harness.message({ action: 'setSpeed', speed: 2 });
  assert.deepEqual([offPage.playbackRate, closedShadow.playbackRate], [2, 2]);
  offPage.playbackRate = 1;
  offPage.listeners.get('ratechange')({ target: offPage });
  assert.equal(offPage.playbackRate, 2);

  // Joining the document doesn't stop control.
  closedShadow.isConnected = true;
  offPage.isConnected = true;
  harness.message({ action: 'setSpeed', speed: 3 });
  assert.deepEqual([offPage.playbackRate, closedShadow.playbackRate], [3, 3]);
});

test('announced media that the search also finds is handled once', async () => {
  const harness = createContentHarness('MacIntel', 'en', 2);
  await new Promise(resolve => setImmediate(resolve));
  let reads = 0;
  let rate = 2;
  Object.defineProperty(harness.video, 'playbackRate', {
    get: () => { reads++; return rate; },
    set: value => { rate = value; }
  });
  harness.announce(harness.video);
  reads = 0;
  harness.message({ action: 'setSpeed', speed: 3 });
  assert.equal(rate, 3);
  assert.equal(reads, 1);
});

test('only media elements announced from the page are taken', async () => {
  const harness = createContentHarness('MacIntel', 'en', 2);
  await new Promise(resolve => setImmediate(resolve));
  const notMedia = { playbackRate: 1, isConnected: false, addEventListener() {} };
  harness.announce(notMedia);
  harness.announce(null);
  harness.message({ action: 'setSpeed', speed: 3 });
  assert.equal(notMedia.playbackRate, 1);
  assert.deepEqual(harness.videos.map(video => video.playbackRate), [3]);
});

test('at 1x the site keeps control of its own playback rate', async () => {
  const harness = createContentHarness('MacIntel');
  await new Promise(resolve => setImmediate(resolve));
  // A live player nudging its rate to catch up, as Twitch does.
  harness.video.playbackRate = 1.03;
  harness.video.listeners.get('ratechange')({ target: harness.video });
  harness.video.listeners.get('timeupdate')({ target: harness.video });
  harness.video.listeners.get('play').call(harness.video);
  harness.video.listeners.get('loadedmetadata').call(harness.video);
  harness.tick();
  assert.equal(harness.video.playbackRate, 1.03);
  const added = harness.insertVideo({ playbackRate: 1.5 });
  harness.flushTimers(100);
  assert.equal(added.playbackRate, 1.5);
});

test('switching to 1x applies it once, then leaves later site changes alone', async () => {
  const harness = createContentHarness('MacIntel', 'en', 2);
  await new Promise(resolve => setImmediate(resolve));
  harness.storageListeners[0]({ domainSpeeds: {
    oldValue: { 'example.com': 2 },
    newValue: { 'example.com': 1 }
  } }, 'sync');
  assert.equal(harness.video.playbackRate, 1);
  harness.video.playbackRate = 1.5;
  harness.video.listeners.get('ratechange')({ target: harness.video });
  harness.tick();
  assert.equal(harness.video.playbackRate, 1.5);

  // Choosing 1x again is an explicit reset of the site's own speed.
  harness.message({ action: 'setSpeed', speed: 1 });
  assert.equal(harness.video.playbackRate, 1);

  harness.message({ action: 'applyTemporaryBoost', sessionId: 'fixture', speed: 3 });
  assert.equal(harness.video.playbackRate, 3);
  harness.message({ action: 'clearTemporaryBoost', sessionId: 'fixture' });
  assert.equal(harness.video.playbackRate, 1);
  harness.video.playbackRate = 1.03;
  harness.video.listeners.get('timeupdate')({ target: harness.video });
  assert.equal(harness.video.playbackRate, 1.03);
});

test('an unrelated site storage update does not undo the current tab speed', async () => {
  const harness = createContentHarness('MacIntel', 'en', 1.5);
  await new Promise(resolve => setImmediate(resolve));
  harness.message({ action: 'setSpeed', speed: 2.5 });
  harness.storageListeners[0]({ domainSpeeds: {
    oldValue: { 'example.com': 1.5, 'other.example': 2 },
    newValue: { 'example.com': 1.5, 'other.example': 2.5 }
  } }, 'sync');
  assert.equal(harness.video.playbackRate, 2.5);

  harness.storageListeners[0]({ domainSpeeds: {
    oldValue: { 'example.com': 1.5 },
    newValue: { 'example.com': 3 }
  } }, 'sync');
  assert.equal(harness.video.playbackRate, 3);
});


const nativeHlsVideo = () => ({
  currentSrc: 'https://media.example/episode.m3u8?token=example',
  readyState: 4,
  querySelectorAll: () => []
});

test('Safari caps native HLS per video for stored, popup, boost, and player reset speeds', async () => {
  const harness = createContentHarness('MacIntel', 'en', 3, { safari: true, video: nativeHlsVideo() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.video.playbackRate, 2);
  const mse = harness.insertVideo({ ...nativeHlsVideo(), currentSrc: 'blob:https://example.com/mse' });
  harness.flushTimers(100);
  assert.equal(mse.playbackRate, 3);
  harness.message({ action: 'setSpeed', speed: 4 });
  assert.deepEqual(harness.videos.map(video => video.playbackRate), [2, 4]);
  assert.match(harness.toast.textContent, /2×/);
  harness.message({ action: 'applyTemporaryBoost', sessionId: 'hls-test', speed: 8 });
  assert.deepEqual(harness.videos.map(video => video.playbackRate), [2, 8]);
  harness.video.playbackRate = 6;
  harness.video.listeners.get('ratechange')({ target: harness.video });
  assert.equal(harness.video.playbackRate, 2);
  harness.message({ action: 'clearTemporaryBoost', sessionId: 'hls-test' });
  assert.deepEqual(harness.videos.map(video => video.playbackRate), [2, 4]);
  harness.video.playbackRate = 5;
  harness.tick();
  assert.equal(harness.video.playbackRate, 2);
});

test('Safari reevaluates native and MSE source transitions without losing requested speed', async () => {
  const harness = createContentHarness('MacIntel', 'en', 3, { safari: true, video: nativeHlsVideo() });
  await new Promise(resolve => setImmediate(resolve));
  harness.video.currentSrc = 'blob:https://example.com/new-source';
  harness.video.listeners.get('loadedmetadata').call(harness.video);
  assert.equal(harness.video.playbackRate, 3);
  harness.video.currentSrc = nativeHlsVideo().currentSrc;
  harness.video.listeners.get('loadedmetadata').call(harness.video);
  assert.equal(harness.video.playbackRate, 2);
  harness.keydown(dispatchedEvent('Minus', { metaKey: true, altKey: true }));
  assert.equal(harness.video.playbackRate, 1.95, 'decrement starts at effective 2×');
});

test('non-Safari content does not cap a direct HLS source', async () => {
  const harness = createContentHarness('MacIntel', 'en', 3, { video: nativeHlsVideo() });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(harness.video.playbackRate, 3);
});
