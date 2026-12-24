// Add toast styles that work in both normal and fullscreen modes
const toastStyles = document.createElement('style');
toastStyles.textContent = `
  #speed-toast {
    position: fixed;
    left: 50%;
    bottom: 25vh;
    transform: translateX(-50%);
    background: rgba(0, 0, 0, 0.8);
    color: white;
    padding: 12px 24px;
    border-radius: 20px;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 18px;
    font-weight: 500;
    z-index: 9999999999;
    transition: opacity 0.15s ease-in-out;
    opacity: 0;
    pointer-events: none;
  }
`;
document.head.appendChild(toastStyles);

// Create toast element
const toast = document.createElement('div');
toast.id = 'speed-toast';
document.body.appendChild(toast);

// Global variable to track current playback speed
let currentSpeed = 1;
let preMaxSpeed = null; // Stores the speed before toggling to max
let temporaryBoostSpeed = null;
let temporaryBoostSessionId = null;
let initiatedBoostSessionId = null;
let boostSpeedPreference = 3;
let boostKeyPreference = 'X';
let toastTimeout;
let storageDebounceTimer;
let reportedBadgeSpeed = null;
const monitoredVideos = new WeakSet();
// Media page-media.js saw play. Held weakly: kept while the page keeps it.
const announcedMedia = new WeakSet();
const announcedMediaRefs = new Set();
const clearedBoostSessionIds = new Set();
const pressedBoostKeys = new Set();
const shortcutConfig = VideoSpeedShortcuts.getShortcutConfig(navigator);
const uiLocale = chrome.i18n.getMessage('@@ui_locale') || document.documentElement?.lang || 'en';

function normalizeBoostSpeed(value) {
  const speed = Number(value);
  return Number.isFinite(speed) ? Math.min(16, Math.max(0.1, speed)) : 3;
}

function normalizeBoostKey(value) {
  const key = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]$/.test(key) ? key : 'X';
}

function getTargetSpeed() {
  return temporaryBoostSpeed ?? currentSpeed;
}

/**
 * Shows toast notification with current speed
 */
function showToast(message) {
  if (typeof message === 'number' && globalThis.SafariPlaybackPolicy &&
      getAllVideos().some(video => {
        const limit = SafariPlaybackPolicy('limit', video);
        return limit !== null && message > limit;
      })) {
    message = chrome.i18n.getMessage('nativeHlsSpeedLimited') ||
      'Safari limits this video to 2× for smooth playback.';
  }
  const isNumber = typeof message === 'number';
  toast.textContent = isNumber
    ? VideoSpeedLocalization.formatPlaybackRate(message, uiLocale)
    : message;
  toast.style.opacity = '1';
  
  clearTimeout(toastTimeout);
  toastTimeout = setTimeout(() => {
    toast.style.opacity = '0';
  }, isNumber ? 750 : 2000);
}

/**
 * Gets current domain name without 'www.' prefix
 */
function getDomain() {
  return window.location.hostname.replace('www.', '');
}

/**
 * Recursively find all video and audio elements, including those inside shadow DOMs
 */
function getAllVideos(root = document) {
  let videos = Array.from(root.querySelectorAll('video, audio'));
  const allElements = root.querySelectorAll('*');
  for (const el of allElements) {
    if (el.shadowRoot) {
      videos = videos.concat(getAllVideos(el.shadowRoot));
    }
  }
  if (root === document) {
    // Adds announced media the search can't reach: still outside the document,
    // or in a closed shadow root.
    const found = new Set(videos);
    for (const ref of announcedMediaRefs) {
      const media = ref.deref();
      if (!media) announcedMediaRefs.delete(ref);
      else if (!found.has(media)) videos.push(media);
    }
  }
  return videos;
}

/**
 * Takes media page-media.js saw play off the page or in a shadow root. It stays
 * tracked after it ends or moves, until the page lets go of it.
 */
function handleAnnouncedMedia(media) {
  if (announcedMedia.has(media)) return;
  announcedMedia.add(media);
  announcedMediaRefs.add(new WeakRef(media));
  monitorMedia(media);
}

let isAtLiveEdge = false;

/**
 * Determines the effective speed to apply to the video.
 * If we are watching a YouTube live stream and at the live edge, we force 1x speed
 * to prevent the buffering/catch-up loop. Otherwise, we use the user's selected speed.
 */
function getEffectiveSpeed(targetSpeed, video) {
  if (globalThis.SafariPlaybackPolicy) {
    targetSpeed = Math.min(targetSpeed, SafariPlaybackPolicy('limit', video) ?? Infinity);
  }
  let currentlyAtLiveEdge = false;
  if (window.location.hostname.includes('youtube.com')) {
    const liveBadge = document.querySelector('.ytp-live-badge');
    if (liveBadge && !liveBadge.hasAttribute('hidden') && liveBadge.style.display !== 'none') {
      if (liveBadge.classList.contains('ytp-live-badge-is-livehead')) {
        currentlyAtLiveEdge = true;
      }
    }
  }

  if (currentlyAtLiveEdge) {
    if (!isAtLiveEdge && targetSpeed !== 1) {
      isAtLiveEdge = true;
      const message = chrome.i18n.getMessage('liveStreamSynced') || 'Live stream synced — 1x';
      showToast(message);
    }
    return 1;
  } else {
    isAtLiveEdge = false;
    return targetSpeed;
  }
}

/**
 * Applies the target speed to a video. At 1x the site keeps control of its own
 * playback rate (its speed menu, or live catch-up such as Twitch's), so 1x is
 * only applied when the speed is explicitly changed.
 */
function applyVideoSpeed(video, explicitChange = false) {
  const targetSpeed = getTargetSpeed();
  const effectiveSpeed = getEffectiveSpeed(targetSpeed, video);
  if (targetSpeed === 1 && !explicitChange) return;
  if (video.playbackRate !== effectiveSpeed) {
    video.playbackRate = effectiveSpeed;
  }
}

/**
 * Applies the target speed to all video elements
 */
function updateVideoSpeeds(explicitChange = false) {
  getAllVideos().forEach(video => applyVideoSpeed(video, explicitChange));
  reportSpeedBadge();
}

/**
 * Tells the background script which speed the toolbar badge should show. Only
 * the top frame reports, so an embedded frame's speed can't replace the site's.
 */
function reportSpeedBadge() {
  const speed = getTargetSpeed();
  if (window !== window.top || speed === reportedBadgeSpeed) return;

  reportedBadgeSpeed = speed;
  chrome.runtime.sendMessage({ action: 'updateSpeedBadge', speed }).catch(error => {
    reportedBadgeSpeed = null;
    console.error('Error updating speed badge:', error);
  });
}

/**
 * Sets playback speed for all video elements
 */
async function setVideoSpeed(speed, skipStorage = false) {
  try {
    console.log(`Setting video speed to ${speed} (skipStorage: ${skipStorage})`);
    currentSpeed = speed;
    updateVideoSpeeds(true);

    // Save speed setting if not skipped
    if (!skipStorage) {
      clearTimeout(storageDebounceTimer);
      storageDebounceTimer = setTimeout(async () => {
        try {
          const domain = getDomain();
          const data = await chrome.storage.sync.get('domainSpeeds');
          const domainSpeeds = data.domainSpeeds || {};
          domainSpeeds[domain] = speed;
          await chrome.storage.sync.set({ domainSpeeds });
          console.log(`Saved speed ${speed} for domain ${domain}`);
        } catch (err) {
          console.error('Error saving speed:', err);
        }
      }, 500);
    }
  } catch (error) {
    console.error('Error setting video speed:', error);
  }
}

/**
 * Loads and applies saved speed setting
 */
async function applySavedSpeed() {
  try {
    const domain = getDomain();
    const data = await chrome.storage.sync.get([
      'domainSpeeds',
      'temporaryBoostSpeed',
      'temporaryBoostKey'
    ]);
    const domainSpeeds = data.domainSpeeds || {};
    const savedSpeed = domainSpeeds[domain] || 1;
    boostSpeedPreference = normalizeBoostSpeed(data.temporaryBoostSpeed);
    boostKeyPreference = normalizeBoostKey(data.temporaryBoostKey);
    console.log(`Loading saved speed for ${domain}: ${savedSpeed}`);
    // Not an explicit change: a saved 1x leaves the site's own rate alone.
    currentSpeed = savedSpeed;
    updateVideoSpeeds();
  } catch (error) {
    console.error('Error loading saved speed:', error);
  }
}

/**
 * Monitors and maintains speed settings for video elements
 */
function monitorVideoElements() {
  getAllVideos().forEach(monitorMedia);
}

function monitorMedia(video) {
  if (!monitoredVideos.has(video)) {
    monitoredVideos.add(video);
    video.addEventListener('ratechange', handleRateChange);
    video.addEventListener('play', handlePlay);
    video.addEventListener('loadedmetadata', handleLoadedMetadata);
    video.addEventListener('timeupdate', handleTimeUpdate);
  }

  // Set initial speed
  applyVideoSpeed(video);
}

// Event handlers for video elements
function handleRateChange(event) {
  applyVideoSpeed(event.target);
}

function handlePlay() {
  applyVideoSpeed(this);
}

function handleLoadedMetadata() {
  applyVideoSpeed(this);
}

function handleTimeUpdate(event) {
  applyVideoSpeed(event.target);
}

// Watch for dynamically added videos
let observerTimeout = null;
const observer = new MutationObserver((mutations) => {
  const hasAddedNodes = mutations.some(mutation => mutation.addedNodes.length > 0);
  if (hasAddedNodes) {
    if (observerTimeout) clearTimeout(observerTimeout);
    observerTimeout = setTimeout(() => {
      monitorVideoElements();
    }, 100);
  }
});

observer.observe(document.body, {
  childList: true,
  subtree: true
});

// Listen for storage changes
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace !== 'sync') return;

  if (changes.temporaryBoostSpeed) {
    boostSpeedPreference = normalizeBoostSpeed(changes.temporaryBoostSpeed.newValue);
    if (temporaryBoostSessionId !== null) {
      temporaryBoostSpeed = boostSpeedPreference;
      updateVideoSpeeds(true);
    }
  }

  if (changes.temporaryBoostKey) {
    requestBoostEnd();
    pressedBoostKeys.clear();
    boostKeyPreference = normalizeBoostKey(changes.temporaryBoostKey.newValue);
  }

  if (changes.domainSpeeds) {
    const domain = getDomain();
    const domainSpeeds = changes.domainSpeeds.newValue || {};
    const newSpeed = domainSpeeds[domain];
    const oldSpeed = changes.domainSpeeds.oldValue?.[domain];
    
    console.log('Storage changed:', {
      domain,
      newSpeed,
      currentSpeed,
      allDomainSpeeds: domainSpeeds
    });
    
    // A popup broadcast may temporarily set an embedded frame's speed. Saving
    // the top-level site's value must not restore an unchanged frame-site value.
    if (newSpeed && newSpeed !== oldSpeed && newSpeed !== currentSpeed) {
      console.log(`Updating speed from storage change: ${newSpeed}`);
      setVideoSpeed(newSpeed, true);
      showToast(newSpeed);
    }
  }
});

function isBoostChordKey(code) {
  return VideoSpeedShortcuts.isTrackedBoostCode(
    code,
    `Key${boostKeyPreference}`,
    shortcutConfig
  );
}

function isBoostChordPressed(event) {
  return VideoSpeedShortcuts.isBoostChordPressed(
    pressedBoostKeys,
    `Key${boostKeyPreference}`,
    shortcutConfig,
    event ? VideoSpeedShortcuts.hasAltGraph(event) : false
  );
}

function requestBoostStart() {
  const sessionId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  initiatedBoostSessionId = sessionId;
  applyTemporaryBoost(sessionId, boostSpeedPreference);
  chrome.runtime.sendMessage({
    action: 'temporaryBoostStart',
    sessionId,
    speed: boostSpeedPreference
  }).catch(error => {
    if (initiatedBoostSessionId === sessionId) initiatedBoostSessionId = null;
    clearTemporaryBoost(sessionId);
    console.error('Error starting temporary boost:', error);
  });
}

function requestBoostEnd() {
  const sessionId = initiatedBoostSessionId;
  if (!sessionId) return;

  initiatedBoostSessionId = null;
  clearTemporaryBoost(sessionId);
  chrome.runtime.sendMessage({
    action: 'temporaryBoostEnd',
    sessionId
  }).catch(error => {
    console.error('Error ending temporary boost:', error);
  });
}

function applyTemporaryBoost(sessionId, speed) {
  if (clearedBoostSessionIds.has(sessionId)) return;

  const isNewSession = temporaryBoostSessionId !== sessionId;
  temporaryBoostSessionId = sessionId;
  temporaryBoostSpeed = normalizeBoostSpeed(speed);
  updateVideoSpeeds(true);
  if (isNewSession) {
    showToast(temporaryBoostSpeed);
  }
}

function clearTemporaryBoost(sessionId) {
  if (sessionId) {
    clearedBoostSessionIds.add(sessionId);
    if (clearedBoostSessionIds.size > 20) {
      clearedBoostSessionIds.delete(clearedBoostSessionIds.values().next().value);
    }
  }
  if (sessionId && temporaryBoostSessionId !== sessionId) return;

  temporaryBoostSessionId = null;
  temporaryBoostSpeed = null;
  if (initiatedBoostSessionId === sessionId) initiatedBoostSessionId = null;
  updateVideoSpeeds(true);
  showToast(currentSpeed);
}

// Handle keyboard shortcuts
document.addEventListener('keydown', (event) => {
  const isChordKey = isBoostChordKey(event.code);
  if (isChordKey) {
    pressedBoostKeys.add(event.code);
  }

  if (isChordKey && isBoostChordPressed(event)) {
    event.preventDefault();
    event.stopPropagation();
    if (!initiatedBoostSessionId) requestBoostStart();
    return;
  }

  if (initiatedBoostSessionId && isChordKey) {
    requestBoostEnd();
  }

  const result = VideoSpeedShortcuts.resolveOneShot(
    event,
    globalThis.SafariPlaybackPolicy
      ? SafariPlaybackPolicy('controlSpeed', currentSpeed) : currentSpeed,
    preMaxSpeed,
    shortcutConfig
  );
  if (!result) return;

  event.preventDefault();
  event.stopPropagation();
  preMaxSpeed = result.preMaxSpeed;

  if (result.nextSpeed !== null) {
    setVideoSpeed(result.nextSpeed);
    showToast(result.nextSpeed);
  }
});

document.addEventListener('keyup', (event) => {
  const releasedChordKey = isBoostChordKey(event.code);
  pressedBoostKeys.delete(event.code);
  if (!initiatedBoostSessionId || !releasedChordKey || isBoostChordPressed(event)) return;

  event.preventDefault();
  event.stopPropagation();
  requestBoostEnd();
});

function resetBoostChord() {
  pressedBoostKeys.clear();
  requestBoostEnd();
}

window.addEventListener('blur', resetBoostChord);
window.addEventListener('pagehide', resetBoostChord);
window.addEventListener('pageshow', event => {
  // Back/forward cache restores skip the content script, but the badge was cleared.
  if (event.persisted) {
    reportedBadgeSpeed = null;
    reportSpeedBadge();
  }
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) resetBoostChord();
});

// Listen for speed change messages from popup
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'setSpeed') {
    // Only the top frame should handle the storage save during broadcast to prevent race conditions
    const skipStorage = window !== window.top;
    setVideoSpeed(request.speed, skipStorage);
    showToast(request.speed);
    sendResponse({ success: true });
  } else if (request.action === 'applyTemporaryBoost') {
    applyTemporaryBoost(request.sessionId, request.speed);
    sendResponse({ success: true });
  } else if (request.action === 'clearTemporaryBoost') {
    clearTemporaryBoost(request.sessionId);
    sendResponse({ success: true });
  }
  return true;
});

// Initialize
applySavedSpeed();
monitorVideoElements();
// Safari has no media-receiver.js.
globalThis.VideoSpeedMediaReceiver?.connect(handleAnnouncedMedia);

// Periodic check as fallback
setInterval(() => {
  updateVideoSpeeds();
}, 2000);
