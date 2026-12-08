/**
 * Play / pause and a scrubber for a loaded video, under the canvas in both tabs.
 * The frame you stop on is the one a Preview is made from.
 */
import { formatDuration } from "./media";

export interface ClipEls {
  root: HTMLElement;
  play: HTMLButtonElement;
  range: HTMLInputElement;
  time: HTMLElement;
}

export interface Clip {
  attach(v: HTMLVideoElement | null): void;
}

const PLAY = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 2.5v11l9-5.5z" fill="currentColor"/></svg>';
const PAUSE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor"/></svg>';

export function initClip(els: ClipEls): Clip {
  let video: HTMLVideoElement | null = null;
  let scrubbing = false;

  function paint(): void {
    if (!video) return;
    const d = Number.isFinite(video.duration) ? video.duration : 0;
    els.play.innerHTML = video.paused ? PLAY : PAUSE;
    els.play.setAttribute("aria-label", video.paused ? "Play" : "Pause");
    if (!scrubbing) els.range.value = d ? String((video.currentTime / d) * 1000) : "0";
    els.time.textContent = `${formatDuration(video.currentTime)} / ${formatDuration(d)}`;
  }

  els.play.addEventListener("click", () => {
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  });
  els.range.addEventListener("input", () => {
    if (!video || !Number.isFinite(video.duration)) return;
    scrubbing = true;
    video.pause();
    video.currentTime = (Number(els.range.value) / 1000) * video.duration;
  });
  els.range.addEventListener("change", () => {
    scrubbing = false;
  });

  return {
    attach(v) {
      if (video === v) return;
      if (video) {
        video.removeEventListener("timeupdate", paint);
        video.removeEventListener("seeked", paint);
        video.removeEventListener("play", paint);
        video.removeEventListener("pause", paint);
      }
      video = v;
      els.root.hidden = !v;
      if (!v) return;
      v.addEventListener("timeupdate", paint);
      v.addEventListener("seeked", paint);
      v.addEventListener("play", paint);
      v.addEventListener("pause", paint);
      paint();
    },
  };
}

/**
 * The video's current frame as a JPEG, at most 2048 px on the long side: the
 * preview models work below that, and a 4K frame is several MB to upload and fetch.
 */
export async function grabFrame(v: HTMLVideoElement, baseName: string): Promise<File> {
  const k = Math.min(1, 2048 / Math.max(v.videoWidth, v.videoHeight));
  const c = document.createElement("canvas");
  c.width = Math.round(v.videoWidth * k);
  c.height = Math.round(v.videoHeight * k);
  const g = c.getContext("2d");
  if (!g) throw new Error("Couldn't read the frame.");
  g.drawImage(v, 0, 0, c.width, c.height);
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
  if (!blob) throw new Error("Couldn't read the frame.");
  const t = v.currentTime.toFixed(1).replace(".", "s");
  return new File([blob], `${baseName}-frame-${t}.jpg`, { type: "image/jpeg" });
}
