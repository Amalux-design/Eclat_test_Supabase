import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigate } from "react-router-dom";

/**
 * Phones: drag a page sideways to move between tabs (bottom-bar order).
 * The page and the nav highlight follow the finger; letting go past a third
 * of the screen (or with a quick flick) slides the page off and the next one
 * in from the other side. No fades, so nothing flashes.
 *
 * Ignores gestures that start on things that already swipe (calendar months,
 * filter chips, photos), in form fields, near the screen edges (system back
 * gesture), and anything more vertical than sideways.
 */
export function useSwipeTabs(main: React.RefObject<HTMLElement | null>, paths: string[]) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const state = useRef({ pathname, paths });
  // Kept current after each render (not during it), before the effects below read it.
  useLayoutEffect(() => {
    state.current = { pathname, paths };
  });

  // Which entrance the next page plays. Set once per navigation, before the
  // new page paints, and never removed mid-animation: changing it later would
  // restart the page's animation and make it flash.
  const pending = useRef<"next" | "prev" | null>(null);
  const prevPath = useRef(pathname);

  // New tab is on screen: hand the highlight back to --active before paint.
  useLayoutEffect(() => {
    const nav = document.querySelector<HTMLElement>(".bottom-nav");
    nav?.style.setProperty("--swipe", "0");
    // Tab taps slide too, in the direction of the tab: no fades anywhere.
    const root = document.documentElement;
    const { paths } = state.current;
    const from = paths.indexOf(prevPath.current);
    const to = paths.indexOf(pathname);
    const dir = pending.current ?? (from < 0 || to < 0 || from === to ? null : to > from ? "next" : "prev");
    if (dir && window.innerWidth < 1024) root.dataset.swipe = dir;
    else delete root.dataset.swipe;
    pending.current = null;
    prevPath.current = pathname;
  }, [pathname]);

  useEffect(() => {
    const el = main.current;
    if (!el) return;
    // `vx`/`vt`: a recent point, so a flick is judged on the last moment of the
    // drag, not averaged over a slow start or a pause before it.
    let d: { x: number; y: number; vx: number; vt: number; dx: number; lock: "x" | "y" | null; page: HTMLElement | null } | null = null;
    let busy = false;
    const nav = () => document.querySelector<HTMLElement>(".bottom-nav");

    const neighbour = (dx: number) => {
      const { pathname, paths } = state.current;
      const i = paths.indexOf(pathname);
      const n = i + (dx < 0 ? 1 : -1);
      return i < 0 || n < 0 || n >= paths.length ? null : paths[n];
    };

    const onStart = (e: TouchEvent) => {
      d = null;
      if (busy || e.touches.length !== 1 || window.innerWidth >= 1024) return;
      const t = e.touches[0];
      const target = e.target as HTMLElement;
      // Anywhere on the signed-in screen, not just inside <main>: a short page
      // (a few bookings) leaves empty space below it that must swipe too.
      // Sheets and dialogs are portalled to <body>, outside the shell.
      if (!target.closest(".app-shell") || target.closest(".bottom-nav")) return;
      if (t.clientX < 18 || t.clientX > window.innerWidth - 18) return;
      if (target.closest(".cal-track, .chip-row, .photo-strip, input, textarea, select, [data-no-swipe]")) return;
      d = { x: t.clientX, y: t.clientY, vx: 0, vt: performance.now(), dx: 0, lock: null, page: el.querySelector(".page") };
    };

    const onMove = (e: TouchEvent) => {
      if (!d || !d.page) return;
      const t = e.touches[0];
      const dx = t.clientX - d.x;
      const dy = t.clientY - d.y;
      if (!d.lock) {
        if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
        // Sideways wins ties: a thumb's arc is rarely dead level.
        d.lock = Math.abs(dx) >= Math.abs(dy) ? "x" : "y";
        if (d.lock === "x") {
          d.page.style.transition = "none";
          nav()?.classList.add("dragging");
        }
      }
      if (d.lock !== "x") return;
      // Rubber band where there's no tab to go to.
      const now = performance.now();
      if (now - d.vt > 80) {
        d.vx = d.dx;
        d.vt = now;
      }
      d.dx = neighbour(dx) ? dx : dx * 0.22;
      d.page.style.transform = `translate3d(${d.dx}px,0,0)`;
      if (neighbour(dx)) nav()?.style.setProperty("--swipe", String(-d.dx / window.innerWidth));
    };

    const onEnd = (e: TouchEvent) => {
      if (!d || d.lock !== "x" || !d.page) {
        d = null;
        return;
      }
      const { page, dx } = d;
      const w = window.innerWidth;
      // Flick speed over the last ~80ms, in the direction of the drag.
      const speed = ((dx - d.vx) * Math.sign(dx)) / Math.max(16, performance.now() - d.vt);
      // The system took the touch (call, notification shade): never change tab on that.
      const cancelled = e.type === "touchcancel";
      const target = neighbour(dx);
      const n = nav();
      n?.classList.remove("dragging");
      d = null;

      if (target && !cancelled && (Math.abs(dx) > w / 3 || (speed > 0.35 && Math.abs(dx) > 30))) {
        busy = true;
        const dir = dx < 0 ? -1 : 1;
        page.style.transition = "transform 0.24s cubic-bezier(0.4, 0, 1, 1)";
        page.style.transform = `translate3d(${dir * w}px,0,0)`;
        n?.style.setProperty("--swipe", String(-dir));
        window.setTimeout(() => {
          pending.current = dir < 0 ? "next" : "prev";
          navigate(target); // each tab restores its own scroll (useTabScroll)
          window.setTimeout(() => (busy = false), 420);
        }, 230);
      } else {
        page.style.transition = "transform 0.35s cubic-bezier(0.32, 0.72, 0, 1)";
        page.style.transform = "";
        n?.style.setProperty("--swipe", "0");
      }
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: true });
    document.addEventListener("touchend", onEnd, { passive: true });
    document.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onEnd);
    };
  }, [main, navigate]);
}
