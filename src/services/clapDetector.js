/**
 * Zero-dependency, 100% offline Double-Clap wake detector.
 * Uses the laptop's built-in non-Bluetooth microphone when available so Bluetooth
 * earbuds stay in high-quality stereo mode while Jarvis waits in the tray.
 */

export const CLAP_PRESETS = {
  low: { minRms: 0.11, minPeak: 0.30, spikeRatio: 4.2, minHighRatio: 0.55, onsetRatio: 1.5 },
  medium: { minRms: 0.06, minPeak: 0.18, spikeRatio: 3.0, minHighRatio: 0.42, onsetRatio: 1.35 },
  high: { minRms: 0.035, minPeak: 0.11, spikeRatio: 2.3, minHighRatio: 0.34, onsetRatio: 1.25 },
};

const LOCKOUT_MS = 130;
const DOUBLE_CLAP_MIN_MS = 140;
const DOUBLE_CLAP_MAX_MS = 850;
const COOLDOWN_MS = 2200;

export function pickBackgroundMic(devices = []) {
  const inputs = (Array.isArray(devices) ? devices : []).filter(
    (d) => d && d.kind === 'audioinput' && d.deviceId,
  );
  if (!inputs.length) return '';

  const nonBt = (d) => !/bluetooth|hands-free|headset/i.test(String(d.label || ''));
  const isBuiltIn = (d) => /microphone array|digital microphone|internal|realtek/i.test(String(d.label || ''));

  const bestBuiltIn = inputs.find(
    (d) => d.deviceId !== 'default' && d.deviceId !== 'communications' && nonBt(d) && isBuiltIn(d),
  );
  if (bestBuiltIn) return bestBuiltIn.deviceId;

  const anyNonBt = inputs.find(
    (d) => d.deviceId !== 'default' && d.deviceId !== 'communications' && nonBt(d),
  );
  if (anyNonBt) return anyNonBt.deviceId;

  const defaultDev = inputs.find((d) => d.deviceId === 'default' && nonBt(d));
  if (defaultDev) return defaultDev.deviceId;

  return '';
}

export function createClapClassifier({
  sensitivity = 'medium',
  onClap = () => {},
  onDoubleClap = () => {},
} = {}) {
  let preset = CLAP_PRESETS[sensitivity] || CLAP_PRESETS.medium;
  let noiseFloor = 0.015;
  let prevRms = 0;
  let lastFrameTs = 0;
  let firstClapTs = 0;
  let lastClapTs = 0;
  let cooldownUntil = 0;

  return {
    setSensitivity(level) {
      preset = CLAP_PRESETS[level] || CLAP_PRESETS.medium;
    },

    reset() {
      firstClapTs = 0;
      lastClapTs = 0;
      prevRms = 0;
      lastFrameTs = 0;
    },

    pause(now, ms = 2500) {
      cooldownUntil = Math.max(cooldownUntil, now + ms);
      firstClapTs = 0;
    },

    /**
     * Feeds a single audio analysis frame.
     * @returns {'none' | 'clap' | 'double'}
     */
    processFrame({ rms, peak, highRatio = 1, now = Date.now() }) {
      const level = Math.max(0, Number(rms) || 0);
      const ratio = Math.max(0, Number(highRatio) || 0);
      const hasPeak = peak !== undefined && peak !== null;
      const peakLevel = hasPeak ? Math.max(0, Number(peak) || 0) : level;
      const meetsAmplitude = hasPeak
        ? level >= preset.minRms || peakLevel >= preset.minPeak
        : level >= preset.minRms;
      const gapSinceLastFrame = lastFrameTs ? now - lastFrameTs : 0;
      const effectivePrevRms = gapSinceLastFrame > 80 ? noiseFloor : prevRms;

      const isCoolingDown = now < cooldownUntil;
      const isSharpSpike =
        !isCoolingDown &&
        meetsAmplitude &&
        level >= Math.max(0.01, noiseFloor) * preset.spikeRatio &&
        level >= effectivePrevRms * preset.onsetRatio &&
        ratio >= preset.minHighRatio;

      // Adapt ambient noise floor gently only on non-spike frames, capping transient bursts
      // so a single loud desk bump or cough cannot deafen the detector
      if (!isSharpSpike) {
        const clampedSample = Math.min(level, Math.max(0.02, noiseFloor * 2));
        noiseFloor = Math.max(0.004, Math.min(0.18, noiseFloor * 0.94 + clampedSample * 0.06));
      }
      prevRms = level;
      lastFrameTs = now;

      if (!isSharpSpike) {
        if (firstClapTs && now - firstClapTs > DOUBLE_CLAP_MAX_MS) {
          firstClapTs = 0;
        }
        return 'none';
      }

      if (lastClapTs && now - lastClapTs < LOCKOUT_MS) {
        return 'none';
      }
      lastClapTs = now;

      if (firstClapTs) {
        const gap = now - firstClapTs;
        if (gap >= DOUBLE_CLAP_MIN_MS && gap <= DOUBLE_CLAP_MAX_MS) {
          firstClapTs = 0;
          cooldownUntil = now + COOLDOWN_MS;
          onDoubleClap({ now, gapMs: gap, rms: level, highRatio: ratio });
          return 'double';
        }
        if (gap > DOUBLE_CLAP_MAX_MS) {
          firstClapTs = now;
          onClap({ now, rms: level, highRatio: ratio });
          return 'clap';
        }
        return 'none';
      }

      firstClapTs = now;
      onClap({ now, rms: level, highRatio: ratio });
      return 'clap';
    },
  };
}

export function createClapDetector({
  store,
  onClap = () => {},
  onDoubleClap = () => {},
  onStatusChange = () => {},
  getPreferredDeviceId = () => '',
} = {}) {
  let stream = null;
  let audioCtx = null;
  let timer = null;
  let restartTimer = null;
  let visibilityHandler = null;
  let running = false;
  let shouldRun = false;
  let lastResumeAttempt = 0;
  let sensitivity = 'medium';
  let manualPauseUntil = 0;

  const classifier = createClapClassifier({
    sensitivity,
    onClap: (info) => onClap(info),
    onDoubleClap: (info) => onDoubleClap(info),
  });

  function clearMedia() {
    running = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    if (visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
    if (audioCtx) {
      try {
        audioCtx.close().catch(() => {});
      } catch {
        // ignore
      }
      audioCtx = null;
    }
    if (stream) {
      try {
        stream.getTracks().forEach((t) => t.stop());
      } catch {
        // ignore
      }
      stream = null;
    }
    classifier.reset();
  }

  function stop() {
    shouldRun = false;
    if (restartTimer !== null) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    clearMedia();
    onStatusChange('stopped');
  }

  async function openBackgroundStream() {
    const baseConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    const savedId = String(getPreferredDeviceId?.() || '').trim();
    let all = [];
    try {
      if (navigator?.mediaDevices?.enumerateDevices) {
        all = await navigator.mediaDevices.enumerateDevices();
      }
    } catch {
      all = [];
    }

    const inputs = all.filter((d) => d && d.kind === 'audioinput' && d.deviceId);
    const nonBtInputs = inputs.filter((d) => !/bluetooth|hands-free|headset/i.test(String(d.label || '')));
    const btInputs = inputs.filter((d) => /bluetooth|hands-free|headset/i.test(String(d.label || '')));

    const attemptedIds = new Set();
    const tryDevice = async (deviceId) => {
      if (!deviceId || attemptedIds.has(deviceId)) return null;
      attemptedIds.add(deviceId);
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: deviceId }, ...baseConstraints },
        });
      } catch {
        return null;
      }
    };

    if (savedId) {
      const savedStream = await tryDevice(savedId);
      if (savedStream) return savedStream;
    }

    const builtInId = pickBackgroundMic(all);
    if (builtInId) {
      const builtInStream = await tryDevice(builtInId);
      if (builtInStream) return builtInStream;
    }

    try {
      return await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
    } catch {
      // Fall through to enumerated devices
    }

    for (const dev of [...nonBtInputs, ...btInputs]) {
      const devStream = await tryDevice(dev.deviceId);
      if (devStream) return devStream;
    }

    return await navigator.mediaDevices.getUserMedia({ audio: true });
  }

  async function start({ sensitivity: nextSens } = {}) {
    if (nextSens) {
      sensitivity = nextSens;
      classifier.setSensitivity(sensitivity);
    }
    shouldRun = true;
    if (running) return true;
    if (!navigator?.mediaDevices?.getUserMedia) {
      onStatusChange('unavailable');
      return false;
    }

    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) {
      onStatusChange('unavailable');
      return false;
    }

    try {
      stream = await openBackgroundStream();
      if (!shouldRun) {
        clearMedia();
        return false;
      }

      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      // Overlapping 2048-sample window (~42.6 ms at 48 kHz) polled every 20 ms prevents blind gaps
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.15;
      const silentGain = audioCtx.createGain();
      silentGain.gain.value = 0;
      source.connect(analyser);
      analyser.connect(silentGain);
      silentGain.connect(audioCtx.destination);

      const timeData = new Uint8Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const hzPerBin = (audioCtx.sampleRate || 48000) / analyser.fftSize;
      const lowStart = Math.max(1, Math.floor(100 / hzPerBin));
      const lowEnd = Math.min(freqData.length - 1, Math.ceil(700 / hzPerBin));
      const highStart = Math.max(lowEnd + 1, Math.floor(1000 / hzPerBin));
      const highEnd = Math.min(freqData.length - 1, Math.ceil(5500 / hzPerBin));

      stream.getTracks().forEach((track) => {
        track.addEventListener('ended', () => {
          if (!shouldRun || !running) return;
          clearMedia();
          if (restartTimer !== null) clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            restartTimer = null;
            if (shouldRun) start({ sensitivity });
          }, 1500);
        });
      });

      if (typeof document !== 'undefined') {
        visibilityHandler = () => {
          if (audioCtx && audioCtx.state === 'suspended') {
            audioCtx.resume().catch(() => {});
          }
        };
        document.addEventListener('visibilitychange', visibilityHandler);
      }

      running = true;
      onStatusChange('active');

      timer = setInterval(() => {
        if (!running || !audioCtx) return;
        const now = Date.now();
        if (audioCtx.state === 'suspended' && now - lastResumeAttempt > 1000) {
          lastResumeAttempt = now;
          audioCtx.resume().catch(() => {});
        }
        const st = store?.getState?.();
        if (now < manualPauseUntil || st?.isListening || st?.isSpeaking) {
          return;
        }

        analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        let peak = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          const abs = norm < 0 ? -norm : norm;
          if (abs > peak) peak = abs;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);

        let highRatio = 0;
        if (rms >= 0.025 || peak >= 0.08) {
          analyser.getByteFrequencyData(freqData);
          let lowSum = 0;
          let lowCount = 0;
          for (let i = lowStart; i <= lowEnd; i++) {
            lowSum += freqData[i];
            lowCount += 1;
          }
          let highSum = 0;
          let highCount = 0;
          for (let i = highStart; i <= highEnd; i++) {
            highSum += freqData[i];
            highCount += 1;
          }
          const lowAvg = lowCount ? lowSum / lowCount : 1;
          const highAvg = highCount ? highSum / highCount : 0;
          highRatio = highAvg / Math.max(1, lowAvg);
        }

        classifier.processFrame({ rms, peak, highRatio, now });
      }, 20);

      return true;
    } catch {
      clearMedia();
      onStatusChange('error');
      return false;
    }
  }

  return {
    start,
    stop,
    setSensitivity(level) {
      sensitivity = level || 'medium';
      classifier.setSensitivity(sensitivity);
    },
    pause(ms = 3000) {
      const now = Date.now();
      manualPauseUntil = Math.max(manualPauseUntil, now + ms);
      classifier.pause(now, ms);
    },
    isRunning: () => running,
  };
}
