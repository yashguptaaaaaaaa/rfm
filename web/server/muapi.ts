/**
 * muapi.ai client, server side only: the host's key never reaches a browser.
 * Submit-then-poll: POST /{model} returns request_id; GET
 * /predictions/{id}/result until completed or failed. Results carry the real
 * cost, which is what the ledger records.
 */

export const MUAPI_BASE = "https://api.muapi.ai/api/v1";

export type MuStatus = "pending" | "completed" | "failed";

export interface MuResult {
  status: MuStatus;
  /** muapi's own word: queued / processing / ... - for progress text. */
  phase: string;
  outputs: string[];
  costUsd?: number;
  refunded?: boolean;
  error?: string;
}

/** Where the browser should send the file, and the URL to give the model afterwards. */
export interface UploadTarget {
  method: "PUT" | "POST";
  url: string;
  /** Form fields for a presigned POST, sent before the file. */
  fields?: Record<string, string>;
  fileUrl: string;
}

export interface Muapi {
  submit(model: string, input: Record<string, unknown>): Promise<{ requestId: string }>;
  result(requestId: string): Promise<MuResult>;
  uploadTarget(filename: string): Promise<UploadTarget>;
  /** Small files only: send the bytes through us to muapi's storage. */
  uploadFile(filename: string, file: Blob): Promise<string>;
  /** The host's wallet in dollars, or null if muapi's answer isn't recognised. */
  balance(): Promise<number | null>;
}

/** muapi doesn't document the balance response; accept the likely shapes. UNVERIFIED. */
export function normaliseBalance(raw: unknown): number | null {
  const pick = (o: unknown): number | null => {
    if (!o || typeof o !== "object") return null;
    const r = o as Record<string, unknown>;
    for (const k of ["balance", "credits", "credit_balance", "available", "amount", "balance_usd", "amount_usd"]) {
      const v = r[k];
      const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
      if (Number.isFinite(n)) return n;
    }
    for (const k of ["data", "wallet", "account"]) {
      const inner = pick(r[k]);
      if (inner !== null) return inner;
    }
    return null;
  };
  return typeof raw === "number" ? raw : pick(raw);
}

export class MuapiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Fetch = typeof fetch;

async function readError(res: Response): Promise<string> {
  return errorFrom(await res.text().catch(() => ""), res.status);
}

/** A failed run that muapi sent back as an HTTP error ({ detail: { status: "failed", error } }), or null. */
function failedRun(text: string): MuResult | null {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const inner = (typeof j.detail === "object" && j.detail ? j.detail : j) as Record<string, unknown>;
    return typeof inner.status === "string" && FAILED.has(inner.status.toLowerCase()) ? normaliseResult(inner) : null;
  } catch {
    return null;
  }
}

/** muapi's own failure text, said plainly where we recognise it. */
export function plainError(raw: string): string {
  if (/timed? ?out|timeout|connection/i.test(raw)) {
    return "muapi lost the connection to the model and the run failed. This is on muapi's side; nothing came back. Try again in a minute.";
  }
  return raw;
}

function errorFrom(text: string, status: number): string {
  try {
    const j = JSON.parse(text) as { detail?: unknown; message?: unknown; error?: unknown };
    const d = j.detail ?? j.message ?? j.error;
    if (typeof d === "string") return d;
    if (d) return JSON.stringify(d).slice(0, 300);
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300) || `HTTP ${status}`;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v ? v : undefined;
}

/**
 * muapi doesn't document get_upload_url's response, so accept the common shapes:
 * a PUT URL plus a public URL, or an S3 presigned POST ({ url, fields }).
 * UNVERIFIED until the first real call.
 */
export function normaliseUploadTarget(raw: unknown): UploadTarget {
  const r = (raw ?? {}) as Record<string, unknown>;
  const inner = (typeof r.data === "object" && r.data ? r.data : r) as Record<string, unknown>;
  const presigned = (typeof inner.presigned === "object" && inner.presigned ? inner.presigned : inner) as Record<string, unknown>;
  const fields = presigned.fields && typeof presigned.fields === "object" ? (presigned.fields as Record<string, string>) : undefined;
  const uploadUrl = str(inner.upload_url) ?? str(inner.presigned_url) ?? str(inner.signed_url) ?? str(presigned.url) ?? str(inner.url);
  const fileUrl =
    str(inner.file_url) ?? str(inner.public_url) ?? str(inner.cdn_url) ?? str(inner.final_url) ?? str(inner.media_url) ?? str(inner.asset_url);
  if (!uploadUrl || !fileUrl) {
    throw new MuapiError(502, `Unrecognised upload response (keys: ${Object.keys(inner).join(", ") || "none"}).`);
  }
  return { method: fields ? "POST" : "PUT", url: uploadUrl, ...(fields ? { fields } : {}), fileUrl };
}

const PENDING = new Set(["queued", "pending", "processing", "running", "in_progress", "starting", "submitted"]);
const FAILED = new Set(["failed", "cancelled", "canceled", "error"]);

export function normaliseResult(raw: unknown): MuResult {
  const r = (raw ?? {}) as Record<string, unknown>;
  const phase = String(r.status ?? "pending").toLowerCase();
  const outputs = Array.isArray(r.outputs) ? r.outputs.filter((x): x is string => typeof x === "string") : [];
  const cost = (r.cost ?? {}) as Record<string, unknown>;
  const costUsd = typeof cost.amount_usd === "number" ? cost.amount_usd : undefined;
  const refunded = typeof cost.refunded === "boolean" ? cost.refunded : undefined;
  const said = str(r.error) ?? str(r.message) ?? str(r.detail);
  const error = said === undefined ? undefined : plainError(said);
  let status: MuStatus = "pending";
  if (phase === "completed" || phase === "succeeded" || phase === "success") status = outputs.length ? "completed" : "failed";
  else if (FAILED.has(phase)) status = "failed";
  else if (!PENDING.has(phase)) status = "pending";
  return {
    status,
    phase,
    outputs,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(refunded !== undefined ? { refunded } : {}),
    ...(status === "failed" ? { error: error ?? (outputs.length ? undefined : "The model returned no file.") } : {}),
  };
}

export function createMuapi(key: string, fetchImpl: Fetch = fetch, base = MUAPI_BASE): Muapi {
  const headers = { "x-api-key": key, "Content-Type": "application/json" };
  return {
    async submit(model, input) {
      if (!/^[a-z0-9][a-z0-9.-]*$/i.test(model)) throw new MuapiError(400, "Bad model id.");
      const res = await fetchImpl(`${base}/${model}`, { method: "POST", headers, body: JSON.stringify(input) });
      if (!res.ok) throw new MuapiError(res.status, await readError(res));
      const j = (await res.json()) as { request_id?: unknown; id?: unknown };
      const requestId = str(j.request_id) ?? str(j.id);
      if (!requestId) throw new MuapiError(502, "muapi accepted the job but returned no request id.");
      return { requestId };
    },
    async result(requestId) {
      const res = await fetchImpl(`${base}/predictions/${encodeURIComponent(requestId)}/result`, { headers });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        const failed = failedRun(text);
        if (failed) return failed;
        throw new MuapiError(res.status, errorFrom(text, res.status));
      }
      return normaliseResult(await res.json());
    },
    async uploadTarget(filename) {
      const res = await fetchImpl(`${base}/get_upload_url?filename=${encodeURIComponent(filename)}`, { headers });
      if (!res.ok) throw new MuapiError(res.status, await readError(res));
      return normaliseUploadTarget(await res.json());
    },
    async uploadFile(filename, file) {
      const form = new FormData();
      form.append("file", file, filename);
      // No Content-Type header: fetch sets the multipart boundary itself.
      const res = await fetchImpl(`${base}/upload_file`, { method: "POST", headers: { "x-api-key": key }, body: form });
      if (!res.ok) throw new MuapiError(res.status, await readError(res));
      const j = (await res.json()) as Record<string, unknown>;
      const url = str(j.url) ?? str(j.file_url) ?? str((j.data as Record<string, unknown> | undefined)?.url);
      if (!url) throw new MuapiError(502, "muapi stored the file but returned no URL.");
      return url;
    },
    async balance() {
      const res = await fetchImpl(`${base}/account/balance`, { headers });
      if (!res.ok) throw new MuapiError(res.status, await readError(res));
      return normaliseBalance(await res.json());
    },
  };
}
