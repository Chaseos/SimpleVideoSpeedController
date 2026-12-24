// Runs in the page's own JavaScript world. Some players (Spotify's music
// player) play media that is never added to the document, and others keep it in
// a closed shadow root, so the content script can't find it. Each such element
// is handed to media-receiver.js as the relatedTarget of an event on the
// document: DOM nodes are shared between the page and the extension's isolated
// world, plain objects are not.
(() => {
  const PLAYED_MEDIA_EVENT = 'simple-video-speed-controller:played-media';
  // Captured now so later page changes to these globals can't affect playback.
  const { apply } = Reflect;
  const { dispatchEvent } = EventTarget.prototype;
  const { getRootNode } = Node.prototype;
  const MediaElement = HTMLMediaElement;
  const PageMouseEvent = MouseEvent;
  const { play } = MediaElement.prototype;
  const autoplay = Object.getOwnPropertyDescriptor(MediaElement.prototype, 'autoplay');

  function announce(media) {
    try {
      if (!(media instanceof MediaElement) || apply(getRootNode, media, []) === document) return;
      apply(dispatchEvent, document, [new PageMouseEvent(PLAYED_MEDIA_EVENT, { relatedTarget: media })]);
    } catch {
      // The page's own call must go through whatever happens here.
    }
  }

  // A method keeps the native name ('play') and length; toString() still
  // shows this source, which is accepted.
  MediaElement.prototype.play = {
    play() {
      announce(this);
      return apply(play, this, arguments);
    }
  }.play;

  // Autoplaying media starts without play(). It needs both properties, set in
  // either order; the src setter also covers setAttribute('autoplay') before it.
  for (const name of ['autoplay', 'src']) {
    const native = Object.getOwnPropertyDescriptor(MediaElement.prototype, name);
    const { set } = Object.getOwnPropertyDescriptor({
      set [name](value) {
        apply(native.set, this, [value]);
        if (apply(autoplay.get, this, [])) announce(this);
      }
    }, name);
    Object.defineProperty(MediaElement.prototype, name, { ...native, set });
  }
})();
