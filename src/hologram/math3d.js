/**
 * Pure 3D math utilities for the zero-dependency holographic projection engine.
 */

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function rotateX(p, angleRad) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: p.x,
    y: p.y * c - p.z * s,
    z: p.y * s + p.z * c,
  };
}

export function rotateY(p, angleRad) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: p.x * c + p.z * s,
    y: p.y,
    z: -p.x * s + p.z * c,
  };
}

export function rotateZ(p, angleRad) {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  return {
    x: p.x * c - p.y * s,
    y: p.x * s + p.y * c,
    z: p.z,
  };
}

export function project3D(p, cx, cy, fov = 560, camZ = 4.2) {
  const denom = Math.max(0.25, camZ - p.z);
  const scale = fov / denom;
  return {
    x: cx + p.x * scale,
    y: cy - p.y * scale,
    z: p.z,
    scale,
  };
}

export function latLonToSphere(latDeg, lonDeg, radius = 1) {
  const lat = (latDeg * Math.PI) / 180;
  const lon = (lonDeg * Math.PI) / 180;
  const cosLat = Math.cos(lat);
  return {
    x: radius * cosLat * Math.sin(lon),
    y: radius * Math.sin(lat),
    z: radius * cosLat * Math.cos(lon),
  };
}

export function greatCircleArc(lat1, lon1, lat2, lon2, radius = 1, segments = 24) {
  const a = latLonToSphere(lat1, lon1, 1);
  const b = latLonToSphere(lat2, lon2, 1);
  const dot = clamp(a.x * b.x + a.y * b.y + a.z * b.z, -1, 1);
  const omega = Math.acos(dot);
  const sinOmega = Math.sin(omega);

  const points = [];
  const count = Math.max(1, segments);

  for (let i = 0; i <= count; i++) {
    const t = i / count;
    let x;
    let y;
    let z;

    if (sinOmega < 1e-4) {
      x = lerp(a.x, b.x, t);
      y = lerp(a.y, b.y, t);
      z = lerp(a.z, b.z, t);
      const len = Math.hypot(x, y, z) || 1;
      x /= len;
      y /= len;
      z /= len;
    } else {
      const w1 = Math.sin((1 - t) * omega) / sinOmega;
      const w2 = Math.sin(t * omega) / sinOmega;
      x = a.x * w1 + b.x * w2;
      y = a.y * w1 + b.y * w2;
      z = a.z * w1 + b.z * w2;
    }

    const loft = 1 + Math.sin(Math.PI * t) * Math.min(0.42, 0.14 + omega * 0.12);
    const r = radius * loft;
    points.push({ x: x * r, y: y * r, z: z * r });
  }

  return points;
}
