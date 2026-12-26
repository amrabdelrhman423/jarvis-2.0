import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp, lerp, rotateX, rotateY, rotateZ, project3D, latLonToSphere, greatCircleArc } from '../src/hologram/math3d.js';

test('clamp and lerp behave accurately', () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-3, 0, 10), 0);
  assert.equal(clamp(20, 0, 10), 10);
  assert.equal(lerp(10, 20, 0.25), 12.5);
});

test('rotations preserve vector length', () => {
  const p = { x: 1.2, y: -0.7, z: 0.9 };
  const origLen = Math.hypot(p.x, p.y, p.z);
  const rx = rotateX(p, 0.85);
  const ry = rotateY(rx, -1.3);
  const rz = rotateZ(ry, 0.44);
  const finalLen = Math.hypot(rz.x, rz.y, rz.z);
  assert.ok(Math.abs(origLen - finalLen) < 1e-9);
});

test('project3D scales closer points larger than distant points', () => {
  const near = project3D({ x: 1, y: 0, z: 1 }, 400, 300, 500, 4);
  const far = project3D({ x: 1, y: 0, z: -1 }, 400, 300, 500, 4);
  assert.ok(near.scale > far.scale);
  assert.ok(near.x > far.x);
});

test('latLonToSphere places points on requested sphere radius', () => {
  const radius = 1.75;
  const mumbai = latLonToSphere(19.07, 72.87, radius);
  const dist = Math.hypot(mumbai.x, mumbai.y, mumbai.z);
  assert.ok(Math.abs(dist - radius) < 1e-9);
});

test('greatCircleArc returns expected segment count and matches endpoints', () => {
  const arc = greatCircleArc(51.5, -0.12, 19.07, 72.87, 1.0, 20);
  assert.equal(arc.length, 21);
  const start = latLonToSphere(51.5, -0.12, 1.0);
  const end = latLonToSphere(19.07, 72.87, 1.0);
  assert.ok(Math.abs(arc[0].x - start.x) < 1e-6);
  assert.ok(Math.abs(arc[0].y - start.y) < 1e-6);
  assert.ok(Math.abs(arc[20].x - end.x) < 1e-6);
  assert.ok(Math.abs(arc[20].z - end.z) < 1e-6);
  // Midpoint lofts above sphere surface
  const midLen = Math.hypot(arc[10].x, arc[10].y, arc[10].z);
  assert.ok(midLen > 1.1);
});
