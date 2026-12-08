import { depsFromEnv, guard } from "../env.ts";
import { handlePoll, handleSubmit } from "../handlers.ts";

/** POST starts a run; GET ?run=<id> reports on it. */
export function POST(req: Request): Promise<Response> {
  return guard(() => handleSubmit(req, depsFromEnv()));
}

export function GET(req: Request): Promise<Response> {
  return guard(() => handlePoll(req, depsFromEnv()));
}
