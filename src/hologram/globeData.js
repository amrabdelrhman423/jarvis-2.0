import { latLonToSphere } from './math3d.js';

export const CITY_HOTSPOTS = [
  { name: 'Mumbai', lat: 19.07, lon: 72.87, primary: true, weight: 1.0 },
  { name: 'Bengaluru', lat: 12.97, lon: 77.59, primary: false, weight: 0.7 },
  { name: 'London', lat: 51.5, lon: -0.12, primary: false, weight: 0.65 },
  { name: 'New York', lat: 40.71, lon: -74.0, primary: false, weight: 0.68 },
  { name: 'Singapore', lat: 1.35, lon: 103.82, primary: false, weight: 0.58 },
  { name: 'Tokyo', lat: 35.68, lon: 139.69, primary: false, weight: 0.56 },
  { name: 'Cairo', lat: 30.04, lon: 31.23, primary: false, weight: 0.54 },
];

export const TRAFFIC_ARCS = [
  { from: 'London', to: 'Mumbai' },
  { from: 'New York', to: 'London' },
  { from: 'New York', to: 'Mumbai' },
  { from: 'Cairo', to: 'Mumbai' },
  { from: 'Singapore', to: 'Mumbai' },
  { from: 'Tokyo', to: 'Singapore' },
  { from: 'Bengaluru', to: 'Mumbai' },
  { from: 'London', to: 'Cairo' },
];

// Compact stylized continent polygons in [lat, lon] degrees
const CONTINENT_BOXES = [
  // North America
  [58, 70, -162, -108, 0.9],
  [44, 60, -135, -62, 0.95],
  [30, 48, -124, -74, 1.0],
  [18, 32, -110, -82, 0.7],
  [8, 20, -90, -76, 0.55],
  // Greenland
  [61, 80, -54, -18, 0.75],
  // South America
  [2, 12, -78, -50, 0.85],
  [-18, 4, -76, -36, 0.95],
  [-36, -16, -72, -46, 0.8],
  [-54, -34, -74, -62, 0.65],
  // Europe
  [38, 56, -9, 36, 0.92],
  [54, 70, 5, 42, 0.85],
  // Africa
  [16, 36, -16, 36, 0.98],
  [-4, 18, -14, 48, 0.95],
  [-22, -2, 12, 42, 0.9],
  [-34, -20, 16, 32, 0.8],
  // Middle East
  [14, 38, 34, 60, 0.92],
  // India & South Asia
  [20, 34, 66, 92, 0.96],
  [8, 22, 71, 85, 0.98],
  // Russia & Northern Asia
  [50, 72, 40, 170, 0.9],
  // East & Southeast Asia
  [24, 52, 88, 134, 0.95],
  [10, 26, 94, 122, 0.85],
  [31, 44, 128, 144, 0.7],
  [-8, 6, 100, 142, 0.5],
  // Australia
  [-36, -14, 114, 152, 0.92],
];

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function isInLand(lat, lon) {
  for (let i = 0; i < CONTINENT_BOXES.length; i++) {
    const [minLat, maxLat, minLon, maxLon, density] = CONTINENT_BOXES[i];
    if (lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon) {
      // Soft elliptical edge falloff so continents look organic, not boxy
      const cLat = (minLat + maxLat) * 0.5;
      const cLon = (minLon + maxLon) * 0.5;
      const rLat = Math.max(1, (maxLat - minLat) * 0.56);
      const rLon = Math.max(1, (maxLon - minLon) * 0.56);
      const d = ((lat - cLat) / rLat) ** 2 + ((lon - cLon) / rLon) ** 2;
      if (d <= 1.0 + density * 0.12) {
        return true;
      }
    }
  }
  return false;
}

export function generateContinentDots(radius = 1) {
  const dots = [];
  const rand = seededRandom(20261225);

  for (let lat = -62; lat <= 78; lat += 4.5) {
    const cosLat = Math.max(0.22, Math.cos((lat * Math.PI) / 180));
    const lonStep = 5.2 / cosLat;
    for (let lon = -175; lon <= 178; lon += lonStep) {
      const jitterLat = lat + (rand() - 0.5) * 1.4;
      const jitterLon = lon + (rand() - 0.5) * 1.4;
      if (!isInLand(jitterLat, jitterLon)) continue;
      if (rand() < 0.14) continue;
      const pos = latLonToSphere(jitterLat, jitterLon, radius);
      const isIndia = jitterLat >= 8 && jitterLat <= 32 && jitterLon >= 68 && jitterLon <= 90;
      dots.push({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        highlight: isIndia,
        size: isIndia ? 1.45 : 0.95 + rand() * 0.45,
      });
    }
  }

  return dots;
}
