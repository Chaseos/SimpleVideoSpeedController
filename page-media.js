// Runs in the page's own JavaScript world. Some players (Spotify's music
// player) play media that is never added to the document, so the content
// script can't find it. Each such element is handed to the content script as
// the relatedTarget of an event on the document: DOM nodes are shared between
// the page and the extension's isolated world, plain objects are not.
(() => {
  const DETACHED_MEDIA_EVENT = 'simple-video-speed-controller:detached-media';
  const DETACHED_MEDIA_REQUEST = 'simple-video-speed-controller:request-detached-media';

  // Held only until the content script (document_idle) asks for them.
  let pending = new Set();

  function announce(media) {
    document.dispatchEvent(new MouseEvent(DETACHED_MEDIA_EVENT, { relatedTarget: media }));
  }

  document.addEventListener(DETACHED_MEDIA_REQUEST, () => {
    const waiting = pending;
    pending = null;
    waiting?.forEach(announce);
  });

  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    if (!this.isConnected) {
      if (pending) pending.add(this);
      else announce(this);
    }
    return Reflect.apply(play, this, arguments);
  };
})();
