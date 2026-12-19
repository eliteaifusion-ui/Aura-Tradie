// Real-Time Live Voice-to-Text Engine (Writes AS you talk — NEVER auto-sends!)
// - Append-only delta writes: ALWAYS respects manual edits, Backspace, Delete, Cut, or Clear!
//   Deleted mistaken words NEVER come back while talking OR after clicking Stop.
// - Instant live word-by-word typing via Web Speech API when available
// - Sub-second streaming audio chunks via fast AI (/api/transcribe) as automatic fallback
// - Live audio waveform bars (▁▂▃▄▅▆▇) so you see your mic level in real time
// - Strictly NEVER sends or submits — waits until the tradie clicks Send!

export function attachLiveVoiceButton({
  buttonEl,
  inputEl,
  statusEl = null,
  idleLabel = '🎤 Speak',
  showToast = () => {},
  onTextChange = () => {},
}) {
  if (!buttonEl || !inputEl) return;

  let active = false;
  let stream = null;
  let audioCtx = null;
  let recognition = null;
  let speechWorking = false;
  let sliceLoopTimer = null;
  let currentRecorder = null;
  let inFlightCount = 0;

  // Edit-safe state (NEVER rebuilds from a stale snapshot!)
  let activeInterimText = '';
  let lastWrittenValue = '';
  let lastUserEditAt = 0;
  let editEpoch = 0;
  let internalUpdate = false;

  // Track user edits/deletes directly inside the input box
  inputEl.addEventListener('input', () => {
    if (internalUpdate) return;
    // The user typed, hit Backspace/Delete, cut, or cleared text!
    activeInterimText = '';
    lastWrittenValue = inputEl.value;
    lastUserEditAt = Date.now();
    editEpoch++;
    onTextChange(inputEl.value);
  });

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function writeValue(nextVal) {
    internalUpdate = true;
    inputEl.value = nextVal;
    lastWrittenValue = nextVal;
    onTextChange(nextVal);
    if (inputEl.tagName === 'TEXTAREA') {
      inputEl.scrollTop = inputEl.scrollHeight;
    }
    internalUpdate = false;
  }

  function stripTrailingInterim(curVal) {
    if (!activeInterimText) return curVal;
    if (curVal.endsWith(activeInterimText)) {
      return curVal.slice(0, curVal.length - activeInterimText.length);
    }
    // User manually changed/deleted part of the interim tail — keep their edit untouched!
    activeInterimText = '';
    return curVal;
  }

  function joinClean(base, addition) {
    const a = String(base || '');
    const b = String(addition || '').trim();
    if (!b) return a;
    if (!a.trim()) return b;
    const needsSpace = !/\s$/.test(a);
    return `${a}${needsSpace ? ' ' : ''}${b}`;
  }

  function resetUi(statusMsg = '') {
    buttonEl.disabled = false;
    buttonEl.classList.remove('btn-danger', 'recording');
    buttonEl.textContent = idleLabel;
    if (statusMsg) setStatus(statusMsg);
  }

  function stopListening() {
    active = false;
    clearTimeout(sliceLoopTimer);
    sliceLoopTimer = null;

    // Lock in any visible interim text cleanly so nothing disappears on stop
    activeInterimText = '';
    lastWrittenValue = inputEl.value;

    if (recognition) {
      const r = recognition;
      recognition = null;
      try {
        r.onresult = null;
        r.onend = null;
        r.onerror = null;
        r.stop();
      } catch { /* ignore */ }
    }
    if (currentRecorder && currentRecorder.state === 'recording') {
      try { currentRecorder.stop(); } catch { /* ignore */ }
    }
    currentRecorder = null;

    if (audioCtx) {
      try { audioCtx.close(); } catch { /* ignore */ }
      audioCtx = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }

    resetUi(inFlightCount > 0 ? '✍️ Finishing last words...' : '✓ Ready — edit anything or click Send when ready');
    inputEl.focus();
  }

  async function transcribeSlice(myEpoch, blob, hadSound) {
    if (speechWorking) return;
    if (!blob || blob.size < 250 || !hadSound) return;

    inFlightCount++;
    if (active) setStatus('✍️ Writing live as you talk...');
    try {
      const audioDataUrl = await new Promise((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(fr.result);
        fr.onerror = reject;
        fr.readAsDataURL(blob);
      });
      // If user edited or deleted text while this slice was uploading/transcribing, discard stale text
      if (myEpoch !== editEpoch) return;

      const contextTail = String(inputEl.value || '').trim().slice(-120);
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioDataUrl, contextTail }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      if (myEpoch !== editEpoch) return;

      const chunk = String(data.text || '').trim();
      if (chunk && !speechWorking) {
        const base = stripTrailingInterim(inputEl.value || '');
        activeInterimText = '';
        writeValue(joinClean(base, chunk));
      }
    } catch { /* ignore single slice blip */ } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      if (!active && inFlightCount === 0) {
        setStatus('✓ Ready — edit anything or click Send when ready');
      } else if (active && inFlightCount === 0) {
        setStatus('🎤 Listening live — keep talking...');
      }
    }
  }

  async function startListening() {
    activeInterimText = '';
    lastWrittenValue = inputEl.value || '';
    speechWorking = false;

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('Microphone is unavailable in this browser — open AuraTradie in Chrome, Safari, or Edge.');
      return;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Microphone blocked — allow Microphone access in your browser bar and try again.'
        : err?.name === 'NotFoundError'
          ? 'No microphone detected on this device.'
          : `Could not open mic: ${err?.message || 'Permission error'}`;
      setStatus(msg);
      showToast(msg);
      return;
    }

    active = true;
    buttonEl.classList.add('btn-danger', 'recording');
    buttonEl.textContent = '⏹️ Stop';
    setStatus('🎤 Listening live — edit or delete any word anytime');

    // 1. Live Waveform Meter
    let slicePeak = 0;
    const bars = ['▁', '▂', '▃', '▄', '▅', '▆', '▇'];
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      audioCtx = new AC();
      const src = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const dataBuf = new Uint8Array(analyser.fftSize);
      const meterLoop = () => {
        if (!active || !audioCtx) return;
        analyser.getByteTimeDomainData(dataBuf);
        let maxDev = 0;
        for (let i = 0; i < dataBuf.length; i++) {
          const d = Math.abs(dataBuf[i] - 128);
          if (d > maxDev) maxDev = d;
        }
        if (maxDev > slicePeak) slicePeak = maxDev;
        const levelIdx = Math.min(bars.length - 1, Math.floor(maxDev / 6));
        buttonEl.textContent = `⏹️ Stop ${bars[levelIdx]}`;
        requestAnimationFrame(meterLoop);
      };
      requestAnimationFrame(meterLoop);
    } catch {
      slicePeak = 10;
    }

    // 2. Web Speech API in parallel — STRICT APPEND-ONLY DELTA WRITES!
    // Never rebuilds from old baseText/srCommitted so deleted words can NEVER come back.
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      const launchSR = () => {
        if (!active) return;
        try {
          const rec = new SR();
          rec.lang = 'en-AU';
          rec.continuous = true;
          rec.interimResults = true;
          recognition = rec;
          const appendedFinalIdx = new Set();

          rec.onresult = (ev) => {
            if (!active) return;
            speechWorking = true;

            let newFinal = '';
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const res = ev.results[i];
              const piece = String(res?.[0]?.transcript || '');
              if (res.isFinal) {
                if (!appendedFinalIdx.has(i)) {
                  appendedFinalIdx.add(i);
                  newFinal += piece + ' ';
                }
              } else {
                interim += piece;
              }
            }

    // If user just pressed Backspace/Delete inside the last 500ms, wait before showing new interim echoes
            const justEdited = Date.now() - lastUserEditAt < 500;
            if (justEdited && !newFinal.trim()) return;

            let currentBase = stripTrailingInterim(inputEl.value || '');
            if (newFinal.trim()) {
              currentBase = joinClean(currentBase, newFinal.trim());
            }

            const cleanInterim = justEdited ? '' : interim.trim();
            if (cleanInterim) {
              const withInterim = joinClean(currentBase, cleanInterim);
              // Track the exact suffix written so the next tick replaces ONLY that interim suffix
              activeInterimText = withInterim.slice(currentBase.length);
              writeValue(withInterim);
            } else {
              activeInterimText = '';
              if (newFinal.trim()) {
                writeValue(currentBase);
              }
            }
          };

          rec.onerror = () => { recognition = null; };
          rec.onend = () => {
            // Keep whatever is currently in inputEl — NEVER re-append old text!
            activeInterimText = '';
            lastWrittenValue = inputEl.value;
            if (active && speechWorking) launchSR();
          };
          rec.start();
        } catch {
          recognition = null;
        }
      };
      launchSR();
    }

    // 3. Fast Live 1.5s Self-Contained Audio Slices -> /api/transcribe (fallback engine)
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';

    const runNextSlice = () => {
      if (!active || !stream || speechWorking) return;
      const myEpoch = editEpoch;
      const chunks = [];
      let localPeak = 0;
      slicePeak = 0;
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      currentRecorder = rec;
      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = () => {
        const peak = Math.max(localPeak, slicePeak);
        const hadSound = peak >= 2 || !audioCtx;
        const blob = new Blob(chunks, { type: rec.mimeType || 'audio/webm' });
        transcribeSlice(myEpoch, blob, hadSound);
      };
      rec.start();
      sliceLoopTimer = setTimeout(() => {
        localPeak = slicePeak;
        if (rec.state === 'recording') {
          try { rec.stop(); } catch { /* ignore */ }
        }
        if (active && !speechWorking) runNextSlice();
      }, 1500);
    };

    runNextSlice();
  }

  buttonEl.addEventListener('click', () => {
    if (active) stopListening();
    else startListening();
  });
}
