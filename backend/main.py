# backend/main.py
# Run from AI_MEETING_AGENT folder: python backend\main.py
#
# Records mic + system audio (loopback) simultaneously
# Mixes both → WAV → Google STT (same proven pipeline as Streamlit app)

import os, sys, time, logging, asyncio, wave, tempfile, threading
import numpy as np
from pathlib import Path
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from dotenv import load_dotenv
import speech_recognition as sr
import pyaudio

load_dotenv()
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s"
)
logger = logging.getLogger(__name__)

app = FastAPI(title="AI Meeting Notetaker")
app.add_middleware(
    CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"]
)

# ── Audio config ──────────────────────────────────────────────────────────────
SAMPLE_RATE = 16000
CHUNK_SIZE  = 1024

segments  = []
_running  = False
_recorder = None


# ── Transcription (identical to working Streamlit/stt.py approach) ────────────
def transcribe_wav(wav_path: str) -> str:
    recognizer = sr.Recognizer()
    try:
        with sr.AudioFile(wav_path) as source:
            recognizer.adjust_for_ambient_noise(source, duration=0.2)
            audio = recognizer.record(source)
        text = recognizer.recognize_google(audio, language="en-US")
        logger.info(f"[STT] ✓ {text!r}")
        return text.strip()
    except sr.UnknownValueError:
        logger.warning("[STT] Could not understand audio")
        return ""
    except sr.RequestError as e:
        logger.error(f"[STT] Google API error: {e}")
        return ""
    except Exception as e:
        logger.error(f"[STT] Error: {e}")
        return ""


# ── Dual channel recorder: mic + loopback ────────────────────────────────────
class DualChannelRecorder:
    def __init__(self):
        self.mic_chunks      = []
        self.loopback_chunks = []
        self._running        = False
        self._lock           = threading.Lock()

    def start(self):
        self._running = True
        self.mic_chunks.clear()
        self.loopback_chunks.clear()

        threading.Thread(target=self._record_mic,      daemon=True).start()
        threading.Thread(target=self._record_loopback, daemon=True).start()
        logger.info("[Recorder] Started — mic + system audio loopback")

    def stop(self):
        self._running = False

    def is_recording(self):
        return self._running

    def duration(self):
        with self._lock:
            if not self.mic_chunks:
                return 0.0
            return sum(len(c) for c in self.mic_chunks) / SAMPLE_RATE

    def clear(self):
        with self._lock:
            self.mic_chunks.clear()
            self.loopback_chunks.clear()

    def save_mixed_wav(self) -> str | None:
        with self._lock:
            mic_data  = list(self.mic_chunks)
            loop_data = list(self.loopback_chunks)

        if not mic_data and not loop_data:
            return None

        mic_arr  = np.concatenate(mic_data).astype(np.float32)  if mic_data  else np.array([], dtype=np.float32)
        loop_arr = np.concatenate(loop_data).astype(np.float32) if loop_data else np.array([], dtype=np.float32)

        logger.info(f"[Recorder] Mic: {len(mic_arr)/SAMPLE_RATE:.1f}s | "
                    f"Loopback: {len(loop_arr)/SAMPLE_RATE:.1f}s")

        # Match lengths
        n = max(len(mic_arr), len(loop_arr))
        if n == 0:
            return None
        mic_arr  = np.pad(mic_arr,  (0, n - len(mic_arr)))
        loop_arr = np.pad(loop_arr, (0, n - len(loop_arr)))

        # Mix
        if len(mic_arr) > 0 and len(loop_arr) > 0:
            mixed = (mic_arr * 0.6 + loop_arr * 0.6)
        elif len(mic_arr) > 0:
            mixed = mic_arr
        else:
            mixed = loop_arr

        # Normalize
        peak = np.abs(mixed).max()
        if peak > 0:
            mixed = mixed / peak * 0.9

        mixed_int16 = (mixed * 32767).astype(np.int16)

        tmp = tempfile.NamedTemporaryFile(suffix=".wav", delete=False)
        tmp.close()
        with wave.open(tmp.name, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(SAMPLE_RATE)
            wf.writeframes(mixed_int16.tobytes())

        logger.info(f"[Recorder] WAV saved: {len(mixed_int16)/SAMPLE_RATE:.1f}s")
        return tmp.name

    def _record_mic(self):
        pa = pyaudio.PyAudio()
        try:
            stream = pa.open(
                format=pyaudio.paInt16, channels=1,
                rate=SAMPLE_RATE, input=True,
                frames_per_buffer=CHUNK_SIZE,
            )
            logger.info("[Recorder] Mic stream open ✓")
            while self._running:
                data  = stream.read(CHUNK_SIZE, exception_on_overflow=False)
                chunk = np.frombuffer(data, dtype=np.int16).astype(np.float32) / 32768.0
                with self._lock:
                    self.mic_chunks.append(chunk)
            stream.stop_stream()
            stream.close()
        except Exception as e:
            logger.error(f"[Recorder] Mic error: {e}")
        finally:
            pa.terminate()

    def _record_loopback(self):
        try:
            import soundcard as sc
            default_speaker = sc.default_speaker()
            logger.info(f"[Recorder] Loopback device: {default_speaker.name}")
            with sc.get_microphone(
                id=str(default_speaker.name), include_loopback=True
            ).recorder(samplerate=SAMPLE_RATE, channels=1) as mic:
                logger.info("[Recorder] Loopback stream open ✓ (capturing other participants)")
                while self._running:
                    data  = mic.record(numframes=CHUNK_SIZE)
                    chunk = data[:, 0].astype(np.float32)
                    with self._lock:
                        self.loopback_chunks.append(chunk)
        except ImportError:
            logger.warning("[Recorder] soundcard not found — only mic will be recorded")
        except Exception as e:
            logger.error(f"[Recorder] Loopback error: {e} — only mic will be recorded")


# ── Background transcription loop ─────────────────────────────────────────────
async def continuous_transcribe():
    global _running
    logger.info("[BG] Transcription loop started — every 10s")
    while _running:
        await asyncio.sleep(10)
        if not _running or _recorder.duration() < 3:
            continue

        wav_path = _recorder.save_mixed_wav()
        _recorder.clear()
        if not wav_path:
            continue
        try:
            text = await asyncio.get_event_loop().run_in_executor(
                None, transcribe_wav, wav_path
            )
            if text:
                segments.append({"text": text, "timestamp": time.strftime("%H:%M:%S")})
        finally:
            try: os.remove(wav_path)
            except: pass

    logger.info("[BG] Transcription loop stopped")


# ── API ───────────────────────────────────────────────────────────────────────
@app.post("/start")
async def start_recording():
    global _running, _recorder
    if _recorder and _recorder.is_recording():
        return {"status": "already_recording"}
    segments.clear()
    _recorder = DualChannelRecorder()
    _recorder.start()
    _running = True
    asyncio.create_task(continuous_transcribe())
    return {"status": "started"}


@app.post("/stop")
async def stop_recording():
    global _running
    if not _recorder or not _recorder.is_recording():
        return {"status": "not_recording"}
    _running = False
    wav_path = _recorder.save_mixed_wav()
    _recorder.stop()
    if wav_path:
        try:
            text = await asyncio.get_event_loop().run_in_executor(
                None, transcribe_wav, wav_path
            )
            if text:
                segments.append({"text": text, "timestamp": time.strftime("%H:%M:%S")})
        finally:
            try: os.remove(wav_path)
            except: pass
    transcript = "\n".join(f"[{s['timestamp']}] {s['text']}" for s in segments)
    return {"status": "stopped", "segments": len(segments), "transcript": transcript}


@app.get("/transcript/live")
async def transcript_live():
    return {
        "segments":  segments[-20:],
        "recording": _recorder.is_recording() if _recorder else False,
    }


@app.post("/summary")
async def generate_summary():
    if not segments:
        return {"error": "No transcript yet."}
    full = "\n".join(f"[{s['timestamp']}] {s['text']}" for s in segments)
    try:
        from google import genai
        from google.genai import types
        client = genai.Client(api_key=os.getenv("GEMINI_API_KEY"))
        r = client.models.generate_content(
            model="gemini-2.5-flash",
            contents=f"Summarize this meeting transcript with key points and action items:\n{full}",
            config=types.GenerateContentConfig(temperature=0.2, max_output_tokens=1500),
        )
        return {"summary": r.text.strip(), "transcript": full}
    except Exception as e:
        return {"error": str(e)}


@app.delete("/session")
async def clear_session():
    segments.clear()
    return {"status": "cleared"}


@app.get("/health")
async def health():
    return {
        "status":    "ok",
        "recording": _recorder.is_recording() if _recorder else False,
        "segments":  len(segments),
    }


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True,
                reload_dirs=[str(Path(__file__).parent)])