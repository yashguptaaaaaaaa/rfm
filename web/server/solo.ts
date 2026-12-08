/**
 * Solo mode: the host (Yash) runs jobs on the server's own muapi key from any
 * device, phone included, unlocked by one passcode (SOLO_PASSCODE env var).
 * No accounts, no wallets. Off entirely unless SOLO_PASSCODE is set.
 *
 *   GET  /api/solo?do=check            passcode ok? + muapi balance
 *   POST /api/solo?do=upload           { filename, size } -> direct upload target
 *   PUT  /api/solo?do=relay&name=...   small file bytes -> muapi storage (fallback)
 *   POST /api/solo?do=submit           { spec, mediaUrl } -> { requestId }
 *   GET  /api/solo?do=poll&id=...      -> muapi result
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { planJob, withMedia } from "../src/core/jobs.ts";
import { MuapiError, type Muapi } from "./muapi.ts";
import { body, fail, json, MAX_RELAY_BYTES, MAX_UPLOAD_BYTES, readSpec } from "./handlers.ts";

export interface SoloDeps {
  muapi: Muapi;
  /** From SOLO_PASSCODE. Empty or missing: solo mode is off. */
  passcode: string | undefined;
  /** Which media URLs a job may point at. Default: https only (the dev back end adds its localhost files). */
  allowMediaUrl?: (url: string) => boolean;
}

/** Short passcodes are too easy to guess from the internet: refuse to run with one. */
export const MIN_PASSCODE = 10;

const digest = (s: string): Buffer => createHash("sha256").update(s).digest();

export function passcodeOk(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

const MEDIA = /\.(jpe?g|png|webp|mp4|m4v|mov|webm)$/i;

function safeName(name: string): string {
  const ext = /\.([a-z0-9]{2,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "bin";
  const stem = name.replace(/\.[^.]*$/, "").replace(/[^a-z0-9_-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "media";
  return `${stem}-${Date.now().toString(36)}.${ext}`;
}

function muapiFail(err: unknown): Response {
  if (err instanceof MuapiError) {
    if (err.status === 401 || err.status === 403) return fail(502, "muapi rejected the server's key. Check MUAPI_KEY on Vercel.");
    if (err.status === 402 || /credit|balance|insufficient/i.test(err.message)) return fail(502, "Your muapi balance is too low for this run. Top up on muapi.ai.");
    if (err.status === 400 || err.status === 422) return fail(502, `The model couldn't use these settings: ${err.message}`);
    if (err.status === 429) return fail(502, "muapi says too many runs at once. Wait a moment and try again.");
    return fail(502, `muapi had a problem (${err.status}): ${err.message}`);
  }
  return fail(502, "Couldn't reach muapi. Try again in a moment.");
}

export async function handleSolo(req: Request, deps: SoloDeps): Promise<Response> {
  const expected = deps.passcode ?? "";
  if (expected.length < MIN_PASSCODE) return fail(503, "Solo mode isn't set up on this server.", "SOLO_OFF");
  const given = req.headers.get("x-rfm-pass") ?? "";
  if (!given || !passcodeOk(given, expected)) return fail(401, "Wrong passcode.", "PASSCODE");

  const url = new URL(req.url);
  const action = url.searchParams.get("do") ?? "";
  try {
    if (action === "check" && req.method === "GET") {
      const usd = await deps.muapi.balance().catch(() => null);
      return json(200, { ok: true, balanceUsd: usd });
    }

    if (action === "upload" && req.method === "POST") {
      const b = await body(req);
      const filename = typeof b?.filename === "string" ? b.filename : "";
      const size = typeof b?.size === "number" ? b.size : NaN;
      if (!filename || !Number.isFinite(size) || size <= 0) return fail(400, "Missing file details.");
      if (size > MAX_UPLOAD_BYTES) return fail(413, "That file is over 500 MB. Trim or compress it first.");
      if (!MEDIA.test(filename)) return fail(415, "Use JPG, PNG, WebP, MP4, MOV or WebM.");
      return json(200, await deps.muapi.uploadTarget(safeName(filename)));
    }

    if (action === "relay" && req.method === "PUT") {
      const name = url.searchParams.get("name") ?? "";
      if (!MEDIA.test(name)) return fail(415, "Use JPG, PNG, WebP, MP4, MOV or WebM.");
      if (Number(req.headers.get("content-length") ?? "0") > MAX_RELAY_BYTES) return fail(413, "Too big to relay.");
      const blob = await req.blob();
      if (blob.size === 0) return fail(400, "The file arrived empty.");
      if (blob.size > MAX_RELAY_BYTES) return fail(413, "Too big to relay.");
      return json(200, { fileUrl: await deps.muapi.uploadFile(safeName(name), blob) });
    }

    if (action === "submit" && req.method === "POST") {
      const b = await body(req);
      const spec = readSpec(b?.spec);
      if (!spec) return fail(400, "Missing or invalid job settings.");
      const mediaUrl = typeof b?.mediaUrl === "string" ? b.mediaUrl : "";
      const allowed = deps.allowMediaUrl ?? ((u: string) => /^https:\/\/[^\s]+$/.test(u));
      if (!allowed(mediaUrl)) return fail(400, "Upload the media first.");
      // The server re-plans from the spec: the browser never picks the model.
      const planned = planJob(spec);
      if ("error" in planned) return fail(400, planned.error);
      const { requestId } = await deps.muapi.submit(planned.plan.model, withMedia(planned.plan, mediaUrl));
      return json(202, { requestId });
    }

    if (action === "poll" && req.method === "GET") {
      const id = url.searchParams.get("id") ?? "";
      if (!/^[\w-]{1,100}$/.test(id)) return fail(400, "Bad run id.");
      const r = await deps.muapi.result(id);
      return json(200, { status: r.status, phase: r.phase, outputUrl: r.outputs[0] ?? null, error: r.error ?? null });
    }
  } catch (err) {
    return muapiFail(err);
  }
  return fail(404, "Unknown action.");
}
