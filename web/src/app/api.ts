/**
 * The editor's side of our server (/api). The server holds the muapi key and
 * the wallets; the browser only ever sends a job spec and a file.
 */
import type { JobPlan, JobSpec } from "../core/jobs";
import { RunError, type Provider, type RunStatus } from "./provider";

export interface WalletEntryInfo {
  kind: "topup" | "run" | "adjust";
  amountPaise: number;
  balanceAfterPaise: number;
  note: string | null;
  at: string;
}

export interface MeInfo {
  email: string | null;
  isAdmin: boolean;
  balancePaise: number;
  heldPaise: number;
  /** Balance minus what's held for running jobs. */
  availablePaise: number;
  fxInrPerUsd: number;
  markupPct: number;
  minTopupPaise: number;
  maxTopupPaise: number;
  /** False until a payment gateway is connected (the dev back end allows test money). */
  canAddMoney: boolean;
  testMoney: boolean;
  entries: WalletEntryInfo[];
}

/** A server answer that wasn't OK, with its machine code if any (SIGN_IN, INSUFFICIENT_FUNDS...). */
export class ApiError extends RunError {
  readonly status: number;
  readonly code: string | undefined;
  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

type Token = () => Promise<string | null>;

async function call<T>(token: Token, path: string, init: RequestInit = {}): Promise<T> {
  const t = await token();
  if (!t) throw new ApiError(401, "Sign in to continue.", "SIGN_IN");
  const res = await fetch(path, {
    ...init,
    headers: { ...(init.body && typeof init.body === "string" ? { "Content-Type": "application/json" } : {}), ...init.headers, Authorization: `Bearer ${t}` },
  });
  const text = await res.text();
  let j: Record<string, unknown> = {};
  try {
    j = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = typeof j.error === "string" ? j.error : `The server said ${res.status}.`;
    throw new ApiError(res.status, msg, typeof j.code === "string" ? j.code : undefined);
  }
  return j as T;
}

export function fetchMe(token: Token): Promise<MeInfo> {
  return call<MeInfo>(token, "/api/me");
}

/** Add money. Only test money for now: production answers PAYMENTS_CLOSED. */
export function addMoney(token: Token, amountPaise: number): Promise<{ balancePaise: number }> {
  return call<{ balancePaise: number }>(token, "/api/wallet", { method: "POST", body: JSON.stringify({ amountPaise }) });
}

interface UploadTarget {
  method: "PUT" | "POST";
  url: string;
  fields?: Record<string, string>;
  fileUrl: string;
}

/** Files up to this size can go through our server if the direct upload is blocked. */
const RELAY_LIMIT = 4 * 1024 * 1024;

async function uploadDirect(t: UploadTarget, file: File, signal: AbortSignal): Promise<void> {
  let res: Response;
  if (t.method === "POST") {
    const form = new FormData();
    for (const [k, v] of Object.entries(t.fields ?? {})) form.append(k, v);
    form.append("file", file);
    res = await fetch(t.url, { method: "POST", body: form, signal });
  } else {
    res = await fetch(t.url, { method: "PUT", body: file, signal });
  }
  if (!res.ok) throw new RunError(`Upload failed (${res.status}).`);
}

async function upload(token: Token, file: File, signal: AbortSignal): Promise<string> {
  const target = await call<UploadTarget>(token, "/api/upload", {
    method: "POST",
    body: JSON.stringify({ filename: file.name, size: file.size }),
    signal,
  });
  try {
    await uploadDirect(target, file, signal);
    return target.fileUrl;
  } catch (err) {
    if (signal.aborted) throw err;
    // The storage may not accept uploads straight from browsers; small files can go through us.
    if (file.size > RELAY_LIMIT) {
      throw new RunError("Couldn't upload the file to the model service. Try a smaller file, or tell the host.");
    }
    const r = await call<{ fileUrl: string }>(token, `/api/upload?relay=1&name=${encodeURIComponent(file.name)}`, {
      method: "PUT",
      body: file,
      headers: { "Content-Type": file.type || "application/octet-stream" },
      signal,
    });
    return r.fileUrl;
  }
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const t = window.setTimeout(res, ms);
    signal.addEventListener("abort", () => {
      window.clearTimeout(t);
      rej(new DOMException("Cancelled", "AbortError"));
    });
  });
}

const QUEUED = new Set(["queued", "pending", "starting", "submitted"]);

/** How long to give a run before we stop watching (videos can be slow). */
const GIVE_UP_MS = 20 * 60 * 1000;

export function hostedProvider(token: Token, onSpent: () => void): Provider {
  return {
    name: "re-frame",
    async run(job: { plan: JobPlan; spec: JobSpec }, file: File, onStatus: (s: RunStatus) => void, signal: AbortSignal) {
      onStatus({ phase: "uploading" });
      const mediaUrl = await upload(token, file, signal);
      onStatus({ phase: "queued" });
      const sub = await call<{ runId: string }>(token, "/api/jobs", {
        method: "POST",
        body: JSON.stringify({ spec: job.spec, mediaUrl }),
        signal,
      });
      onSpent(); // money is now held; refresh the balance shown
      const isVideo = job.plan.kind.endsWith("video");
      const started = Date.now();
      try {
        for (;;) {
          await wait(isVideo ? 5000 : 2500, signal);
          const r = await call<{ status: string; phase?: string; outputUrl?: string | null; error?: string | null }>(
            token,
            `/api/jobs?run=${encodeURIComponent(sub.runId)}`,
            { signal },
          );
          if (r.status === "completed" && r.outputUrl) return { url: r.outputUrl, kind: isVideo ? "video" : "image" };
          if (r.status === "failed") throw new RunError(r.error ?? "The model couldn't finish this one.");
          onStatus({ phase: QUEUED.has(r.phase ?? "") ? "queued" : "running" });
          if (Date.now() - started > GIVE_UP_MS) {
            throw new RunError("This is taking unusually long. It may still finish; check back in a while.");
          }
        }
      } finally {
        onSpent();
      }
    },
  };
}
