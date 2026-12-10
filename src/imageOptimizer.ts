import type { SyntheticEvent } from "react";

export type OptimizedImageFit = "cover" | "inside";

export function optimizedImageUrl(
  source: string,
  {
    width,
    height,
    fit = "cover",
    quality = 80,
  }: {
    width: number;
    height?: number;
    fit?: OptimizedImageFit;
    quality?: number;
  },
): string {
  const params = new URLSearchParams({
    url: source,
    w: String(width),
    fit,
    q: String(quality),
  });
  if (height !== undefined) params.set("h", String(height));

  return `/api/image?${params.toString()}`;
}

export function optimizedImageSrcSet(
  source: string,
  widths: number[],
  fit: OptimizedImageFit = "cover",
): string {
  return widths
    .map((width) => {
      const height = fit === "cover" ? width : undefined;
      return `${optimizedImageUrl(source, { width, height, fit })} ${width}w`;
    })
    .join(", ");
}

export function restoreOriginalImage(event: SyntheticEvent<HTMLImageElement>) {
  const image = event.currentTarget;
  const originalSrc = image.dataset.originalSrc;

  image.onerror = null;
  if (!originalSrc) return;

  image.removeAttribute("srcset");
  image.removeAttribute("sizes");
  image.src = originalSrc;
}
