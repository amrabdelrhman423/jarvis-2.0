import { buildLiveBriefingSteps } from '../data/mockTelemetry.js';

function defaultWait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createBriefingController({ store, voice, sfx, waitFn = defaultWait }) {
  let activeRunId = 0;

  function cancel() {
    activeRunId += 1;
    if (voice && typeof voice.cancelSpeech === 'function') {
      voice.cancelSpeech();
    }
    store.setBriefingRunning(false);
  }

  async function start() {
    const runId = ++activeRunId;
    if (voice && typeof voice.cancelSpeech === 'function') {
      voice.cancelSpeech();
    }

    store.wake();
    store.setBriefingRunning(true);
    if (sfx && typeof sfx.playWake === 'function') {
      sfx.playWake();
    }

    const steps = buildLiveBriefingSteps(store.getState().telemetry);

    for (let i = 0; i < steps.length; i++) {
      if (runId !== activeRunId) return false;
      const step = steps[i];

      if (step.triggerAlert && step.alert) {
        store.activateRealAlert(step.alert);
        if (sfx && typeof sfx.playAlert === 'function') {
          sfx.playAlert();
        }
      } else {
        store.setScene(step.scene, {
          theme: step.theme,
          metric: step.metric,
          sublabel: step.sublabel,
          subtitle: step.speech,
        });
        if (step.logTag && step.logMessage) {
          store.addLog(step.logTag, step.logMessage, 'ok');
        }
        if (i > 0 && sfx && typeof sfx.playSceneSwitch === 'function') {
          sfx.playSceneSwitch();
        }
      }

      const useVoice =
        voice &&
        typeof voice.speak === 'function' &&
        store.getState().voiceEnabled;

      if (useVoice) {
        await Promise.all([
          voice.speak(step.speech),
          waitFn(step.durationMs),
        ]);
      } else {
        await waitFn(step.durationMs);
      }

      if (runId !== activeRunId) return false;
    }

    if (runId === activeRunId) {
      store.setBriefingRunning(false);
    }
    return true;
  }

  return {
    start,
    cancel,
    isRunning() {
      return store.getState().briefingRunning;
    },
  };
}
