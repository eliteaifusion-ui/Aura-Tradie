// Real-Time Live Voice-to-Text Engine (Writes AS you talk — NEVER auto-sends!)
// - Instant live word-by-word typing via Web Speech API when available
// - Sub-second ordered streaming audio chunks via fast AI (/api/transcribe) as automatic live engine
//   so words appear continuously WHILE you speak in EVERY browser (Chrome, Edge, embedded webviews, Firefox)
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
  let baseText = '';
  let seqCounter = 0;
  let orderedChunks = new Map();
  let srCommitted = '';
  let inFlightCount = 0;

  function setStatus(msg) {
    if (statusEl) statusEl.textContent = msg;
  }

  function buildFullStreamingText() {
    const ordered = Array.from(orderedChunks.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, txt]) => txt)
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return [baseText, ordered].filter(Boolean).join(' ').trim();
  }

  function setInput(text) {
    inputEl.value = text;
    onTextChange(text);
    inputEl.scrollTop = inputEl.scrollHeight;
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

    if (recognition) {
      const r = recognition;
      recognition = null;
      try { r.onend = null; r.onerror = null; r.stop(); } catch { /* ignore */ }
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

    resetUi(inFlightCount > 0 ? '✍️ Finishing last words...' : '✓ Ready — review your text and click Send when ready');
    inputEl.focus();
  }

  async function transcribeSlice(seq, blob, hadSound) {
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
      const contextTail = buildFullStreamingText().slice(-120);
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ audioDataUrl, contextTail }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) return;
      const chunk = String(data.text || '').trim();
      if (chunk && !speechWorking) {
        orderedChunks.set(seq, chunk);
        setInput(buildFullStreamingText());
      }
    } catch { /* ignore single slice blip */ } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
      if (!active && inFlightCount === 0) {
        setStatus('✓ Ready — review your text and click Send when ready');
      } else if (active && inFlightCount === 0) {
        setStatus('🎤 Listening live — keep talking...');
      }
    }
  }

  async function startListening() {
    baseText = (inputEl.value || '').trim();
    orderedChunks = new Map();
    seqCounter = 0;
    srCommitted = '';
    speechWorking = false;

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast('Microphone is unavailable here — open http://127.0.0.1:3456 in Chrome or Edge.');
      return;
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (err) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Microphone blocked — allow Microphone in your browser bar (or open http://127.0.0.1:3456 in Chrome/Edge).'
        : err?.name === 'NotFoundError'
          ? 'No microphone detected on this PC.'
          : `Could not open mic: ${err?.message || 'Permission error'}`;
      setStatus(msg);
      showToast(msg);
      return;
    }

    active = true;
    buttonEl.classList.add('btn-danger', 'recording');
    buttonEl.textContent = '⏹️ Stop';
    setStatus('🎤 Listening live — words write as you talk (click Send when ready)');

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

    // 2. Web Speech API in parallel for instant word-by-word typing in Chrome/Edge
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
          let sessionFinal = '';
          rec.onresult = (ev) => {
            speechWorking = true;
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i++) {
              const piece = ev.results[i][0].transcript;
              if (ev.results[i].isFinal) sessionFinal += piece + ' ';
              else interim += piece;
            }
            const combined = [baseText, srCommitted, sessionFinal.trim(), interim.trim()].filter(Boolean).join(' ');
            setInput(combined);
          };
          rec.onerror = () => { recognition = null; };
          rec.onend = () => {
            if (sessionFinal.trim()) {
              srCommitted = [srCommitted, sessionFinal.trim()].filter(Boolean).join(' ').trim();
              sessionFinal = '';
            }
            if (active && speechWorking) launchSR();
          };
          rec.start();
        } catch {
          recognition = null;
        }
      };
      launchSR();
    }

    // 3. Fast Live 1.5s Self-Contained Audio Slices -> /api/transcribe
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : MediaRecorder.isTypeSupported('audio/mp4')
          ? 'audio/mp4'
          : '';

    const runNextSlice = () => {
      if (!active || !stream || speechWorking) return;
      const mySeq = ++seqCounter;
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
        transcribeSlice(mySeq, blob, hadSound);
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
