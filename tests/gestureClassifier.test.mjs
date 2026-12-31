import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeHandPose,
  createGestureClassifier,
  createOneEuroFilter,
  detectSnapZone,
  getGestureFeelPreset,
  remapActiveZone,
} from '../src/services/gestureClassifier.js';

/**
 * Builds a synthetic 21-point normalized hand landmark array centered at (cx, cy).
 * Note: landmarks are in un-mirrored webcam coordinates (so mirror=false makes x == cx).
 */
function makeHand({ cx = 0.5, cy = 0.5, pose = 'open_palm', pinchGap = 0.015 } = {}) {
  const pts = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  const s = 0.14; // palm scale

  // Wrist & MCP knuckles
  pts[0] = { x: cx, y: cy + s * 0.7, z: 0 };
  pts[1] = { x: cx - s * 0.35, y: cy + s * 0.45, z: 0 };
  pts[2] = { x: cx - s * 0.55, y: cy + s * 0.15, z: 0 };
  pts[3] = { x: cx - s * 0.75, y: cy - s * 0.05, z: 0 };
  pts[4] = { x: cx - s * 0.95, y: cy - s * 0.25, z: 0 }; // thumb tip

  const fingerX = [-0.36, -0.12, 0.12, 0.36];
  const extFlags = {
    open_palm: [true, true, true, true],
    fist: [false, false, false, false],
    peace: [true, true, false, false],
    point: [true, false, false, false],
    pinch: [false, true, true, true],
  }[pose] || [true, true, true, true];

  for (let f = 0; f < 4; f++) {
    const base = 5 + f * 4;
    const fx = cx + fingerX[f] * s;
    pts[base] = { x: fx, y: cy - s * 0.25, z: 0 }; // MCP
    pts[base + 1] = { x: fx, y: cy - s * 0.65, z: 0 }; // PIP
    if (extFlags[f]) {
      pts[base + 2] = { x: fx, y: cy - s * 0.95, z: 0 }; // DIP
      pts[base + 3] = { x: fx, y: cy - s * 1.25, z: 0 }; // TIP (extended)
    } else {
      pts[base + 2] = { x: fx, y: cy - s * 0.35, z: 0 }; // DIP (curled)
      pts[base + 3] = { x: fx, y: cy - s * 0.15, z: 0 }; // TIP (curled near palm)
    }
  }

  if (pose === 'pinch') {
    pts[4] = { x: cx - pinchGap * 0.5, y: cy - s * 0.6, z: 0 };
    pts[8] = { x: cx + pinchGap * 0.5, y: cy - s * 0.6, z: 0 };
  }

  return pts;
}

test('analyzeHandPose classifies open_palm, fist, pinch, and peace accurately', () => {
  assert.equal(analyzeHandPose(makeHand({ pose: 'open_palm' }), { mirror: false })?.pose, 'open_palm');
  assert.equal(analyzeHandPose(makeHand({ pose: 'fist' }), { mirror: false })?.pose, 'fist');
  assert.equal(analyzeHandPose(makeHand({ pose: 'pinch' }), { mirror: false })?.pose, 'pinch');
  assert.equal(analyzeHandPose(makeHand({ pose: 'peace' }), { mirror: false })?.pose, 'peace');
  assert.equal(analyzeHandPose(makeHand({ pose: 'point' }), { mirror: false })?.pose, 'point');

  assert.equal(detectSnapZone(0.08, 0.5), 'snap_left');
  assert.equal(detectSnapZone(0.92, 0.5), 'snap_right');
  assert.equal(detectSnapZone(0.5, 0.05), 'maximize');
  assert.equal(detectSnapZone(0.5, 0.5), null);
});

test('classifier handles pinch-grab move, magnetic release freeze, snap zones, and hysteresis release', () => {
  const clf = createGestureClassifier({ mirror: false, pinchConfirmMs: 60 });

  // Pinch starts locking first, then confirms grab_start after 60ms
  let out = clf.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'pinch' })], 100);
  assert.equal(out.events[0]?.type, 'pinch_locking');
  assert.equal(clf.isGrabbing(), false);
  out = clf.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'pinch' })], 180);
  assert.equal(out.events[0]?.type, 'grab_start');
  assert.equal(clf.isGrabbing(), true);

  // Move toward left edge -> emits grab_move with snap_left
  for (let i = 1; i <= 8; i++) {
    out = clf.processFrame([makeHand({ cx: 0.5 - i * 0.06, cy: 0.5, pose: 'pinch' })], 180 + i * 35);
  }
  const moveEv = out.events.find((e) => e.type === 'grab_move');
  assert.ok(moveEv);
  assert.equal(moveEv.snapZone, 'snap_left');
  const pinnedX = moveEv.x;

  // Magnetic Release Freeze: when fingers begin separating (pinchGap ~ 0.08 -> pinchNorm ~ 0.58)
  // while hand twitches right, the window coordinates stay frozen at pinnedX!
  const freezeOut = clf.processFrame([makeHand({ cx: 0.35, cy: 0.5, pose: 'pinch', pinchGap: 0.08 })], 490);
  const freezeEv = freezeOut.events.find((e) => e.type === 'grab_move');
  assert.equal(freezeEv?.freezing, true);
  assert.equal(freezeEv?.x, pinnedX);

  // Open palm releases grab cleanly with snap_left
  out = clf.processFrame([makeHand({ cx: 0.38, cy: 0.5, pose: 'open_palm' })], 520);
  const endEv = out.events.find((e) => e.type === 'grab_end');
  assert.ok(endEv);
  assert.equal(endEv.snapZone, 'snap_left');
  assert.equal(clf.isGrabbing(), false);
});

test('classifier enforces safe intent delay before fist hold, cancels on open palm, and fires close_window on full hold', () => {
  const clf = createGestureClassifier({ mirror: false, fistDelayMs: 220, fistHoldMs: 750 });

  // Brief 150ms fist does NOT even flash charge ring (prevents accidental triggers while resting hand)
  clf.processFrame([makeHand({ pose: 'fist' })], 1000);
  const tooEarly = clf.processFrame([makeHand({ pose: 'fist' })], 1150);
  assert.equal(tooEarly.events.some((e) => e.type === 'fist_charge'), false);

  // After intent delay, charge ramps smoothly and early open cancels immediately
  const mid = clf.processFrame([makeHand({ pose: 'fist' })], 1600);
  assert.equal(mid.events.some((e) => e.type === 'fist_charge' && e.charge > 0.4 && e.remainingMs > 0), true);
  assert.equal(mid.events.some((e) => e.type === 'close_window'), false);
  clf.processFrame([makeHand({ pose: 'open_palm' })], 1650);

  // Full deliberate hold (220ms delay + 750ms charge = 970ms) -> fires close_window once, then enforces cooldown
  clf.processFrame([makeHand({ pose: 'fist' })], 2000);
  const done = clf.processFrame([makeHand({ pose: 'fist' })], 3050);
  assert.equal(done.events.some((e) => e.type === 'close_window'), true);

  const duringCooldown = clf.processFrame([makeHand({ pose: 'fist' })], 4100);
  assert.equal(duringCooldown.events.some((e) => e.type === 'close_window'), false);
});

test('classifier detects open-palm hold, swipe anti-bounceback, peace air-scroll, and two-hand spread', () => {
  // 1. Open palm deliberate hold (intent delay + charge) -> open_window
  const clfPalm = createGestureClassifier({ mirror: false, palmDelayMs: 200, palmHoldMs: 500 });
  clfPalm.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'open_palm' })], 100);
  const tooSoon = clfPalm.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'open_palm' })], 220);
  assert.equal(tooSoon.events.some((e) => e.type === 'palm_charge'), false);
  const openRes = clfPalm.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'open_palm' })], 850);
  assert.equal(openRes.events.some((e) => e.type === 'open_window'), true);

  // 2. Swipe anti-bounceback: rapid swipe RIGHT -> immediate return LEFT is blocked -> second RIGHT succeeds!
  const clfSwipe = createGestureClassifier({ mirror: false, swipeCooldownMs: 450, swipeReverseCooldownMs: 950 });
  const swipeEvents = [];
  // Swipe right at t=1000..1140
  for (let i = 0; i <= 4; i++) {
    const r = clfSwipe.processFrame([makeHand({ cx: 0.25 + i * 0.12, cy: 0.5, pose: 'open_palm' })], 1000 + i * 35);
    const sw = r.events.find((e) => e.type === 'swipe_right' || e.type === 'swipe_left');
    if (sw) swipeEvents.push(sw.type);
  }
  // Immediately bring hand back left at t=1600..1740 (inside 950ms reverse block!) -> MUST NOT fire swipe_left!
  for (let i = 0; i <= 4; i++) {
    const r = clfSwipe.processFrame([makeHand({ cx: 0.75 - i * 0.12, cy: 0.5, pose: 'open_palm' })], 1600 + i * 35);
    const sw = r.events.find((e) => e.type === 'swipe_right' || e.type === 'swipe_left');
    if (sw) swipeEvents.push(sw.type);
  }
  // Second deliberate swipe right at t=1820..1960 -> fires swipe_right cleanly!
  for (let i = 0; i <= 4; i++) {
    const r = clfSwipe.processFrame([makeHand({ cx: 0.25 + i * 0.12, cy: 0.5, pose: 'open_palm' })], 1820 + i * 35);
    const sw = r.events.find((e) => e.type === 'swipe_right' || e.type === 'swipe_left');
    if (sw) swipeEvents.push(sw.type);
  }
  assert.deepEqual(swipeEvents, ['swipe_right', 'swipe_right']);

  // 3. Peace sign vertical move -> air_scroll down
  const clfScroll = createGestureClassifier({ mirror: false });
  clfScroll.processFrame([makeHand({ cx: 0.5, cy: 0.4, pose: 'peace' })], 100);
  let scrolled = null;
  for (let i = 1; i <= 5; i++) {
    const r = clfScroll.processFrame([makeHand({ cx: 0.5, cy: 0.4 + i * 0.04, pose: 'peace' })], 100 + i * 60);
    const ev = r.events.find((e) => e.type === 'air_scroll');
    if (ev) scrolled = ev.direction;
  }
  assert.equal(scrolled, 'down');

  // 4. Two hands spreading apart -> two_hand_spread
  const clfTwo = createGestureClassifier({ mirror: false });
  clfTwo.processFrame(
    [makeHand({ cx: 0.4, cy: 0.5, pose: 'open_palm' }), makeHand({ cx: 0.6, cy: 0.5, pose: 'open_palm' })],
    100,
  );
  const spread = clfTwo.processFrame(
    [makeHand({ cx: 0.22, cy: 0.5, pose: 'open_palm' }), makeHand({ cx: 0.78, cy: 0.5, pose: 'open_palm' })],
    350,
  );
  assert.equal(spread.events.some((e) => e.type === 'two_hand_spread'), true);
});

test('1-Euro filter, active zone remap, feel presets, natural curled-finger pinch, and flicker grace work accurately', () => {
  assert.equal(remapActiveZone(0.12, 0.12, 0.88), 0);
  assert.equal(remapActiveZone(0.88, 0.12, 0.88), 1);
  assert.equal(Math.round(remapActiveZone(0.5, 0.12, 0.88) * 100), 50);

  // Feel presets scale timing & motion cleanly
  assert.ok(getGestureFeelPreset('fast').fistHoldMs < getGestureFeelPreset('smooth').fistHoldMs);
  assert.ok(getGestureFeelPreset('relaxed').fistHoldMs > getGestureFeelPreset('smooth').fistHoldMs);

  // 1-Euro filter damps small jitter but tracks fast jump rapidly
  const f = createOneEuroFilter({ minCutoff: 1.35, beta: 0.055 });
  assert.equal(f.filter(0.5, 100), 0.5);
  const damped = f.filter(0.506, 133);
  assert.ok(damped > 0.5 && damped < 0.505, `expected damped micro-jitter, got ${damped}`);
  const jumped = f.filter(0.82, 166);
  assert.ok(jumped > 0.66, `expected fast jump responsiveness, got ${jumped}`);

  // Natural pinch with relaxed/curled middle, ring, pinky fingers still detects as pinch (not fist)
  const curledPinch = makeHand({ cx: 0.5, cy: 0.5, pose: 'fist' });
  curledPinch[4] = { x: 0.495, y: 0.5 - 0.14 * 0.78, z: 0 };
  curledPinch[8] = { x: 0.505, y: 0.5 - 0.14 * 0.78, z: 0 };
  assert.equal(analyzeHandPose(curledPinch, { mirror: false })?.pose, 'pinch');

  // Single noisy frame during fist hold does NOT reset charge (within poseGraceMs)
  const clf = createGestureClassifier({ mirror: false, fistDelayMs: 200, fistHoldMs: 500, poseGraceMs: 180 });
  clf.processFrame([makeHand({ pose: 'fist' })], 1000);
  clf.processFrame([makeHand({ pose: 'fist' })], 1400);
  clf.processFrame([], 1460);
  const afterFlicker = clf.processFrame([makeHand({ pose: 'fist' })], 1750);
  assert.equal(afterFlicker.events.some((e) => e.type === 'close_window'), true);
});

test('Air Pointer aiming, pinch-from-point (curled fingers), pre-tap aim-lock, thumb-side tap, and double-click work reliably', () => {
  const clf = createGestureClassifier({ mirror: false, pinchConfirmMs: 260, doubleTapWindowMs: 560 });

  // Hold index finger (☝️) steady at (0.38, 0.44) for 120ms to populate pre-tap aim history
  let aim = clf.processFrame([makeHand({ cx: 0.38, cy: 0.44, pose: 'point' })], 1000);
  aim = clf.processFrame([makeHand({ cx: 0.38, cy: 0.44, pose: 'point' })], 1060);
  assert.equal(aim.primary?.pose, 'point');
  const steadyX = aim.cursor.x;
  const steadyY = aim.cursor.y;

  // Realistic pinch straight from ☝️: middle/ring/pinky stay CURLED (fist base), thumb & index touch in front
  const curledTapHand = makeHand({ cx: 0.38, cy: 0.44, pose: 'fist' });
  curledTapHand[4] = { x: 0.375, y: 0.44 - 0.14 * 0.55, z: 0 };
  curledTapHand[8] = { x: 0.385, y: 0.44 - 0.14 * 0.55, z: 0 };

  const pinchStart = clf.processFrame([curledTapHand], 1120);
  assert.equal(pinchStart.primary?.pose, 'pinch', 'pinching from ☝️ with curled fingers MUST classify as pinch, not fist');
  assert.equal(clf.isGrabbing(), false);

  const tap1 = clf.processFrame([makeHand({ cx: 0.38, cy: 0.44, pose: 'point' })], 1200);
  const clickEv = tap1.events.find((e) => e.type === 'air_click');
  assert.ok(clickEv, 'expected air_click on quick pinch release');
  assert.ok(Math.abs(clickEv.x - steadyX) < 0.005, 'expected click X locked to steady pre-tap aim');
  assert.ok(Math.abs(clickEv.y - steadyY) < 0.005, 'expected click Y locked to steady pre-tap aim');
  assert.equal(clf.isGrabbing(), false);

  // Between Tap 1 and Tap 2, hand wobbles sideways toward a neighboring file (cx: 0.38 -> 0.425):
  // Magnetic Click-Lock keeps cursor pinned on File A so Tap 2 NEVER jumps to another file!
  const wobble = clf.processFrame([makeHand({ cx: 0.425, cy: 0.45, pose: 'point' })], 1280);
  assert.equal(wobble.clickLocked, true, 'expected magnetic target lock active between taps');
  assert.equal(wobble.cursor.x, clickEv.x);
  assert.equal(wobble.cursor.y, clickEv.y);

  // Quick Pinch Tap #2 within 620ms -> fires air_double_click at the EXACT same File A pixel (and NEVER grabs window!)
  const tap2Start = makeHand({ cx: 0.425, cy: 0.45, pose: 'fist' });
  tap2Start[4] = { x: 0.42, y: 0.45 - 0.14 * 0.55, z: 0 };
  tap2Start[8] = { x: 0.43, y: 0.45 - 0.14 * 0.55, z: 0 };
  clf.processFrame([tap2Start], 1360);
  assert.equal(clf.isGrabbing(), false);
  const tap2 = clf.processFrame([makeHand({ cx: 0.425, cy: 0.45, pose: 'point' })], 1440);
  const dblEv = tap2.events.find((e) => e.type === 'air_double_click');
  assert.ok(dblEv, 'expected air_double_click on second quick tap');
  assert.equal(dblEv.x, clickEv.x);
  assert.equal(dblEv.y, clickEv.y);

  // Post-Action Stillness Freeze: hand recoil right after double-click is cleanly ignored for ~650ms
  const recoil = clf.processFrame([makeHand({ cx: 0.62, cy: 0.62, pose: 'pinch' })], 1600);
  assert.equal(recoil.actionFrozen, true);
  assert.equal(recoil.events.length, 0);
  assert.equal(recoil.cursor.x, clickEv.x);
  assert.equal(clf.isGrabbing(), false);

  // Laser-steady Thumb-Side Tap while keeping ☝️ index completely straight
  const clfThumb = createGestureClassifier({ mirror: false });
  // Thumb relaxed out to side for >120ms while pointing
  clfThumb.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'point' })], 2000);
  clfThumb.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'point' })], 2160);
  // Tap thumb inward against index PIP/MCP (index stays straight!)
  const thumbIn = makeHand({ cx: 0.5, cy: 0.5, pose: 'point' });
  thumbIn[4] = { x: thumbIn[6].x - 0.01, y: thumbIn[6].y + 0.005, z: 0 };
  const locking = clfThumb.processFrame([thumbIn], 2210);
  assert.equal(locking.events[0]?.type, 'pinch_locking');
  // Release thumb back out -> fires air_click with zero finger drop!
  const thumbClick = clfThumb.processFrame([makeHand({ cx: 0.5, cy: 0.5, pose: 'point' })], 2290);
  assert.equal(thumbClick.events.some((e) => e.type === 'air_click'), true);
});
