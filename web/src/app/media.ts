/**
 * Load a local photo or video into memory for preview. Nothing leaves the
 * machine here: the file is only read through an object URL.
 */

export type MediaKind = "image" | "video";

export interface LoadedMedia {
  kind: MediaKind;
  file: File;
  url: string;
  width: number;
  height: number;
  /** Seconds, videos only. */
  duration?: number;
  element: HTMLImageElement | HTMLVideoElement;
  /** Small still used for the blurred hint behind the generated area. */
  ghost: HTMLImageElement | HTMLCanvasElement;
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"];
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
const VIDEO_TIMEOUT_MS = 15000;

export class MediaError extends Error {}

/** Windows often leaves .mov types empty, so fall back to the extension. */
export function kindOf(file: File): MediaKind | null {
  if (IMAGE_TYPES.includes(file.type)) return "image";
  if (VIDEO_TYPES.includes(file.type)) return "video";
  if (!file.type || file.type === "application/octet-stream") {
    if (IMAGE_EXT.test(file.name)) return "image";
    if (VIDEO_EXT.test(file.name)) return "video";
  }
  return null;
}

export async function loadMedia(file: File): Promise<LoadedMedia> {
  const kind = kindOf(file);
  if (!kind) throw new MediaError(`"${file.name}" isn't a supported photo or video. Use JPG, PNG, WebP, MP4, MOV or WebM.`);
  const url = URL.createObjectURL(file);
  try {
    return kind === "image" ? await loadImage(file, url) : await loadVideo(file, url);
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export function releaseMedia(m: LoadedMedia): void {
  if (m.element instanceof HTMLVideoElement) {
    m.element.pause();
    m.element.removeAttribute("src");
    m.element.load();
  }
  // The object URL stays alive: the session history shows it as "Before".
}

async function loadImage(file: File, url: string): Promise<LoadedMedia> {
  const img = new Image();
  img.alt = "";
  img.decoding = "async";
  img.src = url;
  try {
    await img.decode();
  } catch {
    throw new MediaError(`Couldn't read "${file.name}". The file may be damaged.`);
  }
  const ghost = new Image();
  ghost.alt = "";
  ghost.src = url;
  return { kind: "image", file, url, width: img.naturalWidth, height: img.naturalHeight, element: img, ghost };
}

function loadVideo(file: File, url: string): Promise<LoadedMedia> {
  const v = document.createElement("video");
  v.muted = true;
  v.loop = true;
  v.playsInline = true;
  v.preload = "auto";
  v.src = url;

  const codecHint = `This browser can't play "${file.name}". MOV files are often ProRes or HEVC; export an H.264 MP4 and try again.`;

  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => fail(codecHint), VIDEO_TIMEOUT_MS);
    function cleanup(): void {
      window.clearTimeout(timer);
      v.removeEventListener("loadeddata", ok);
      v.removeEventListener("error", onError);
    }
    function fail(msg: string): void {
      cleanup();
      reject(new MediaError(msg));
    }
    function onError(): void {
      fail(codecHint);
    }
    function ok(): void {
      cleanup();
      if (!v.videoWidth || !v.videoHeight) return fail(codecHint);
      const ghost = document.createElement("canvas");
      const gw = 160;
      ghost.width = gw;
      ghost.height = Math.max(1, Math.round((gw * v.videoHeight) / v.videoWidth));
      ghost.getContext("2d")?.drawImage(v, 0, 0, ghost.width, ghost.height);
      void v.play().catch(() => undefined);
      resolve({
        kind: "video",
        file,
        url,
        width: v.videoWidth,
        height: v.videoHeight,
        duration: Number.isFinite(v.duration) ? v.duration : undefined,
        element: v,
        ghost,
      });
    }
    v.addEventListener("loadeddata", ok);
    v.addEventListener("error", onError);
  });
}

export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDuration(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}
