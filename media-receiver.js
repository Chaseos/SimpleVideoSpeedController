// Runs in the isolated world at document_start, so media page-media.js
// announces is taken the moment it plays, before the page can move it.
// content.js (document_idle) connects later and gets what arrived meanwhile.
(() => {
  const waiting = new Set();
  let receive = media => waiting.add(media);

  function getShadowRoot(element) {
    if (!(element instanceof HTMLElement)) return null;
    // Chrome's API and Firefox's method; both also reach closed roots.
    return chrome.dom?.openOrClosedShadowRoot?.(element) ??
      element.openOrClosedShadowRoot?.() ?? element.shadowRoot;
  }

  // The browser replaces media inside a shadow root with its outermost host.
  function findMedia(node) {
    if (node instanceof HTMLMediaElement) return [node];
    const root = getShadowRoot(node);
    return root ? Array.from(root.querySelectorAll('*')).flatMap(findMedia) : [];
  }

  // Event name shared with page-media.js.
  document.addEventListener('simple-video-speed-controller:played-media', event => {
    findMedia(event.relatedTarget).forEach(media => receive(media));
  });

  globalThis.VideoSpeedMediaReceiver = {
    connect(handler) {
      receive = handler;
      waiting.forEach(handler);
      waiting.clear();
    }
  };
})();
