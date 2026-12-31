/**
 * Zero-asset Web Audio API synthesizer for subtle sci-fi HUD sound effects.
 */

export function createSoundFx(store) {
  let audioCtx = null;

  function ensureContext() {
    if (!store.getState().sfxEnabled) return null;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) {
      try {
        audioCtx = new AudioCtx();
      } catch {
        return null;
      }
    }
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function tone(freqStart, freqEnd, durationSec, type = 'sine', gainPeak = 0.045, delaySec = 0) {
    const ctx = ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delaySec;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + durationSec);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(gainPeak, now + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + durationSec + 0.02);
  }

  return {
    playBootUp() {
      tone(160, 320, 0.48, 'sine', 0.048, 0);
      tone(240, 540, 0.42, 'triangle', 0.032, 0.12);
      tone(480, 880, 0.36, 'sine', 0.035, 0.26);
    },
    playWake() {
      tone(190, 520, 0.42, 'sine', 0.055, 0);
      tone(380, 760, 0.34, 'triangle', 0.028, 0.08);
    },
    playSceneSwitch() {
      tone(520, 740, 0.14, 'sine', 0.032, 0);
      tone(780, 660, 0.12, 'triangle', 0.02, 0.06);
    },
    playAlert() {
      tone(440, 320, 0.22, 'sawtooth', 0.03, 0);
      tone(440, 300, 0.26, 'sawtooth', 0.03, 0.24);
    },
    playRollbackSuccess() {
      tone(420, 640, 0.18, 'sine', 0.04, 0);
      tone(640, 880, 0.24, 'sine', 0.04, 0.12);
    },
    playGestureGrab() {
      tone(340, 560, 0.11, 'sine', 0.032, 0);
    },
    playGestureClick() {
      tone(720, 960, 0.065, 'sine', 0.036, 0);
    },
    playGestureDoubleClick() {
      tone(720, 980, 0.06, 'sine', 0.036, 0);
      tone(860, 1180, 0.07, 'triangle', 0.038, 0.075);
    },
    playGestureTick() {
      tone(620, 760, 0.055, 'sine', 0.022, 0);
    },
    playGestureSnap() {
      tone(520, 820, 0.13, 'sine', 0.034, 0);
      tone(760, 980, 0.11, 'triangle', 0.022, 0.05);
    },
    playGestureClose() {
      tone(480, 220, 0.16, 'sine', 0.034, 0);
    },
  };
}
