/**
 * Zero-cost browser Web Speech API wrapper (STT + TTS + simulated speech amplitude envelope).
 */

export function orderAudioInputs(devices = [], preferredId = '') {
  const seen = new Set();
  const inputs = [];
  for (const dev of Array.isArray(devices) ? devices : []) {
    if (!dev || dev.kind !== 'audioinput' || !dev.deviceId) continue;
    if (seen.has(dev.deviceId)) continue;
    seen.add(dev.deviceId);
    inputs.push({ deviceId: dev.deviceId, label: String(dev.label || '') });
  }

  const score = (d) => {
    if (preferredId && d.deviceId === preferredId) return 0;
    if (d.deviceId === 'default') return 1;
    const isBtOrHandsFree = /bluetooth|hands-free|headset/i.test(d.label);
    const isMicArray = /microphone array|digital microphone|internal|realtek/i.test(d.label);
    if (d.deviceId !== 'communications' && isMicArray && !isBtOrHandsFree) return 2;
    if (d.deviceId !== 'communications' && !isBtOrHandsFree) return 3;
    if (d.deviceId !== 'communications') return 4;
    return 5;
  };

  return inputs.sort((a, b) => score(a) - score(b));
}

export function detectTextLanguage(text) {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(String(text || '')) ? 'ar' : 'en';
}

export function selectBestVoice(voices = [], text = '', preferredLang = 'auto') {
  const list = Array.isArray(voices) ? voices : [];
  if (!list.length) return null;
  const target =
    preferredLang === 'ar'
      ? 'ar'
      : preferredLang === 'en'
        ? 'en'
        : detectTextLanguage(text);

  if (target === 'ar') {
    return (
      list.find((v) => /^ar/i.test(v.lang) && /maged|majed|tariq|laila|mariam|hoda|naayf/i.test(v.name)) ||
      list.find((v) => /^ar/i.test(v.lang)) ||
      list[0]
    );
  }

  return (
    list.find((v) => /en-GB/i.test(v.lang) && /male|daniel|arthur|george|oliver|ryan/i.test(v.name)) ||
    list.find((v) => /en-GB/i.test(v.lang)) ||
    list.find((v) => /^en/i.test(v.lang)) ||
    list[0]
  );
}

export function createVoiceService(store) {
  const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
  const SpeechRec =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition || null
      : null;

  const isDesktop = typeof window !== 'undefined' && Boolean(window.jarvisDesktop?.isDesktop);
  const spectrumScratch = new Float32Array(32);
  let voiceLanguage = 'auto';
  let voicePreset = 'auto';
  let recognition = null;
  let mediaRecorder = null;
  let mediaStream = null;
  let micAudioCtx = null;
  let micMeterTimer = null;
  let recordChunks = [];
  let recordTimeout = null;
  let pulseTimer = null;
  let ttsAbortController = null;
  let playbackAudioCtx = null;
  let playbackSource = null;
  let playbackMeterTimer = null;
  let playbackTimeout = null;
  let playbackResolve = null;

  function extractSpectrumBands(analyser, freqBuf) {
    analyser.getByteFrequencyData(freqBuf);
    // Focus on vocal range (bins 1..48 for fftSize=256) mapped onto 32 smooth bands
    const maxBin = Math.min(freqBuf.length - 1, 48);
    const minBin = 1;
    const span = Math.max(1, maxBin - minBin);
    for (let i = 0; i < spectrumScratch.length; i++) {
      const start = minBin + Math.floor((i / spectrumScratch.length) * span);
      const end = Math.max(start, minBin + Math.floor(((i + 1) / spectrumScratch.length) * span));
      let sum = 0;
      let count = 0;
      for (let b = start; b <= end && b < freqBuf.length; b++) {
        sum += freqBuf[b];
        count += 1;
      }
      const avg = count ? sum / count / 255 : 0;
      // Gentle nonlinear boost for lower vocal harmonics
      spectrumScratch[i] = Math.min(1, Math.pow(avg, 0.85) * 1.25);
    }
    store.setAudioBands?.(spectrumScratch);
  }

  function stopPulse() {
    if (pulseTimer !== null) {
      clearInterval(pulseTimer);
      pulseTimer = null;
    }
    store.setSpeaking(false);
    store.setAudioLevel(0);
    store.setAudioBands?.(null);
  }

  function startPulse() {
    stopPulse();
    store.setSpeaking(true);
    let tick = 0;
    pulseTimer = setInterval(() => {
      tick += 0.35;
      const level = 0.28 + 0.55 * Math.abs(Math.sin(tick) * Math.cos(tick * 0.43 + 0.8));
      store.setAudioLevel(level);
      for (let i = 0; i < spectrumScratch.length; i++) {
        const u = i / (spectrumScratch.length - 1);
        const envelope = Math.sin(u * Math.PI);
        const wave = 0.3 + 0.7 * Math.abs(Math.sin(tick * 2.2 + i * 0.55) * Math.cos(tick * 1.1 - i * 0.28));
        spectrumScratch[i] = Math.min(1, level * (0.35 + 0.85 * envelope) * wave);
      }
      store.setAudioBands?.(spectrumScratch);
    }, 65);
  }

  function setLanguage(lang) {
    const clean = String(lang || '').toLowerCase().trim();
    voiceLanguage = clean === 'ar' || clean === 'en' ? clean : 'auto';
  }

  function getLanguage() {
    return voiceLanguage;
  }

  function setVoicePreset(preset) {
    const clean = String(preset || '').toLowerCase().trim();
    const valid = ['auto', 'shakir', 'salma', 'andrew', 'hamed', 'ryan', 'system'];
    voicePreset = valid.includes(clean) ? clean : 'auto';
  }

  function getVoicePreset() {
    return voicePreset;
  }

  function pickJarvisVoice(text = '', langOverride = '') {
    if (!synth) return null;
    const voices = synth.getVoices ? synth.getVoices() : [];
    if (!voices.length) return null;
    const effective = langOverride || voiceLanguage;
    return selectBestVoice(voices, text, effective);
  }

  function cleanupNeuralPlayback() {
    if (playbackTimeout !== null) {
      clearTimeout(playbackTimeout);
      playbackTimeout = null;
    }
    if (playbackMeterTimer !== null) {
      clearInterval(playbackMeterTimer);
      playbackMeterTimer = null;
    }
    if (playbackSource) {
      try {
        playbackSource.onended = null;
        playbackSource.stop();
        playbackSource.disconnect();
      } catch {
        // Ignore already-stopped source errors
      }
      playbackSource = null;
    }
    if (playbackAudioCtx) {
      try {
        playbackAudioCtx.close().catch(() => {});
      } catch {
        // Ignore close errors
      }
      playbackAudioCtx = null;
    }
    const resolveFn = playbackResolve;
    playbackResolve = null;
    if (resolveFn) resolveFn();
  }

  function cancelSpeech() {
    if (ttsAbortController) {
      try {
        ttsAbortController.abort();
      } catch {
        // ignore abort errors
      }
      ttsAbortController = null;
    }
    cleanupNeuralPlayback();
    stopPulse();
    if (synth && typeof synth.cancel === 'function') {
      try {
        synth.cancel();
      } catch {
        // Ignore browser speech cancel edge errors
      }
    }
  }

  function speakWithSystem(clean, effectiveLang) {
    if (!synth) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        stopPulse();
        resolve();
      };

      try {
        const utterance = new SpeechSynthesisUtterance(clean);
        const target =
          effectiveLang === 'ar'
            ? 'ar'
            : effectiveLang === 'en'
              ? 'en'
              : detectTextLanguage(clean);
        const preferred = pickJarvisVoice(clean, effectiveLang);
        if (preferred) utterance.voice = preferred;
        utterance.lang = preferred?.lang || (target === 'ar' ? 'ar-EG' : 'en-GB');
        utterance.rate = target === 'ar' ? 0.98 : 1.0;
        utterance.pitch = target === 'ar' ? 1.0 : 0.92;
        utterance.volume = 0.95;

        utterance.onstart = () => startPulse();
        utterance.onend = done;
        utterance.onerror = done;

        startPulse();
        synth.speak(utterance);

        // Safety fallback in case a headless browser never fires onend
        const estMs = Math.min(30000, Math.max(2500, clean.length * 85));
        setTimeout(done, estMs);
      } catch {
        done();
      }
    });
  }

  async function speakWithNeural(clean, activePreset, effectiveLang) {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx || typeof fetch !== 'function') {
      return false;
    }
    const ac = new AbortController();
    ttsAbortController = ac;
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: clean,
          voicePreset: activePreset,
          language: effectiveLang,
        }),
        signal: ac.signal,
      });
      if (!res.ok) {
        return false;
      }
      const arrayBuf = await res.arrayBuffer();
      if (ac.signal.aborted) {
        return true;
      }

      const audioCtx = new AudioCtx();
      playbackAudioCtx = audioCtx;
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }
      const audioBuffer = await audioCtx.decodeAudioData(arrayBuf.slice(0));
      if (ac.signal.aborted) {
        cleanupNeuralPlayback();
        return true;
      }

      const source = audioCtx.createBufferSource();
      source.buffer = audioBuffer;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      analyser.connect(audioCtx.destination);
      playbackSource = source;

      const data = new Uint8Array(analyser.frequencyBinCount);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      store.setSpeaking(true);

      await new Promise((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          stopPulse();
          cleanupNeuralPlayback();
          resolve();
        };
        playbackResolve = finish;

        playbackMeterTimer = setInterval(() => {
          if (settled) return;
          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i++) {
            const norm = (data[i] - 128) / 128;
            sumSq += norm * norm;
          }
          const rms = Math.sqrt(sumSq / data.length);
          const level = Math.min(1, Math.max(0.08, rms * 4.2));
          store.setAudioLevel(level);
          extractSpectrumBands(analyser, freqData);
        }, 40);

        source.onended = finish;
        source.start(0);

        const maxMs = Math.min(45000, Math.max(2500, Math.ceil(audioBuffer.duration * 1000) + 800));
        playbackTimeout = setTimeout(finish, maxMs);
      });

      return true;
    } catch (err) {
      if (ac.signal.aborted || err?.name === 'AbortError') {
        return true;
      }
      cleanupNeuralPlayback();
      return false;
    } finally {
      if (ttsAbortController === ac) {
        ttsAbortController = null;
      }
    }
  }

  async function speak(text, { lang, voicePreset: presetOverride, ignoreVoiceToggle = false } = {}) {
    const clean = String(text || '').trim();
    if (!clean || (!ignoreVoiceToggle && !store.getState().voiceEnabled)) {
      return;
    }

    cancelSpeech();

    const effectiveLang = lang || voiceLanguage;
    const activePreset = presetOverride || voicePreset || 'auto';
    const isHttpOrigin =
      typeof globalThis.location !== 'undefined' && /^https?:$/.test(globalThis.location.protocol);

    if (activePreset !== 'system' && isHttpOrigin) {
      const ok = await speakWithNeural(clean, activePreset, effectiveLang);
      if (ok) return;
    }

    await speakWithSystem(clean, effectiveLang);
  }

  function cleanupMediaRecorder() {
    if (recordTimeout !== null) {
      clearTimeout(recordTimeout);
      recordTimeout = null;
    }
    if (micMeterTimer !== null) {
      clearInterval(micMeterTimer);
      micMeterTimer = null;
    }
    if (micAudioCtx) {
      try {
        micAudioCtx.close().catch(() => {});
      } catch {
        // Ignore audio context close errors
      }
      micAudioCtx = null;
    }
    store.setAudioLevel(0);
    store.setAudioBands?.(null);
    if (mediaStream) {
      try {
        mediaStream.getTracks().forEach((track) => track.stop());
      } catch {
        // Ignore track stop errors
      }
      mediaStream = null;
    }
    mediaRecorder = null;
    recordChunks = [];
  }

  function startMicLevelMeter(stream, { autoStopOnSilence = false, onSilenceStop = null } = {}) {
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      micAudioCtx = new AudioCtx();
      const source = micAudioCtx.createMediaStreamSource(stream);
      const analyser = micAudioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const startedAt = Date.now();
      let heardSpeech = false;
      let lastLoudAt = startedAt;

      micMeterTimer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        const level = Math.min(1, Math.max(0.08, rms * 4.2));
        store.setAudioLevel(level);
        extractSpectrumBands(analyser, freqData);

        if (autoStopOnSilence && typeof onSilenceStop === 'function') {
          const now = Date.now();
          if (now - startedAt > 350) {
            if (rms >= 0.04) {
              heardSpeech = true;
              lastLoudAt = now;
            } else if (heardSpeech && now - lastLoudAt >= 1700) {
              onSilenceStop();
            } else if (!heardSpeech && now - startedAt >= 5500) {
              onSilenceStop();
            }
          }
        }
      }, 40);
    } catch {
      // Fallback gracefully if Web Audio analyser cannot attach
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('Failed to read audio recording'));
      reader.readAsDataURL(blob);
    });
  }

  async function acquireMicStream(preferredDeviceId = '') {
    const relaxedAudio = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    const attempts = [];
    if (preferredDeviceId) {
      attempts.push({ audio: { deviceId: { exact: preferredDeviceId } } });
      attempts.push({ audio: { deviceId: { exact: preferredDeviceId }, ...relaxedAudio } });
    }
    attempts.push({ audio: true });
    attempts.push({ audio: relaxedAudio });

    let lastErr = null;
    for (const constraints of attempts) {
      try {
        return await navigator.mediaDevices.getUserMedia(constraints);
      } catch (err) {
        lastErr = err;
      }
    }

    // Fallback: enumerate all audioinput devices and try each in priority order
    try {
      const all = typeof navigator.mediaDevices.enumerateDevices === 'function'
        ? await navigator.mediaDevices.enumerateDevices()
        : [];
      const candidates = orderAudioInputs(all, preferredDeviceId);
      for (const dev of candidates) {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: dev.deviceId } } });
        } catch (err) {
          lastErr = err;
        }
        try {
          return await navigator.mediaDevices.getUserMedia({
            audio: { deviceId: { exact: dev.deviceId }, ...relaxedAudio },
          });
        } catch (err) {
          lastErr = err;
        }
      }
    } catch (err) {
      lastErr = lastErr || err;
    }

    const detail = lastErr?.message || lastErr?.name || 'No working microphone found';
    throw new Error(`${detail}. Check your system Sound Input settings (or Bluetooth headset) and try selecting a microphone in Settings.`);
  }

  async function listAudioInputs() {
    if (!navigator?.mediaDevices?.enumerateDevices) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return orderAudioInputs(all, '');
    } catch {
      return [];
    }
  }

  function startDesktopListening({
    onResult,
    onError,
    onStateChange,
    preferredDeviceId = '',
    autoStopOnSilence = false,
  }) {
    if (!navigator?.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      if (onError) onError('Microphone recording is unavailable in this desktop environment.');
      return false;
    }

    stopListening();
    store.setListening(true);
    onStateChange?.('listening');

    acquireMicStream(preferredDeviceId)
      .then((stream) => {
        // Guard against user stopping while permission prompt was open
        if (!store.getState().isListening) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        mediaStream = stream;
        startMicLevelMeter(stream, {
          autoStopOnSilence,
          onSilenceStop: () => {
            if (mediaRecorder && mediaRecorder.state !== 'inactive') {
              try {
                mediaRecorder.stop();
              } catch {
                // ignore stop errors
              }
            }
          },
        });
        recordChunks = [];
        const preferredMime =
          typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
            ? 'audio/webm;codecs=opus'
            : typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported('audio/webm')
              ? 'audio/webm'
              : '';

        mediaRecorder = preferredMime ? new MediaRecorder(stream, { mimeType: preferredMime }) : new MediaRecorder(stream);

        mediaRecorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) {
            recordChunks.push(event.data);
          }
        };

        mediaRecorder.onerror = () => {
          cleanupMediaRecorder();
          store.setListening(false);
          onStateChange?.('idle');
          if (onError) onError('Desktop microphone recording failed.');
        };

        mediaRecorder.onstop = async () => {
          const mimeType = mediaRecorder?.mimeType || preferredMime || 'audio/webm';
          const chunks = recordChunks.slice();
          cleanupMediaRecorder();
          store.setListening(false);

          if (!chunks.length) {
            onStateChange?.('idle');
            if (onError) onError('No audio captured. Please try again.');
            return;
          }

          onStateChange?.('transcribing');
          try {
            const blob = new Blob(chunks, { type: mimeType });
            const audioBase64 = await blobToBase64(blob);
            const groqKey = store.getState().aiConfig?.groqKey || '';
            const geminiKey = store.getState().aiConfig?.geminiKey || '';
            const res = await fetch('/api/transcribe', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ audioBase64, mimeType, groqKey, geminiKey, language: voiceLanguage }),
            });
            const data = await res.json().catch(() => ({}));
            onStateChange?.('idle');
            if (!res.ok || !data.ok) {
              if (onError) onError(data?.error || `Transcription failed (HTTP ${res.status})`);
              return;
            }
            const transcript = String(data.text || '').trim();
            if (transcript && onResult) {
              onResult(transcript);
            } else if (onError) {
              onError('No speech detected.');
            }
          } catch (err) {
            onStateChange?.('idle');
            if (onError) onError(err instanceof Error ? err.message : 'Transcription request failed.');
          }
        };

        mediaRecorder.start();
        recordTimeout = setTimeout(() => {
          if (mediaRecorder && mediaRecorder.state !== 'inactive') {
            try {
              mediaRecorder.stop();
            } catch {
              // Ignore stop errors
            }
          }
        }, 12000);
      })
      .catch((err) => {
        cleanupMediaRecorder();
        store.setListening(false);
        onStateChange?.('idle');
        if (onError) onError(`Mic error: ${err?.message || 'permission denied'}`);
      });

    return true;
  }

  function startListening({ onResult, onError, onStateChange, preferredDeviceId = '', autoStopOnSilence = false }) {
    if (isDesktop) {
      return startDesktopListening({ onResult, onError, onStateChange, preferredDeviceId, autoStopOnSilence });
    }

    if (!SpeechRec) {
      if (onError) onError('Voice input needs Chrome or Edge (Web Speech API unavailable).');
      return false;
    }

    stopListening();
    try {
      recognition = new SpeechRec();
      recognition.lang = voiceLanguage === 'ar' ? 'ar-EG' : 'en-US';
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => store.setListening(true);
      recognition.onresult = (event) => {
        const transcript = event?.results?.[0]?.[0]?.transcript || '';
        store.setListening(false);
        if (transcript && onResult) onResult(transcript);
      };
      recognition.onerror = (event) => {
        store.setListening(false);
        if (onError) onError(`Mic error: ${event?.error || 'unknown'}`);
      };
      recognition.onend = () => store.setListening(false);

      recognition.start();
      return true;
    } catch {
      store.setListening(false);
      if (onError) onError('Could not start microphone recognition.');
      return false;
    }
  }

  function stopListening() {
    if (mediaRecorder) {
      if (mediaRecorder.state !== 'inactive') {
        try {
          mediaRecorder.stop();
        } catch {
          cleanupMediaRecorder();
          store.setListening(false);
        }
        return;
      }
      cleanupMediaRecorder();
    }
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Ignore stop errors
      }
      recognition = null;
    }
    store.setListening(false);
  }

  function toggleListening({ onResult, onError, onStateChange, preferredDeviceId = '', autoStopOnSilence = false }) {
    if (store.getState().isListening) {
      stopListening();
      return false;
    }
    return startListening({ onResult, onError, onStateChange, preferredDeviceId, autoStopOnSilence });
  }

  return {
    speak,
    cancelSpeech,
    startListening,
    stopListening,
    toggleListening,
    listAudioInputs,
    setLanguage,
    getLanguage,
    setVoicePreset,
    getVoicePreset,
    isSttSupported: isDesktop
      ? Boolean(typeof navigator !== 'undefined' && navigator?.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined')
      : Boolean(SpeechRec),
    isTtsSupported: Boolean(synth),
  };
}
