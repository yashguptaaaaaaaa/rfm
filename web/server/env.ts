/**
 * Real dependencies from environment variables (set in Vercel, never committed):
 *   MUAPI_KEY                   the host's muapi.ai key
 *   SUPABASE_URL                https://<project>.supabase.co
 *   SUPABASE_ANON_KEY           public anon key (used only to check sign-ins)
 *   SUPABASE_SERVICE_ROLE_KEY   service-role key (server only)
 *   ADMIN_EMAILS                comma-separated emails allowed on /admin.html (optional)
 */
import type { Deps } from "./handlers.ts";
import { createMuapi } from "./muapi.ts";
import { createSupabase } from "./supabase.ts";

let cached: Deps | null = null;

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Server is missing the ${name} setting.`);
  return v;
}

export function depsFromEnv(): Deps {
  if (cached) return cached;
  const { auth, ledger } = createSupabase(need("SUPABASE_URL"), need("SUPABASE_ANON_KEY"), need("SUPABASE_SERVICE_ROLE_KEY"));
  const adminEmails = (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  cached = { muapi: createMuapi(need("MUAPI_KEY")), auth, ledger, adminEmails };
  return cached;
}

/** Turn a crash into a plain JSON 500 so the editor can show it. */
export async function guard(run: () => Promise<Response>): Promise<Response> {
  try {
    return await run();
  } catch (err) {
    console.error(err);
    const msg = err instanceof Error && err.message.startsWith("Server is missing") ? err.message : "Something went wrong on our side.";
    return new Response(JSON.stringify({ error: msg }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
}
