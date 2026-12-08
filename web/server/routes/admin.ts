import { depsFromEnv, guard } from "../env.ts";
import { handleAdminGet, handleAdminPost } from "../admin.ts";

export function GET(req: Request): Promise<Response> {
  return guard(() => handleAdminGet(req, depsFromEnv()));
}

export function POST(req: Request): Promise<Response> {
  return guard(() => handleAdminPost(req, depsFromEnv()));
}
