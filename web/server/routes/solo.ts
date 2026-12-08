import { guard } from "../env.ts";
import { createMuapi } from "../muapi.ts";
import { handleSolo } from "../solo.ts";

/** Solo mode: the host's own runs on MUAPI_KEY, unlocked by SOLO_PASSCODE. Needs no Supabase. */
function run(req: Request): Promise<Response> {
  return guard(async () => {
    const key = process.env.MUAPI_KEY;
    if (!key) throw new Error("Server is missing the MUAPI_KEY setting.");
    return handleSolo(req, { muapi: createMuapi(key), passcode: process.env.SOLO_PASSCODE });
  });
}

export const GET = run;
export const POST = run;
export const PUT = run;
