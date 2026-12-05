// The site's photos and logo, with the widths built for each by scripts/images.ts.
// `original` is the file the responsive set is built from; it also stays the fallback.
export type Photo = { original: string; width: number; height: number; widths: number[]; alpha?: boolean };

export const PHOTOS = {
  hero: { original: '/brand/openpinna-hero.webp', width: 1920, height: 1080, widths: [1440, 1920] },
  community: { original: '/brand/openpinna-community.webp', width: 1920, height: 1440, widths: [640, 960, 1280, 1920] },
  evidence: { original: '/brand/openpinna-evidence.webp', width: 1920, height: 1440, widths: [640, 960, 1280, 1920] },
  logo: { original: '/brand/openpinna-logo.png', width: 640, height: 97, widths: [320, 640], alpha: true },
} satisfies Record<string, Photo>;

export type PhotoName = keyof typeof PHOTOS;

export const srcSet = (name: PhotoName, format: 'avif' | 'webp') =>
  PHOTOS[name].widths.map((w) => `/brand/responsive/${name}-${w}.${format} ${w}w`).join(', ');
