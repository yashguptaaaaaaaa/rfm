import { depsFromEnv, guard } from "../env.ts";
import { handleMe } from "../handlers.ts";

export function GET(req: Request): Promise<Response> {
  return guard(() => handleMe(req, depsFromEnv()));
}
