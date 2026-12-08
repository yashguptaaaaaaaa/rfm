import { MODELS } from "../src/core/models.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  describeCamera,
  formatUsd,
  lumaDuration,
  moveForward,
  planJob,
  verticalStep,
  withMedia,
  type JobSpec,
} from "../src/core/jobs.ts";

const pose = (azimuth: number, elevation: number, roll = 0, distance = 1) => ({ azimuth, elevation, roll, distance });
const photo = (extra: Partial<JobSpec>): JobSpec => ({ kind: "expand-image", width: 1920, height: 1080, ...extra });
const clip = (extra: Partial<JobSpec>): JobSpec => ({ kind: "expand-video", width: 1920, height: 1080, duration: 6, ...extra });

test("photo expand: Ideogram with a supported ratio", () => {
  const r = planJob(photo({ ratioId: "9:16", centred: true }));
  assert.ok("plan" in r);
  assert.equal(r.plan.model, "ideogram-v3-reframe");
  assert.equal(r.plan.input.aspect_ratio, "9:16");
  assert.equal(r.plan.mediaField, "image_url");
  assert.equal(r.plan.estimate, 0.05);
  assert.equal(r.plan.reserve, 0.05);
  assert.deepEqual(r.plan.notes, []);
  assert.equal(r.plan.tag, "9x16");
});

test("photo expand: unsupported ratio, same ratio, off-centre and prompt notes", () => {
  assert.ok("error" in planJob(photo({ ratioId: "21:9" })));
  assert.ok("error" in planJob(photo({ ratioId: "16:9" })));
  const r = planJob(photo({ ratioId: "1:1", centred: false, prompt: "more sky" }));
  assert.ok("plan" in r);
  assert.equal(r.plan.notes.length, 2);
  assert.equal("prompt" in r.plan.input, false);
});

test("photo angle: maps orbit, height steps, closeness", () => {
  const r = planJob({ kind: "angle-image", width: 1920, height: 1080, pose: pose(32, 35) });
  assert.ok("plan" in r);
  assert.equal(r.plan.model, "face-expression-change");
  assert.equal(r.plan.input.rotate_right_left, -32); // flipped: their positive = left
  assert.equal(r.plan.input.vertical_angle, 1);
  assert.equal(r.plan.input.move_forward, 0);
  assert.equal(r.plan.input.aspect_ratio, "16:9");
  assert.equal(r.plan.mediaField, "images_list");
  assert.equal(r.plan.tag, "32r-35u");
  assert.match(r.plan.notes.join(" "), /coarse/);
});

test("photo angle: Qwen refuses views it can't reach; Nano Banana gets a strong prompt", () => {
  assert.ok("error" in planJob({ kind: "angle-image", width: 1000, height: 1000, pose: pose(-150, 0) }));
  assert.ok("error" in planJob({ kind: "angle-image", width: 1000, height: 1000, pose: pose(0, 80) }));
  const near = planJob({ kind: "angle-image", width: 1000, height: 1000, pose: pose(-60, 0, 0, 1.5) });
  assert.ok("plan" in near);
  assert.equal(near.plan.input.rotate_right_left, 60);
  assert.equal(near.plan.input.wide_angle_lens, true);
  assert.match(near.plan.notes.join(" "), /further away/);
  const top = planJob({ kind: "angle-image", width: 1000, height: 1000, pose: pose(20, 85), model: "nano-banana-2-edit" });
  assert.ok("plan" in top);
  assert.match(String(top.plan.input.prompt), /directly overhead.*no horizon or sky/);
});

test("photo angle: refuses when the camera hasn't moved", () => {
  assert.ok("error" in planJob({ kind: "angle-image", width: 1920, height: 1080, pose: pose(0, 0) }));
});

test("video expand: Luma duration covers the clip, reserve scales", () => {
  const r = planJob(clip({ ratioId: "9:16", duration: 6 }));
  assert.ok("plan" in r);
  assert.equal(r.plan.model, "luma-flash-reframe");
  assert.equal(r.plan.input.duration, 8);
  assert.equal(r.plan.estimate, 0.25);
  assert.equal(r.plan.reserve, 0.4);
  assert.equal(r.plan.mediaField, "video_url");
});

test("video expand: long clip note, unsupported ratio, unknown length", () => {
  const r = planJob(clip({ ratioId: "21:9", duration: 14 }));
  assert.ok("plan" in r);
  assert.equal(r.plan.input.duration, 10);
  assert.match(r.plan.notes[0] ?? "", /first 10 s/);
  assert.ok("error" in planJob(clip({ ratioId: "4:5" })));
  assert.ok("error" in planJob(clip({ ratioId: "9:16", duration: undefined })));
});

test("video angle: Aleph prompt carries the camera in words", () => {
  const r = planJob({ kind: "angle-video", width: 1920, height: 1080, duration: 4, pose: pose(32, 47), model: "runway-aleph-v2v" });
  assert.ok("plan" in r);
  assert.equal(r.plan.model, "runway-aleph-v2v");
  const p = String(r.plan.input.prompt);
  assert.match(p, /32 degrees to the right/);
  assert.match(p, /47 degrees above eye level/);
  assert.equal(r.plan.input.aspect_ratio, "16:9");
  assert.equal(r.plan.reserve, 1);
  assert.equal(r.plan.notes.length, 2);
});

test("describeCamera: top-down, behind, closer, dutch", () => {
  assert.match(describeCamera(pose(20, 90)), /directly overhead/);
  assert.match(describeCamera(pose(180, 0)), /directly behind/);
  assert.match(describeCamera(pose(0, 0, 0, 0.6)), /closer/);
  assert.match(describeCamera(pose(0, 0, -12)), /12 degrees counter-clockwise/);
});

test("helpers: verticalStep, moveForward, lumaDuration", () => {
  assert.deepEqual([verticalStep(47), verticalStep(10), verticalStep(-30)], [1, 0, -1]);
  assert.deepEqual([moveForward(1), moveForward(0.75), moveForward(0.5), moveForward(1.5)], [0, 5, 10, 0]);
  assert.deepEqual([lumaDuration(3), lumaDuration(5.2), lumaDuration(7), lumaDuration(9.9), lumaDuration(30)], [5, 5, 8, 10, 10]);
});

test("withMedia puts the URL where each model wants it", () => {
  const a = planJob({ kind: "angle-image", width: 100, height: 100, pose: pose(30, 0) });
  assert.ok("plan" in a);
  assert.deepEqual(withMedia(a.plan, "u").images_list, ["u"]);
  const v = planJob(clip({ ratioId: "1:1" }));
  assert.ok("plan" in v);
  assert.equal(withMedia(v.plan, "u").video_url, "u");
});

test("formatUsd", () => {
  assert.equal(formatUsd(0.04), "$0.04");
  assert.equal(formatUsd(0.004), "< $0.01");
  assert.equal(formatUsd(0), "$0.00");
});

test("every offered model plans a job, with the media field muapi expects", () => {
  for (const kind of Object.keys(MODELS) as (keyof typeof MODELS)[]) {
    for (const m of MODELS[kind]) {
      const video = kind.endsWith("video");
      const r = planJob({ kind, width: 1500, height: 1000, ratioId: "9:16", pose: pose(30, 0), model: m.id, ...(video ? { duration: 6 } : {}), ...(m.needsPreview ? { guideUrl: "https://x.test/p.jpg" } : {}) });
      assert.ok("plan" in r, `${kind} ${m.id}`);
      assert.equal(r.plan.model, m.id);
      assert.ok(r.plan.reserve >= r.plan.estimate && r.plan.estimate > 0);
      assert.equal(r.plan.mediaField, video ? "video_url" : m.id === "ideogram-v3-reframe" ? "image_url" : "images_list");
    }
  }
});

test("Kling needs a preview; a guide picture is only taken from an https URL", () => {
  const spec = { kind: "angle-video" as const, width: 1920, height: 1080, duration: 6, pose: pose(30, 0), model: "kling-o1-video-edit" };
  assert.ok("error" in planJob(spec));
  assert.ok("error" in planJob({ ...spec, guideUrl: "javascript:alert(1)" }));
  const ok = planJob({ ...spec, guideUrl: "https://x.test/p.jpg" });
  assert.ok("plan" in ok);
  assert.deepEqual(ok.plan.input.images_list, ["https://x.test/p.jpg"]);
});

test("Seedance is priced by resolution and length", () => {
  const r = planJob({ kind: "angle-video", width: 1920, height: 1080, duration: 10, pose: pose(30, 0), model: "seedance-2.5-video-edit", tier: "720p" });
  assert.ok("plan" in r);
  assert.equal(r.plan.estimate, 3.315);
  assert.equal(r.plan.input.duration, 10);
});

test("quality setting changes the price; unsupported ratios and unknown models are refused", () => {
  const hi = planJob(photo({ ratioId: "9:16", model: "nano-banana-2-edit", tier: "4k" }));
  assert.ok("plan" in hi);
  assert.equal(hi.plan.estimate, 0.12);
  assert.equal(hi.plan.input.resolution, "4k");
  assert.ok("error" in planJob(photo({ ratioId: "4:5" })));
  assert.ok("plan" in planJob(photo({ ratioId: "4:5", model: "nano-banana-2-edit" })));
  assert.ok("error" in planJob(photo({ ratioId: "9:16", model: "luma-flash-reframe" })));
});
