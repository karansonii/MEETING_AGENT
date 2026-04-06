// offscreen.js — Simplified: no audio streaming
// Backend now uses pyaudio directly (same as Streamlit app)
// Extension just tells backend when to start/stop recording

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === "offscreen_start") {
    // Tell backend to start pyaudio recording
    fetch("http://localhost:8000/start", { method: "POST" })
      .then(r => r.json())
      .then(data => {
        console.log("[Offscreen] Backend start:", data);
        sendResponse({ success: true });
      })
      .catch(e => {
        console.error("[Offscreen] Start failed:", e.message);
        sendResponse({ error: e.message });
      });
    return true;
  }

  if (msg.action === "offscreen_stop") {
    fetch("http://localhost:8000/stop", { method: "POST" })
      .then(r => r.json())
      .then(data => {
        console.log("[Offscreen] Backend stop:", data);
        sendResponse({ success: true, transcript: data.transcript });
      })
      .catch(e => sendResponse({ error: e.message }));
    return true;
  }
});