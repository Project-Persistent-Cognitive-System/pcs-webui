import { useEffect, useRef } from "react";
import sheetPoster from "./assets/fluted-glass.webp";
import narrowPoster from "./assets/fluted-glass-narrow.webp";
import type { GlassRenderer } from "./glass-shader";

export function FlutedGlass({ running }: { running: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const glass = canvas.parentElement!;
    const picture = glass.querySelector("picture")!;
    const banner = canvas.closest<HTMLElement>(".identity-stage")!;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let renderer: GlassRenderer | undefined;
    let inView = false;
    let disposed = false;
    let attempted = false;

    // On an embedded browser without WebGL the poster is the far plane.
    // The fixed rib highlights and the moving light field sit in front of it.
    function parallax(event: PointerEvent) {
      if (renderer || !inView || motion.matches || document.hidden || event.pointerType === "touch") return;
      const rect = banner.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width - .5;
      const y = (event.clientY - rect.top) / rect.height - .5;
      picture.style.translate = `${x * -5}% ${y * -6}%`;
    }
    function center() { picture.style.removeProperty("translate"); }

    async function sync() {
      const active = inView && !document.hidden && !motion.matches;
      glass.dataset.moving = String(active);
      if (!active) {
        renderer?.pause();
        center();
        if (motion.matches) delete canvas.dataset.ready;
        return;
      }
      if (!attempted) {
        attempted = true;
        try {
          const shader = await import("./glass-shader");
          if (disposed) return;
          renderer = shader.createGlassRenderer(canvas, banner);
        } catch { /* The local image remains visible if rendering is unavailable. */ }
      }
      if (!disposed && inView && !document.hidden && !motion.matches) renderer?.start();
    }
    function onLost(event: Event) {
      event.preventDefault();
      renderer?.dispose();
      renderer = undefined;
      delete canvas.dataset.ready;
    }
    function onRestored() { attempted = false; void sync(); }
    const observer = new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; void sync(); });
    observer.observe(banner);
    banner.addEventListener("pointermove", parallax, {passive:true});
    banner.addEventListener("pointerleave", center);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    canvas.addEventListener("webglcontextlost", onLost);
    canvas.addEventListener("webglcontextrestored", onRestored);
    return () => {
      disposed = true;
      observer.disconnect();
      banner.removeEventListener("pointermove", parallax);
      banner.removeEventListener("pointerleave", center);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestored);
      renderer?.dispose();
    };
  }, []);

  return <div className="identity-glass" data-running={running} aria-hidden="true">
    <picture><source media="(max-width: 40rem)" srcSet={narrowPoster} />
      <img src={sheetPoster} alt="" fetchPriority="high" /></picture>
    <canvas ref={canvasRef} />
    <div className="glass-caustic" /><div className="glass-ribs" />
    <i className="glass-glint" /><i className="glass-glint glass-glint-far" />
  </div>;
}
