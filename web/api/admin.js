// GENERATED from server/routes/admin.ts by scripts/build-api.mjs - do not edit.
// server/muapi.ts
/**
* muapi.ai client, server side only: the host's key never reaches a browser.
* Submit-then-poll: POST /{model} returns request_id; GET
* /predictions/{id}/result until completed or failed. Results carry the real
* cost, which is what the ledger records.
*/
const MUAPI_BASE = "https://api.muapi.ai/api/v1";
/** muapi doesn't document the balance response; accept the likely shapes. UNVERIFIED. */
function normaliseBalance(raw) {
	const pick = (o) => {
		if (!o || typeof o !== "object") return null;
		const r = o;
		for (const k of [
			"balance",
			"credits",
			"credit_balance",
			"available",
			"amount",
			"balance_usd",
			"amount_usd"
		]) {
			const v = r[k];
			const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
			if (Number.isFinite(n)) return n;
		}
		for (const k of [
			"data",
			"wallet",
			"account"
		]) {
			const inner = pick(r[k]);
			if (inner !== null) return inner;
		}
		return null;
	};
	return typeof raw === "number" ? raw : pick(raw);
}
var MuapiError = class extends Error {
	status;
	constructor(status, message) {
		super(message);
		this.status = status;
	}
};
async function readError(res) {
	return errorFrom(await res.text().catch(() => ""), res.status);
}
/** A failed run that muapi sent back as an HTTP error ({ detail: { status: "failed", error } }), or null. */
function failedRun(text) {
	try {
		const j = JSON.parse(text);
		const inner = typeof j.detail === "object" && j.detail ? j.detail : j;
		return typeof inner.status === "string" && FAILED.has(inner.status.toLowerCase()) ? normaliseResult(inner) : null;
	} catch {
		return null;
	}
}
/** muapi's own failure text, said plainly where we recognise it. */
function plainError(raw) {
	if (/timed? ?out|timeout|connection/i.test(raw)) return "muapi lost the connection to the model and the run failed. This is on muapi's side; nothing came back. Try again in a minute.";
	return raw;
}
function errorFrom(text, status) {
	try {
		const j = JSON.parse(text);
		const d = j.detail ?? j.message ?? j.error;
		if (typeof d === "string") return d;
		if (d) return JSON.stringify(d).slice(0, 300);
	} catch {}
	return text.slice(0, 300) || `HTTP ${status}`;
}
function str(v) {
	return typeof v === "string" && v ? v : void 0;
}
/**
* muapi doesn't document get_upload_url's response, so accept the common shapes:
* a PUT URL plus a public URL, or an S3 presigned POST ({ url, fields }).
* UNVERIFIED until the first real call.
*/
function normaliseUploadTarget(raw) {
	const r = raw ?? {};
	const inner = typeof r.data === "object" && r.data ? r.data : r;
	const presigned = typeof inner.presigned === "object" && inner.presigned ? inner.presigned : inner;
	const fields = presigned.fields && typeof presigned.fields === "object" ? presigned.fields : void 0;
	const uploadUrl = str(inner.upload_url) ?? str(inner.presigned_url) ?? str(inner.signed_url) ?? str(presigned.url) ?? str(inner.url);
	const fileUrl = str(inner.file_url) ?? str(inner.public_url) ?? str(inner.cdn_url) ?? str(inner.final_url) ?? str(inner.media_url) ?? str(inner.asset_url);
	if (!uploadUrl || !fileUrl) throw new MuapiError(502, `Unrecognised upload response (keys: ${Object.keys(inner).join(", ") || "none"}).`);
	return {
		method: fields ? "POST" : "PUT",
		url: uploadUrl,
		...fields ? { fields } : {},
		fileUrl
	};
}
const PENDING = /* @__PURE__ */ new Set([
	"queued",
	"pending",
	"processing",
	"running",
	"in_progress",
	"starting",
	"submitted"
]);
const FAILED = /* @__PURE__ */ new Set([
	"failed",
	"cancelled",
	"canceled",
	"error"
]);
function normaliseResult(raw) {
	const r = raw ?? {};
	const phase = String(r.status ?? "pending").toLowerCase();
	const outputs = Array.isArray(r.outputs) ? r.outputs.filter((x) => typeof x === "string") : [];
	const cost = r.cost ?? {};
	const costUsd = typeof cost.amount_usd === "number" ? cost.amount_usd : void 0;
	const refunded = typeof cost.refunded === "boolean" ? cost.refunded : void 0;
	const said = str(r.error) ?? str(r.message) ?? str(r.detail);
	const error = said === void 0 ? void 0 : plainError(said);
	let status = "pending";
	if (phase === "completed" || phase === "succeeded" || phase === "success") status = outputs.length ? "completed" : "failed";
	else if (FAILED.has(phase)) status = "failed";
	else if (!PENDING.has(phase)) status = "pending";
	return {
		status,
		phase,
		outputs,
		...costUsd !== void 0 ? { costUsd } : {},
		...refunded !== void 0 ? { refunded } : {},
		...status === "failed" ? { error: error ?? (outputs.length ? void 0 : "The model returned no file.") } : {}
	};
}
function createMuapi(key, fetchImpl = fetch, base = MUAPI_BASE) {
	const headers = {
		"x-api-key": key,
		"Content-Type": "application/json"
	};
	return {
		async submit(model, input) {
			if (!/^[a-z0-9][a-z0-9.-]*$/i.test(model)) throw new MuapiError(400, "Bad model id.");
			const res = await fetchImpl(`${base}/${model}`, {
				method: "POST",
				headers,
				body: JSON.stringify(input)
			});
			if (!res.ok) throw new MuapiError(res.status, await readError(res));
			const j = await res.json();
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
			const res = await fetchImpl(`${base}/upload_file`, {
				method: "POST",
				headers: { "x-api-key": key },
				body: form
			});
			if (!res.ok) throw new MuapiError(res.status, await readError(res));
			const j = await res.json();
			const url = str(j.url) ?? str(j.file_url) ?? str(j.data?.url);
			if (!url) throw new MuapiError(502, "muapi stored the file but returned no URL.");
			return url;
		},
		async balance() {
			const res = await fetchImpl(`${base}/account/balance`, { headers });
			if (!res.ok) throw new MuapiError(res.status, await readError(res));
			return normaliseBalance(await res.json());
		}
	};
}
// server/supabase.ts
function num(v) {
	return typeof v === "number" ? v : Number(v ?? 0);
}
const numOrNull = (v) => v === null || v === void 0 ? null : num(v);
/** Postgres numerics and bigints arrive as strings over JSON; make them numbers. */
function normaliseMe(m) {
	return {
		...m,
		balance_paise: num(m.balance_paise),
		held_paise: num(m.held_paise),
		fx_inr_per_usd: num(m.fx_inr_per_usd),
		markup_pct: num(m.markup_pct),
		min_topup_paise: num(m.min_topup_paise),
		max_topup_paise: num(m.max_topup_paise),
		entries: (m.entries ?? []).map((e) => ({
			...e,
			amount_paise: num(e.amount_paise),
			balance_after_paise: num(e.balance_after_paise)
		}))
	};
}
function normaliseRun(r) {
	return {
		...r,
		held_paise: num(r.held_paise),
		cost_usd: numOrNull(r.cost_usd),
		charged_paise: numOrNull(r.charged_paise)
	};
}
function normaliseOverview(o) {
	const s = o.settings;
	const t = o.totals;
	return {
		settings: {
			...s,
			fx_inr_per_usd: num(s.fx_inr_per_usd),
			markup_pct: num(s.markup_pct),
			min_topup_paise: num(s.min_topup_paise),
			max_topup_paise: num(s.max_topup_paise)
		},
		totals: {
			people: num(t.people),
			balances_paise: num(t.balances_paise),
			held_paise: num(t.held_paise),
			topped_up_paise: num(t.topped_up_paise),
			charged_paise: num(t.charged_paise),
			model_cost_usd: num(t.model_cost_usd),
			runs: num(t.runs),
			runs_24h: num(t.runs_24h)
		},
		people: (o.people ?? []).map((p) => ({
			...p,
			balance_paise: num(p.balance_paise),
			held_paise: num(p.held_paise),
			spent_paise: num(p.spent_paise),
			runs: num(p.runs)
		})),
		recent_runs: (o.recent_runs ?? []).map((r) => ({
			...r,
			held_paise: num(r.held_paise),
			charged_paise: numOrNull(r.charged_paise),
			cost_usd: numOrNull(r.cost_usd)
		})),
		recent_entries: (o.recent_entries ?? []).map((e) => ({
			...e,
			amount_paise: num(e.amount_paise),
			balance_after_paise: num(e.balance_after_paise)
		}))
	};
}
/** Raised by the SQL functions: INSUFFICIENT_FUNDS, NO_PROFILE, ... */
var LedgerError = class extends Error {
	code;
	constructor(code) {
		super(code);
		this.code = code;
	}
};
const LEDGER_CODES = [
	"INSUFFICIENT_FUNDS",
	"NO_PROFILE",
	"BAD_AMOUNT",
	"BAD_STATUS",
	"BAD_KIND",
	"SIGNUPS_CLOSED"
];
function createSupabase(url, anonKey, serviceKey, fetchImpl = fetch) {
	const base = url.replace(/\/+$/, "");
	const service = {
		apikey: serviceKey,
		"Content-Type": "application/json"
	};
	if (!serviceKey.startsWith("sb_")) service.Authorization = `Bearer ${serviceKey}`;
	async function rpc(fn, args) {
		const res = await fetchImpl(`${base}/rest/v1/rpc/${fn}`, {
			method: "POST",
			headers: service,
			body: JSON.stringify(args)
		});
		const text = await res.text();
		if (!res.ok) {
			let message = text;
			try {
				message = JSON.parse(text).message ?? text;
			} catch {}
			const code = LEDGER_CODES.find((k) => message.includes(k));
			throw code ? new LedgerError(code) : /* @__PURE__ */ new Error(`Database error (${res.status}): ${message.slice(0, 200)}`);
		}
		return text ? JSON.parse(text) : null;
	}
	return {
		auth: { async user(token) {
			if (!token) return null;
			const res = await fetchImpl(`${base}/auth/v1/user`, { headers: {
				apikey: anonKey,
				Authorization: `Bearer ${token}`
			} });
			if (!res.ok) return null;
			const j = await res.json();
			return j.id ? {
				id: j.id,
				email: j.email ?? null
			} : null;
		} },
		ledger: {
			reserve: (userId, kind, model, hold) => rpc("reserve_run", {
				p_user: userId,
				p_kind: kind,
				p_model: model,
				p_hold: hold
			}),
			attach: async (runId, requestId) => {
				await rpc("attach_request", {
					p_run: runId,
					p_request: requestId
				});
			},
			settle: async (runId, status, costUsd, outputUrl, error) => num(await rpc("settle_run", {
				p_run: runId,
				p_status: status,
				p_cost_usd: costUsd,
				p_output: outputUrl,
				p_error: error
			})),
			async getRun(runId) {
				if (!/^[0-9a-f-]{36}$/i.test(runId)) return null;
				const res = await fetchImpl(`${base}/rest/v1/runs?id=eq.${runId}&select=*`, { headers: service });
				if (!res.ok) throw new Error(`Database error (${res.status})`);
				const rows = await res.json();
				return rows[0] ? normaliseRun(rows[0]) : null;
			},
			async me(userId) {
				const m = await rpc("get_me", { p_user: userId });
				return m ? normaliseMe(m) : null;
			},
			credit: async (userId, amount, kind, ref, note) => num(await rpc("credit_wallet", {
				p_user: userId,
				p_amount: amount,
				p_kind: kind,
				p_ref: ref,
				p_note: note
			})),
			adminOverview: async (rows) => normaliseOverview(await rpc("admin_overview", { p_rows: rows })),
			adminUpdateSettings: async (c) => {
				await rpc("admin_update_settings", {
					p_fx: c.fxInrPerUsd,
					p_markup: c.markupPct,
					p_min_topup: c.minTopupPaise,
					p_max_topup: c.maxTopupPaise,
					p_signups: c.signupsOpen
				});
			}
		}
	};
}
// server/env.ts
let cached = null;
function need(name) {
	const v = process.env[name];
	if (!v) throw new Error(`Server is missing the ${name} setting.`);
	return v;
}
function depsFromEnv() {
	if (cached) return cached;
	const { auth, ledger } = createSupabase(need("SUPABASE_URL"), need("SUPABASE_ANON_KEY"), need("SUPABASE_SERVICE_ROLE_KEY"));
	const adminEmails = (process.env.ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
	cached = {
		muapi: createMuapi(need("MUAPI_KEY")),
		auth,
		ledger,
		adminEmails
	};
	return cached;
}
/** Turn a crash into a plain JSON 500 so the editor can show it. */
async function guard(run) {
	try {
		return await run();
	} catch (err) {
		console.error(err);
		const msg = err instanceof Error && err.message.startsWith("Server is missing") ? err.message : "Something went wrong on our side.";
		return new Response(JSON.stringify({ error: msg }), {
			status: 500,
			headers: { "Content-Type": "application/json" }
		});
	}
}
// src/core/models.ts
/** Seedance 2.5 Video Edit: muapi quotes k × ($0.5525 + $0.1105 per second), k by resolution (2026-12-08). */
const SEEDANCE_K = {
	"480p": 1,
	"720p": 2,
	"1080p": 5
};
function seedanceUsd(resolution, seconds) {
	return Math.round((SEEDANCE_K[resolution] ?? 2) * (.5525 + .1105 * seconds) * 1e3) / 1e3;
}
const NANO2_TIERS = [
	{
		id: "1k",
		label: "1K",
		usd: .06
	},
	{
		id: "2k",
		label: "2K",
		usd: .09
	},
	{
		id: "4k",
		label: "4K",
		usd: .12
	}
];
const NANOPRO_TIERS = [
	{
		id: "1k",
		label: "1K",
		usd: .12
	},
	{
		id: "2k",
		label: "2K",
		usd: .12
	},
	{
		id: "4k",
		label: "4K",
		usd: .18
	}
];
const nano2 = {
	id: "nano-banana-2-edit",
	name: "Nano Banana 2",
	usd: .06,
	tiers: NANO2_TIERS,
	defaultTier: "1k"
};
const nanoPro = {
	id: "nano-banana-pro-edit",
	name: "Nano Banana Pro",
	usd: .12,
	tiers: NANOPRO_TIERS,
	defaultTier: "1k"
};
({ ...nano2 }), { ...nanoPro }, { ...nano2 }, { ...nanoPro }, seedanceUsd("480p", 5), seedanceUsd("480p", 5), seedanceUsd("720p", 5), seedanceUsd("1080p", 5);
// server/handlers.ts
/** Admin if listed in ADMIN_EMAILS, or flagged in the database. */
function isAdmin(user, me, deps) {
	const email = (user.email ?? "").toLowerCase();
	return email !== "" && (deps.adminEmails ?? []).includes(email) || me?.is_admin === true;
}
function json(status, body) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store"
		}
	});
}
const fail = (status, error, code) => json(status, {
	error,
	...code ? { code } : {}
});
async function signedIn(req, deps) {
	const h = req.headers.get("authorization") ?? "";
	const token = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
	return (token ? await deps.auth.user(token) : null) ?? fail(401, "Sign in to continue.", "SIGN_IN");
}
async function body(req) {
	try {
		const b = await req.json();
		return b && typeof b === "object" ? b : null;
	} catch {
		return null;
	}
}
// server/admin.ts
/**
* Host admin endpoints. Only signed-in admins (ADMIN_EMAILS, or flagged in the
* database) get in; everyone else sees a plain 404, so the page isn't advertised.
*   GET  /api/admin                       overview + muapi balance
*   POST /api/admin {action:"settings"}   rate, margin, top-up limits, sign-ups switch
*   POST /api/admin {action:"adjust"}     add or remove money for one person, with a note
*/
/** Biggest single admin change: ₹1,00,000. */
const MAX_ADJUST_PAISE = 1e7;
async function admin(req, deps) {
	const user = await signedIn(req, deps);
	if (user instanceof Response) return user;
	return isAdmin(user, await deps.ledger.me(user.id), deps) ? user : fail(404, "Not found.");
}
/** A number from untrusted JSON. undefined = not given, null = given but invalid. */
function number(v, min, max) {
	if (v === void 0 || v === null || v === "") return void 0;
	const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
	return Number.isFinite(n) && n >= min && n <= max ? n : null;
}
/** Whole rupees from untrusted JSON, as paise. */
function rupees(v, min, max) {
	const n = number(v, min, max);
	if (n === void 0 || n === null) return n;
	return Number.isInteger(n) ? n * 100 : null;
}
async function handleAdminGet(req, deps) {
	const user = await admin(req, deps);
	if (user instanceof Response) return user;
	const [overview, balance] = await Promise.all([deps.ledger.adminOverview(50), deps.muapi.balance().then((b) => ({
		usd: b,
		error: null
	}), () => ({
		usd: null,
		error: "Couldn't read the muapi balance."
	}))]);
	const s = overview.settings;
	const liabilityUsd = overview.totals.balances_paise / 100 / s.fx_inr_per_usd / (1 + s.markup_pct / 100);
	return json(200, {
		...overview,
		liability_usd: Math.round(liabilityUsd * 100) / 100,
		muapi_balance_usd: balance.usd,
		muapi_balance_error: balance.error
	});
}
async function handleAdminPost(req, deps) {
	const user = await admin(req, deps);
	if (user instanceof Response) return user;
	const b = await body(req);
	if (!b) return fail(400, "Missing details.");
	try {
		if (b.action === "settings") {
			const fx = number(b.fxInrPerUsd, 1, 1e3);
			const markup = number(b.markupPct, 0, 500);
			const minTopup = rupees(b.minTopupInr, 1, 1e6);
			const maxTopup = rupees(b.maxTopupInr, 1, 1e6);
			if (fx === null) return fail(400, "The rate must be between 1 and 1000 rupees per dollar.");
			if (markup === null) return fail(400, "The margin must be between 0% and 500%.");
			if (minTopup === null || maxTopup === null) return fail(400, "Top-up limits must be whole rupees.");
			const signups = typeof b.signupsOpen === "boolean" ? b.signupsOpen : void 0;
			if ([
				fx,
				markup,
				minTopup,
				maxTopup,
				signups
			].every((x) => x === void 0)) return fail(400, "Nothing to change.");
			await deps.ledger.adminUpdateSettings({
				fxInrPerUsd: fx ?? null,
				markupPct: markup ?? null,
				minTopupPaise: minTopup ?? null,
				maxTopupPaise: maxTopup ?? null,
				signupsOpen: signups ?? null
			});
			return json(200, { ok: true });
		}
		if (b.action === "adjust") {
			const userId = typeof b.userId === "string" ? b.userId : "";
			if (!/^[0-9a-f-]{36}$/i.test(userId)) return fail(400, "Unknown person.");
			const amount = rupees(b.amountInr, -1e5, MAX_ADJUST_PAISE / 100);
			if (amount === void 0 || amount === null || amount === 0) return fail(400, "Enter a whole-rupee amount, + to add or − to remove.");
			const note = typeof b.note === "string" ? b.note.trim().slice(0, 200) : "";
			if (!note) return fail(400, "Add a short note saying why.");
			return json(200, {
				ok: true,
				balancePaise: await deps.ledger.credit(userId, amount, "adjust", null, `${note} (by ${user.email ?? "admin"})`)
			});
		}
	} catch (err) {
		if (err instanceof LedgerError) {
			const msg = err.code === "NO_PROFILE" ? "That person no longer exists." : err.code === "INSUFFICIENT_FUNDS" ? "That would take them below what's held for their running jobs." : "That amount isn't allowed.";
			return fail(400, msg, err.code);
		}
		throw err;
	}
	return fail(400, "Unknown action.");
}
// server/routes/admin.ts
function GET(req) {
	return guard(() => handleAdminGet(req, depsFromEnv()));
}
function POST(req) {
	return guard(() => handleAdminPost(req, depsFromEnv()));
}
export { GET, POST };
