import { depsFromEnv, guard } from "../env.ts";
import { handleUpload, handleUploadRelay } from "../handlers.ts";

/** POST asks for a direct-upload link; PUT ?relay=1 sends a small file through us. */
export function POST(req: Request): Promise<Response> {
  return guard(() => handleUpload(req, depsFromEnv()));
}

export function PUT(req: Request): Promise<Response> {
  return guard(() => handleUploadRelay(req, depsFromEnv()));
}
