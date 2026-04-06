// popup.js — polls /transcript/live every 5s to show live transcript

const btnStart   = document.getElementById("btn-start");
const btnStop    = document.getElementById("btn-stop");
const dot        = document.getElementById("status-dot");
const statusText = document.getElementById("status-text");
const warning    = document.getElementById("warning");
const meterWrap  = document.getElementById("meter-wrap");
const meetingUrl = document.getElementById("meeting-url");
const txSection  = document.getElementById("tx-section");
const txBox      = document.getElementById("tx-box");

const SUPPORTED  = ["meet.google.com", "teams.microsoft.com"];
const BACKEND    = "http://localhost:8000";
let   pollTimer  = null;
let   lastCount  = 0;

// ── Init ──────────────────────────────────────────────────────────────────────
chrome.runtime.sendMessage({ action: "getStatus" }, (res) => {
  if (res?.isCapturing) {
    setUI("recording");
    startPolling();
  } else {
    setUI("idle");
  }
});

chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
  if (!tab?.url) return;
  const isMeeting = SUPPORTED.some(p => tab.url.includes(p));
  meetingUrl.textContent = isMeeting
    ? tab.url.replace("https://", "").split("?")[0]
    : "Not on a meeting page";
  if (!isMeeting) meetingUrl.style.color = "#f59e0b";
});

// ── Start ─────────────────────────────────────────────────────────────────────
btnStart.addEventListener("click", async () => {
  warning.style.display = "none";

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const isMeeting = SUPPORTED.some(p => tab?.url?.includes(p));

  if (!isMeeting) {
    warning.style.display = "block";
    return;
  }

  setUI("connecting");

  chrome.runtime.sendMessage(
    { action: "startCapture", tabId: tab.id },
    (res) => {
      if (chrome.runtime.lastError || res?.error) {
        setUI("error", res?.error || chrome.runtime.lastError?.message);
      } else {
        setUI("recording");
        startPolling();
      }
    }
  );
});

// ── Stop ──────────────────────────────────────────────────────────────────────
btnStop.addEventListener("click", () => {
  stopPolling();
  chrome.runtime.sendMessage({ action: "stopCapture" }, () => {
    setUI("idle");
    // Final poll to get any remaining transcript
    pollTranscript();
  });
});

// ── Poll backend for live transcript ─────────────────────────────────────────
function startPolling() {
  stopPolling();
  pollTranscript(); // immediate first fetch
  pollTimer = setInterval(pollTranscript, 5000);
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function pollTranscript() {
  try {
    const res  = await fetch(`${BACKEND}/transcript/live`);
    const data = await res.json();

    if (data.segments && data.segments.length > lastCount) {
      const newSegs = data.segments.slice(lastCount);
      newSegs.forEach(seg => {
        const line = document.createElement("div");
        line.style.cssText = "margin-bottom:4px;border-bottom:1px solid rgba(167,139,250,0.1);padding-bottom:4px;";
        line.innerHTML = `<span style="color:#6b7280;font-size:0.65rem;">${seg.timestamp}</span><br>${seg.text}`;
        txBox.appendChild(line);
      });
      txBox.scrollTop = txBox.scrollHeight;
      txSection.style.display = "block";
      lastCount = data.segments.length;
    }
  } catch (e) {
    console.warn("[Popup] Poll failed:", e.message);
  }
}

// ── UI states ─────────────────────────────────────────────────────────────────
function setUI(state, message) {
  dot.className           = "dot";
  btnStart.disabled       = false;
  btnStop.disabled        = true;
  meterWrap.style.display = "none";
  statusText.style.color  = "#e8e8f0";

  switch (state) {
    case "idle":
      statusText.textContent = "Ready — click Start to record";
      break;
    case "connecting":
      statusText.textContent = "Connecting…";
      btnStart.disabled = true;
      break;
    case "recording":
      dot.className           = "dot active";
      statusText.textContent  = "Recording — speak now";
      btnStart.disabled       = true;
      btnStop.disabled        = false;
      break;
    case "error":
      statusText.textContent = `Error: ${message}`;
      statusText.style.color = "#f87171";
      break;
  }
}