import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/landing.css";
import { initHeroDemo } from "./hero-demo";
import { initPixels } from "./pixels";

const nav = document.querySelector<HTMLElement>(".nav");
if (nav) {
  const onScroll = (): void => {
    nav.classList.toggle("is-scrolled", window.scrollY > 8);
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
}

const pixels = document.querySelector<HTMLCanvasElement>(".pixels");
if (pixels) initPixels(pixels);

const demo = document.querySelector<HTMLElement>("#demo");
if (demo) initHeroDemo(demo);
