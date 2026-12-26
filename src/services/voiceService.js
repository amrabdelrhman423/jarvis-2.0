/**
 * Zero-cost browser Web Speech API wrapper (STT + TTS + simulated speech amplitude envelope).
 */

export function createVoiceService(store) {
  const synth = typeof window !== 'undefined' && 'speechSynthesis' in window ? window.speechSynthesis : null;
  const SpeechRec =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition || null
      : null;

  let recognition = null;
  let pulseTimer = null;

  function stopPulse() {
    if (pulseTimer !== null) {
      clearInterval(pulseTimer);
      pulseTimer = null;
    }
    store.setSpeaking(false);
    store.setAudioLevel(0);
  }

  function startPulse() {
    stopPulse();
    store.setSpeaking(true);
    let tick = 0;
    pulseTimer = setInterval(() => {
      tick += 0.35;
      const level = 0.28 + 0.55 * Math.abs(Math.sin(tick) * Math.cos(tick * 0.43 + 0.8));
      store.setAudioLevel(level);
    }, 65);
  }

  function pickJarvisVoice() {
    if (!synth) return null;
    const voices = synth.getVoices ? synth.getVoices() : [];
    if (!voices.length) return null;
    return (
      voices.find((v) => /en-GB/i.test(v.lang) && /male|daniel|arthur|george|oliver|ryan/i.test(v.name)) ||
      voices.find((v) => /en-GB/i.test(v.lang)) ||
      voices.find((v) => /^en/i.test(v.lang)) ||
      voices[0]
    );
  }

  function cancelSpeech() {
    stopPulse();
    if (synth && typeof synth.cancel === 'function') {
      try {
        synth.cancel();
      } catch {
        // Ignore browser speech cancel edge errors
      }
    }
  }

  function speak(text) {
    const clean = String(text || '').trim();
    if (!clean || !store.getState().voiceEnabled || !synth) {
      return Promise.resolve();
    }

    cancelSpeech();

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
        const preferred = pickJarvisVoice();
        if (preferred) utterance.voice = preferred;
        utterance.rate = 1.0;
        utterance.pitch = 0.92;
        utterance.volume = 0.95;

        utterance.onstart = () => startPulse();
        utterance.onend = done;
        utterance.onerror = done;

        startPulse();
        synth.speak(utterance);

        // Safety fallback in case a headless browser never fires onend
        const estMs = Math.min(8000, Math.max(1200, clean.length * 75));
        setTimeout(done, estMs);
      } catch {
        done();
      }
    });
  }

  function startListening({ onResult, onError }) {
    if (!SpeechRec) {
      if (onError) onError('Voice input needs Chrome or Edge (Web Speech API unavailable).');
      return false;
    }

    stopListening();
    try {
      recognition = new SpeechRec();
      recognition.lang = 'en-US';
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

  return {
    speak,
    cancelSpeech,
    startListening,
    stopListening,
    isSttSupported: Boolean(SpeechRec),
    isTtsSupported: Boolean(synth),
  };
}
