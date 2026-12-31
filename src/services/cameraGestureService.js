/**
 * Local, 100% offline Camera Hand-Gesture Screen Controller.
 * High-performance adaptive 1-hand tracking (GPU with CPU fallback),
 * 60 FPS liquid window-glide follower with micro-jitter deadband & magnetic release freeze,
 * ergonomic screen-edge snap feedback, and zero-idle-IPC overlay batching.
 */

import { createGestureClassifier, getGestureFeelPreset } from './gestureClassifier.js';

export function createCameraGestureService({
  desktop,
  sfx,
  store,
  onStatusChange = () => {},
  getConfig = () => ({}),
} = {}) {
  let running = false;
  let initializing = false;
  let stream = null;
  let videoEl = null;
  let landmarker = null;
  let landmarkerNumHands = 1;
  let loopTimer = null;
  let videoFrameHandle = null;
  let lastVideoTime = -1;
  let lastProcessTs = 0;
  let lastHandDetectedAt = 0;
  let avgDetectMs = 8;
  let lastFrameWasEmpty = false;
  let lastRadarShown = null;
  let activeFeel = 'smooth';

  // 60 FPS liquid window-glide state (only runs during an active pinch-drag)
  let activeGrab = null;
  let grabPending = false;
  let grabRafId = null;
  let grabLastTs = 0;
  let actionInFlight = false;

  const classifier = createGestureClassifier({ profile: activeFeel });

  function syncFeelProfile() {
    const desired = String(getConfig()?.cameraFeel || 'smooth').toLowerCase();
    if (desired !== activeFeel) {
      activeFeel = desired;
      classifier.setProfile(activeFeel);
    }
    return getGestureFeelPreset(activeFeel);
  }

  function sendOverlay(cmd) {
    desktop?.gesture?.sendOverlay?.(cmd);
  }

  function compactHands(hands) {
    return hands.map((h) =>
      h.landmarks.map((p) => [
        Math.round(p.x * 1000) / 1000,
        Math.round(p.y * 1000) / 1000,
      ]),
    );
  }

  async function ensureLandmarker(wantTwoHands = false) {
    const desiredHands = wantTwoHands ? 2 : 1;
    if (landmarker) {
      if (landmarkerNumHands !== desiredHands && typeof landmarker.setOptions === 'function') {
        try {
          await landmarker.setOptions({ numHands: desiredHands });
          landmarkerNumHands = desiredHands;
        } catch {
          // keep current instance
        }
      }
      return landmarker;
    }
    const mod = await import('/vendor/vision/vision_bundle.mjs');
    const { FilesetResolver, HandLandmarker } = mod;
    const vision = await FilesetResolver.forVisionTasks('/vendor/vision/wasm');
    const modelAssetPath = '/assets/models/hand_landmarker.task';

    // Default numHands=1 skips expensive per-frame palm search when tracking 1 hand (~2.5-3x faster)
    const opts = {
      runningMode: 'VIDEO',
      numHands: desiredHands,
      minHandDetectionConfidence: 0.45,
      minHandPresenceConfidence: 0.42,
      minTrackingConfidence: 0.42,
    };

    try {
      landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath, delegate: 'GPU' },
        ...opts,
      });
    } catch {
      landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath, delegate: 'CPU' },
        ...opts,
      });
    }
    landmarkerNumHands = desiredHands;
    return landmarker;
  }

  function dispatchFastMove(hwnd, x, y) {
    if (typeof desktop?.gesture?.moveWindowFast === 'function') {
      desktop.gesture.moveWindowFast({ hwnd, x, y });
    } else if (typeof desktop?.gesture?.moveWindow === 'function') {
      desktop.gesture.moveWindow({ hwnd, x, y }).catch(() => {});
    }
  }

  function clampWindowPosition(x, y, rect, wa) {
    const minVisibleX = Math.min(220, Math.round(rect.width * 0.5));
    const minX = wa.x - rect.width + minVisibleX;
    const maxX = wa.x + wa.width - minVisibleX;
    const minY = wa.y;
    const maxY = wa.y + wa.height - 72;
    return {
      x: Math.round(Math.max(minX, Math.min(maxX, x))),
      y: Math.round(Math.max(minY, Math.min(maxY, y))),
    };
  }

  function stopGrabGlideLoop() {
    if (grabRafId !== null) {
      cancelAnimationFrame(grabRafId);
      grabRafId = null;
    }
    grabLastTs = 0;
  }

  // Runs at 60 FPS ONLY while dragging a window, smoothly gliding the real OS window & overlay brackets in lockstep
  function startGrabGlideLoop() {
    if (grabRafId !== null || typeof requestAnimationFrame !== 'function') return;
    grabLastTs = 0;
    const step = (ts) => {
      if (!running || !activeGrab) {
        grabRafId = null;
        return;
      }
      if (!grabLastTs) grabLastTs = ts;
      const dt = Math.min(0.05, Math.max(0.004, (ts - grabLastTs) / 1000));
      grabLastTs = ts;

      const preset = getGestureFeelPreset(activeFeel);
      const dx = activeGrab.targetX - activeGrab.curX;
      const dy = activeGrab.targetY - activeGrab.curY;
      const dist = Math.hypot(dx, dy);

      if (dist > 0.6) {
        // Adaptive spring rate: ultra-smooth & steady at low distance, crisp & tight during fast sweeps
        const speedBoost = Math.min(1.65, 1 + dist / 180);
        const k = 1 - Math.exp(-preset.moveSmoothRate * speedBoost * dt);
        activeGrab.curX += dx * k;
        activeGrab.curY += dy * k;

        const rx = Math.round(activeGrab.curX);
        const ry = Math.round(activeGrab.curY);
        if (Math.abs(rx - activeGrab.lastSentX) >= 1 || Math.abs(ry - activeGrab.lastSentY) >= 1) {
          activeGrab.lastSentX = rx;
          activeGrab.lastSentY = ry;
          dispatchFastMove(activeGrab.hwnd, rx, ry);
          sendOverlay({
            type: 'gesture_window_box',
            rect: {
              x: rx,
              y: ry,
              width: activeGrab.startRect.width,
              height: activeGrab.startRect.height,
            },
            app: activeGrab.app,
            snapZone: activeGrab.snapZone,
            freezing: activeGrab.freezing,
          });
        }
      }
      grabRafId = requestAnimationFrame(step);
    };
    grabRafId = requestAnimationFrame(step);
  }

  async function runWindowAction(
    action,
    { hwnd = '', label = '', text = '', color = '#00ff88', sfxKind = 'snap', dir = '', showSwitcher = false } = {},
  ) {
    if (actionInFlight || !desktop?.gesture?.windowAction) return null;
    actionInFlight = true;
    try {
      const res = await desktop.gesture.windowAction({ action, hwnd });
      if (res?.ok) {
        if (sfxKind === 'close') sfx?.playGestureClose?.();
        else if (sfxKind === 'grab') sfx?.playGestureGrab?.();
        else sfx?.playGestureSnap?.();

        if (showSwitcher && Array.isArray(res.windows) && res.windows.length > 0) {
          sendOverlay({
            type: 'gesture_switcher',
            windows: res.windows,
            activeIndex: typeof res.activeIndex === 'number' ? res.activeIndex : 0,
            dir: dir || 'right',
            rect: res.rect || null,
          });
          store?.addLog?.(
            'AIR_GESTURE',
            `Switched to ${res.app || res.title || 'window'} (${(res.activeIndex ?? 0) + 1}/${res.windows.length})`,
            'ok',
          );
        } else {
          const targetLabel = res.app ? `${text} (${res.app})` : text;
          sendOverlay({
            type: 'gesture_pulse',
            label: label || 'AIR GESTURE',
            text: targetLabel || 'Done ✓',
            color,
            rect: res.rect || null,
          });
          store?.addLog?.('AIR_GESTURE', targetLabel || action, 'ok');
        }
      }
      return res;
    } catch {
      return null;
    } finally {
      actionInFlight = false;
    }
  }

  function handleClassifierEvents(events, primary, hands, cursorPt, meta = {}) {
    const cfg = getConfig() || {};
    const preset = syncFeelProfile();
    const sw = globalThis.screen?.width || 1920;
    const sh = globalThis.screen?.height || 1080;
    const isClickLocked = Boolean(meta.clickLocked);
    const isActionFrozen = Boolean(meta.actionFrozen);

    let handCmd = null;
    let windowBoxCmd = undefined; // undefined = leave unchanged, null = hide, object = update

    if (primary && cursorPt) {
      const px = Math.round(cursorPt.x * sw);
      const py = Math.round(cursorPt.y * sh);
      const fistEv = events.find((e) => e.type === 'fist_charge');
      const palmEv = events.find((e) => e.type === 'palm_charge');
      const lockEv = events.find((e) => e.type === 'pinch_locking');
      const fistVerb = cfg.cameraFistAction === 'minimize' ? 'MINIMIZE' : 'CLOSE';

      if (fistEv) {
        const secs = Math.max(0.1, (fistEv.remainingMs || 0) / 1000).toFixed(1);
        handCmd = {
          x: px,
          y: py,
          state: 'fist',
          charge: fistEv.charge,
          color: '#f59e0b',
          label: `HOLD TO ${fistVerb} · ${secs}s`,
          text: 'Open hand to cancel',
        };
      } else if (palmEv) {
        const secs = Math.max(0.1, (palmEv.remainingMs || 0) / 1000).toFixed(1);
        handCmd = {
          x: px,
          y: py,
          state: 'palm',
          charge: palmEv.charge,
          color: '#00ff88',
          label: `OPEN / RESTORE · ${secs}s`,
          text: 'Move hand to cancel',
        };
      } else if (activeGrab || grabPending) {
        const snapHint =
          activeGrab?.snapZone === 'snap_left'
            ? 'Release to Snap Left'
            : activeGrab?.snapZone === 'snap_right'
              ? 'Release to Snap Right'
              : activeGrab?.snapZone === 'maximize'
                ? 'Release to Maximize'
                : activeGrab?.freezing
                  ? 'Holding steady · Release to drop'
                  : 'Drag to edge to snap · Open to drop';
        handCmd = {
          x: px,
          y: py,
          state: 'grab',
          charge: 0,
          color: activeGrab?.snapZone ? '#00ff88' : '#00e5ff',
          label: `MOVING · ${(activeGrab?.app || 'WINDOW').toUpperCase()}`,
          text: snapHint,
        };
      } else if (isActionFrozen) {
        handCmd = {
          x: px,
          y: py,
          state: 'point_tap',
          charge: 0,
          color: '#00ff88',
          label: 'ACTION DONE',
          text: '',
        };
      } else if (lockEv) {
        const isHoldingForDrag = (lockEv.progress || 0) >= 0.62;
        handCmd = {
          x: px,
          y: py,
          state: isHoldingForDrag ? 'locking' : 'point_tap',
          charge: lockEv.progress || 0.3,
          color: isHoldingForDrag ? '#00ff88' : '#00e5ff',
          label: isHoldingForDrag ? 'HOLD TO MOVE WINDOW' : 'AIR CLICK',
          text: isHoldingForDrag ? 'Keep holding to grab window…' : '',
        };
      } else if (primary.pose === 'point') {
        handCmd = {
          x: px,
          y: py,
          state: isClickLocked ? 'click_lock' : 'point',
          charge: 0,
          color: isClickLocked ? '#00ff88' : '#00e5ff',
          label: isClickLocked ? 'TARGET LOCKED' : 'AIR POINTER',
          text: '',
        };
      } else if (primary.pose === 'peace') {
        handCmd = {
          x: px,
          y: py,
          state: 'scroll',
          charge: 0,
          color: '#00e5ff',
          label: 'AIR GESTURE · SCROLL',
          text: 'Move ✌️ up / down to scroll',
        };
      } else {
        handCmd = {
          x: px,
          y: py,
          state: 'track',
          charge: 0,
          color: '#00ff88',
          label: 'AIR GESTURE',
          text: '',
        };
      }
    }

    for (const ev of events) {
      if (ev.type === 'two_hand_track') {
        sendOverlay({
          type: 'gesture_dual',
          h1: { x: Math.round(ev.h1.x * sw), y: Math.round(ev.h1.y * sh) },
          h2: { x: Math.round(ev.h2.x * sw), y: Math.round(ev.h2.y * sh) },
          delta: ev.delta,
          label: ev.delta >= 0 ? 'SPREAD TO VIEW ALL SCREENS' : 'PULL TO MINIMIZE',
        });
      } else if (ev.type === 'two_hand_spread') {
        runWindowAction('task_view', {
          label: 'AIR GESTURE · OVERVIEW',
          text: 'Opening Screen Overview ✓',
          color: '#00e5ff',
        });
      } else if (ev.type === 'two_hand_pinch') {
        runWindowAction('minimize', {
          label: 'AIR GESTURE · MINIMIZE',
          text: 'Window Minimized ✓',
          color: '#f59e0b',
          sfxKind: 'close',
        });
      } else if (ev.type === 'grab_start') {
        if (!activeGrab && !grabPending && desktop?.gesture?.grabWindow) {
          grabPending = true;
          const startX = ev.x;
          const startY = ev.y;
          desktop.gesture
            .grabWindow()
            .then((grabbed) => {
              grabPending = false;
              if (!grabbed?.ok || !classifier.isGrabbing()) return;
              const wa = grabbed.workArea || { x: 0, y: 0, width: sw, height: sh };
              let startRect = grabbed.rect;
              if (grabbed.wasMaximized && startRect) {
                const centered = clampWindowPosition(
                  wa.x + startX * wa.width - startRect.width * 0.5,
                  wa.y + startY * wa.height - Math.min(120, startRect.height * 0.2),
                  startRect,
                  wa,
                );
                startRect = { ...startRect, x: centered.x, y: centered.y };
                dispatchFastMove(grabbed.hwnd, centered.x, centered.y);
              }
              activeGrab = {
                hwnd: grabbed.hwnd,
                app: grabbed.app || 'Window',
                title: grabbed.title || '',
                startRect,
                workArea: wa,
                startNormX: startX,
                startNormY: startY,
                targetX: startRect.x,
                targetY: startRect.y,
                curX: startRect.x,
                curY: startRect.y,
                lastSentX: startRect.x,
                lastSentY: startRect.y,
                snapZone: null,
                freezing: false,
                movedBeyondDeadzone: Boolean(grabbed.wasMaximized),
              };
              sfx?.playGestureGrab?.();
              sendOverlay({
                type: 'gesture_window_box',
                rect: startRect,
                app: grabbed.app,
                snapZone: null,
                freezing: false,
              });
              startGrabGlideLoop();
            })
            .catch(() => {
              grabPending = false;
            });
        }
      } else if (ev.type === 'grab_move' && activeGrab) {
        activeGrab.freezing = Boolean(ev.freezing);
        if (!ev.freezing) {
          const wa = activeGrab.workArea || { x: 0, y: 0, width: sw, height: sh };
          const rawX = activeGrab.startRect.x + (ev.x - activeGrab.startNormX) * wa.width * preset.moveGain;
          const rawY = activeGrab.startRect.y + (ev.y - activeGrab.startNormY) * wa.height * preset.moveGain;
          const clamped = clampWindowPosition(rawX, rawY, activeGrab.startRect, wa);

          // Initial 6px deadzone prevents accidental nudges on brief pinches
          if (!activeGrab.movedBeyondDeadzone) {
            if (Math.hypot(clamped.x - activeGrab.startRect.x, clamped.y - activeGrab.startRect.y) >= 6) {
              activeGrab.movedBeyondDeadzone = true;
            }
          }

          if (activeGrab.movedBeyondDeadzone) {
            // 4px micro-jitter deadband keeps held window rock-solid when hand stays still
            if (Math.hypot(clamped.x - activeGrab.targetX, clamped.y - activeGrab.targetY) >= 4) {
              activeGrab.targetX = clamped.x;
              activeGrab.targetY = clamped.y;
            }
          }

          const nextSnap = ev.snapZone || null;
          if (nextSnap !== activeGrab.snapZone) {
            if (nextSnap) sfx?.playGestureTick?.();
            activeGrab.snapZone = nextSnap;
            // Immediately reflect snap zone preview in overlay even if window position is steady
            windowBoxCmd = {
              rect: {
                x: Math.round(activeGrab.curX),
                y: Math.round(activeGrab.curY),
                width: activeGrab.startRect.width,
                height: activeGrab.startRect.height,
              },
              app: activeGrab.app,
              snapZone: activeGrab.snapZone,
              freezing: activeGrab.freezing,
            };
          }
        }
      } else if (ev.type === 'grab_end') {
        const finished = activeGrab;
        activeGrab = null;
        grabPending = false;
        stopGrabGlideLoop();
        windowBoxCmd = null;
        if (finished && ev.snapZone) {
          const snapLabels = {
            snap_left: 'Snapped Left ✓',
            snap_right: 'Snapped Right ✓',
            maximize: 'Maximized ✓',
          };
          runWindowAction(ev.snapZone, {
            hwnd: finished.hwnd,
            label: 'AIR GESTURE · SNAP',
            text: snapLabels[ev.snapZone] || 'Snapped ✓',
            color: '#00ff88',
          });
        } else if (finished) {
          // Ensure final resting coordinates land cleanly at exact frozen target
          if (finished.movedBeyondDeadzone) {
            dispatchFastMove(finished.hwnd, Math.round(finished.targetX), Math.round(finished.targetY));
          }
          sfx?.playGestureSnap?.();
        }
      } else if (ev.type === 'close_window') {
        const action = cfg.cameraFistAction === 'minimize' ? 'minimize' : 'close';
        runWindowAction(action, {
          label: action === 'close' ? 'AIR GESTURE · CLOSE' : 'AIR GESTURE · MINIMIZE',
          text: action === 'close' ? 'Window Closed ✓' : 'Window Minimized ✓',
          color: '#f59e0b',
          sfxKind: 'close',
        });
      } else if (ev.type === 'open_window') {
        runWindowAction('restore_last', {
          label: 'AIR GESTURE · OPEN',
          text: 'Window Opened ✓',
          color: '#00ff88',
        });
      } else if (ev.type === 'swipe_left' || ev.type === 'swipe_right') {
        const dir = ev.type === 'swipe_right' ? 'right' : 'left';
        const useDesktops = cfg.cameraSwipeAction === 'desktops';
        const action = useDesktops
          ? dir === 'right'
            ? 'desktop_right'
            : 'desktop_left'
          : dir === 'right'
            ? 'next_window'
            : 'prev_window';
        sendOverlay({
          type: 'gesture_swipe',
          dir,
          label: useDesktops
            ? dir === 'right'
              ? 'NEXT DESKTOP →'
              : '← PREVIOUS DESKTOP'
            : dir === 'right'
              ? 'NEXT WINDOW →'
              : '← PREVIOUS WINDOW',
        });
        runWindowAction(action, {
          label: 'AIR GESTURE · SWITCH',
          text: dir === 'right' ? 'Switched Next →' : '← Switched Previous',
          color: '#00e5ff',
          dir,
          showSwitcher: !useDesktops,
        });
      } else if (ev.type === 'air_click' || ev.type === 'air_double_click') {
        const isDouble = ev.type === 'air_double_click';
        const cx = Math.max(4, Math.min(sw - 4, Math.round(ev.x * sw)));
        const cy = Math.max(4, Math.min(sh - 4, Math.round(ev.y * sh)));
        if (isDouble) sfx?.playGestureDoubleClick?.();
        else sfx?.playGestureClick?.();
        sendOverlay({
          type: 'gesture_click',
          x: cx,
          y: cy,
          doubleClick: isDouble,
          label: isDouble ? 'DOUBLE CLICK ✓' : 'CLICK ✓',
        });
        desktop?.gesture?.airClick?.({
          x: cx,
          y: cy,
          normX: ev.x,
          normY: ev.y,
          doubleClick: isDouble,
        }).catch(() => {});
        store?.addLog?.('AIR_GESTURE', isDouble ? `Air Double-Click (${cx}, ${cy})` : `Air Click (${cx}, ${cy})`, 'ok');
      } else if (ev.type === 'air_scroll') {
        sendOverlay({
          type: 'scroll',
          x: Math.round(ev.x * sw),
          y: Math.round(ev.y * sh),
          direction: ev.direction,
          text: `Air Scroll ${ev.direction}`,
        });
        desktop?.gesture?.airScroll?.({ deltaY: ev.deltaY }).catch(() => {});
      }
    }

    // Skip redundant idle IPC frames when no hand is present and nothing changed (0% overlay GPU burn!)
    const showRadar = cfg.cameraShowRadar !== false;
    const isEmpty = !primary && !hands.length && !events.length && windowBoxCmd === undefined;
    if (isEmpty && lastFrameWasEmpty && lastRadarShown === showRadar) {
      return;
    }
    lastFrameWasEmpty = isEmpty;
    lastRadarShown = showRadar;

    const radar = showRadar
      ? {
          visible: true,
          hands: compactHands(hands),
          pose: isActionFrozen
            ? 'done · locked'
            : activeGrab
              ? 'moving'
              : isClickLocked
                ? 'locked · 2× tap'
                : primary?.pose === 'point'
                  ? 'aim · tap'
                  : primary?.pose || 'idle',
        }
      : { visible: false };

    sendOverlay({
      type: 'gesture_frame',
      hand: handCmd,
      windowBox: windowBoxCmd,
      radar,
    });
  }

  function getTargetIntervalMs(now) {
    const idleMs = lastHandDetectedAt > 0 ? now - lastHandDetectedAt : 0;
    if (idleMs > 7000) return 240; // Deep idle: ~4 FPS (minimal CPU/GPU)
    if (idleMs > 1800) return 150; // Idle standby: ~6.5 FPS
    return Math.max(30, Math.min(90, Math.round(avgDetectMs * 2.1)));
  }

  function processCurrentVideoFrame() {
    if (!running || !videoEl || !landmarker) return;
    const now = performance.now();
    const minIntervalMs = getTargetIntervalMs(now);
    if (now - lastProcessTs < minIntervalMs) return;

    if (videoEl.readyState >= 2 && videoEl.currentTime !== lastVideoTime) {
      lastVideoTime = videoEl.currentTime;
      lastProcessTs = now;
      try {
        const t0 = performance.now();
        const result = landmarker.detectForVideo(videoEl, t0);
        const dtDetect = performance.now() - t0;
        avgDetectMs = avgDetectMs * 0.8 + dtDetect * 0.2;
        const rawHands = Array.isArray(result?.landmarks) ? result.landmarks : [];
        if (rawHands.length) lastHandDetectedAt = t0;
        const { events, primary, hands, cursor, clickLocked, actionFrozen } = classifier.processFrame(rawHands, Date.now());
        handleClassifierEvents(events, primary, hands, cursor, { clickLocked, actionFrozen });
      } catch {
        // Skip transient frame errors
      }
    }
  }

  function scheduleNextFrame() {
    if (!running || !videoEl) return;
    const now = performance.now();
    const delayMs = getTargetIntervalMs(now);
    const focused = typeof document === 'undefined' || (document.hasFocus && document.hasFocus());
    if (focused && delayMs <= 45 && typeof videoEl.requestVideoFrameCallback === 'function') {
      let fired = false;
      videoFrameHandle = videoEl.requestVideoFrameCallback(() => {
        if (fired) return;
        fired = true;
        videoFrameHandle = null;
        if (loopTimer !== null) {
          clearTimeout(loopTimer);
          loopTimer = null;
        }
        if (!running) return;
        processCurrentVideoFrame();
        scheduleNextFrame();
      });
      loopTimer = setTimeout(() => {
        if (fired || !running) return;
        fired = true;
        loopTimer = null;
        if (videoEl && videoFrameHandle !== null && typeof videoEl.cancelVideoFrameCallback === 'function') {
          try { videoEl.cancelVideoFrameCallback(videoFrameHandle); } catch { /* ignore */ }
          videoFrameHandle = null;
        }
        processCurrentVideoFrame();
        scheduleNextFrame();
      }, 65);
    } else {
      loopTimer = setTimeout(() => {
        loopTimer = null;
        if (!running) return;
        processCurrentVideoFrame();
        scheduleNextFrame();
      }, delayMs);
    }
  }

  async function listVideoInputs() {
    if (!navigator?.mediaDevices?.enumerateDevices) return [];
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      return all
        .filter((d) => d && d.kind === 'videoinput' && d.deviceId)
        .map((d) => ({ deviceId: d.deviceId, label: String(d.label || '') }));
    } catch {
      return [];
    }
  }

  async function start({ deviceId = '' } = {}) {
    if (running || initializing) return true;
    if (!navigator?.mediaDevices?.getUserMedia) {
      onStatusChange('unavailable');
      return false;
    }

    initializing = true;
    onStatusChange('loading');

    try {
      if (desktop?.gesture?.requestCameraPermission) {
        const perm = await desktop.gesture.requestCameraPermission().catch(() => ({ ok: true }));
        if (perm && perm.ok === false) {
          throw new Error(perm.error || 'Camera permission denied');
        }
      }

      // 320x180 @ 24fps cuts GPU texture upload by 75% vs 640x360 with full landmark accuracy
      const constraints = {
        audio: false,
        video: {
          width: { ideal: 320 },
          height: { ideal: 180 },
          frameRate: { ideal: 24, max: 30 },
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        },
      };

      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
      } catch {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: true });
      }

      videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.style.cssText = 'position:fixed;left:-4px;top:-4px;width:2px;height:2px;opacity:0.001;pointer-events:none;';
      if (typeof document !== 'undefined' && document.body) {
        document.body.appendChild(videoEl);
      }
      videoEl.srcObject = stream;
      await videoEl.play();

      syncFeelProfile();
      await ensureLandmarker(Boolean(getConfig()?.cameraTwoHands));

      classifier.reset();
      activeGrab = null;
      grabPending = false;
      stopGrabGlideLoop();
      lastVideoTime = -1;
      lastProcessTs = 0;
      lastFrameWasEmpty = false;
      lastRadarShown = null;
      avgDetectMs = 8;
      lastHandDetectedAt = performance.now();
      running = true;
      initializing = false;
      if (typeof document !== 'undefined') {
        document.body?.classList.add('is-gestures-active');
      }
      onStatusChange('active');
      showGuide(5500);
      scheduleNextFrame();
      return true;
    } catch (err) {
      stop();
      initializing = false;
      onStatusChange('error', err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  function stop() {
    running = false;
    initializing = false;
    activeGrab = null;
    grabPending = false;
    stopGrabGlideLoop();
    if (typeof document !== 'undefined') {
      document.body?.classList.remove('is-gestures-active');
    }
    if (videoEl && videoFrameHandle !== null && typeof videoEl.cancelVideoFrameCallback === 'function') {
      try {
        videoEl.cancelVideoFrameCallback(videoFrameHandle);
      } catch {
        // ignore
      }
      videoFrameHandle = null;
    }
    if (loopTimer !== null) {
      clearTimeout(loopTimer);
      loopTimer = null;
    }
    if (videoEl) {
      try {
        videoEl.pause();
        videoEl.srcObject = null;
        videoEl.remove();
      } catch {
        // ignore
      }
      videoEl = null;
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
    sendOverlay({ type: 'gesture_clear' });
    onStatusChange('stopped');
  }

  function showGuide(durationMs = 6000) {
    sendOverlay({
      type: 'gesture_guide',
      durationMs,
      swipeMode: getConfig()?.cameraSwipeAction === 'desktops' ? 'desktops' : 'windows',
      fistMode: getConfig()?.cameraFistAction === 'minimize' ? 'minimize' : 'close',
    });
  }

  function setTwoHands(enabled) {
    if (!landmarker) return;
    ensureLandmarker(Boolean(enabled)).catch(() => {});
  }

  function setFeel(profileName) {
    activeFeel = String(profileName || 'smooth').toLowerCase();
    classifier.setProfile(activeFeel);
  }

  return {
    start,
    stop,
    showGuide,
    setTwoHands,
    setFeel,
    listVideoInputs,
    isRunning: () => running,
  };
}
