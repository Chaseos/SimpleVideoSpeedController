const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const pageMediaSource = fs.readFileSync(path.join(root, 'page-media.js'), 'utf8');
const ANNOUNCE = 'simple-video-speed-controller:detached-media';
const REQUEST = 'simple-video-speed-controller:request-detached-media';

function loadPageMedia() {
  const listeners = new Map();
  const announced = [];
  const playCalls = [];
  class HTMLMediaElement {
    constructor(isConnected) { this.isConnected = isConnected; }
    play(...args) {
      playCalls.push({ media: this, args });
      return `played:${args.join(',')}`;
    }
  }
  const document = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    dispatchEvent(event) {
      if (event.type === ANNOUNCE) announced.push(event.relatedTarget);
      else listeners.get(event.type)?.(event);
    }
  };
  class MouseEvent {
    constructor(type, init) {
      this.type = type;
      this.relatedTarget = init.relatedTarget;
    }
  }
  vm.runInContext(pageMediaSource, vm.createContext({ document, HTMLMediaElement, MouseEvent, Reflect }));
  return {
    announced,
    playCalls,
    media: isConnected => new HTMLMediaElement(isConnected),
    request: () => document.dispatchEvent({ type: REQUEST })
  };
}

test('media played outside the document waits for the content script, then is announced live', () => {
  const page = loadPageMedia();
  const early = page.media(false);
  const inDocument = page.media(true);

  early.play();
  early.play();
  inDocument.play();
  assert.deepEqual(page.announced, []);

  page.request();
  assert.deepEqual(page.announced, [early]);

  const late = page.media(false);
  late.play();
  inDocument.play();
  early.play();
  assert.deepEqual(page.announced, [early, late, early]);

  page.request();
  assert.deepEqual(page.announced, [early, late, early]);
});

test('the play() wrapper passes through to the original with its arguments and result', () => {
  const page = loadPageMedia();
  const media = page.media(false);
  assert.equal(media.play('a', 'b'), 'played:a,b');
  assert.deepEqual(page.playCalls, [{ media, args: ['a', 'b'] }]);
});

test('page-media.js and content.js use the same event names', () => {
  const content = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
  for (const name of [ANNOUNCE, REQUEST]) {
    assert.ok(pageMediaSource.includes(`'${name}'`), `page-media.js lacks ${name}`);
    assert.ok(content.includes(`'${name}'`), `content.js lacks ${name}`);
  }
});
