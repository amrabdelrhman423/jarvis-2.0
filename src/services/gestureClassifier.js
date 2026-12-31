/**
 * Pure, zero-DOM 21-point Hand Gesture Classifier for Jarvis Air-Gesture Screen Control.
 * - Mirrors webcam X coordinates (1 - x) so physical left/right matches screen left/right.
 * - Remaps the comfortable inner webcam zone into full 0..1 screen space for effortless edge reach.
 * - Dedicated sniper-steady Air Pointer (☝️) with pre-tap aim-lock (compensates for thumb-index dip)
 *   and palm-centered stability checks so single-click & double-click land dead-center every time.
 * - Includes deliberate intent delays (no accidental close/open), magnetic release freeze (zero drop-jerk),
 *   and swipe anti-bounceback (bringing your hand back to center never reverses your window switch).
 */

function dist2d(a, b) {
  return Math.hypot((a.x || 0) - (b.x || 0), (a.y || 0) - (b.y || 0));
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

export const GESTURE_FEEL_PRESETS = {
  smooth: {
    pinchConfirmMs: 260,
    doubleTapWindowMs: 620,
    fistDelayMs: 240,
    fistHoldMs: 880,
    palmDelayMs: 300,
    palmHoldMs: 780,
    poseGraceMs: 180,
    swipeVelocity: 0.92,
    swipeMinDist: 0.15,
    swipeCooldownMs: 480,
    swipeReverseCooldownMs: 960,
    minCutoff: 1.35,
    beta: 0.055,
    pointMinCutoff: 0.85,
    pointBeta: 0.036,
    moveGain: 1.08,
    moveSmoothRate: 18,
  },
  fast: {
    pinchConfirmMs: 210,
    doubleTapWindowMs: 540,
    fistDelayMs: 140,
    fistHoldMs: 650,
    palmDelayMs: 180,
    palmHoldMs: 550,
    poseGraceMs: 150,
    swipeVelocity: 0.82,
    swipeMinDist: 0.13,
    swipeCooldownMs: 380,
    swipeReverseCooldownMs: 760,
    minCutoff: 1.8,
    beta: 0.08,
    pointMinCutoff: 1.15,
    pointBeta: 0.05,
    moveGain: 1.2,
    moveSmoothRate: 26,
  },
  relaxed: {
    pinchConfirmMs: 330,
    doubleTapWindowMs: 720,
    fistDelayMs: 340,
    fistHoldMs: 1100,
    palmDelayMs: 420,
    palmHoldMs: 980,
    poseGraceMs: 220,
    swipeVelocity: 1.08,
    swipeMinDist: 0.17,
    swipeCooldownMs: 580,
    swipeReverseCooldownMs: 1150,
    minCutoff: 1.05,
    beta: 0.042,
    pointMinCutoff: 0.68,
    pointBeta: 0.028,
    moveGain: 1.0,
    moveSmoothRate: 14,
  },
};

export function getGestureFeelPreset(name = 'smooth') {
  const key = String(name || 'smooth').toLowerCase().trim();
  return GESTURE_FEEL_PRESETS[key] || GESTURE_FEEL_PRESETS.smooth;
}

/**
 * Remaps the comfortable inner camera region [min..max] to full [0..1] screen range
 * so users can reach every corner, button, and edge snap zone without leaving the camera frame.
 */
export function remapActiveZone(value, min = 0.12, max = 0.88) {
  if (max <= min) return clamp01(value);
  return clamp01((value - min) / (max - min));
}

/**
 * Lightweight 1-Euro adaptive low-pass filter for real-time 2D hand tracking.
 * Smooths micro-jitter when holding still while staying ultra-responsive during fast moves.
 */
export function createOneEuroFilter({ minCutoff = 1.35, beta = 0.055, dCutoff = 1.0 } = {}) {
  let cfgMinCutoff = minCutoff;
  let cfgBeta = beta;
  let xPrev = null;
  let dxPrev = 0;
  let tPrev = null;

  function alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * Math.max(0.01, cutoff));
    return 1 / (1 + tau / dt);
  }

  return {
    filter(value, nowMs) {
      if (xPrev === null || tPrev === null) {
        xPrev = value;
        dxPrev = 0;
        tPrev = nowMs;
        return value;
      }
      const dt = Math.max(0.008, Math.min(0.25, (nowMs - tPrev) / 1000));
      tPrev = nowMs;

      const dx = (value - xPrev) / dt;
      const aD = alpha(dCutoff, dt);
      const dxHat = aD * dx + (1 - aD) * dxPrev;
      dxPrev = dxHat;

      const cutoff = cfgMinCutoff + cfgBeta * 60 * Math.abs(dxHat);
      const aX = alpha(cutoff, dt);
      const xHat = aX * value + (1 - aX) * xPrev;
      xPrev = xHat;
      return xHat;
    },
    configure(next = {}) {
      if (typeof next.minCutoff === 'number') cfgMinCutoff = next.minCutoff;
      if (typeof next.beta === 'number') cfgBeta = next.beta;
    },
    reset() {
      xPrev = null;
      dxPrev = 0;
      tPrev = null;
    },
  };
}

export function analyzeHandPose(rawLandmarks = [], { mirror = true, preferPinch = false } = {}) {
  if (!Array.isArray(rawLandmarks) || rawLandmarks.length < 21) return null;

  const pts = rawLandmarks.map((p) => ({
    x: mirror ? 1 - (Number(p.x) || 0) : Number(p.x) || 0,
    y: Number(p.y) || 0,
    z: Number(p.z) || 0,
  }));

  const wrist = pts[0];
  const thumbTip = pts[4];
  const indexMcp = pts[5];
  const indexPip = pts[6];
  const indexTip = pts[8];
  const middleMcp = pts[9];
  const middlePip = pts[10];
  const middleTip = pts[12];
  const ringMcp = pts[13];
  const ringPip = pts[14];
  const ringTip = pts[16];
  const pinkyMcp = pts[17];
  const pinkyPip = pts[18];
  const pinkyTip = pts[20];

  const palmSize = Math.max(0.045, dist2d(wrist, middleMcp));
  const palmCenter = {
    x: (wrist.x + indexMcp.x + middleMcp.x + ringMcp.x + pinkyMcp.x) / 5,
    y: (wrist.y + indexMcp.y + middleMcp.y + ringMcp.y + pinkyMcp.y) / 5,
  };

  const isExtended = (tip, pip, mcp) =>
    dist2d(tip, wrist) > dist2d(pip, wrist) * 1.07 && dist2d(tip, mcp) > palmSize * 0.38;
  const isCurled = (tip, pip) => dist2d(tip, wrist) <= dist2d(pip, wrist) * 1.05;

  const indexExt = isExtended(indexTip, indexPip, indexMcp);
  const middleExt = isExtended(middleTip, middlePip, middleMcp);
  const ringExt = isExtended(ringTip, ringPip, ringMcp);
  const pinkyExt = isExtended(pinkyTip, pinkyPip, pinkyMcp);
  const thumbExt = dist2d(thumbTip, pinkyMcp) > palmSize * 0.72;

  const indexCurled = isCurled(indexTip, indexPip);
  const middleCurled = isCurled(middleTip, middlePip);
  const ringCurled = isCurled(ringTip, ringPip);
  const pinkyCurled = isCurled(pinkyTip, pinkyPip);

  const extendedCount = [indexExt, middleExt, ringExt, pinkyExt].filter(Boolean).length;
  const curledCount = [indexCurled, middleCurled, ringCurled, pinkyCurled].filter(Boolean).length;
  const pinchNorm = dist2d(thumbTip, indexTip) / palmSize;
  const thumbToIndexSide = Math.min(dist2d(thumbTip, indexPip), dist2d(thumbTip, indexMcp)) / palmSize;
  const indexToPalm = dist2d(indexTip, palmCenter) / palmSize;
  const indexToMiddleTip = dist2d(indexTip, middleTip) / palmSize;
  const thumbToMiddlePip = dist2d(thumbTip, middlePip) / palmSize;

  const pinchMid = {
    x: (thumbTip.x + indexTip.x) * 0.5,
    y: (thumbTip.y + indexTip.y) * 0.5,
  };

  // Distinguish intentional pinch (even straight from ☝️ where middle/ring/pinky are curled!)
  // vs a closed fist where all 4 fingertips pack tightly together into the palm.
  const thumbMeetsIndex = pinchNorm < (preferPinch ? 0.52 : 0.46);
  const fingersPackedAsFist =
    curledCount === 4 &&
    extendedCount === 0 &&
    indexToPalm < 0.75 &&
    indexToMiddleTip < 0.45 &&
    (!thumbMeetsIndex || thumbToMiddlePip < pinchNorm * 1.15);

  const isPinchPose =
    thumbMeetsIndex &&
    (preferPinch ||
      extendedCount >= 1 ||
      indexToMiddleTip >= 0.42 ||
      indexToPalm >= 0.52);

  let pose = 'neutral';
  if (preferPinch && thumbMeetsIndex) {
    pose = 'pinch';
  } else if (fingersPackedAsFist && !isPinchPose) {
    pose = 'fist';
  } else if (isPinchPose) {
    pose = 'pinch';
  } else if (indexExt && middleExt && !ringExt && !pinkyExt) {
    pose = 'peace';
  } else if (indexExt && !middleExt && !ringExt && !pinkyExt) {
    pose = 'point';
  } else if (extendedCount === 4 && (thumbExt || pinchNorm > 0.48)) {
    pose = 'open_palm';
  } else if (curledCount === 4 && extendedCount === 0) {
    pose = 'fist';
  }

  return {
    pose,
    palmCenter,
    pinchMid,
    indexTip,
    palmSize,
    pinchNorm,
    thumbToIndexSide,
    extendedCount,
    curledCount,
    fingers: { thumbExt, indexExt, middleExt, ringExt, pinkyExt },
    landmarks: pts,
  };
}

export function detectSnapZone(normX, normY) {
  if (normX <= 0.11) return 'snap_left';
  if (normX >= 0.89) return 'snap_right';
  if (normY <= 0.09) return 'maximize';
  return null;
}

export function createGestureClassifier({
  profile = 'smooth',
  fistDelayMs,
  fistHoldMs,
  palmDelayMs,
  palmHoldMs,
  pinchConfirmMs,
  doubleTapWindowMs,
  poseGraceMs,
  swipeVelocity,
  swipeMinDist,
  swipeCooldownMs,
  swipeReverseCooldownMs,
  activeBox = { minX: 0.12, maxX: 0.88, minY: 0.12, maxY: 0.85 },
  mirror = true,
} = {}) {
  const basePreset = getGestureFeelPreset(profile);
  const cfg = {
    fistDelayMs: fistDelayMs ?? basePreset.fistDelayMs,
    fistHoldMs: fistHoldMs ?? basePreset.fistHoldMs,
    palmDelayMs: palmDelayMs ?? basePreset.palmDelayMs,
    palmHoldMs: palmHoldMs ?? basePreset.palmHoldMs,
    pinchConfirmMs: pinchConfirmMs ?? basePreset.pinchConfirmMs,
    doubleTapWindowMs: doubleTapWindowMs ?? basePreset.doubleTapWindowMs,
    poseGraceMs: poseGraceMs ?? basePreset.poseGraceMs,
    swipeVelocity: swipeVelocity ?? basePreset.swipeVelocity,
    swipeMinDist: swipeMinDist ?? basePreset.swipeMinDist,
    swipeCooldownMs: swipeCooldownMs ?? basePreset.swipeCooldownMs,
    swipeReverseCooldownMs: swipeReverseCooldownMs ?? basePreset.swipeReverseCooldownMs,
    minCutoff: basePreset.minCutoff,
    beta: basePreset.beta,
    pointMinCutoff: basePreset.pointMinCutoff,
    pointBeta: basePreset.pointBeta,
  };

  const filterX = createOneEuroFilter({ minCutoff: cfg.minCutoff, beta: cfg.beta, dCutoff: 1.0 });
  const filterY = createOneEuroFilter({ minCutoff: cfg.minCutoff, beta: cfg.beta, dCutoff: 1.0 });
  const pointFilterX = createOneEuroFilter({ minCutoff: cfg.pointMinCutoff, beta: cfg.pointBeta, dCutoff: 1.0 });
  const pointFilterY = createOneEuroFilter({ minCutoff: cfg.pointMinCutoff, beta: cfg.pointBeta, dCutoff: 1.0 });
  let smoothX = null;
  let smoothY = null;
  let pointSmoothX = null;
  let pointSmoothY = null;
  let lastHandSeenAt = 0;

  // Air-pointer aiming, magnetic double-click lock, & post-action stillness freeze
  let lastPointSeenAt = 0;
  let aimHistory = []; // { x, y, ts } rolling 220ms pre-tap aim history
  let tapAnchor = null; // { x, y } locked from pre-tap aim before thumb/index move
  let pinchStartPalm = null; // palmCenter at pinch start (doesn't jump during finger tap!)
  let pinchMaxPalmMove = 0;
  let lastTap = null; // { x, y, ts }
  let clickLock = null; // { x, y, hardUntil, until } pins cursor on File A after Tap 1 so Tap 2 NEVER jumps to File B
  let actionFreezeUntil = 0; // pauses motion/gestures right after completed actions so hand recoil causes zero drift
  let frozenCursor = null;
  let clickCooldownUntil = 0;

  // Laser-steady Thumb-Side Tap while keeping ☝️ straight
  let thumbOpenSince = 0;
  let thumbSideTapSince = 0;
  let thumbSideAnchor = null;

  // Pinch-drag state + magnetic release freeze
  let pinchSince = 0;
  let isGrabbing = false;
  let unpinchFrames = 0;
  let grabStartX = 0;
  let grabStartY = 0;
  let lastGrabX = 0;
  let lastGrabY = 0;
  let lastStableSnapZone = null;

  // Hold charge timers + micro-flicker grace timestamps
  let fistSince = 0;
  let fistLastSeenAt = 0;
  let palmSince = 0;
  let palmLastSeenAt = 0;
  let fistCooldownUntil = 0;
  let palmCooldownUntil = 0;

  // Swipe history + directional anti-bounceback
  let swipeHistory = []; // { x, y, ts }
  let swipeCooldownUntil = 0;
  let lastSwipeDir = '';
  let reverseBlockUntil = 0;

  // Peace air-scroll state
  let scrollAnchorY = null;
  let lastScrollAt = 0;

  // Two-hand spread/pinch state
  let twoHandAnchorDist = null;
  let twoHandCooldownUntil = 0;

  function setProfile(nextProfile) {
    const p = getGestureFeelPreset(nextProfile);
    cfg.fistDelayMs = p.fistDelayMs;
    cfg.fistHoldMs = p.fistHoldMs;
    cfg.palmDelayMs = p.palmDelayMs;
    cfg.palmHoldMs = p.palmHoldMs;
    cfg.pinchConfirmMs = p.pinchConfirmMs;
    cfg.doubleTapWindowMs = p.doubleTapWindowMs;
    cfg.poseGraceMs = p.poseGraceMs;
    cfg.swipeVelocity = p.swipeVelocity;
    cfg.swipeMinDist = p.swipeMinDist;
    cfg.swipeCooldownMs = p.swipeCooldownMs;
    cfg.swipeReverseCooldownMs = p.swipeReverseCooldownMs;
    cfg.minCutoff = p.minCutoff;
    cfg.beta = p.beta;
    cfg.pointMinCutoff = p.pointMinCutoff;
    cfg.pointBeta = p.pointBeta;
    filterX.configure({ minCutoff: p.minCutoff, beta: p.beta });
    filterY.configure({ minCutoff: p.minCutoff, beta: p.beta });
    pointFilterX.configure({ minCutoff: p.pointMinCutoff, beta: p.pointBeta });
    pointFilterY.configure({ minCutoff: p.pointMinCutoff, beta: p.pointBeta });
  }

  function resetAll() {
    filterX.reset();
    filterY.reset();
    pointFilterX.reset();
    pointFilterY.reset();
    smoothX = null;
    smoothY = null;
    pointSmoothX = null;
    pointSmoothY = null;
    pinchSince = 0;
    isGrabbing = false;
    unpinchFrames = 0;
    lastStableSnapZone = null;
    lastPointSeenAt = 0;
    aimHistory = [];
    tapAnchor = null;
    pinchStartPalm = null;
    pinchMaxPalmMove = 0;
    lastTap = null;
    clickLock = null;
    actionFreezeUntil = 0;
    frozenCursor = null;
    clickCooldownUntil = 0;
    thumbOpenSince = 0;
    thumbSideTapSince = 0;
    thumbSideAnchor = null;
    fistSince = 0;
    fistLastSeenAt = 0;
    palmSince = 0;
    palmLastSeenAt = 0;
    swipeHistory = [];
    lastSwipeDir = '';
    reverseBlockUntil = 0;
    scrollAnchorY = null;
    twoHandAnchorDist = null;
  }

  function mapPoint(rawPt) {
    if (!activeBox) return { x: clamp01(rawPt.x), y: clamp01(rawPt.y) };
    return {
      x: remapActiveZone(rawPt.x, activeBox.minX, activeBox.maxX),
      y: remapActiveZone(rawPt.y, activeBox.minY, activeBox.maxY),
    };
  }

  function updateSmooth(rawPt, now) {
    const mapped = mapPoint(rawPt);
    smoothX = clamp01(filterX.filter(mapped.x, now));
    smoothY = clamp01(filterY.filter(mapped.y, now));
    return { x: smoothX, y: smoothY };
  }

  function updatePointSmooth(rawPt, now) {
    const mapped = mapPoint(rawPt);
    const fx = clamp01(pointFilterX.filter(mapped.x, now));
    const fy = clamp01(pointFilterY.filter(mapped.y, now));
    // Micro-deadband (~3.5px on 1080p) eliminates tiny finger tremor when hovering over small buttons
    if (pointSmoothX === null || Math.hypot(fx - pointSmoothX, fy - pointSmoothY) >= 0.0022) {
      pointSmoothX = fx;
      pointSmoothY = fy;
    }
    return { x: pointSmoothX, y: pointSmoothY };
  }

  // Pick the steady pre-motion aim coordinate from ~80-110ms ago (before index finger dips down to meet thumb)
  function getPreTapAim(fallbackPos, now) {
    if (!aimHistory.length || now - lastPointSeenAt > 420) {
      return { x: fallbackPos.x, y: fallbackPos.y };
    }
    const targetTs = now - 85;
    let best = aimHistory[0];
    let bestDiff = Math.abs(best.ts - targetTs);
    for (let i = 1; i < aimHistory.length; i++) {
      const diff = Math.abs(aimHistory[i].ts - targetTs);
      if (diff < bestDiff) {
        best = aimHistory[i];
        bestDiff = diff;
      }
    }
    return { x: best.x, y: best.y };
  }

  function lockPostAction(now, durationMs, cursorPos) {
    actionFreezeUntil = Math.max(actionFreezeUntil, now + durationMs);
    frozenCursor = cursorPos ? { x: cursorPos.x, y: cursorPos.y } : frozenCursor;
    pinchSince = 0;
    tapAnchor = null;
    pinchStartPalm = null;
    pinchMaxPalmMove = 0;
    thumbSideTapSince = 0;
    thumbSideAnchor = null;
    fistSince = 0;
    palmSince = 0;
    swipeHistory = [];
    scrollAnchorY = null;
  }

  function fireClickOrDoubleClick(anchor, now, events) {
    if (now < clickCooldownUntil) return false;
    const isDouble =
      lastTap &&
      now - lastTap.ts <= cfg.doubleTapWindowMs &&
      Math.hypot(anchor.x - lastTap.x, anchor.y - lastTap.y) <= 0.14;

    // Prevent opening fingers right after tap from triggering swipe or open-palm charge
    palmCooldownUntil = Math.max(palmCooldownUntil, now + 520);
    swipeCooldownUntil = Math.max(swipeCooldownUntil, now + 460);

    if (isDouble) {
      const dx = lastTap.x;
      const dy = lastTap.y;
      lastTap = null;
      clickLock = null;
      clickCooldownUntil = now + 420;
      events.push({ type: 'air_double_click', x: dx, y: dy });
      // Freeze movement & gestures cleanly for 650ms while folder/file/program opens!
      lockPostAction(now, 650, { x: dx, y: dy });
    } else {
      lastTap = { x: anchor.x, y: anchor.y, ts: now };
      // Magnetic target lock: freeze cursor for 260ms and stay snapped within ~160px during the double-tap window
      clickLock = {
        x: anchor.x,
        y: anchor.y,
        hardUntil: now + 260,
        until: now + Math.max(680, cfg.doubleTapWindowMs + 140),
      };
      clickCooldownUntil = now + 95;
      events.push({ type: 'air_click', x: anchor.x, y: anchor.y });
    }
    return true;
  }

  function processFrame(handsRaw = [], now = Date.now()) {
    const events = [];
    // When recently pointing (☝️), prefer pinch over fist so tapping thumb+index from ☝️ ALWAYS clicks!
    const recentlyPointed = lastPointSeenAt > 0 && now - lastPointSeenAt <= 450;
    const preferPinch = recentlyPointed || pinchSince > 0 || isGrabbing;

    const hands = (Array.isArray(handsRaw) ? handsRaw : [])
      .map((lm) => analyzeHandPose(lm, { mirror, preferPinch }))
      .filter(Boolean);

    if (!hands.length) {
      if (fistSince && now - fistLastSeenAt > cfg.poseGraceMs) fistSince = 0;
      if (palmSince && now - palmLastSeenAt > cfg.poseGraceMs) palmSince = 0;
      pinchSince = 0;
      tapAnchor = null;
      pinchStartPalm = null;
      thumbSideTapSince = 0;
      thumbSideAnchor = null;
      scrollAnchorY = null;
      twoHandAnchorDist = null;
      swipeHistory = [];
      if (isGrabbing && now - lastHandSeenAt > 300) {
        isGrabbing = false;
        unpinchFrames = 0;
        events.push({
          type: 'grab_end',
          x: lastGrabX,
          y: lastGrabY,
          snapZone: lastStableSnapZone,
        });
        lastStableSnapZone = null;
      }
      return {
        events,
        primary: null,
        hands,
        cursor: smoothX !== null ? { x: smoothX, y: smoothY } : null,
        clickLocked: false,
        actionFrozen: now < actionFreezeUntil,
      };
    }

    lastHandSeenAt = now;

    // Post-Action Stillness Freeze: right after double-click, close, open, or drop,
    // freeze pointer and ignore hand recoil so no stray clicks/moves/drags fire!
    if (now < actionFreezeUntil && !isGrabbing) {
      const primaryFrozen = hands[0];
      const holdPt = frozenCursor || (smoothX !== null ? { x: smoothX, y: smoothY } : mapPoint(primaryFrozen.palmCenter));
      return {
        events,
        primary: primaryFrozen,
        hands,
        cursor: holdPt,
        clickLocked: false,
        actionFrozen: true,
      };
    }
    if (actionFreezeUntil > 0 && now >= actionFreezeUntil) {
      actionFreezeUntil = 0;
      frozenCursor = null;
    }

    if (clickLock && now >= clickLock.until) {
      clickLock = null;
    }

    // Two-hand gesture check (when not actively grabbing a window with one hand)
    if (hands.length >= 2 && !isGrabbing) {
      const h1 = hands[0];
      const h2 = hands[1];
      if (h1.extendedCount >= 3 && h2.extendedCount >= 3) {
        const curDist = dist2d(h1.palmCenter, h2.palmCenter);
        if (twoHandAnchorDist === null) {
          twoHandAnchorDist = curDist;
        }
        const delta = curDist - twoHandAnchorDist;
        events.push({
          type: 'two_hand_track',
          h1: mapPoint(h1.palmCenter),
          h2: mapPoint(h2.palmCenter),
          delta,
        });
        if (now >= twoHandCooldownUntil) {
          if (delta >= 0.2) {
            twoHandCooldownUntil = now + 1400;
            twoHandAnchorDist = null;
            events.push({ type: 'two_hand_spread', h1: h1.palmCenter, h2: h2.palmCenter });
            return { events, primary: h1, hands, cursor: mapPoint(h1.palmCenter) };
          }
          if (delta <= -0.18) {
            twoHandCooldownUntil = now + 1400;
            twoHandAnchorDist = null;
            events.push({ type: 'two_hand_pinch', h1: h1.palmCenter, h2: h2.palmCenter });
            return { events, primary: h1, hands, cursor: mapPoint(h1.palmCenter) };
          }
        }
        fistSince = 0;
        palmSince = 0;
        scrollAnchorY = null;
        return { events, primary: h1, hands, cursor: mapPoint(h1.palmCenter) };
      }
      twoHandAnchorDist = null;
    } else {
      twoHandAnchorDist = null;
    }

    const primary = hands[0];
    const focusPt = primary.pose === 'pinch' || isGrabbing ? primary.pinchMid : primary.palmCenter;
    const pos = updateSmooth(focusPt, now);

    // Track precision index-finger aim whenever pointing (☝️), respecting Magnetic Click-Target Lock
    let aimPos = pos;
    let isClickLocked = false;
    if (primary.pose === 'point') {
      const rawAim = updatePointSmooth(primary.indexTip, now);
      lastPointSeenAt = now;
      if (clickLock && now < clickLock.until) {
        const drift = Math.hypot(rawAim.x - clickLock.x, rawAim.y - clickLock.y);
        if (now < clickLock.hardUntil || drift <= 0.085) {
          // Stay magnetically locked onto the clicked icon/file so Tap 2 hits the EXACT same item!
          aimPos = { x: clickLock.x, y: clickLock.y };
          isClickLocked = true;
        } else {
          // User deliberately moved away -> smoothly unlock
          clickLock = null;
          aimPos = rawAim;
        }
      } else {
        aimPos = rawAim;
      }

      if (!isClickLocked) {
        aimHistory.push({ x: aimPos.x, y: aimPos.y, ts: now });
        while (aimHistory.length > 2 && now - aimHistory[0].ts > 220) {
          aimHistory.shift();
        }
      }
    }

    // 1. Active Pinch-Grab Window Move (with Magnetic Release Freeze so opening fingers NEVER jerks window)
    if (isGrabbing) {
      const explicitRelease = primary.pose === 'open_palm' || primary.pose === 'fist';
      const wideOpenPinch = primary.pinchNorm > 0.68;
      const freezing = !explicitRelease && primary.pinchNorm > 0.48;

      if (explicitRelease) {
        isGrabbing = false;
        pinchSince = 0;
        unpinchFrames = 0;
        palmCooldownUntil = Math.max(palmCooldownUntil, now + 520);
        swipeCooldownUntil = Math.max(swipeCooldownUntil, now + 420);
        events.push({
          type: 'grab_end',
          x: lastGrabX,
          y: lastGrabY,
          snapZone: lastStableSnapZone,
        });
        lockPostAction(now, 360, { x: lastGrabX, y: lastGrabY });
        lastStableSnapZone = null;
      } else if (wideOpenPinch) {
        unpinchFrames += 1;
        if (unpinchFrames >= 2) {
          isGrabbing = false;
          pinchSince = 0;
          unpinchFrames = 0;
          palmCooldownUntil = Math.max(palmCooldownUntil, now + 520);
          swipeCooldownUntil = Math.max(swipeCooldownUntil, now + 420);
          events.push({
            type: 'grab_end',
            x: lastGrabX,
            y: lastGrabY,
            snapZone: lastStableSnapZone,
          });
          lockPostAction(now, 360, { x: lastGrabX, y: lastGrabY });
          lastStableSnapZone = null;
        } else {
          events.push({
            type: 'grab_move',
            x: lastGrabX,
            y: lastGrabY,
            dx: lastGrabX - grabStartX,
            dy: lastGrabY - grabStartY,
            snapZone: lastStableSnapZone,
            freezing: true,
          });
        }
      } else {
        unpinchFrames = 0;
        if (!freezing) {
          lastGrabX = pos.x;
          lastGrabY = pos.y;
          lastStableSnapZone = detectSnapZone(pos.x, pos.y);
        }
        events.push({
          type: 'grab_move',
          x: lastGrabX,
          y: lastGrabY,
          dx: lastGrabX - grabStartX,
          dy: lastGrabY - grabStartY,
          snapZone: lastStableSnapZone,
          freezing,
        });
      }
      fistSince = 0;
      palmSince = 0;
      scrollAnchorY = null;
      swipeHistory = [];
      return { events, primary, hands, cursor: pos };
    }

    // 2. Pinch Started / Held -> Quick Tap = Click / Double-Click; Hold or Hand Drag = Grab & Move Window!
    if (primary.pose === 'pinch') {
      fistSince = 0;
      palmSince = 0;
      scrollAnchorY = null;
      swipeHistory = [];
      thumbSideTapSince = 0;
      thumbSideAnchor = null;

      if (!pinchSince) {
        pinchSince = now;
        // If magnetically locked from Tap 1, keep Tap 2 locked to exact same pixel (never jumps to another file!)
        if (clickLock && now < clickLock.until) {
          tapAnchor = { x: clickLock.x, y: clickLock.y };
        } else {
          tapAnchor = getPreTapAim(pos, now);
        }
        pinchStartPalm = { x: primary.palmCenter.x, y: primary.palmCenter.y };
        pinchMaxPalmMove = 0;
        events.push({ type: 'pinch_locking', progress: 0.2, x: tapAnchor.x, y: tapAnchor.y });
      } else {
        const heldMs = now - pinchSince;
        const palmMove = pinchStartPalm
          ? dist2d(primary.palmCenter, pinchStartPalm)
          : 0;
        if (palmMove > pinchMaxPalmMove) pinchMaxPalmMove = palmMove;

        // While inside the double-click lock window, prevent Tap 2 from accidentally grabbing/moving the window!
        const inDoubleTapWindow = Boolean(clickLock && now < clickLock.until);
        const draggedIntoMove = heldMs >= 75 && palmMove >= (inDoubleTapWindow ? 0.11 : 0.048);
        const heldIntoMove = !inDoubleTapWindow && heldMs >= cfg.pinchConfirmMs;
        if (heldIntoMove || draggedIntoMove) {
          isGrabbing = true;
          clickLock = null;
          lastTap = null;
          unpinchFrames = 0;
          grabStartX = pos.x;
          grabStartY = pos.y;
          lastGrabX = pos.x;
          lastGrabY = pos.y;
          lastStableSnapZone = detectSnapZone(pos.x, pos.y);
          tapAnchor = null;
          pinchStartPalm = null;
          events.push({ type: 'grab_start', x: pos.x, y: pos.y });
        } else {
          const ax = tapAnchor ? tapAnchor.x : pos.x;
          const ay = tapAnchor ? tapAnchor.y : pos.y;
          events.push({
            type: 'pinch_locking',
            progress: inDoubleTapWindow ? 0.25 : Math.min(0.95, heldMs / Math.max(1, cfg.pinchConfirmMs)),
            x: ax,
            y: ay,
          });
        }
      }
      return { events, primary, hands, cursor: tapAnchor || pos, clickLocked: Boolean(clickLock && now < clickLock.until), actionFrozen: false };
    }

    // Pinch released BEFORE drag locked -> Instant Left Click (or Double-Click on 2nd quick tap!)
    if (pinchSince > 0) {
      const heldMs = now - pinchSince;
      const anchor = tapAnchor || pos;
      const inDoubleTapWindow = Boolean(clickLock && now < clickLock.until);
      const wasCleanTap =
        (inDoubleTapWindow ? heldMs <= 520 : heldMs <= cfg.pinchConfirmMs + 140) &&
        pinchMaxPalmMove < (inDoubleTapWindow ? 0.095 : 0.055);
      pinchSince = 0;
      tapAnchor = null;
      pinchStartPalm = null;
      pinchMaxPalmMove = 0;

      if (wasCleanTap && fireClickOrDoubleClick(anchor, now, events)) {
        return {
          events,
          primary,
          hands,
          cursor: anchor,
          clickLocked: Boolean(clickLock && now < clickLock.until),
          actionFrozen: now < actionFreezeUntil,
        };
      }
    }

    // 3. Precision Air Pointer (☝️ index finger alone) + Laser-Steady Thumb-Side Click!
    if (primary.pose === 'point') {
      fistSince = 0;
      palmSince = 0;
      scrollAnchorY = null;
      swipeHistory = [];

      // Optional laser-steady Thumb-Side Click: keep ☝️ straight, tap thumb inward to index side & out!
      if (primary.thumbToIndexSide > 0.5) {
        if (thumbSideTapSince > 0) {
          const dtThumb = now - thumbSideTapSince;
          const anchor = thumbSideAnchor || aimPos;
          thumbSideTapSince = 0;
          thumbSideAnchor = null;
          if (dtThumb <= 420 && fireClickOrDoubleClick(anchor, now, events)) {
            return {
              events,
              primary,
              hands,
              cursor: anchor,
              clickLocked: Boolean(clickLock && now < clickLock.until),
              actionFrozen: now < actionFreezeUntil,
            };
          }
        }
        if (!thumbOpenSince) thumbOpenSince = now;
      } else if (primary.thumbToIndexSide < 0.34 && thumbOpenSince > 0 && now - thumbOpenSince >= 120) {
        if (!thumbSideTapSince) {
          thumbSideTapSince = now;
          thumbSideAnchor = clickLock && now < clickLock.until ? { x: clickLock.x, y: clickLock.y } : getPreTapAim(aimPos, now);
        }
        return {
          events: [{ type: 'pinch_locking', progress: 0.35, x: thumbSideAnchor.x, y: thumbSideAnchor.y }],
          primary,
          hands,
          cursor: thumbSideAnchor,
          clickLocked: Boolean(clickLock && now < clickLock.until),
          actionFrozen: false,
        };
      }

      return { events, primary, hands, cursor: aimPos, clickLocked: isClickLocked, actionFrozen: false };
    }
    thumbOpenSince = 0;
    thumbSideTapSince = 0;
    thumbSideAnchor = null;

    // 4. Closed Fist Hold -> Close / Minimize Window (deliberate intent delay + flicker grace + instant open cancel)
    if (primary.pose === 'fist') {
      palmSince = 0;
      scrollAnchorY = null;
      swipeHistory = [];
      fistLastSeenAt = now;
      if (now >= fistCooldownUntil) {
        if (!fistSince) fistSince = now;
        const heldMs = now - fistSince;
        if (heldMs >= cfg.fistDelayMs) {
          const chargeElapsed = heldMs - cfg.fistDelayMs;
          const charge = Math.min(1, chargeElapsed / Math.max(1, cfg.fistHoldMs));
          const remainingMs = Math.max(0, cfg.fistHoldMs - chargeElapsed);
          events.push({ type: 'fist_charge', charge, remainingMs, x: pos.x, y: pos.y });
          if (charge >= 1) {
            fistSince = 0;
            fistCooldownUntil = now + 1800;
            events.push({ type: 'close_window', x: pos.x, y: pos.y });
            lockPostAction(now, 480, pos);
          }
        }
      }
      return { events, primary, hands, cursor: pos };
    }
    if (primary.pose !== 'neutral' || now - fistLastSeenAt > cfg.poseGraceMs) {
      fistSince = 0;
    }

    // 5. Peace Sign -> Smooth Velocity-Aware Air-Scroll
    if (primary.pose === 'peace') {
      palmSince = 0;
      swipeHistory = [];
      if (scrollAnchorY === null) {
        scrollAnchorY = pos.y;
      } else {
        const dy = pos.y - scrollAnchorY;
        if (Math.abs(dy) >= 0.025 && now - lastScrollAt >= 90) {
          const dir = dy > 0 ? 'down' : 'up';
          const mag = Math.min(8, Math.max(3, Math.round(Math.abs(dy) * 95)));
          scrollAnchorY = pos.y;
          lastScrollAt = now;
          events.push({
            type: 'air_scroll',
            direction: dir,
            deltaY: dir === 'down' ? -mag : mag,
            x: pos.x,
            y: pos.y,
          });
        }
      }
      return { events, primary, hands, cursor: pos };
    }
    scrollAnchorY = null;

    // 6. Open Palm / Relaxed Open Hand -> Quick Horizontal Swipe (with Anti-Bounceback!) OR Steady Hold to Open/Restore
    const swipeEligible = primary.pose === 'open_palm' || (primary.extendedCount >= 2 && primary.pose !== 'peace');
    if (swipeEligible) {
      swipeHistory.push({ x: pos.x, y: pos.y, ts: now });
      while (swipeHistory.length > 2 && now - swipeHistory[0].ts > 280) {
        swipeHistory.shift();
      }

      if (swipeHistory.length >= 2 && now >= swipeCooldownUntil) {
        const oldest = swipeHistory[0];
        const dtSec = Math.max(0.035, (now - oldest.ts) / 1000);
        const dx = pos.x - oldest.x;
        const dy = pos.y - oldest.y;
        const vx = Math.abs(dx) / dtSec;
        if (Math.abs(dx) >= cfg.swipeMinDist && vx >= cfg.swipeVelocity && Math.abs(dx) > Math.abs(dy) * 1.45) {
          const dir = dx > 0 ? 'right' : 'left';
          const isReverseBounce = Boolean(lastSwipeDir) && dir !== lastSwipeDir && now < reverseBlockUntil;
          if (!isReverseBounce) {
            lastSwipeDir = dir;
            swipeCooldownUntil = now + cfg.swipeCooldownMs;
            reverseBlockUntil = now + cfg.swipeReverseCooldownMs;
            palmCooldownUntil = Math.max(palmCooldownUntil, now + Math.max(750, cfg.swipeCooldownMs + 250));
            palmSince = 0;
            swipeHistory = [];
            events.push({
              type: dir === 'right' ? 'swipe_right' : 'swipe_left',
              x: pos.x,
              y: pos.y,
              velocity: vx,
            });
            return { events, primary, hands, cursor: pos };
          }
          swipeHistory = [{ x: pos.x, y: pos.y, ts: now }];
        }
      }
    } else {
      swipeHistory = [];
    }

    if (primary.pose === 'open_palm') {
      palmLastSeenAt = now;
      const recentMove =
        swipeHistory.length >= 2
          ? Math.hypot(
              pos.x - swipeHistory[swipeHistory.length - 2].x,
              pos.y - swipeHistory[swipeHistory.length - 2].y,
            )
          : 0;
      if (recentMove > 0.024) {
        palmSince = 0;
      } else if (now >= palmCooldownUntil) {
        if (!palmSince) palmSince = now;
        const heldMs = now - palmSince;
        if (heldMs >= cfg.palmDelayMs) {
          const chargeElapsed = heldMs - cfg.palmDelayMs;
          const charge = Math.min(1, chargeElapsed / Math.max(1, cfg.palmHoldMs));
          const remainingMs = Math.max(0, cfg.palmHoldMs - chargeElapsed);
          events.push({ type: 'palm_charge', charge, remainingMs, x: pos.x, y: pos.y });
          if (charge >= 1) {
            palmSince = 0;
            palmCooldownUntil = now + 1700;
            events.push({ type: 'open_window', x: pos.x, y: pos.y });
            lockPostAction(now, 480, pos);
          }
        }
      }
      return { events, primary, hands, cursor: pos };
    }

    if (primary.pose !== 'neutral' || now - palmLastSeenAt > cfg.poseGraceMs) {
      palmSince = 0;
    }
    return { events, primary, hands, cursor: pos };
  }

  return {
    processFrame,
    setProfile,
    reset: resetAll,
    isGrabbing: () => isGrabbing,
  };
}
