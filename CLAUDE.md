# re-frame - shot reframing

Reframe a photo or video after it was shot: change the aspect ratio (generative
expand fills the new edges) or move the camera angle. Website, phone PWA and Windows
app now; Premiere, Resolve and Final Cut Pro plugins later. Runs go to muapi.ai.

## Run / test / ship
- Dev: preview `reframe-web` from `Desktop/Projects/.claude/launch.json` (port 5188).
- `npm --prefix reframe/web test` - `node:test`: core, pricing, server, and the SQL
  wallet rules on real Postgres via PGlite (`test/pg-harness.ts` stubs Supabase's auth).
- `npm --prefix reframe/web run build` - typecheck, Vite build, then bundles
  `server/routes/*.ts` into self-contained `api/*.js` (generated - never edit api/).
- Live: https://re-frame-app.vercel.app. Deploy: `npx.cmd --yes vercel deploy --prod --yes`,
  only from `reframe/web` (elsewhere it creates a new Vercel project). Setup: `reframe/SETUP.md`.
- Desktop (`desktop/`, Electron): `npm start` runs it, `run dist` builds `release/rfm-setup-*.exe` (unsigned).
  Built with `vite --mode desktop`; user's own muapi key, encrypted in main.cjs. `muapi.cjs` is generated.
- Release: bump the version, `run dist`, then `gh release create vX.Y.Z <exe renamed rfm-setup.exe>
  --repo yashguptaaaaaaaa/rfm-download` (public; the installer is over Vercel's 100 MB limit).
- Source: PUBLIC repo `yashguptaaaaaaaa/rfm` (main). Commit as `Yash <314133298+yashguptaaaaaaaa@users.noreply.github.com>`.
- `/app.html?fake`: local fake provider (yellow badge), free. `reframe-dev-solo` (5190): solo mode.
- `reframe-dev-api` (5189): real handlers + SQL on PGlite, any email signs in, `admin@dev.test` is
  admin. Editing anything the plugin imports restarts it with an empty DB.
- Pane testing: put an in-page File into `#file-input` via `DataTransfer`; record with setTimeout, not rAF.

## Map
- `web/src/core/` - pure, shared by browser AND server: `frame.ts` (geometry), `camera.ts` (pose),
  `models.ts` (offered models + prices; server allowlist), `jobs.ts` (`planJob(spec)`),
  `pricing.ts` (`priceInPaise`, same rule as SQL `price_paise`).
- `web/server/` - `handlers.ts`, `solo.ts` (live editor: `SOLO_PASSCODE` + `MUAPI_KEY`), `admin.ts`,
  `muapi.ts`, `supabase.ts`, `env.ts`; `routes/` bundles into `web/api/*.js`. `.env.example` lists settings.
- `web/src/app/` - editor UI: main, media, stage (drag to place), clip, orbit (3D view), panel,
  model-picker, result, history; `provider.ts` (fake), `desktop.ts`.
- Shelved (wallets): `web/admin.html`, `src/admin/`, `auth.ts`, `account.ts`, `wallet.ts`, `supabase/migrations/`.
- `web/dev/` - `api-plugin.ts` (dev back end), `pg.ts` (PGlite harness).

## Rules - don't break
- Nothing processes until the user hits Send or Preview. No auto-runs, ever.
- The muapi key and Supabase service key live only in server env vars. Never commit, log, or type one.
- The server re-plans every job from the spec (`planJob`); never trust a model or price from the browser.
- Money only moves through the SQL functions; reserve before submit, settle once with muapi's real cost.
- Never press Send/Preview against the real service yourself: every run spends Yash's muapi float.
- No way to add real money until a gateway's verified webhook exists. `testTopups` stays dev-only.
- Be honest in UI copy about limits (video stays centred, coarse angles, video angle experimental).

## Gotchas
- Use Vite 8, not 6: Application Control blocks Rollup's native binary here.
- Node runs the TS tests by type-stripping: `.ts` import extensions, no TS-only syntax.
- muapi unknowns until a real run: `get_upload_url` shape, multi-angle direction (`ORBIT_SIGN`).
- Read `import.meta.env.X` directly, never via a variable, or the build can't strip dev code.

## Status (2026-12-08)
Web and Windows 0.4.1 are live: drag-to-place for photos, and the Angle view shows the real
photo/video. Checked in fake mode only; no real angle render or grey-area fill run is verified.

## History
Brain tags `reframe` (and `vantage`, the old working name).
