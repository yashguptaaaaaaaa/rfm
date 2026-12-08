/**
 * Local back end for `vite --mode devapi` ONLY (never in a build).
 * Runs the real server handlers and the real money rules (PGlite), with a fake
 * sign-in (any email; token "dev:<email>") and a fake muapi that echoes the
 * uploaded file back after a few seconds and charges the list price.
 * Lets the whole sign-in -> add test money -> upload -> Send -> charge flow be checked with no
 * accounts and no spending.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import type { PGlite } from "@electric-sql/pglite";
import { freshDb, pgLedger } from "./pg.ts";
import { handleMe, handlePoll, handleSubmit, handleUpload, handleUploadRelay, handleWallet, type Deps } from "../server/handlers.ts";
import { handleAdminGet, handleAdminPost } from "../server/admin.ts";
import { handleSolo } from "../server/solo.ts";

/** `vite --mode devsolo`: the passcode that unlocks the editor (dev only, fake muapi). */
export const DEV_SOLO_PASSCODE = "dev-passcode";

/** Sign in with this email on the dev back end to see the admin page. */
export const DEV_ADMIN = "admin@dev.test";
import type { Muapi, MuResult } from "../server/muapi.ts";
import { MODELS } from "../src/core/models.ts";

const PRICE_BY_MODEL: Record<string, number> = Object.fromEntries(Object.values(MODELS).flat().map((m) => [m.id, m.usd]));

/** Stable fake user id per email. */
function uuidFor(email: string): string {
  const h = createHash("sha256").update(email).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((res, rej) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => res(Buffer.concat(chunks)));
    req.on("error", rej);
  });
}

async function toRequest(req: IncomingMessage, origin: string): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : await readBody(req);
  return new Request(new URL(req.url ?? "/", origin), { method: req.method, headers, ...(body ? { body: new Uint8Array(body) } : {}) });
}

async function send(res: ServerResponse, r: Response): Promise<void> {
  res.statusCode = r.status;
  r.headers.forEach((v, k) => res.setHeader(k, v));
  res.end(Buffer.from(await r.arrayBuffer()));
}

export function devApi(): Plugin {
  let db: PGlite | null = null;
  let deps: Deps | null = null;
  const files = new Map<string, { type: string; data: Buffer }>();
  const jobs = new Map<string, { model: string; input: Record<string, unknown>; at: number; charged?: boolean }>();
  let origin = "http://localhost:5189";
  /** The fake muapi wallet, so the admin page has a balance to compare. */
  let wallet = 50;

  function fakeMuapi(): Muapi {
    return {
      async uploadTarget(filename) {
        return { method: "PUT", url: `${origin}/__dev/upload/${filename}`, fileUrl: `${origin}/__dev/files/${filename}` };
      },
      async uploadFile(filename, blob) {
        files.set(filename, { type: blob.type || "application/octet-stream", data: Buffer.from(await blob.arrayBuffer()) });
        return `${origin}/__dev/files/${filename}`;
      },
      async submit(model, input) {
        const id = `dev-${jobs.size + 1}-${Date.now().toString(36)}`;
        jobs.set(id, { model, input, at: Date.now() });
        return { requestId: id };
      },
      async result(id): Promise<MuResult> {
        const j = jobs.get(id);
        if (!j) return { status: "failed", phase: "failed", outputs: [], error: "unknown request" };
        const isVideo = typeof j.input.video_url === "string";
        const elapsed = Date.now() - j.at;
        if (elapsed < 1500) return { status: "pending", phase: "queued", outputs: [] };
        if (elapsed < (isVideo ? 6000 : 4000)) return { status: "pending", phase: "processing", outputs: [] };
        const media = (j.input.image_url ?? (j.input.images_list as string[] | undefined)?.[0] ?? j.input.video_url) as string;
        const cost = PRICE_BY_MODEL[j.model] ?? 0.1;
        if (!j.charged) {
          wallet -= cost;
          j.charged = true;
        }
        return { status: "completed", phase: "completed", outputs: [media], costUsd: cost, refunded: false };
      },
      async balance() {
        return Math.round(wallet * 100) / 100;
      },
    };
  }

  async function ready(): Promise<Deps> {
    if (deps) return deps;
    db = await freshDb();
    const database = db;
    const known = new Set<string>();
    deps = {
      muapi: fakeMuapi(),
      ledger: pgLedger(database),
      allowMediaUrl: (url) => /^https:\/\/\S+$/.test(url) || url.startsWith(`${origin}/__dev/files/`),
      adminEmails: [DEV_ADMIN],
      testTopups: true,
      auth: {
        async user(token) {
          if (!token.startsWith("dev:")) return null;
          const email = token.slice(4);
          const id = uuidFor(email);
          if (!known.has(id)) {
            // First time we see this email: "sign up" (the trigger makes the profile).
            try {
              await database.query("insert into auth.users (id, email) values ($1, $2) on conflict do nothing", [id, email]);
            } catch (err) {
              // Like real Supabase: with sign-ups closed, a new email simply doesn't get an account.
              if (String(err).includes("SIGNUPS_CLOSED")) return null;
              throw err;
            }
            known.add(id);
          }
          return { id, email };
        },
      },
    };
    return deps;
  }

  return {
    name: "reframe-dev-api",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? "";
        const host = req.headers.host;
        if (host) origin = `http://${host}`;
        try {
          if (url.startsWith("/__dev/upload/") && req.method === "PUT") {
            const name = decodeURIComponent(url.slice("/__dev/upload/".length).split("?")[0] ?? "");
            files.set(name, { type: req.headers["content-type"] ?? "application/octet-stream", data: await readBody(req) });
            res.statusCode = 200;
            res.end();
            return;
          }
          if (url.startsWith("/__dev/files/") && req.method === "GET") {
            const f = files.get(decodeURIComponent(url.slice("/__dev/files/".length).split("?")[0] ?? ""));
            if (!f) {
              res.statusCode = 404;
              res.end();
              return;
            }
            res.setHeader("Content-Type", f.type);
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.end(f.data);
            return;
          }
          const path = url.split("?")[0];
          if (path !== "/api/me" && path !== "/api/upload" && path !== "/api/jobs" && path !== "/api/admin" && path !== "/api/wallet" && path !== "/api/solo") return next();
          const d = await ready();
          const request = await toRequest(req, origin);
          let r: Response;
          if (path === "/api/solo") r = await handleSolo(request, { muapi: d.muapi, passcode: DEV_SOLO_PASSCODE, ...(d.allowMediaUrl ? { allowMediaUrl: d.allowMediaUrl } : {}) });
          else if (path === "/api/admin") r = req.method === "POST" ? await handleAdminPost(request, d) : await handleAdminGet(request, d);
          else if (path === "/api/wallet") r = await handleWallet(request, d);
          else if (path === "/api/me") r = await handleMe(request, d);
          else if (path === "/api/upload") r = req.method === "PUT" ? await handleUploadRelay(request, d) : await handleUpload(request, d);
          else r = req.method === "POST" ? await handleSubmit(request, d) : await handlePoll(request, d);
          await send(res, r);
        } catch (err) {
          server.config.logger.error(`[dev api] ${err instanceof Error ? err.stack : String(err)}`);
          res.statusCode = 500;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Dev back end crashed; see the terminal." }));
        }
      });
    },
  };
}
