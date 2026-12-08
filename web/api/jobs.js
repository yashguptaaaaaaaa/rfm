// GENERATED from server/routes/jobs.ts by scripts/build-api.mjs - do not edit.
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
const NANO_RATIOS = [
	"1:1",
	"2:3",
	"3:2",
	"3:4",
	"4:3",
	"4:5",
	"5:4",
	"9:16",
	"16:9",
	"21:9"
];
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
const MODELS = {
	"expand-image": [
		{
			id: "ideogram-v3-reframe",
			name: "Ideogram Reframe",
			blurb: "Made for reframing: keeps your photo and fills the new edges.",
			usd: .05,
			tiers: [
				{
					id: "Turbo",
					label: "Fast",
					usd: .03
				},
				{
					id: "Balanced",
					label: "Balanced",
					usd: .05
				},
				{
					id: "Quality",
					label: "Quality",
					usd: .07
				}
			],
			defaultTier: "Balanced",
			ratios: [
				"9:16",
				"16:9",
				"1:1",
				"4:3",
				"3:4"
			]
		},
		{
			...nano2,
			blurb: "Follows written instructions, more ratios. May change parts of your photo.",
			ratios: NANO_RATIOS
		},
		{
			...nanoPro,
			blurb: "The premium editor. May change parts of your photo.",
			ratios: NANO_RATIOS
		},
		{
			id: "flux-kontext-pro-i2i",
			name: "Flux Kontext Pro",
			blurb: "Cheap instruction editor. May change parts of your photo.",
			usd: .03,
			ratios: [
				"9:16",
				"16:9",
				"1:1",
				"4:3",
				"3:4",
				"21:9"
			]
		},
		{
			id: "seedream-5.0-edit",
			name: "Seedream 5.0",
			blurb: "Cheap instruction editor. May change parts of your photo.",
			usd: .033,
			ratios: [
				"1:1",
				"4:3",
				"3:4",
				"16:9",
				"9:16",
				"2:3",
				"3:2",
				"21:9"
			]
		}
	],
	"angle-image": [
		{
			id: "face-expression-change",
			name: "Qwen Multiple Angles",
			blurb: "Real camera-angle controls. Turns up to 90°, height is coarse.",
			usd: .04
		},
		{
			...nano2,
			blurb: "The angle is described in words, so it's close, not exact."
		},
		{
			...nanoPro,
			blurb: "Premium. The angle is described in words, so it's close, not exact."
		}
	],
	"expand-video": [{
		id: "luma-flash-reframe",
		name: "Luma Reframe",
		blurb: "Generates new edges. Up to 10 s.",
		usd: .25,
		ratios: [
			"9:16",
			"16:9",
			"1:1",
			"4:3",
			"3:4",
			"21:9",
			"9:21"
		]
	}, {
		id: "autocrop",
		name: "Auto Crop",
		blurb: "Follows the subject and CROPS to the ratio. Generates nothing.",
		usd: .06,
		ratios: [
			"9:16",
			"16:9",
			"1:1",
			"4:5",
			"4:3",
			"3:4"
		]
	}],
	"angle-video": [
		{
			id: "gemini-omni-flash-1-2-video-edit",
			name: "Gemini Omni Flash",
			blurb: "Cheap instruction editor. Uses your preview as a guide when you made one.",
			usd: .312,
			tiers: [{
				id: "720p",
				label: "720p",
				usd: .312
			}, {
				id: "1080p",
				label: "1080p",
				usd: .438
			}],
			defaultTier: "720p"
		},
		{
			id: "seedance-2.5-video-edit",
			name: "Seedance 2.5",
			blurb: "ByteDance's video editor. Follows your preview as a guide when you made one. Priced by length (4–30 s).",
			usd: seedanceUsd("480p", 5),
			tiers: [
				{
					id: "480p",
					label: "480p",
					usd: seedanceUsd("480p", 5)
				},
				{
					id: "720p",
					label: "720p",
					usd: seedanceUsd("720p", 5)
				},
				{
					id: "1080p",
					label: "1080p",
					usd: seedanceUsd("1080p", 5)
				}
			],
			defaultTier: "480p"
		},
		{
			id: "kling-o1-video-edit-fast",
			name: "Kling O1 Fast",
			blurb: "Keeps the motion and structure. Needs a preview first: it uses it as the guide for the new angle.",
			usd: .585,
			needsPreview: true
		},
		{
			id: "kling-o1-video-edit",
			name: "Kling O1",
			blurb: "Higher quality Kling. Needs a preview first: it uses it as the guide for the new angle.",
			usd: 1.09,
			needsPreview: true
		},
		{
			id: "runway-aleph-v2v",
			name: "Runway Aleph",
			blurb: "Experimental. Price not confirmed by muapi.",
			usd: .2
		},
		{
			id: "happywan-video-edit",
			name: "HappyWan Edit",
			blurb: "Experimental. Keeps the clip's length, 720p.",
			usd: .5
		},
		{
			id: "wan2.7-video-edit",
			name: "Wan 2.7 Edit",
			blurb: "Experimental. Up to 10 s, 720p, priced by length.",
			usd: .65
		}
	]
};
/** The chosen model for a job, the default if none was picked, or null if it isn't offered. */
function findModel(kind, id) {
	const list = MODELS[kind];
	return (id ? list.find((m) => m.id === id) : list[0]) ?? null;
}
/** The chosen quality setting, falling back to the model's default. */
function findTier(model, id) {
	if (!model.tiers) return null;
	return model.tiers.find((t) => t.id === id) ?? model.tiers.find((t) => t.id === model.defaultTier) ?? model.tiers[0] ?? null;
}
// src/core/jobs.ts
/** A guide picture must be a plain https URL (it was returned by muapi for the preview). */
function okGuideUrl(u) {
	return typeof u === "string" && u.length <= 1e3 && /^https:\/\/[^\s"'<>]+$/.test(u);
}
const ALEPH_RATIOS = [
	"9:16",
	"16:9",
	"1:1",
	"4:3",
	"3:4",
	"21:9"
];
const LUMA_DURATIONS = [
	5,
	8,
	10
];
const cents = (n) => Math.round(n * 1e3) / 1e3;
function ratioError(m, what) {
	const r = m.ratios ?? [];
	return { error: `${what} with ${m.name} supports ${r.slice(0, -1).join(", ")} and ${r[r.length - 1]}. Pick one of those, or another model.` };
}
function nearestRatio(w, h, options) {
	const r = w / h;
	let best = options[0] ?? "1:1";
	let bestDiff = 1e400;
	for (const o of options) {
		const [a, b] = o.split(":").map(Number);
		const d = Math.abs(Math.log((a ?? 1) / (b ?? 1) / r));
		if (d < bestDiff) {
			bestDiff = d;
			best = o;
		}
	}
	return best;
}
function sameRatio(id, w, h) {
	const [a, b] = id.split(":").map(Number);
	if (!a || !b) return false;
	return Math.abs(a / b / (w / h) - 1) < .01;
}
function cleanPrompt(p) {
	return (p ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
}
function ratioTag(id) {
	return id.replace(/[:.]/g, "x");
}
function poseTag(pose) {
	const az = Math.round(pose.azimuth);
	const el = Math.round(pose.elevation);
	return `${Math.abs(az)}${az >= 0 ? "r" : "l"}-${Math.abs(el)}${el >= 0 ? "u" : "d"}`;
}
function isStill(pose) {
	if (!pose) return true;
	return Math.round(pose.azimuth) === 0 && Math.round(pose.elevation) === 0 && Math.round(pose.roll) === 0 && Math.abs(pose.distance - 1) < .01;
}
/** 0..1, with anything very close to the middle counted as centred. */
const clamp01 = (v) => {
	const c = Math.min(1, Math.max(0, v));
	return Math.abs(c - .5) < .01 ? .5 : c;
};
/** Words for where the empty area is, given where the photo sits on the axis that grows. */
function padSides(a, wider) {
	const pos = wider ? a.x : a.y;
	const [before, after] = wider ? ["to the left of the photo", "to the right of the photo"] : ["above the photo", "below the photo"];
	const parts = [];
	if (pos > .01) parts.push(before);
	if (pos < .99) parts.push(after);
	return parts.join(" and ");
}
function planExpandImage(s, m) {
	const id = s.ratioId ?? "";
	if (!m.ratios?.includes(id)) return ratioError(m, "Photo expand");
	if (sameRatio(id, s.width, s.height)) return { error: "Nothing to generate at this ratio." };
	const notes = [];
	const prompt = cleanPrompt(s.prompt);
	const tier = findTier(m, s.tier);
	const usd = tier?.usd ?? m.usd;
	let input;
	let mediaField = "images_list";
	const at = s.anchor ? {
		x: clamp01(s.anchor.x),
		y: clamp01(s.anchor.y)
	} : null;
	const anchor = at && (at.x !== .5 || at.y !== .5) ? at : null;
	if (anchor && m.id === "ideogram-v3-reframe") return { error: "Ideogram Reframe only grows the photo from the centre. Pick another model to choose where the new area goes." };
	if (anchor) {
		const [rw, rh] = id.split(":").map(Number);
		input = {
			prompt: `This picture is a photo placed on a larger ${id} canvas; the flat grey area ${padSides(anchor, (rw ?? 1) / (rh ?? 1) > s.width / s.height)} is empty. Fill only the grey area by naturally continuing the photo: same scene, perspective, lighting, colours and style, with no seams or borders. Keep the photo itself exactly as it is.` + (prompt ? ` In the new area: ${prompt}` : ""),
			aspect_ratio: id
		};
		if (tier) input.resolution = tier.id;
		if (m.id === "flux-kontext-pro-i2i") input.num_images = 1;
		if (m.id === "seedream-5.0-edit") input.quality = "basic";
		notes.push("This model redraws the picture from an instruction, so details of the original may change.");
		return { plan: {
			kind: "expand-image",
			model: m.id,
			modelName: m.name,
			input,
			mediaField,
			estimate: usd,
			reserve: usd,
			notes,
			tag: ratioTag(id),
			pad: {
				ratioId: id,
				anchor
			}
		} };
	}
	if (m.id === "ideogram-v3-reframe") {
		mediaField = "image_url";
		input = {
			aspect_ratio: id,
			render_speed: tier?.id ?? "Balanced",
			style: "Auto",
			num_images: 1
		};
		if (s.centred === false) notes.push("The original is always kept in the centre; this model can't place it elsewhere.");
		if (prompt) notes.push("This model doesn't take a prompt; it continues what's in the photo.");
	} else {
		input = {
			prompt: `Extend this image to a ${id} frame by generating new surroundings beyond its edges. Keep the original picture unchanged in the centre: same subjects, faces, text, colours and lighting. Do not crop, stretch or restyle anything.` + (prompt ? ` In the new areas: ${prompt}` : ""),
			aspect_ratio: id
		};
		if (tier) input.resolution = tier.id;
		if (m.id === "flux-kontext-pro-i2i") input.num_images = 1;
		if (m.id === "seedream-5.0-edit") input.quality = "basic";
		notes.push("This model redraws the picture from an instruction, so details of the original may change.");
	}
	return { plan: {
		kind: "expand-image",
		model: m.id,
		modelName: m.name,
		input,
		mediaField,
		estimate: usd,
		reserve: usd,
		notes,
		tag: ratioTag(id)
	} };
}
/** Height above the subject to the model's three-step scale: -1 low, 0 eye level, 1 high. UNVERIFIED. */
function verticalStep(elevation) {
	if (elevation >= 30) return 1;
	if (elevation <= -20) return -1;
	return 0;
}
/** Closer than the original: 0 (as shot) .. 10 (close-up) at half the distance. */
function moveForward(distance) {
	if (distance >= 1) return 0;
	return Math.round(Math.min(10, (1 - distance) / .5 * 10));
}
function planAngleImage(s, m) {
	const pose = s.pose;
	if (!pose || isStill(pose)) return { error: "Move the camera to choose a new angle." };
	if (m.id !== "face-expression-change") {
		const tier = findTier(m, s.tier);
		const usd = tier?.usd ?? m.usd;
		const aspect = nearestRatio(s.width, s.height, [
			"1:1",
			"2:3",
			"3:2",
			"3:4",
			"4:3",
			"4:5",
			"5:4",
			"9:16",
			"16:9",
			"21:9"
		]);
		const ask = angleInstruction(pose);
		const notes = ["The angle is described to the model in words, so the result is close to your setting, not exact."];
		if (!sameRatio(aspect, s.width, s.height)) notes.push(`The result comes back at ${aspect}, the closest shape this model makes.`);
		return { plan: {
			kind: "angle-image",
			model: m.id,
			modelName: m.name,
			input: {
				prompt: ask,
				aspect_ratio: aspect,
				...tier ? { resolution: tier.id } : {}
			},
			mediaField: "images_list",
			estimate: usd,
			reserve: usd,
			notes,
			tag: poseTag(pose)
		} };
	}
	if (!qwenReaches(pose)) return { error: "Qwen Multiple Angles can't reach this view (it turns up to 90° with only a mild high or low, no tilt). Pick Nano Banana for top-down, behind and steep angles." };
	const notes = [];
	let az = Math.round(pose.azimuth);
	if (Math.abs(az) > 90) {
		notes.push(`This model turns up to 90° each way; sent as 90° ${az > 0 ? "right" : "left"}.`);
		az = Math.sign(az) * 90;
	}
	const vertical = verticalStep(pose.elevation);
	if (Math.round(pose.elevation) !== 0) notes.push(`Height is coarse in this model: ${vertical === 1 ? "high angle" : vertical === -1 ? "low angle" : "eye level"} is the closest it gets to ${Math.abs(Math.round(pose.elevation))}° ${pose.elevation > 0 ? "above" : "below"}.`);
	const wide = pose.distance > 1.25;
	if (pose.distance > 1.01) notes.push("Moving further away isn't supported; a wider lens is used instead.");
	if (Math.round(pose.roll) !== 0) notes.push("Tilt isn't supported by this model and is ignored.");
	const aspect = nearestRatio(s.width, s.height, [
		"1:1",
		"16:9",
		"9:16",
		"4:3",
		"3:4"
	]);
	if (!sameRatio(aspect, s.width, s.height)) notes.push(`The result comes back at ${aspect}, the closest shape this model makes.`);
	return { plan: {
		kind: "angle-image",
		model: m.id,
		modelName: m.name,
		input: {
			aspect_ratio: aspect,
			rotate_right_left: -1 * az,
			move_forward: moveForward(pose.distance),
			vertical_angle: vertical,
			wide_angle_lens: wide,
			output_format: "jpeg"
		},
		mediaField: "images_list",
		estimate: m.usd,
		reserve: m.usd,
		notes,
		tag: poseTag(pose)
	} };
}
/** Smallest model duration that covers the clip, capped at 10 s. */
function lumaDuration(seconds) {
	for (const d of LUMA_DURATIONS) if (seconds <= d + .25) return d;
	return 10;
}
function planExpandVideo(s, m) {
	const id = s.ratioId ?? "";
	if (!m.ratios?.includes(id)) return ratioError(m, "Video reframe");
	if (sameRatio(id, s.width, s.height)) return { error: "Nothing to change at this ratio." };
	if (!s.duration || !Number.isFinite(s.duration)) return { error: "Couldn't read this clip's length." };
	const notes = [];
	const base = {
		kind: "expand-video",
		model: m.id,
		modelName: m.name,
		mediaField: "video_url",
		tag: ratioTag(id)
	};
	if (m.id === "autocrop") {
		const end = Math.round(s.duration * 100) / 100;
		const usd = cents(Math.max(m.usd, m.usd * end / 10));
		notes.push("This crops the video and follows the subject. Nothing new is generated.");
		return { plan: {
			...base,
			input: {
				aspect_ratio: id,
				start_time: 0,
				end_time: end
			},
			estimate: usd,
			reserve: usd,
			notes
		} };
	}
	const duration = lumaDuration(s.duration);
	if (s.duration > 10.25) notes.push(`Only the first 10 s are reframed; this clip is ${Math.round(s.duration)} s.`);
	if (s.centred === false) notes.push("Video is always expanded around the centre.");
	const prompt = cleanPrompt(s.prompt);
	return { plan: {
		...base,
		input: {
			aspect_ratio: id,
			duration,
			...prompt ? { prompt } : {}
		},
		estimate: m.usd,
		reserve: cents(m.usd * (duration / 5)),
		notes
	} };
}
/** Put a camera pose into words a video model can follow. */
function describeCamera(pose) {
	const parts = [];
	const az = Math.round(pose.azimuth);
	const el = Math.round(pose.elevation);
	if (el >= 70) parts.push("from directly overhead, looking straight down at the subject (top-down shot): the camera is high above, pointing at the ground, so we see the top of the subject's head and shoulders and the tops of objects, with the ground filling the frame and no horizon or sky");
	else if (el <= -70) parts.push("from directly below, looking straight up at the subject (worm's-eye shot): the sky or ceiling fills the background");
	else {
		if (Math.abs(az) >= 150) parts.push("from directly behind the subject, so we see their back");
		else if (az !== 0) parts.push(`with the camera orbited ${Math.abs(az)} degrees to the ${az > 0 ? "right" : "left"} of the original position, still aimed at the subject` + (Math.abs(az) >= 60 ? ", so the subject is seen side-on (in profile)" : ", so we see more of the subject's other side"));
		if (el > 0) parts.push(`raised to ${el} degrees above eye level, looking down at the subject (high angle)` + (el >= 40 ? ": the ground fills most of the background and the horizon sits near the top edge or out of frame" : ""));
		else if (el < 0) parts.push(`lowered to ${-el} degrees below eye level, looking up at the subject (low angle)` + (el <= -35 ? ": more sky or ceiling behind the subject" : ""));
	}
	if (pose.distance < .95) parts.push("closer to the subject");
	else if (pose.distance > 1.05) parts.push("further from the subject, showing more of the surroundings");
	const roll = Math.round(pose.roll);
	if (roll !== 0) parts.push(`with the camera tilted ${Math.abs(roll)} degrees ${roll > 0 ? "clockwise" : "counter-clockwise"} (dutch angle)`);
	return parts.join(", ");
}
/** What Qwen Multiple Angles can reach: a turn up to 90°, a mild high or low, no tilt. */
function qwenReaches(pose) {
	return Math.abs(pose.azimuth) <= 90 && Math.abs(pose.elevation) < 40 && Math.round(pose.roll) === 0;
}
/** The instruction for prompt-driven angle models (photos and video frames). */
function angleInstruction(pose) {
	return `Re-photograph this exact moment from a new camera position: ${describeCamera(pose)}. Keep the same subject, identity, clothing, vehicle and objects, the same place, lighting and time of day. Show the parts of the scene that become visible from the new viewpoint, consistent with the original. The camera really has moved: do not return the original framing.`;
}
function planAngleVideo(s, m) {
	const pose = s.pose;
	if (!pose || isStill(pose)) return { error: "Move the camera to choose a new angle." };
	if (!s.duration || !Number.isFinite(s.duration)) return { error: "Couldn't read this clip's length." };
	const prompt = `Re-film this exact scene from a new camera angle: ${describeCamera(pose)}. Keep everything else identical: the same people and objects, the same actions and timing, the same lighting, colours and style. Hold the new angle steady for the whole clip.`;
	const notes = ["The angle is described to the model in words, so the result is close to your setting, not exact.", "Experimental: big moves like straight top-down may not hold."];
	let input;
	let estimate = m.usd;
	let reserve = m.usd;
	const guide = okGuideUrl(s.guideUrl) ? s.guideUrl : null;
	const guided = guide ? " Match the camera angle shown in the reference image." : "";
	if (m.needsPreview && !guide) return { error: `${m.name} needs a preview first: press Preview, then make the video.` };
	if (m.id === "seedance-2.5-video-edit") {
		const res = findTier(m, s.tier)?.id ?? "480p";
		const seconds = Math.min(30, Math.max(4, Math.ceil(s.duration - .25)));
		input = {
			prompt: prompt + guided,
			resolution: res,
			duration: seconds,
			aspect_ratio: "adaptive",
			generate_audio: false,
			...guide ? { images_list: [guide] } : {}
		};
		estimate = reserve = seedanceUsd(res, seconds);
		if (s.duration > 30.25) notes.push(`Only the first 30 s are used; this clip is ${Math.round(s.duration)} s.`);
	} else if (m.id.startsWith("kling-o1")) {
		input = {
			prompt: prompt + guided,
			images_list: [guide],
			aspect_ratio: nearestRatio(s.width, s.height, [
				"16:9",
				"9:16",
				"1:1"
			]),
			keep_original_sound: true
		};
		reserve = cents(m.usd * Math.max(1, Math.ceil(s.duration / 5)));
		if (!sameRatio(String(input.aspect_ratio), s.width, s.height)) notes.push(`The result comes back at ${String(input.aspect_ratio)}, the closest shape this model makes.`);
	} else if (m.id === "gemini-omni-flash-1-2-video-edit") {
		const tier = findTier(m, s.tier);
		input = {
			prompt: prompt + guided,
			resolution: tier?.id ?? "720p",
			aspect_ratio: "auto",
			...guide ? { images_list: [guide] } : {}
		};
		estimate = tier?.usd ?? m.usd;
		reserve = cents(estimate * Math.max(1, Math.ceil(s.duration / 5)));
	} else if (m.id === "wan2.7-video-edit") {
		const seconds = Math.min(10, Math.max(2, Math.ceil(s.duration - .25)));
		input = {
			prompt,
			resolution: "720p",
			duration: seconds
		};
		estimate = reserve = cents(m.usd / 5 * seconds);
		if (s.duration > 10.25) notes.push(`Only the first 10 s are used; this clip is ${Math.round(s.duration)} s.`);
	} else if (m.id === "happywan-video-edit") {
		input = {
			prompt,
			resolution: "720p"
		};
		reserve = cents(m.usd * Math.max(1, Math.ceil(s.duration / 5)));
	} else {
		input = {
			prompt,
			aspect_ratio: nearestRatio(s.width, s.height, ALEPH_RATIOS)
		};
		reserve = cents(m.usd * 5);
		if (s.duration > 5.25) notes.push(`Runway may only process the first 5 s of this ${Math.round(s.duration)} s clip.`);
	}
	return { plan: {
		kind: "angle-video",
		model: m.id,
		modelName: m.name,
		input,
		mediaField: "video_url",
		estimate,
		reserve,
		notes,
		tag: poseTag(pose)
	} };
}
function planJob(s) {
	if (!(s.width > 0 && s.height > 0)) return { error: "Couldn't read the media size." };
	const model = MODELS[s.kind] ? findModel(s.kind, s.model) : null;
	if (!model) return { error: MODELS[s.kind] ? "That model isn't available for this job." : "Unknown job." };
	switch (s.kind) {
		case "expand-image": return planExpandImage(s, model);
		case "angle-image": return planAngleImage(s, model);
		case "expand-video": return planExpandVideo(s, model);
		case "angle-video": return planAngleVideo(s, model);
	}
}
/** Attach the uploaded media URL in the shape the model expects. */
function withMedia(plan, url) {
	return {
		...plan.input,
		[plan.mediaField]: plan.mediaField === "images_list" ? [url] : url
	};
}
// src/core/pricing.ts
/** Dollar cost -> paise charged, rounded up to a whole rupee. Zero stays zero. */
function priceInPaise(usd, s) {
	if (!(usd > 0)) return 0;
	const rupees = usd * s.fxInrPerUsd * (1 + s.markupPct / 100);
	return Math.ceil(rupees - 1e-9) * 100;
}
/** "₹4", "₹1,250", or "₹12.50" when there are paise. */
function formatInr(paise) {
	const neg = paise < 0;
	const abs = Math.abs(Math.round(paise));
	const rupees = Math.floor(abs / 100);
	const p = abs % 100;
	const whole = rupees.toLocaleString("en-IN");
	return `${neg ? "−" : ""}₹${whole}${p ? `.${String(p).padStart(2, "0")}` : ""}`;
}
// server/handlers.ts
/**
* The four server endpoints, written as plain (Request) -> Response functions so
* they can be tested without a server. Nothing runs on muapi unless a signed-in
* user asked for it with a valid job, and the money is held first.
*/
const httpsOnly = (url) => /^https:\/\/[^\s]+$/.test(url);
const KINDS = [
	"expand-image",
	"angle-image",
	"expand-video",
	"angle-video"
];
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
const pricing = (me) => ({
	fxInrPerUsd: me.fx_inr_per_usd,
	markupPct: me.markup_pct
});
/** What a person can still spend: balance minus what's held for running jobs. */
const available = (me) => Math.max(0, me.balance_paise - me.held_paise);
function ledgerMessage(code, me, needPaise = 0) {
	if (code === "INSUFFICIENT_FUNDS") {
		const have = me ? available(me) : 0;
		if (needPaise > 0) return `This run needs ${formatInr(needPaise)} and you have ${formatInr(have)} to spend. Add money to continue.`;
		return have > 0 ? `You have ${formatInr(have)} to spend. Add money to continue.` : "Your wallet is empty. Add money to continue.";
	}
	if (code === "NO_PROFILE") return "Your account isn't set up yet. Sign out and in again.";
	return "Couldn't hold money for this run.";
}
function muapiMessage(err) {
	if (err instanceof MuapiError) {
		if (err.status === 401 || err.status === 403) return "The service key isn't working. The host needs to check it.";
		if (err.status === 402 || /credit|balance|insufficient/i.test(err.message)) return "The service is out of credit. The host needs to top it up.";
		if (err.status === 422 || err.status === 400) return `The model couldn't use these settings: ${err.message}`;
		if (err.status === 429) return "Too many runs at once. Wait a moment and try again.";
		return "The model service had a problem. Try again in a moment.";
	}
	return "Couldn't reach the model service. Try again in a moment.";
}
function readPose(v) {
	if (!v || typeof v !== "object") return void 0;
	const p = v;
	const n = (k) => typeof p[k] === "number" && Number.isFinite(p[k]) ? p[k] : NaN;
	const pose = {
		azimuth: n("azimuth"),
		elevation: n("elevation"),
		roll: n("roll"),
		distance: n("distance")
	};
	return Object.values(pose).every(Number.isFinite) ? pose : void 0;
}
/** Rebuild the spec from untrusted JSON, keeping only known fields of the right type. */
function readSpec(v) {
	if (!v || typeof v !== "object") return null;
	const s = v;
	if (!KINDS.includes(s.kind)) return null;
	const finite = (x) => typeof x === "number" && Number.isFinite(x) ? x : void 0;
	const width = finite(s.width);
	const height = finite(s.height);
	if (!width || !height) return null;
	const spec = {
		kind: s.kind,
		width,
		height
	};
	const duration = finite(s.duration);
	if (duration !== void 0) spec.duration = duration;
	if (typeof s.ratioId === "string") spec.ratioId = s.ratioId.slice(0, 12);
	if (typeof s.centred === "boolean") spec.centred = s.centred;
	const an = s.anchor;
	if (an && typeof an === "object") {
		const ax = finite(an.x);
		const ay = finite(an.y);
		if (ax !== void 0 && ay !== void 0) spec.anchor = {
			x: ax,
			y: ay
		};
	}
	if (typeof s.prompt === "string") spec.prompt = s.prompt.slice(0, 400);
	const pose = readPose(s.pose);
	if (pose) spec.pose = pose;
	if (typeof s.model === "string") spec.model = s.model.slice(0, 60);
	if (typeof s.tier === "string") spec.tier = s.tier.slice(0, 12);
	if (okGuideUrl(s.guideUrl)) spec.guideUrl = s.guideUrl;
	return spec;
}
async function handleSubmit(req, deps) {
	const user = await signedIn(req, deps);
	if (user instanceof Response) return user;
	const b = await body(req);
	const spec = readSpec(b?.spec);
	if (!spec) return fail(400, "Missing or invalid job settings.");
	const mediaUrl = typeof b?.mediaUrl === "string" ? b.mediaUrl : "";
	if (!(deps.allowMediaUrl ?? httpsOnly)(mediaUrl)) return fail(400, "Upload the media first.");
	const planned = planJob(spec);
	if ("error" in planned) return fail(400, planned.error);
	const plan = planned.plan;
	const me = await deps.ledger.me(user.id);
	if (!me) return fail(404, ledgerMessage("NO_PROFILE", null), "NO_PROFILE");
	const hold = priceInPaise(plan.reserve, pricing(me));
	let runId;
	try {
		runId = await deps.ledger.reserve(user.id, plan.kind, plan.model, hold);
	} catch (err) {
		if (err instanceof LedgerError) {
			const now = await deps.ledger.me(user.id).catch(() => me);
			return fail(402, ledgerMessage(err.code, now, hold), err.code);
		}
		throw err;
	}
	try {
		const { requestId } = await deps.muapi.submit(plan.model, withMedia(plan, mediaUrl));
		await deps.ledger.attach(runId, requestId);
	} catch (err) {
		await deps.ledger.settle(runId, "failed", null, null, err instanceof Error ? err.message.slice(0, 300) : "submit failed");
		return fail(502, muapiMessage(err));
	}
	return json(202, {
		runId,
		model: plan.modelName,
		pricePaise: priceInPaise(plan.estimate, pricing(me)),
		heldPaise: hold,
		notes: plan.notes,
		tag: plan.tag
	});
}
async function handlePoll(req, deps) {
	const user = await signedIn(req, deps);
	if (user instanceof Response) return user;
	const runId = new URL(req.url).searchParams.get("run") ?? "";
	const run = await deps.ledger.getRun(runId);
	if (!run || run.user_id !== user.id) return fail(404, "Run not found.");
	const done = (status, outputUrl, error, chargedPaise) => json(200, {
		status,
		outputUrl,
		error,
		chargedPaise
	});
	if (run.status === "completed" || run.status === "failed") return done(run.status, run.output_url, run.error, run.charged_paise ?? 0);
	if (!run.request_id) return json(200, {
		status: "pending",
		phase: "starting"
	});
	let r;
	try {
		r = await deps.muapi.result(run.request_id);
	} catch {
		return json(200, {
			status: "pending",
			phase: "checking"
		});
	}
	if (r.status === "pending") return json(200, {
		status: "pending",
		phase: r.phase
	});
	if (r.status === "completed") {
		const out = r.outputs[0] ?? null;
		return done("completed", out, null, await deps.ledger.settle(run.id, "completed", r.costUsd ?? null, out, null));
	}
	const error = r.error ? `The model couldn't finish: ${r.error}` : "The model couldn't finish this one.";
	await deps.ledger.settle(run.id, "failed", r.refunded === false ? r.costUsd ?? null : null, null, error);
	return done("failed", null, error, 0);
}
// server/routes/jobs.ts
/** POST starts a run; GET ?run=<id> reports on it. */
function POST(req) {
	return guard(() => handleSubmit(req, depsFromEnv()));
}
function GET(req) {
	return guard(() => handlePoll(req, depsFromEnv()));
}
export { GET, POST };
