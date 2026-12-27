/**
 * Zero-dependency, 100% offline Double-Clap wake detector.
 * Uses the laptop's built-in non-Bluetooth microphone when available so Bluetooth
 * earbuds stay in high-quality stereo mode while Jarvis waits in the tray.
 */

export const CLAP_PRESETS = {
  low: { minRms: 0.24, spikeRatio: 5.5, minHighRatio: 1.05, onsetRatio: 1.7 },
  medium: { minRms: 0.16, spikeRatio: 4.0, minHighRatio: 0.85, onsetRatio: 1.55 },
  high: { minRms: 0.10, spikeRatio: 2.9, minHighRatio: 0.65, onsetRatio: 1.4 },
};

const LOCKOUT_MS = 130;
const DOUBLE_CLAP_MIN_MS = 140;
const DOUBLE_CLAP_MAX_MS = 750;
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
    processFrame({ rms, highRatio = 1, now = Date.now() }) {
      const level = Math.max(0, Number(rms) || 0);
      const ratio = Math.max(0, Number(highRatio) || 0);
      const gapSinceLastFrame = lastFrameTs ? now - lastFrameTs : 0;
      const effectivePrevRms = gapSinceLastFrame > 80 ? noiseFloor : prevRms;

      const isCoolingDown = now < cooldownUntil;
      const isSharpSpike =
        !isCoolingDown &&
        level >= preset.minRms &&
        level >= Math.max(0.01, noiseFloor) * preset.spikeRatio &&
        level >= effectivePrevRms * preset.onsetRatio &&
        ratio >= preset.minHighRatio;

      // Adapt ambient noise floor gently only on non-spike frames
      if (!isSharpSpike) {
        noiseFloor = Math.max(0.004, Math.min(0.18, noiseFloor * 0.94 + level * 0.06));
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

export function createClapDetector({ store, onDoubleClap = () => {}, onStatusChange = () => {} } = {}) {
  let stream = null;
  let audioCtx = null;
  let timer = null;
  let running = false;
  let sensitivity = 'medium';
  let manualPauseUntil = 0;

  const classifier = createClapClassifier({
    sensitivity,
    onDoubleClap: (info) => onDoubleClap(info),
  });

  function stop() {
    running = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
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
    onStatusChange('stopped');
  }

  async function openBackgroundStream() {
    const baseConstraints = {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    };
    let preferredId = '';
    try {
      if (navigator?.mediaDevices?.enumerateDevices) {
        const all = await navigator.mediaDevices.enumerateDevices();
        preferredId = pickBackgroundMic(all);
      }
    } catch {
      preferredId = '';
    }

    if (preferredId) {
      try {
        return await navigator.mediaDevices.getUserMedia({
          audio: { deviceId: { exact: preferredId }, ...baseConstraints },
        });
      } catch {
        // Fall through to default mic
      }
    }

    return await navigator.mediaDevices.getUserMedia({ audio: baseConstraints });
  }

  async function start({ sensitivity: nextSens } = {}) {
    if (nextSens) {
      sensitivity = nextSens;
      classifier.setSensitivity(sensitivity);
    }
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
      audioCtx = new AudioCtx();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume().catch(() => {});
      }

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);

      const timeData = new Uint8Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const hzPerBin = (audioCtx.sampleRate || 48000) / analyser.fftSize;
      const lowStart = Math.max(1, Math.floor(100 / hzPerBin));
      const lowEnd = Math.min(freqData.length - 1, Math.ceil(700 / hzPerBin));
      const highStart = Math.max(lowEnd + 1, Math.floor(1000 / hzPerBin));
      const highEnd = Math.min(freqData.length - 1, Math.ceil(5500 / hzPerBin));

      running = true;
      onStatusChange('active');

      timer = setInterval(() => {
        if (!running) return;
        const now = Date.now();
        const st = store?.getState?.();
        if (now < manualPauseUntil || st?.isListening || st?.isSpeaking) {
          return;
        }

        analyser.getByteTimeDomainData(timeData);
        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const norm = (timeData[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / timeData.length);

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
        const highRatio = highAvg / Math.max(1, lowAvg);

        classifier.processFrame({ rms, highRatio, now });
      }, 25);

      return true;
    } catch {
      stop();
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
