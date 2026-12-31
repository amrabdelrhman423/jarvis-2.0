import { clamp, greatCircleArc, latLonToSphere, lerp, project3D, rotateX, rotateY, rotateZ } from './math3d.js';
import { CITY_HOTSPOTS, generateContinentDots, TRAFFIC_ARCS } from './globeData.js';

const NORMAL_RGB = {
  primary: [0, 255, 136],
  bright: [130, 255, 200],
  deep: [6, 95, 65],
};

const CALL_RGB = {
  primary: [0, 229, 255],
  bright: [168, 250, 255],
  deep: [8, 84, 122],
};

const ALERT_RGB = {
  primary: [245, 158, 11],
  bright: [253, 224, 71],
  deep: [120, 53, 15],
};

function rgba(rgb, alpha) {
  return `rgba(${Math.round(rgb[0])}, ${Math.round(rgb[1])}, ${Math.round(rgb[2])}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function lerpRgb(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function createHologramRenderer(canvas, store) {
  const ctx = canvas.getContext('2d');
  let width = 800;
  let height = 500;
  let dpr = 1;
  let rafId = null;
  let lastTs = 0;
  let lastDrawTs = 0;
  let time = 0;
  let running = false;
  let perfMode = 'balanced';
  let cachedAnchorRect = null;
  let anchorDirty = true;

  function shadow(radius) {
    if (perfMode === 'eco') return 0;
    if (perfMode === 'high') return radius;
    return Math.round(radius * 0.55);
  }

  function measureAnchor() {
    if (!anchorDirty) return cachedAnchorRect;
    if (typeof document === 'undefined') return null;
    const anchor = document.getElementById('agent-holo-anchor');
    if (!anchor) {
      cachedAnchorRect = null;
      return null;
    }
    const rect = anchor.getBoundingClientRect();
    if (rect.width > 120 && rect.height > 120) {
      cachedAnchorRect = rect;
      anchorDirty = false;
      return rect;
    }
    return null;
  }

  let alertMix = store.getState().theme === 'alert' ? 1 : 0;
  let callMix = store.getState().isListening ? 1 : 0;
  let speakMix = store.getState().isSpeaking ? 1 : 0;
  let activeMix = store.getState().mode === 'active' ? 1 : 0;
  let bootProgress = 1;
  let bootActive = false;
  const smoothBands = new Float32Array(32);
  let smoothCx = null;
  let smoothActiveCy = null;
  let smoothBaseY = null;
  let smoothFov = null;
  let smoothPadScale = null;
  let currentScene = store.getState().scene;
  let sceneWeights = {
    orb: currentScene === 'orb' ? 1 : 0,
    revenue: currentScene === 'revenue' ? 1 : 0,
    globe: currentScene === 'globe' ? 1 : 0,
    servers: currentScene === 'servers' ? 1 : 0,
    alert: currentScene === 'alert' ? 1 : 0,
  };
  let barEntrance = currentScene === 'revenue' ? 1 : 0;
  let globeElapsed = 0;

  let targetYaw = 0;
  let targetPitch = 0;
  let yawOffset = 0;
  let pitchOffset = 0;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragBaseYaw = 0;
  let dragBasePitch = 0;

  // Precomputed geometry
  const continentDots = generateContinentDots(1);
  const hotspotMap = new Map(CITY_HOTSPOTS.map((c) => [c.name, c]));
  const precomputedArcs = TRAFFIC_ARCS.map((arc, idx) => {
    const from = hotspotMap.get(arc.from);
    const to = hotspotMap.get(arc.to);
    return {
      points: greatCircleArc(from.lat, from.lon, to.lat, to.lon, 1, 26),
      speed: 0.28 + (idx % 3) * 0.08,
      offset: idx * 0.19,
    };
  });

  const ambientParticles = Array.from({ length: 54 }, (_, i) => ({
    angle: (i / 54) * Math.PI * 2 + i * 0.37,
    radius: 0.35 + ((i * 19) % 100) / 100 * 1.15,
    height: ((i * 31) % 100) / 100 * 2.1 - 0.5,
    speed: 0.18 + ((i * 13) % 100) / 100 * 0.35,
    rise: 0.08 + ((i * 23) % 100) / 100 * 0.18,
    size: 1.0 + ((i * 7) % 10) / 10 * 1.6,
  }));

  function resize() {
    const rect = canvas.parentElement ? canvas.parentElement.getBoundingClientRect() : canvas.getBoundingClientRect();
    width = Math.max(240, rect.width || window.innerWidth);
    height = Math.max(240, rect.height || window.innerHeight);
    const maxDpr = perfMode === 'high' ? 2 : perfMode === 'eco' ? 1 : 1.5;
    dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    anchorDirty = true;
  }

  let resizeObserver = null;
  let anchorObserver = null;
  let bodyClassObserver = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(resize);
    if (canvas.parentElement) resizeObserver.observe(canvas.parentElement);
    const anchorEl = typeof document !== 'undefined' ? document.getElementById('agent-holo-anchor') : null;
    if (anchorEl) {
      anchorObserver = new ResizeObserver(() => {
        anchorDirty = true;
      });
      anchorObserver.observe(anchorEl);
    }
  }
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
    bodyClassObserver = new MutationObserver(() => {
      anchorDirty = true;
    });
    bodyClassObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }
  function onVisibilityChange() {
    if (typeof document === 'undefined' || !running) return;
    if (document.hidden) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      lastTs = 0;
    } else if (rafId === null) {
      lastTs = 0;
      lastDrawTs = 0;
      rafId = requestAnimationFrame(frame);
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }
  window.addEventListener('resize', resize);

  function onPointerDown(e) {
    isDragging = true;
    dragStartX = e.clientX;
    dragStartY = e.clientY;
    dragBaseYaw = targetYaw;
    dragBasePitch = targetPitch;
  }

  function onPointerMove(e) {
    const rect = canvas.getBoundingClientRect();
    if (isDragging) {
      const dx = (e.clientX - dragStartX) / Math.max(120, rect.width);
      const dy = (e.clientY - dragStartY) / Math.max(120, rect.height);
      targetYaw = clamp(dragBaseYaw + dx * 2.1, -1.35, 1.35);
      targetPitch = clamp(dragBasePitch + dy * 0.85, -0.45, 0.45);
    } else if (rect.width > 0 && rect.height > 0) {
      const nx = (e.clientX - rect.left) / rect.width - 0.5;
      const ny = (e.clientY - rect.top) / rect.height - 0.5;
      targetYaw = nx * 0.28;
      targetPitch = ny * 0.16;
    }
  }

  function onPointerUp() {
    isDragging = false;
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);

  function drawStandbyCore(cx, cy, baseScale, palette, pulse, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const rMain = baseScale * (0.64 + pulse * 0.07);

    // Wide ambient bloom
    const outerGlow = ctx.createRadialGradient(cx, cy, rMain * 0.05, cx, cy, rMain * 2.35);
    outerGlow.addColorStop(0, rgba(palette.bright, 0.65));
    outerGlow.addColorStop(0.22, rgba(palette.primary, 0.32));
    outerGlow.addColorStop(0.52, rgba(palette.deep, 0.12));
    outerGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = outerGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, rMain * 2.35, 0, Math.PI * 2);
    ctx.fill();

    // Soft bright energy sphere
    const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, rMain * 0.56);
    coreGrad.addColorStop(0, 'rgba(235, 255, 246, 0.96)');
    coreGrad.addColorStop(0.4, rgba(palette.bright, 0.85));
    coreGrad.addColorStop(0.75, rgba(palette.primary, 0.38));
    coreGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, rMain * 0.56, 0, Math.PI * 2);
    ctx.fill();

    // Outer segmented concentric rings
    const ringSpecs = [
      { r: rMain * 0.72, w: 3.2, a: 0.72, speed: 0.45, segs: [0, 1.8, 2.3, 4.1, 4.7, 5.7] },
      { r: rMain * 0.88, w: 1.6, a: 0.48, speed: -0.32, segs: [0.2, 1.4, 2.0, 3.8, 4.3, 6.0] },
      { r: rMain * 1.06, w: 2.2, a: 0.36, speed: 0.19, segs: [0.4, 2.1, 3.2, 5.4] },
      { r: rMain * 1.24, w: 1.0, a: 0.22, speed: -0.11, segs: [0, Math.PI * 2] },
    ];

    ringSpecs.forEach((spec) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(time * spec.speed);
      ctx.strokeStyle = rgba(palette.primary, spec.a);
      ctx.lineWidth = spec.w;
      ctx.shadowColor = rgba(palette.primary, 0.6);
      ctx.shadowBlur = shadow(14);
      for (let i = 0; i < spec.segs.length; i += 2) {
        ctx.beginPath();
        ctx.arc(0, 0, spec.r, spec.segs[i], spec.segs[i + 1]);
        ctx.stroke();
      }
      ctx.restore();
    });

    // Precision tick dial
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(time * 0.08);
    ctx.strokeStyle = rgba(palette.bright, 0.38);
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const major = i % 6 === 0;
      const r0 = rMain * (major ? 0.94 : 0.97);
      const r1 = rMain * 1.03;
      ctx.lineWidth = major ? 1.8 : 0.9;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
      ctx.stroke();
    }
    ctx.restore();

    // Orbiting sparks
    for (let i = 0; i < 20; i++) {
      const a = time * (0.28 + (i % 4) * 0.09) + i * 0.63;
      const dist = rMain * (0.68 + ((i * 17) % 10) * 0.068);
      const px = cx + Math.cos(a) * dist;
      const py = cy + Math.sin(a) * dist;
      ctx.fillStyle = rgba(palette.bright, 0.35 + 0.45 * Math.sin(time * 3 + i));
      ctx.beginPath();
      ctx.arc(px, py, 1.2 + (i % 3) * 0.65, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawProjectorBase(cx, baseY, scale, palette, pulse, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    // Volumetric light beam cone rising from pad
    const beamH = scale * 1.95;
    const beamGrad = ctx.createLinearGradient(cx, baseY, cx, baseY - beamH);
    beamGrad.addColorStop(0, rgba(palette.primary, 0.24 + pulse * 0.08));
    beamGrad.addColorStop(0.55, rgba(palette.primary, 0.07));
    beamGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = beamGrad;
    ctx.beginPath();
    ctx.moveTo(cx - scale * 0.92, baseY);
    ctx.lineTo(cx - scale * 1.28, baseY - beamH);
    ctx.lineTo(cx + scale * 1.28, baseY - beamH);
    ctx.lineTo(cx + scale * 0.92, baseY);
    ctx.closePath();
    ctx.fill();

    // Base glow reflection
    const floorGlow = ctx.createRadialGradient(cx, baseY, 4, cx, baseY, scale * 1.35);
    floorGlow.addColorStop(0, rgba(palette.bright, 0.48));
    floorGlow.addColorStop(0.32, rgba(palette.primary, 0.24));
    floorGlow.addColorStop(0.7, rgba(palette.deep, 0.08));
    floorGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.translate(cx, baseY);
    ctx.scale(1, 0.28);
    ctx.fillStyle = floorGlow;
    ctx.beginPath();
    ctx.arc(0, 0, scale * 1.35, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // Concentric tilted perspective rings
    const rings = [
      { r: 0.36, lw: 2.0, a: 0.85, dash: [] },
      { r: 0.56, lw: 1.5, a: 0.65, dash: [12, 8] },
      { r: 0.78, lw: 2.4, a: 0.75, dash: [24, 10, 6, 10] },
      { r: 0.98, lw: 1.4, a: 0.52, dash: [] },
      { r: 1.18, lw: 1.0, a: 0.28, dash: [5, 11] },
    ];

    rings.forEach((ring, i) => {
      ctx.save();
      ctx.translate(cx, baseY);
      ctx.scale(1, 0.27);
      ctx.rotate(time * (i % 2 === 0 ? 0.22 : -0.18) + i * 0.7);
      ctx.setLineDash(ring.dash);
      ctx.strokeStyle = rgba(palette.primary, ring.a);
      ctx.lineWidth = ring.lw;
      ctx.shadowColor = rgba(palette.primary, 0.75);
      ctx.shadowBlur = shadow(12);
      ctx.beginPath();
      ctx.arc(0, 0, scale * ring.r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    });

    // Tick marks around projector ring
    ctx.save();
    ctx.strokeStyle = rgba(palette.bright, 0.42);
    ctx.lineWidth = 1.1;
    for (let i = 0; i < 36; i++) {
      const a = (i / 36) * Math.PI * 2 + time * 0.12;
      const r0 = scale * 0.88;
      const r1 = scale * (i % 3 === 0 ? 1.02 : 0.95);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, baseY + Math.sin(a) * r0 * 0.27);
      ctx.lineTo(cx + Math.cos(a) * r1, baseY + Math.sin(a) * r1 * 0.27);
      ctx.stroke();
    }
    ctx.restore();

    ctx.restore();
  }

  function drawOrbScene(cx, cy, fov, palette, pulse, alpha, bootEase = 1, bootSpinBoost = 0) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const scaleMult = 0.32 + 0.68 * bootEase;
    const effFov = fov * scaleMult;
    const sphereScale = effFov * (0.21 + pulse * 0.022);
    const spinTime = time + bootSpinBoost;

    // Core inner volumetric glow
    const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, sphereScale * 1.55);
    glow.addColorStop(0, 'rgba(240, 255, 248, 0.96)');
    glow.addColorStop(0.24, rgba(palette.bright, 0.78));
    glow.addColorStop(0.56, rgba(palette.primary, 0.25));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, sphereScale * 1.55, 0, Math.PI * 2);
    ctx.fill();

    // Subtle 3D wireframe sphere (latitudes + meridians)
    ctx.strokeStyle = rgba(palette.primary, 0.26);
    ctx.lineWidth = 0.9;
    const radius = 0.72 + pulse * 0.08;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      for (let lon = 0; lon <= 360; lon += 12) {
        let p = latLonToSphere(lat, lon, radius);
        p = rotateY(p, spinTime * 0.3 + yawOffset);
        p = rotateX(p, 0.28 + pitchOffset);
        const s = project3D(p, cx, cy, effFov, 4.1);
        if (lon === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = rgba(palette.bright, 0.16);
    for (let lon = 0; lon < 180; lon += 45) {
      ctx.beginPath();
      for (let lat = 0; lat <= 360; lat += 12) {
        const rad = (lat / 180) * Math.PI;
        const lonRad = (lon / 180) * Math.PI;
        let p = {
          x: Math.sin(rad) * Math.cos(lonRad) * radius,
          y: Math.cos(rad) * radius,
          z: Math.sin(rad) * Math.sin(lonRad) * radius,
        };
        p = rotateY(p, spinTime * 0.3 + yawOffset);
        p = rotateX(p, 0.28 + pitchOffset);
        const s = project3D(p, cx, cy, effFov, 4.1);
        if (lat === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
    }

    // 3 gyroscopic atomic orbital rings with bright traveling electrons
    const orbits = [
      { rx: 0.48, rz: 0.22, speed: 0.75, radius: 1.05, width: 2.3 },
      { rx: -0.62, rz: 1.12, speed: -0.62, radius: 1.18, width: 1.9 },
      { rx: 1.16, rz: -0.45, speed: 0.52, radius: 1.28, width: 1.5 },
    ];

    orbits.forEach((orb, idx) => {
      const steps = 64;
      const r = orb.radius + pulse * 0.09;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        let p = { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
        p = rotateX(p, orb.rx + spinTime * 0.14 * (idx % 2 === 0 ? 1 : -1));
        p = rotateZ(p, orb.rz);
        p = rotateY(p, spinTime * orb.speed + yawOffset);
        p = rotateX(p, pitchOffset);
        const s = project3D(p, cx, cy, effFov, 4.1);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.strokeStyle = rgba(idx === 0 ? palette.bright : palette.primary, 0.82 - idx * 0.14);
      ctx.lineWidth = orb.width;
      ctx.shadowColor = rgba(palette.primary, 0.8);
      ctx.shadowBlur = shadow(12);
      ctx.stroke();

      // Orbiting energy nodes
      for (let n = 0; n < 2; n++) {
        const a = spinTime * (1.5 + idx * 0.3) + n * Math.PI;
        let p = { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
        p = rotateX(p, orb.rx + spinTime * 0.14 * (idx % 2 === 0 ? 1 : -1));
        p = rotateZ(p, orb.rz);
        p = rotateY(p, spinTime * orb.speed + yawOffset);
        p = rotateX(p, pitchOffset);
        const s = project3D(p, cx, cy, effFov, 4.1);
        ctx.fillStyle = rgba(palette.bright, 0.95);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    // Outer precision HUD caliper reticle (segmented corner arcs + fine ticks)
    const caliperR = effFov * (0.315 + pulse * 0.018);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-spinTime * 0.11);
    ctx.strokeStyle = rgba(palette.primary, 0.38 + pulse * 0.22);
    ctx.lineWidth = 1.6;
    ctx.shadowBlur = 0;
    for (let q = 0; q < 4; q++) {
      const start = q * (Math.PI / 2) + 0.24;
      const end = (q + 1) * (Math.PI / 2) - 0.24;
      ctx.beginPath();
      ctx.arc(0, 0, caliperR, start, end);
      ctx.stroke();
    }
    ctx.strokeStyle = rgba(palette.bright, 0.28 + pulse * 0.2);
    ctx.lineWidth = 1.0;
    for (let i = 0; i < 48; i++) {
      if (i % 12 === 0 || i % 12 === 11) continue;
      const a = (i / 48) * Math.PI * 2;
      const r0 = caliperR * (i % 3 === 0 ? 0.955 : 0.978);
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
      ctx.lineTo(Math.cos(a) * (caliperR + 2), Math.sin(a) * (caliperR + 2));
      ctx.stroke();
    }
    ctx.restore();

    ctx.restore();
  }

  function drawRevenueScene(cx, cy, fov, palette, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const bars = store.getState().telemetry.compute?.cpuHistory || [12, 14, 15, 13, 16, 14, 15, 13, 14, 15, 14, 15];
    const count = bars.length;
    const angleY = Math.sin(time * 0.32) * 0.22 + yawOffset * 0.8;
    const angleX = 0.24 + pitchOffset * 0.4;

    // Sort back-to-front using projected depth
    const barItems = bars.map((val, idx) => {
      const x = (idx - (count - 1) / 2) * 0.24;
      const z = Math.sin((idx / count) * Math.PI) * -0.18;
      const h = (val / 100) * 1.48 * barEntrance + 0.06 * Math.sin(time * 2.2 + idx * 0.6);
      let centerP = { x, y: -0.68 + h * 0.5, z };
      centerP = rotateY(centerP, angleY);
      centerP = rotateX(centerP, angleX);
      return { val, idx, x, z, h, depth: centerP.z };
    });

    barItems.sort((a, b) => a.depth - b.depth);

    const halfW = 0.072;
    const halfD = 0.072;
    const yBase = -0.68;

    const projectLocal = (x, y, z) => {
      let p = { x, y, z };
      p = rotateY(p, angleY);
      p = rotateX(p, angleX);
      return project3D(p, cx, cy + fov * 0.04, fov, 4.3);
    };

    barItems.forEach((b) => {
      const yTop = yBase + b.h;
      const isPeak = b.idx === count - 1;
      const p000 = projectLocal(b.x - halfW, yBase, b.z - halfD);
      const p100 = projectLocal(b.x + halfW, yBase, b.z - halfD);
      const p101 = projectLocal(b.x + halfW, yBase, b.z + halfD);
      const p001 = projectLocal(b.x - halfW, yBase, b.z + halfD);
      const p010 = projectLocal(b.x - halfW, yTop, b.z - halfD);
      const p110 = projectLocal(b.x + halfW, yTop, b.z - halfD);
      const p111 = projectLocal(b.x + halfW, yTop, b.z + halfD);
      const p011 = projectLocal(b.x - halfW, yTop, b.z + halfD);

      const frontGrad = ctx.createLinearGradient(p011.x, p011.y, p001.x, p001.y);
      frontGrad.addColorStop(0, rgba(palette.bright, isPeak ? 0.92 : 0.72));
      frontGrad.addColorStop(0.45, rgba(palette.primary, isPeak ? 0.52 : 0.34));
      frontGrad.addColorStop(1, rgba(palette.deep, 0.14));

      // Front face
      ctx.fillStyle = frontGrad;
      ctx.strokeStyle = rgba(palette.primary, isPeak ? 0.95 : 0.62);
      ctx.lineWidth = isPeak ? 1.6 : 1.0;
      ctx.beginPath();
      ctx.moveTo(p001.x, p001.y);
      ctx.lineTo(p101.x, p101.y);
      ctx.lineTo(p111.x, p111.y);
      ctx.lineTo(p011.x, p011.y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Side face
      const sideRight = b.x < 0;
      const sFace = sideRight ? [p101, p100, p110, p111] : [p000, p001, p011, p010];
      ctx.fillStyle = rgba(palette.deep, 0.42);
      ctx.beginPath();
      ctx.moveTo(sFace[0].x, sFace[0].y);
      sFace.slice(1).forEach((pt) => ctx.lineTo(pt.x, pt.y));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Glowing top cap
      ctx.save();
      ctx.shadowColor = rgba(palette.bright, 0.9);
      ctx.shadowBlur = shadow(isPeak ? 18 : 10);
      ctx.fillStyle = rgba(palette.bright, isPeak ? 0.96 : 0.8);
      ctx.beginPath();
      ctx.moveTo(p010.x, p010.y);
      ctx.lineTo(p110.x, p110.y);
      ctx.lineTo(p111.x, p111.y);
      ctx.lineTo(p011.x, p011.y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    });

    // Floating holographic trend line over bar peaks
    ctx.beginPath();
    barItems
      .slice()
      .sort((a, b) => a.idx - b.idx)
      .forEach((b, i) => {
        const pt = projectLocal(b.x, yBase + b.h + 0.14, b.z + 0.04);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
    ctx.strokeStyle = rgba(palette.bright, 0.9);
    ctx.lineWidth = 2.0;
    ctx.shadowColor = rgba(palette.primary, 0.95);
    ctx.shadowBlur = shadow(12);
    ctx.stroke();

    ctx.restore();
  }

  function drawGlobeScene(cx, cy, fov, palette, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const globeR = 0.88;
    // Start rotation centered toward India / Mumbai (-73 deg longitude) and gently drift
    const rotY = -1.27 + globeElapsed * 0.18 + yawOffset * 1.4;
    const rotX = 0.34 + pitchOffset * 0.6;

    const projectGlobe = (p) => {
      let q = rotateY({ x: p.x * globeR, y: p.y * globeR, z: p.z * globeR }, rotY);
      q = rotateX(q, rotX);
      return project3D(q, cx, cy, fov, 4.1);
    };

    // Subtle holographic sphere backdrop
    const spherePx = (fov / 4.1) * globeR * 1.06;
    const globeAura = ctx.createRadialGradient(cx, cy, spherePx * 0.1, cx, cy, spherePx * 1.25);
    globeAura.addColorStop(0, rgba(palette.primary, 0.16));
    globeAura.addColorStop(0.7, rgba(palette.deep, 0.18));
    globeAura.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = globeAura;
    ctx.beginPath();
    ctx.arc(cx, cy, spherePx * 1.25, 0, Math.PI * 2);
    ctx.fill();

    // Wireframe outline + latitude/longitude lines
    ctx.strokeStyle = rgba(palette.primary, 0.2);
    ctx.lineWidth = 0.9;
    ctx.beginPath();
    ctx.arc(cx, cy, spherePx * 0.99, 0, Math.PI * 2);
    ctx.stroke();

    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      for (let lon = 0; lon <= 360; lon += 12) {
        const s = projectGlobe(latLonToSphere(lat, lon, 1));
        if (lon === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
    }

    for (let lon = 0; lon < 360; lon += 30) {
      ctx.beginPath();
      for (let lat = -85; lat <= 85; lat += 10) {
        const s = projectGlobe(latLonToSphere(lat, lon, 1));
        if (lat === -85) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.stroke();
    }

    // Continent dot matrix (depth-shaded)
    for (let i = 0; i < continentDots.length; i++) {
      const dot = continentDots[i];
      const s = projectGlobe(dot);
      const front = s.z > 0;
      const dotAlpha = front ? 0.55 + (s.z / globeR) * 0.42 : 0.08;
      ctx.fillStyle = rgba(dot.highlight && front ? palette.bright : palette.primary, dotAlpha);
      const radius = (front ? dot.size * 1.4 : dot.size * 0.85) * (s.scale / 130);
      ctx.beginPath();
      ctx.arc(s.x, s.y, Math.max(0.9, radius), 0, Math.PI * 2);
      ctx.fill();
    }

    // Traffic arcs & traveling light packets
    precomputedArcs.forEach((arc) => {
      ctx.beginPath();
      let started = false;
      arc.points.forEach((pt) => {
        const s = projectGlobe(pt);
        if (s.z > -0.35) {
          if (!started) {
            ctx.moveTo(s.x, s.y);
            started = true;
          } else {
            ctx.lineTo(s.x, s.y);
          }
        } else {
          started = false;
        }
      });
      ctx.strokeStyle = rgba(palette.bright, 0.42);
      ctx.lineWidth = 1.15;
      ctx.stroke();

      // Traveling signal dot
      const t = (time * arc.speed + arc.offset) % 1;
      const idx = Math.min(arc.points.length - 1, Math.floor(t * (arc.points.length - 1)));
      const head = projectGlobe(arc.points[idx]);
      if (head.z > -0.1) {
        ctx.save();
        ctx.fillStyle = rgba(palette.bright, 0.96);
        ctx.shadowColor = rgba(palette.bright, 0.95);
        ctx.shadowBlur = shadow(10);
        ctx.beginPath();
        ctx.arc(head.x, head.y, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    });

    // City hotspot beacons (Mumbai pulsing prominently)
    CITY_HOTSPOTS.forEach((city) => {
      const s = projectGlobe(latLonToSphere(city.lat, city.lon, 1.01));
      if (s.z < -0.05) return;
      if (city.primary) {
        const ringR = 5 + ((time * 22) % 24);
        const ringA = 1 - ringR / 29;
        ctx.strokeStyle = rgba(palette.bright, ringA * 0.9);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(s.x, s.y, ringR, 0, Math.PI * 2);
        ctx.stroke();

        ctx.save();
        ctx.fillStyle = '#eafff5';
        ctx.shadowColor = rgba(palette.primary, 1);
        ctx.shadowBlur = shadow(14);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        const stNet = store.getState().telemetry;
        const label =
          typeof stNet?.network?.latencyMs === 'number'
            ? `NET · ${stNet.network.latencyMs}ms`
            : String(stNet?.compute?.hostname || 'LOCAL-PC').toUpperCase();
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = rgba(palette.bright, 0.95);
        ctx.fillText(label, s.x + 9, s.y + 3);
      } else {
        ctx.fillStyle = rgba(palette.bright, 0.85);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    });

    ctx.restore();
  }

  function drawServersScene(cx, cy, fov, palette, pulse, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const cols = 18;
    const rows = 14;
    const rotY = Math.sin(time * 0.25) * 0.16 + yawOffset * 0.7;
    const rotX = 0.54 + pitchOffset * 0.3;

    const projectGrid = (gx, gz) => {
      const x = (gx / (cols - 1) - 0.5) * 2.55;
      const z = (gz / (rows - 1) - 0.5) * 1.95;
      const wave =
        Math.sin(x * 2.2 - time * 2.6) * 0.18 +
        Math.cos(z * 2.4 + time * 1.9) * 0.14 +
        Math.sin((x + z) * 3.1 - time * 3.4) * (0.06 + pulse * 0.09);
      let p = { x, y: wave - 0.08, z };
      p = rotateY(p, rotY);
      p = rotateX(p, rotX);
      return project3D(p, cx, cy, fov, 4.0);
    };

    const grid = [];
    for (let r = 0; r < rows; r++) {
      const rowPts = [];
      for (let c = 0; c < cols; c++) {
        rowPts.push(projectGrid(c, r));
      }
      grid.push(rowPts);
    }

    // Horizontal mesh lines
    for (let r = 0; r < rows; r++) {
      const depthAlpha = 0.18 + (r / rows) * 0.52;
      ctx.strokeStyle = rgba(palette.primary, depthAlpha);
      ctx.lineWidth = r % 3 === 0 ? 1.4 : 0.85;
      ctx.beginPath();
      for (let c = 0; c < cols; c++) {
        const pt = grid[r][c];
        if (c === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    // Vertical mesh lines + glowing vertices
    for (let c = 0; c < cols; c++) {
      ctx.strokeStyle = rgba(palette.primary, 0.2);
      ctx.lineWidth = 0.75;
      ctx.beginPath();
      for (let r = 0; r < rows; r++) {
        const pt = grid[r][c];
        if (r === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();
    }

    const scanCol = ((time * 4.5) % cols);
    for (let r = 0; r < rows; r += 2) {
      for (let c = 0; c < cols; c++) {
        const pt = grid[r][c];
        const nearScan = Math.abs(c - scanCol) < 1.2;
        ctx.fillStyle = rgba(nearScan ? palette.bright : palette.primary, nearScan ? 0.95 : 0.5);
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, nearScan ? 2.6 : 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Floating holographic service/load pillars driven by real services & CPU
    const svcs = store.getState().telemetry.services || [];
    const cpuFactor = clamp((store.getState().telemetry.compute?.cpu || 15) / 100, 0.08, 1);
    const nodes = [-0.85, -0.42, 0, 0.42, 0.85];
    nodes.forEach((nx, i) => {
      const svc = svcs[i];
      const online = !svc || svc.status === 'online';
      const baseH = online ? 0.24 + cpuFactor * 0.28 : 0.09;
      const h = baseH + Math.abs(Math.sin(time * 2.1 + i * 1.1)) * (online ? 0.22 : 0.04);
      let pBot = rotateX(rotateY({ x: nx, y: 0.25, z: -0.75 }, rotY), rotX);
      let pTop = rotateX(rotateY({ x: nx, y: 0.25 + h, z: -0.75 }, rotY), rotX);
      const sb = project3D(pBot, cx, cy, fov, 4.0);
      const st = project3D(pTop, cx, cy, fov, 4.0);
      ctx.strokeStyle = rgba(online ? palette.bright : ALERT_RGB.primary, online ? 0.78 : 0.65);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(sb.x, sb.y);
      ctx.lineTo(st.x, st.y);
      ctx.stroke();
    });

    ctx.restore();
  }

  function drawAlertScene(cx, cy, fov, palette, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const rapidPulse = 0.5 + 0.5 * Math.sin(time * 6.5);
    const rBase = fov * (0.21 + rapidPulse * 0.025);

    // Intense amber warning bloom
    const warnGlow = ctx.createRadialGradient(cx, cy, 4, cx, cy, rBase * 1.85);
    warnGlow.addColorStop(0, 'rgba(255, 250, 220, 0.96)');
    warnGlow.addColorStop(0.28, rgba(palette.bright, 0.72));
    warnGlow.addColorStop(0.58, rgba(palette.primary, 0.34));
    warnGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = warnGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, rBase * 1.85, 0, Math.PI * 2);
    ctx.fill();

    // Expanding radar shockwaves
    for (let i = 0; i < 3; i++) {
      const p = ((time * 0.85 + i * 0.33) % 1);
      const rr = rBase * (0.55 + p * 1.35);
      ctx.strokeStyle = rgba(palette.primary, (1 - p) * 0.65);
      ctx.lineWidth = 2.0;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Counter-rotating hazard rings
    [
      { r: 1.0, w: 4.0, speed: 0.9, segs: [0, 1.3, 1.6, 2.9, 3.2, 4.5, 4.8, 6.0] },
      { r: 1.24, w: 2.2, speed: -0.65, segs: [0.3, 1.9, 2.4, 4.0, 4.5, 5.9] },
      { r: 0.76, w: 2.0, speed: 1.4, segs: [0, 2.1, 2.5, 4.9] },
    ].forEach((spec) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(time * spec.speed);
      ctx.strokeStyle = rgba(palette.bright, 0.88);
      ctx.lineWidth = spec.w;
      ctx.shadowColor = rgba(palette.primary, 0.9);
      ctx.shadowBlur = shadow(14);
      for (let i = 0; i < spec.segs.length; i += 2) {
        ctx.beginPath();
        ctx.arc(0, 0, rBase * spec.r, spec.segs[i], spec.segs[i + 1]);
        ctx.stroke();
      }
      ctx.restore();
    });

    // Warning triangle glyph inside core
    ctx.save();
    ctx.translate(cx, cy + 2);
    const tri = rBase * 0.36;
    ctx.strokeStyle = 'rgba(255, 250, 224, 0.95)';
    ctx.lineWidth = 2.5;
    ctx.shadowColor = rgba(palette.bright, 0.95);
    ctx.shadowBlur = shadow(12);
    ctx.beginPath();
    ctx.moveTo(0, -tri);
    ctx.lineTo(tri * 0.94, tri * 0.76);
    ctx.lineTo(-tri * 0.94, tri * 0.76);
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 250, 224, 0.98)';
    ctx.fillRect(-1.8, -tri * 0.36, 3.6, tri * 0.56);
    ctx.beginPath();
    ctx.arc(0, tri * 0.44, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  function drawAmbientParticles(cx, baseY, scale, palette, alpha) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 0; i < ambientParticles.length; i++) {
      const pt = ambientParticles[i];
      const a = pt.angle + time * pt.speed * 0.4;
      const yFrac = ((pt.height + time * pt.rise) % 2.1 + 2.1) % 2.1;
      const spread = scale * (0.45 + pt.radius * 0.65);
      const px = cx + Math.cos(a) * spread;
      const py = baseY - yFrac * scale * 0.92 + Math.sin(a) * spread * 0.16;
      const pAlpha = (1 - Math.abs(yFrac - 1.0) / 1.1) * 0.52;
      ctx.fillStyle = rgba(palette.bright, pAlpha);
      ctx.beginPath();
      ctx.arc(px, py, pt.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawBootIgnition(cx, cy, radiusBase, palette) {
    if (!bootActive || bootProgress >= 1) return;
    const p = bootProgress;
    const ease = 1 - Math.pow(1 - p, 3);
    ctx.save();

    // Expanding primary shockwave ring
    const ringR = radiusBase * (0.2 + ease * 2.35);
    ctx.strokeStyle = rgba(palette.bright, (1 - p) * 0.9);
    ctx.lineWidth = (1 - p) * 4.5 + 1.0;
    ctx.shadowColor = rgba(palette.primary, 0.9);
    ctx.shadowBlur = shadow(18);
    ctx.beginPath();
    ctx.arc(cx, cy, ringR, 0, Math.PI * 2);
    ctx.stroke();

    // Secondary delayed echo shockwave
    if (p > 0.14) {
      const p2 = clamp((p - 0.14) / 0.86, 0, 1);
      const ease2 = 1 - Math.pow(1 - p2, 3);
      ctx.strokeStyle = rgba(palette.primary, (1 - p2) * 0.6);
      ctx.lineWidth = (1 - p2) * 2.5 + 0.8;
      ctx.beginPath();
      ctx.arc(cx, cy, radiusBase * (0.18 + ease2 * 1.9), 0, Math.PI * 2);
      ctx.stroke();
    }

    // Brief central ignition flash
    if (p < 0.42) {
      const flash = Math.pow(1 - p / 0.42, 2);
      const fGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radiusBase * 1.5);
      fGrad.addColorStop(0, `rgba(240, 255, 250, ${(flash * 0.95).toFixed(3)})`);
      fGrad.addColorStop(0.35, rgba(palette.bright, flash * 0.55));
      fGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = fGrad;
      ctx.shadowBlur = 0;
      ctx.beginPath();
      ctx.arc(cx, cy, radiusBase * 1.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.restore();
  }

  function drawVoiceWaveRings(cx, cy, radiusBase, palette, level, bands, activeStrength, alpha) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = alpha;

    // 1. Expanding acoustic sonar shockwaves (prominent when speaking or listening)
    if (activeStrength > 0.05) {
      for (let i = 0; i < 3; i++) {
        const phase = (time * (0.9 + level * 0.7) + i * 0.333) % 1;
        const r = radiusBase * (0.68 + phase * (0.85 + level * 0.55));
        const a = (1 - phase) * (0.24 + level * 0.58) * activeStrength;
        ctx.strokeStyle = rgba(palette.bright, a);
        ctx.lineWidth = 1.2 + level * 1.8;
        ctx.shadowColor = rgba(palette.primary, 0.85);
        ctx.shadowBlur = shadow(12);
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 2. Symmetrical 48-bar circular FFT acoustic spectrum halo
    const bars = 48;
    const baseR = radiusBase * (0.84 + level * 0.06);
    ctx.lineCap = 'round';
    ctx.lineWidth = activeStrength > 0.1 ? 2.4 : 1.4;
    ctx.shadowColor = rgba(palette.primary, 0.85);
    ctx.shadowBlur = shadow(activeStrength > 0.1 ? 10 : 4);
    for (let i = 0; i < bars; i++) {
      // Mirror spectrum symmetrically around vertical axis
      const half = bars / 2;
      const mirrorIdx = i < half ? i : bars - 1 - i;
      const bandIdx = Math.min(bands.length - 1, Math.floor((mirrorIdx / half) * bands.length));
      const bandVal = bands[bandIdx] || 0;
      const idleBreath = 0.04 + 0.03 * Math.sin(time * 2.4 + i * 0.55);
      const amp = activeStrength > 0.04
        ? idleBreath + bandVal * (0.34 + level * 0.24) * activeStrength
        : idleBreath;
      const innerR = baseR - radiusBase * amp * 0.22;
      const outerR = baseR + radiusBase * amp * 1.05;
      const a = (i / bars) * Math.PI * 2 - Math.PI / 2 + time * 0.12;
      const intensity = activeStrength > 0.04 ? 0.34 + bandVal * 0.62 : 0.22;
      ctx.strokeStyle = rgba(bandVal > 0.45 ? palette.bright : palette.primary, intensity);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR);
      ctx.lineTo(cx + Math.cos(a) * outerR, cy + Math.sin(a) * outerR);
      ctx.stroke();
    }

    // 3. Triple intertwined holographic voice waveform ribbons sweeping across the core
    const ribbonSpan = radiusBase * 1.72;
    const samples = 64;
    const ribbons = [
      { freq: 1.0, speed: 6.2, ampScale: 1.0, width: 2.2, alphaBoost: 0.92, bright: true, phase: 0 },
      { freq: 1.45, speed: -4.8, ampScale: 0.68, width: 1.4, alphaBoost: 0.62, bright: false, phase: 1.7 },
      { freq: 0.72, speed: 3.4, ampScale: 0.46, width: 1.0, alphaBoost: 0.42, bright: true, phase: 3.4 },
    ];
    ribbons.forEach((rb) => {
      const baseAmp = radiusBase * (0.032 + activeStrength * (0.08 + level * 0.34)) * rb.ampScale;
      ctx.strokeStyle = rgba(
        rb.bright ? palette.bright : palette.primary,
        clamp(0.16 + activeStrength * (rb.alphaBoost - 0.16) * (0.45 + level * 0.55), 0.1, 0.95),
      );
      ctx.lineWidth = rb.width;
      ctx.shadowColor = rgba(palette.primary, 0.9);
      ctx.shadowBlur = shadow(rb.bright ? 12 : 6);
      ctx.beginPath();
      for (let s = 0; s <= samples; s++) {
        const tNorm = s / samples;
        const u = tNorm * 2 - 1; // -1..1
        const envelope = Math.exp(-u * u * 3.1);
        const bandPos = Math.floor(Math.abs(u) * (bands.length - 1));
        const bandAmp = 0.35 + (bands[bandPos] || 0) * 1.45;
        const yWave =
          (Math.sin(u * Math.PI * 3.8 * rb.freq + time * rb.speed + rb.phase) * 0.65 +
            Math.sin(u * Math.PI * 7.2 * rb.freq - time * rb.speed * 0.65) * 0.35) *
          baseAmp *
          bandAmp *
          envelope;
        const px = cx + u * ribbonSpan;
        const py = cy + yWave;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    });

    ctx.restore();
  }

  function frame(ts) {
    if (!running) return;
    if (typeof document !== 'undefined' && document.hidden) {
      lastTs = 0;
      rafId = null;
      return;
    }

    const st = store.getState();
    const isTransitioning =
      bootActive ||
      Math.abs((st.theme === 'alert' ? 1 : 0) - alertMix) > 0.02 ||
      Math.abs((st.isListening && st.theme !== 'alert' ? 1 : 0) - callMix) > 0.02 ||
      Math.abs((st.isSpeaking && st.theme !== 'alert' ? 1 : 0) - speakMix) > 0.02 ||
      Math.abs((st.mode === 'active' ? 1 : 0) - activeMix) > 0.02 ||
      Math.abs(1 - (sceneWeights[st.scene] || 0)) > 0.02;
    const isInteractive = isDragging || st.isListening || st.isSpeaking || isTransitioning;
    const isUnfocusedWithGestures =
      typeof document !== 'undefined' &&
      document.body?.classList.contains('is-gestures-active') &&
      typeof document.hasFocus === 'function' &&
      !document.hasFocus();
    const minFrameMs = isUnfocusedWithGestures
      ? 110
      : perfMode === 'high'
        ? 0
        : perfMode === 'eco'
          ? 33
          : isInteractive
            ? 0
            : 33;
    if (minFrameMs > 0 && lastDrawTs && ts - lastDrawTs < minFrameMs) {
      rafId = requestAnimationFrame(frame);
      return;
    }
    lastDrawTs = ts;

    if (!lastTs) lastTs = ts;
    const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
    lastTs = ts;
    time += dt;

    const targetAlert = st.theme === 'alert' ? 1 : 0;
    const targetCall = st.isListening && st.theme !== 'alert' ? 1 : 0;
    const targetSpeak = st.isSpeaking && st.theme !== 'alert' ? 1 : 0;
    const targetActive = st.mode === 'active' ? 1 : 0;

    alertMix = lerp(alertMix, targetAlert, Math.min(1, dt * 4.5));
    callMix = lerp(callMix, targetCall, Math.min(1, dt * 5.2));
    speakMix = lerp(speakMix, targetSpeak, Math.min(1, dt * 5.5));
    activeMix = lerp(activeMix, targetActive, Math.min(1, dt * 4.2));
    yawOffset = lerp(yawOffset, targetYaw, Math.min(1, dt * 5.0));
    pitchOffset = lerp(pitchOffset, targetPitch, Math.min(1, dt * 5.0));

    if (bootActive) {
      bootProgress = Math.min(1, bootProgress + dt / 1.75);
      if (bootProgress >= 1) bootActive = false;
    }
    const bootEase = 1 - Math.pow(1 - bootProgress, 3);
    const bootSpinBoost = (1 - bootEase) * 4.2;

    // Exponentially smooth incoming 32-band FFT spectrum for liquid wave motion
    const rawBands = st.audioBands;
    const bandRate = Math.min(1, dt * 16);
    for (let i = 0; i < smoothBands.length; i++) {
      const target = rawBands && i < rawBands.length ? rawBands[i] : 0;
      smoothBands[i] = lerp(smoothBands[i], target, bandRate);
    }

    if (st.scene !== currentScene) {
      currentScene = st.scene;
      if (currentScene === 'revenue') barEntrance = 0.04;
      if (currentScene === 'globe') globeElapsed = 0;
    }

    Object.keys(sceneWeights).forEach((name) => {
      const target = name === st.scene ? 1 : 0;
      sceneWeights[name] = lerp(sceneWeights[name], target, Math.min(1, dt * 5.5));
    });
    if (st.scene === 'revenue') {
      barEntrance = lerp(barEntrance, 1, Math.min(1, dt * 4.2));
    }
    if (st.scene === 'globe') {
      globeElapsed += dt;
    }

    const basePrimary = lerpRgb(NORMAL_RGB.primary, CALL_RGB.primary, callMix);
    const baseBright = lerpRgb(NORMAL_RGB.bright, CALL_RGB.bright, callMix);
    const baseDeep = lerpRgb(NORMAL_RGB.deep, CALL_RGB.deep, callMix);

    const palette = {
      primary: lerpRgb(basePrimary, ALERT_RGB.primary, alertMix),
      bright: lerpRgb(baseBright, ALERT_RGB.bright, alertMix),
      deep: lerpRgb(baseDeep, ALERT_RGB.deep, alertMix),
    };

    const pulse = clamp(
      st.audioLevel * 0.95 +
        (st.isListening ? 0.22 + 0.16 * Math.abs(Math.sin(time * 7)) : 0) +
        (st.isSpeaking ? 0.25 * Math.abs(Math.sin(time * 9)) : 0.12 * Math.sin(time * 2.1) + 0.12),
      0,
      1,
    );

    ctx.clearRect(0, 0, width, height);

    // Dynamic center tracking: lock dead-center on #agent-holo-anchor when in Dev Agent Hub
    let targetCx = width * 0.5;
    let targetActiveCy = height * 0.38;
    let targetBaseY = height * 0.70;
    let targetFov = Math.min(width * 0.96, height * 1.15);
    let targetPadScale = Math.min(width * 0.33, height * 0.30);

    if (typeof document !== 'undefined' && document.body?.classList.contains('is-agent-view')) {
      const rect = measureAnchor();
      if (rect) {
        targetCx = rect.left + rect.width * 0.5;
        targetActiveCy = rect.top + rect.height * 0.44;
        targetBaseY = rect.top + rect.height * 0.84;
        const box = Math.min(rect.width, rect.height);
        targetFov = Math.min(box * 1.38, height * 0.98);
        targetPadScale = Math.min(rect.width * 0.36, rect.height * 0.28);
      }
    }

    const k = Math.min(1, dt * 7.5);
    smoothCx = smoothCx === null ? targetCx : lerp(smoothCx, targetCx, k);
    smoothActiveCy = smoothActiveCy === null ? targetActiveCy : lerp(smoothActiveCy, targetActiveCy, k);
    smoothBaseY = smoothBaseY === null ? targetBaseY : lerp(smoothBaseY, targetBaseY, k);
    smoothFov = smoothFov === null ? targetFov : lerp(smoothFov, targetFov, k);
    smoothPadScale = smoothPadScale === null ? targetPadScale : lerp(smoothPadScale, targetPadScale, k);

    const cx = smoothCx;
    const standbyCy = height * 0.48;
    const standbyScale = Math.min(width, height) * 0.24;

    drawStandbyCore(cx, standbyCy, standbyScale, palette, pulse, 1 - activeMix);

    if (activeMix > 0.01) {
      const activeCy = smoothActiveCy;
      const baseY = smoothBaseY;
      const fov = smoothFov;
      const padScale = smoothPadScale;

      drawProjectorBase(cx, baseY, padScale, palette, pulse, activeMix);
      drawAmbientParticles(cx, baseY, padScale, palette, activeMix);
      drawBootIgnition(cx, activeCy, fov * 0.28, palette);
      const voiceStrength = clamp(Math.max(callMix, speakMix), 0, 1);
      const voiceLevel = clamp(st.audioLevel + (st.isListening ? 0.16 : 0), 0, 1);
      drawVoiceWaveRings(
        cx,
        activeCy,
        fov * 0.24,
        palette,
        voiceLevel,
        smoothBands,
        voiceStrength,
        activeMix * Math.max(0.25, sceneWeights.orb, voiceStrength),
      );
      drawOrbScene(cx, activeCy, fov, palette, pulse, activeMix * sceneWeights.orb, bootEase, bootSpinBoost);
      drawRevenueScene(cx, activeCy, fov, palette, activeMix * sceneWeights.revenue);
      drawGlobeScene(cx, activeCy, fov, palette, activeMix * sceneWeights.globe);
      drawServersScene(cx, activeCy, fov, palette, pulse, activeMix * sceneWeights.servers);
      drawAlertScene(cx, activeCy, fov, palette, activeMix * sceneWeights.alert);
    }

    rafId = requestAnimationFrame(frame);
  }

  return {
    start() {
      if (running) return;
      running = true;
      resize();
      lastTs = 0;
      lastDrawTs = 0;
      rafId = requestAnimationFrame(frame);
    },
    triggerBoot() {
      bootProgress = 0;
      bootActive = true;
    },
    setPerformanceMode(mode) {
      const next = ['eco', 'balanced', 'high'].includes(String(mode || '').toLowerCase())
        ? String(mode).toLowerCase()
        : 'balanced';
      if (next !== perfMode) {
        perfMode = next;
        resize();
      }
    },
    destroy() {
      running = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (resizeObserver) resizeObserver.disconnect();
      if (anchorObserver) anchorObserver.disconnect();
      if (bodyClassObserver) bodyClassObserver.disconnect();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    },
  };
}
