import { depsFromEnv, guard } from "../env.ts";
import { handleWallet } from "../handlers.ts";

export function POST(req: Request): Promise<Response> {
  return guard(() => handleWallet(req, depsFromEnv()));
}
