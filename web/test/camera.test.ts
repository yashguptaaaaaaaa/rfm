import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ORIGINAL,
  PRESETS,
  cameraPosition,
  clampPose,
  describePose,
  moveAngle,
  moveSize,
  wrapAzimuth,
} from "../src/core/camera.ts";

const pose = (azimuth: number, elevation: number, roll = 0, distance = 1) => ({ azimuth, elevation, roll, distance });
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test("wrapAzimuth keeps (-180, 180]", () => {
  assert.equal(wrapAzimuth(190), -170);
  assert.equal(wrapAzimuth(-190), 170);
  assert.equal(wrapAzimuth(180), 180);
  assert.equal(wrapAzimuth(-180), 180);
  assert.equal(wrapAzimuth(720), 0);
});

test("clampPose bounds every field", () => {
  assert.deepEqual(clampPose(pose(270, 120, -90, 5)), pose(-90, 90, -45, 2));
});

test("camera position: front, right side, top down", () => {
  const [x0, y0, z0] = cameraPosition(ORIGINAL, 2);
  close(x0, 0); close(y0, 0); close(z0, 2);
  const [x1, , z1] = cameraPosition(pose(90, 0), 1);
  close(x1, 1); close(z1, 0);
  const [, y2] = cameraPosition(pose(0, 90), 1);
  close(y2, 1);
});

test("moveAngle is the angle between lines of sight", () => {
  close(moveAngle(ORIGINAL), 0);
  close(moveAngle(pose(90, 0)), 90);
  close(moveAngle(pose(0, 47)), 47, 1e-6);
  close(moveAngle(pose(180, 0)), 180);
});

test("moveSize classes", () => {
  assert.equal(moveSize(ORIGINAL), "none");
  assert.equal(moveSize(pose(10, 5)), "small");
  assert.equal(moveSize(pose(32, 20)), "medium");
  assert.equal(moveSize(pose(0, 90)), "large");
  assert.equal(moveSize(pose(0, 0, 15)), "small"); // a tilt alone is cheap
});

test("describePose in plain words", () => {
  assert.equal(describePose(ORIGINAL), "front · eye level");
  assert.equal(describePose(pose(32, 47)), "32° right · 47° above");
  assert.equal(describePose(pose(-90, -10)), "90° left · 10° below");
  assert.equal(describePose(pose(40, 90)), "straight down");
  assert.equal(describePose(pose(0, 0, -12, 0.5)), "front · eye level · tilt -12° · 0.50× distance");
});

test("presets are unique and within limits", () => {
  const ids = new Set(PRESETS.map((p) => p.id));
  assert.equal(ids.size, PRESETS.length);
  for (const p of PRESETS) assert.deepEqual(clampPose(p.pose), p.pose);
});
