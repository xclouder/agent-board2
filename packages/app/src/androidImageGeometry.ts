export type ImagePoint = { x: number; y: number };
export type ImageSize = { width: number; height: number };
export type ImageView = ImagePoint & { zoom: number };

const minZoom = 0.25;
const maxZoom = 8;

export function fitAndroidImage(image: ImageSize, viewport: ImageSize, padding = 16): ImageSize {
  const scale = Math.min(1, Math.max(1, viewport.width - padding * 2) / image.width,
    Math.max(1, viewport.height - padding * 2) / image.height);
  return { width: image.width * scale, height: image.height * scale };
}

function containedOffset(offset: number, content: number, viewport: number) {
  return content <= viewport ? (viewport - content) / 2 : Math.min(0, Math.max(viewport - content, offset));
}

export function containAndroidImage(next: ImageView, fit: ImageSize, viewport: ImageSize): ImageView {
  return { zoom: next.zoom, x: containedOffset(next.x, fit.width * next.zoom, viewport.width),
    y: containedOffset(next.y, fit.height * next.zoom, viewport.height) };
}

export function zoomAndroidImage(current: ImageView, nextZoom: number, anchor: ImagePoint, target: ImagePoint,
  fit: ImageSize, viewport: ImageSize): ImageView {
  const zoom = Math.min(maxZoom, Math.max(minZoom, nextZoom));
  const relative = zoom / current.zoom;
  return containAndroidImage({ zoom, x: target.x - (anchor.x - current.x) * relative,
    y: target.y - (anchor.y - current.y) * relative }, fit, viewport);
}
