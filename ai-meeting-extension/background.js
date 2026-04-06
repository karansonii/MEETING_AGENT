// background.js — MV3 Service Worker
//
// WHY getMediaStreamId() instead of capture():
//   chrome.tabCapture.capture() was removed from MV3 service workers.
//   getMediaStreamId() IS allowed in service workers. The actual
//   getUserMedia() call must happen in the offscreen document.
//
// Message flow:
//   popup.js ──startCapture──► background.js
//                                  │ getMediaStreamId()
//                                  │ createDocument (offscreen)
//                                  ▼
//                             offscreen.js
//                                  │ getUserMedia({chromeMediaSource:"tab"})
//                                  │ AudioContext → volume meter
//                                  ▼
//                             background.js ◄──captureReady / volumeUpdate──
//                                  │
//                             popup.js ◄──status messages──

let isCapturing  = false;
let captureTabId = null;

// ── Messages from popup & offscreen ──────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // Popup asking for current state
  if (msg.action === "getStatus") {
    sendResponse({ isCapturing, tabId: captureTabId });
    return true;
  }

  // Popup wants to start
  if (msg.action === "startCapture") {
    handleStart(msg.tabId)
      .then(res => sendResponse(res))
      .catch(e  => sendResponse({ error: e.message }));
    return true;
  }

  // Popup wants to stop
  if (msg.action === "stopCapture") {
    handleStop()
      .then(res => sendResponse(res))
      .catch(e  => sendResponse({ error: e.message }));
    return true;
  }

  // Offscreen reports it is live
  if (msg.action === "captureReady") {
    console.log("[BG] Offscreen capture is live ✓");
    if (captureTabId) {
      chrome.tabs.sendMessage(captureTabId, { action: "recordingStarted" }).catch(() => {});
    }
    return true;
  }

  // Offscreen sends periodic volume level for popup meter
  if (msg.action === "volumeUpdate") {
    chrome.runtime.sendMessage({ action: "volumeLevel", level: msg.level }).catch(() => {});
    return true;
  }

  // Offscreen received live transcript from backend — forward to popup
  if (msg.action === "transcriptUpdate") {
    chrome.runtime.sendMessage({
      action:    "transcriptUpdate",
      text:      msg.text,
      timestamp: msg.timestamp,
    }).catch(() => {});
    return true;
  }
});

// ── Start ─────────────────────────────────────────────────────────────────────
async function handleStart(tabId) {
  if (isCapturing) return { error: "Already capturing." };

  // Step 1: get streamId from the service worker — the only allowed place in MV3
  const streamId = await new Promise((resolve, reject) => {
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (id) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        resolve(id);
      }
    });
  });

  console.log("[BG] streamId:", streamId, "for tabId:", tabId);

  // Step 2: create (or reuse) the offscreen document
  await ensureOffscreen();

  // Step 3: send streamId to offscreen so it can call getUserMedia
  const offscreenResult = await chrome.runtime.sendMessage({
    action:   "offscreen_start",
    streamId: streamId,
    tabId:    tabId,
  });

  console.log("[BG] Offscreen response:", JSON.stringify(offscreenResult));

  if (offscreenResult?.error) {
    isCapturing  = false;
    captureTabId = null;
    throw new Error("Offscreen error: " + offscreenResult.error);
  }

  isCapturing  = true;
  captureTabId = tabId;

  return { success: true };
}

// ── Stop ──────────────────────────────────────────────────────────────────────
async function handleStop() {
  if (!isCapturing) return { error: "Not capturing." };

  // Tell offscreen to release stream + audio context
  chrome.runtime.sendMessage({ action: "offscreen_stop" }).catch(() => {});

  // Hide badge in the meeting tab
  if (captureTabId) {
    chrome.tabs.sendMessage(captureTabId, { action: "recordingStopped" }).catch(() => {});
  }

  isCapturing  = false;
  captureTabId = null;

  return { success: true };
}

// ── Guard: do NOT stop capture when popup window closes ───────────────────────
// The service worker stays alive independently of the popup.
// Capture only stops when user explicitly clicks Stop button.
chrome.runtime.onConnect.addListener((port) => {
  console.log("[BG] Port connected:", port.name);
});

// ── Offscreen helper ──────────────────────────────────────────────────────────
async function ensureOffscreen() {
  const has = await chrome.offscreen.hasDocument().catch(() => false);
  if (!has) {
    await chrome.offscreen.createDocument({
      url:           chrome.runtime.getURL("offscreen.html"),
      reasons:       ["USER_MEDIA"],
      justification: "getUserMedia tab audio capture for meeting transcription",
    });
    console.log("[BG] Offscreen document created");
  }
}