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
  let activeMix = store.getState().mode === 'active' ? 1 : 0;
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

  function drawOrbScene(cx, cy, fov, palette, pulse, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    const sphereScale = fov * (0.21 + pulse * 0.015);

    // Core inner volumetric glow
    const glow = ctx.createRadialGradient(cx, cy, 4, cx, cy, sphereScale * 1.45);
    glow.addColorStop(0, 'rgba(235, 255, 245, 0.95)');
    glow.addColorStop(0.28, rgba(palette.bright, 0.72));
    glow.addColorStop(0.58, rgba(palette.primary, 0.22));
    glow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(cx, cy, sphereScale * 1.45, 0, Math.PI * 2);
    ctx.fill();

    // Subtle 3D wireframe sphere
    ctx.strokeStyle = rgba(palette.primary, 0.24);
    ctx.lineWidth = 0.9;
    const radius = 0.72 + pulse * 0.06;
    for (let lat = -60; lat <= 60; lat += 30) {
      ctx.beginPath();
      for (let lon = 0; lon <= 360; lon += 12) {
        let p = latLonToSphere(lat, lon, radius);
        p = rotateY(p, time * 0.3 + yawOffset);
        p = rotateX(p, 0.28 + pitchOffset);
        const s = project3D(p, cx, cy, fov, 4.1);
        if (lon === 0) ctx.moveTo(s.x, s.y);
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
      const r = orb.radius + pulse * 0.08;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * Math.PI * 2;
        let p = { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
        p = rotateX(p, orb.rx + time * 0.14 * (idx % 2 === 0 ? 1 : -1));
        p = rotateZ(p, orb.rz);
        p = rotateY(p, time * orb.speed + yawOffset);
        p = rotateX(p, pitchOffset);
        const s = project3D(p, cx, cy, fov, 4.1);
        if (i === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      }
      ctx.strokeStyle = rgba(idx === 0 ? palette.bright : palette.primary, 0.8 - idx * 0.14);
      ctx.lineWidth = orb.width;
      ctx.shadowColor = rgba(palette.primary, 0.8);
      ctx.shadowBlur = shadow(12);
      ctx.stroke();

      // Orbiting energy nodes
      for (let n = 0; n < 2; n++) {
        const a = time * (1.5 + idx * 0.3) + n * Math.PI;
        let p = { x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r };
        p = rotateX(p, orb.rx + time * 0.14 * (idx % 2 === 0 ? 1 : -1));
        p = rotateZ(p, orb.rz);
        p = rotateY(p, time * orb.speed + yawOffset);
        p = rotateX(p, pitchOffset);
        const s = project3D(p, cx, cy, fov, 4.1);
        ctx.fillStyle = rgba(palette.bright, 0.95);
        ctx.beginPath();
        ctx.arc(s.x, s.y, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
    });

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

  function drawVoiceWaveRings(cx, cy, radiusBase, palette, level, alpha) {
    if (alpha <= 0.02) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    for (let i = 0; i < 3; i++) {
      const phase = (time * (0.95 + level * 0.65) + i * 0.333) % 1;
      const r = radiusBase * (0.68 + phase * (0.85 + level * 0.45));
      const a = (1 - phase) * (0.28 + level * 0.62);
      ctx.strokeStyle = rgba(palette.bright, a);
      ctx.lineWidth = 1.4 + level * 1.8;
      ctx.shadowColor = rgba(palette.primary, 0.85);
      ctx.shadowBlur = shadow(12);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Equalizer radial ticks around the orb during live voice
    const bars = 36;
    const innerR = radiusBase * 0.78;
    ctx.strokeStyle = rgba(palette.bright, 0.35 + level * 0.55);
    ctx.lineWidth = 1.6;
    for (let i = 0; i < bars; i++) {
      const a = (i / bars) * Math.PI * 2 + time * 0.25;
      const wave = 0.25 + 0.75 * Math.abs(Math.sin(time * 8 + i * 0.7) * Math.cos(time * 3.2 - i * 0.35));
      const len = radiusBase * (0.04 + level * 0.22 * wave);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * innerR, cy + Math.sin(a) * innerR);
      ctx.lineTo(cx + Math.cos(a) * (innerR + len), cy + Math.sin(a) * (innerR + len));
      ctx.stroke();
    }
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
      Math.abs((st.theme === 'alert' ? 1 : 0) - alertMix) > 0.02 ||
      Math.abs((st.isListening && st.theme !== 'alert' ? 1 : 0) - callMix) > 0.02 ||
      Math.abs((st.mode === 'active' ? 1 : 0) - activeMix) > 0.02 ||
      Math.abs(1 - (sceneWeights[st.scene] || 0)) > 0.02;
    const isInteractive = isDragging || st.isListening || st.isSpeaking || isTransitioning;
    const minFrameMs =
      perfMode === 'high' ? 0 : perfMode === 'eco' ? 33 : isInteractive ? 0 : 33;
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
    const targetActive = st.mode === 'active' ? 1 : 0;

    alertMix = lerp(alertMix, targetAlert, Math.min(1, dt * 4.5));
    callMix = lerp(callMix, targetCall, Math.min(1, dt * 5.2));
    activeMix = lerp(activeMix, targetActive, Math.min(1, dt * 4.2));
    yawOffset = lerp(yawOffset, targetYaw, Math.min(1, dt * 5.0));
    pitchOffset = lerp(pitchOffset, targetPitch, Math.min(1, dt * 5.0));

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
      const voiceRingAlpha = activeMix * Math.max(callMix, st.isSpeaking ? 0.72 : 0);
      drawVoiceWaveRings(cx, activeCy, fov * 0.24, palette, clamp(st.audioLevel + (st.isListening ? 0.18 : 0), 0, 1), voiceRingAlpha);
      drawOrbScene(cx, activeCy, fov, palette, pulse, activeMix * sceneWeights.orb);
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
