// Drag to turn, scroll or pinch to zoom, click to pick a place.
import type { LatLon } from "../types.ts";
import type { Camera } from "./camera.ts";

/** A press that moved further than this was a drag, px. */
const CLICK_PX = 5;

export function addControls(canvas: HTMLCanvasElement, camera: Camera, onPick: (at: LatLon) => void): void {
  const pointers = new Map<number, { x: number; y: number }>();
  let travelled = 0;
  const gap = () => {
    const [a, b] = [...pointers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    travelled = pointers.size > 1 ? Infinity : 0;
    camera.grab();
  });
  canvas.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    const before = pointers.size === 2 ? gap() : 0;
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (pointers.size === 2) {
      if (before > 0) camera.zoomBy(gap() / before);
      return;
    }
    const [dx, dy] = [e.offsetX - last.x, e.offsetY - last.y];
    travelled += Math.hypot(dx, dy);
    camera.drag(dx, dy);
  });
  canvas.addEventListener("pointerup", (e) => {
    pointers.delete(e.pointerId);
    if (travelled > CLICK_PX) return;
    const at = camera.placeAt(e.offsetX, e.offsetY);
    if (at) onPick(at);
  });
  canvas.addEventListener("pointercancel", (e) => pointers.delete(e.pointerId));
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      camera.zoomBy(Math.exp(-e.deltaY * 0.0015));
    },
    { passive: false },
  );
}
