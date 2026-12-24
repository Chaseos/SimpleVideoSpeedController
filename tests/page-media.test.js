const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const pageMediaSource = fs.readFileSync(path.join(root, 'page-media.js'), 'utf8');
const receiverSource = fs.readFileSync(path.join(root, 'media-receiver.js'), 'utf8');
const ANNOUNCE = 'simple-video-speed-controller:played-media';

function loadPageMedia() {
  const announced = [];
  const playCalls = [];
  class EventTarget {
    dispatchEvent(event) {
      if (event.type === ANNOUNCE) announced.push(event.relatedTarget);
      return true;
    }
  }
  class Node extends EventTarget {
    getRootNode() { return this.root ?? this; }
  }
  class HTMLMediaElement extends Node {
    #autoplay = false;
    #src = '';
    get autoplay() { return this.#autoplay; }
    set autoplay(value) { this.#autoplay = Boolean(value); }
    get src() { return this.#src; }
    set src(value) { this.#src = String(value); }
    play(...args) {
      playCalls.push({ media: this, args });
      return `played:${args.join(',')}`;
    }
  }
  class MouseEvent {
    constructor(type, init) {
      if (!(init.relatedTarget instanceof EventTarget)) throw new TypeError('relatedTarget');
      this.type = type;
      this.relatedTarget = init.relatedTarget;
    }
  }
  const document = new Node();
  const context = vm.createContext({ document, EventTarget, Node, HTMLMediaElement, MouseEvent, Reflect, Object });
  vm.runInContext(pageMediaSource, context);
  return {
    context,
    announced,
    playCalls,
    prototype: HTMLMediaElement.prototype,
    media: mediaRoot => Object.assign(new HTMLMediaElement(), { root: mediaRoot }),
    document
  };
}

test('media played off the page or in a shadow root is announced; media in the document is not', () => {
  const page = loadPageMedia();
  const offPage = page.media();
  const inShadow = page.media({ host: {} });
  offPage.play();
  inShadow.play();
  page.media(page.document).play();
  assert.deepEqual(page.announced, [offPage, inShadow]);
});

test('off-page media that autoplays is announced whichever property is set first', () => {
  const page = loadPageMedia();
  const autoplayFirst = page.media();
  autoplayFirst.autoplay = true;
  const srcFirst = page.media();
  srcFirst.src = 'a.mp3';
  assert.deepEqual(page.announced, [autoplayFirst]);
  srcFirst.autoplay = true;
  assert.deepEqual(page.announced, [autoplayFirst, srcFirst]);
  srcFirst.src = 'b.mp3';
  assert.deepEqual(page.announced, [autoplayFirst, srcFirst, srcFirst]);
  assert.equal(srcFirst.src, 'b.mp3');

  const setter = name => Object.getOwnPropertyDescriptor(page.prototype, name).set;
  assert.equal(setter('autoplay').name, 'set autoplay');
  assert.throws(() => setter('src').call({}, 'x'), TypeError);
});

test('the play() wrapper passes through to the original with its arguments and result', () => {
  const page = loadPageMedia();
  const media = page.media();
  assert.equal(media.play('a', 'b'), 'played:a,b');
  assert.deepEqual(page.playCalls, [{ media, args: ['a', 'b'] }]);
});

test('the play() wrapper keeps the native name and length, and skips non-media receivers', () => {
  const page = loadPageMedia();
  const { play } = page.prototype;
  assert.equal(play.name, 'play');
  assert.equal(play.length, 0);
  const notMedia = {};
  assert.doesNotThrow(() => play.call(notMedia, 'x'));
  assert.deepEqual(page.announced, []);
  assert.deepEqual(page.playCalls, [{ media: notMedia, args: ['x'] }]);
});

test('later page changes to globals do not affect play()', () => {
  const page = loadPageMedia();
  vm.runInContext(`
    Reflect.apply = () => { throw new Error('patched apply'); };
    MouseEvent = class { constructor() { throw new Error('patched MouseEvent'); } };
    EventTarget.prototype.dispatchEvent = () => { throw new Error('patched dispatch'); };
    Node.prototype.getRootNode = () => { throw new Error('patched getRootNode'); };
    Set.prototype.add = () => { throw new Error('patched add'); };
  `, page.context);
  const media = page.media();
  assert.equal(media.play(), 'played:');
  assert.deepEqual(page.announced, [media]);

  // instanceof can't be captured, so its failure must stay inside announce().
  Object.defineProperty(page.context.HTMLMediaElement, Symbol.hasInstance, {
    value() { throw new Error('patched instanceof'); }
  });
  assert.equal(media.play(), 'played:');
});

function loadReceiver() {
  let listener;
  class HTMLElement {}
  class HTMLMediaElement extends HTMLElement {}
  const context = vm.createContext({
    HTMLElement,
    HTMLMediaElement,
    chrome: { dom: { openOrClosedShadowRoot: element => element.closedRoot ?? null } },
    document: { addEventListener(type, callback) { if (type === ANNOUNCE) listener = callback; } }
  });
  vm.runInContext(receiverSource, context);
  return {
    announce: relatedTarget => listener({ relatedTarget }),
    connect: handler => context.VideoSpeedMediaReceiver.connect(handler),
    media: () => new HTMLMediaElement(),
    host: (...children) => Object.assign(new HTMLElement(), {
      closedRoot: { querySelectorAll: () => children }
    })
  };
}

test('media announced before the content script connects is kept, once, then passed on live', () => {
  const receiver = loadReceiver();
  const received = [];
  const early = receiver.media();
  receiver.announce(early);
  receiver.announce(early);
  receiver.connect(media => received.push(media));
  assert.deepEqual(received, [early]);
  const late = receiver.media();
  receiver.announce(late);
  assert.deepEqual(received, [early, late]);
});

test('media announced as its shadow host is found inside nested closed roots', () => {
  const receiver = loadReceiver();
  const received = [];
  receiver.connect(media => received.push(media));
  const outer = receiver.media();
  const inner = receiver.media();
  receiver.announce(receiver.host(outer, receiver.host(inner)));
  receiver.announce(receiver.host());
  receiver.announce({});
  receiver.announce(null);
  assert.deepEqual(received, [outer, inner]);
});

test('page-media.js and media-receiver.js use the same event name', () => {
  assert.ok(pageMediaSource.includes(`'${ANNOUNCE}'`));
  assert.ok(receiverSource.includes(`'${ANNOUNCE}'`));
});
