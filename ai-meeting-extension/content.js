// content.js — injected into Google Meet and Teams pages
// Shows/hides the recording badge overlay on the meeting page.

console.log("[AI Notetaker] Content script active on:", window.location.hostname);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.action === "recordingStarted") showBadge();
  if (msg.action === "recordingStopped") removeBadge();
});

function showBadge() {
  if (document.getElementById("ai-notetaker-badge")) return;

  // Inject animation keyframe once
  if (!document.getElementById("ai-notetaker-style")) {
    const style = document.createElement("style");
    style.id = "ai-notetaker-style";
    style.textContent = `
      @keyframes _ai_pulse {
        0%,100% { opacity:1; transform:scale(1); }
        50%      { opacity:0.45; transform:scale(0.82); }
      }
    `;
    document.head.appendChild(style);
  }

  const badge = document.createElement("div");
  badge.id = "ai-notetaker-badge";
  badge.innerHTML = `
    <span style="
      display:inline-block;
      width:9px; height:9px;
      background:#f87171;
      border-radius:50%;
      margin-right:8px;
      animation:_ai_pulse 1.1s ease-in-out infinite;
      flex-shrink:0;
    "></span>
    AI Notetaker — Recording
  `;

  Object.assign(badge.style, {
    position:       "fixed",
    bottom:         "80px",      // above Teams/Meet bottom bar
    right:          "20px",
    zIndex:         "2147483647",
    padding:        "9px 15px",
    background:     "rgba(15,15,26,0.93)",
    color:          "#e8e8f0",
    border:         "1px solid rgba(167,139,250,0.6)",
    borderRadius:   "8px",
    fontSize:       "12px",
    fontWeight:     "600",
    fontFamily:     "Segoe UI, sans-serif",
    display:        "flex",
    alignItems:     "center",
    backdropFilter: "blur(10px)",
    boxShadow:      "0 4px 20px rgba(0,0,0,0.5)",
    cursor:         "default",
    userSelect:     "none",
  });

  document.body.appendChild(badge);
  console.log("[AI Notetaker] Recording badge shown");
}

function removeBadge() {
  const el = document.getElementById("ai-notetaker-badge");
  if (el) {
    el.remove();
    console.log("[AI Notetaker] Recording badge removed");
  }
}