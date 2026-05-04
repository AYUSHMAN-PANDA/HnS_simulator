/** Cap DPR so huge 3× phones do not melt the GPU on wide maps. */
export const MAX_CANVAS_PIXEL_RATIO = 3;

export function getClampedDevicePixelRatio(): number {
  if (typeof window === "undefined") return 1;
  return Math.min(MAX_CANVAS_PIXEL_RATIO, Math.max(1, window.devicePixelRatio || 1));
}

/** Thesis / print: minimum long edge for exported PNG (source is scaled up with crisp nearest-neighbor). */
export const PNG_EXPORT_LONG_EDGE_PX = 4800;

/** Hard cap on export long edge to avoid accidental multi‑hundred‑MB files. */
export const PNG_EXPORT_MAX_LONG_EDGE_PX = 8192;
