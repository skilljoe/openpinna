// Builds the responsive photo set in client/public/brand/responsive/ from the original photos in
// client/public/brand/. Run with `pnpm images` after replacing a photo, and commit the output.
// Each photo gets AVIF and WebP files at several widths (never wider than the original), which
// client/src/components/ResponsiveImage.tsx and the hero style in index.css serve by screen size.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { PHOTOS } from '../client/src/lib/photos.ts';

const root = path.resolve(import.meta.dirname, '..');
const outDir = path.join(root, 'client/public/brand/responsive');
fs.mkdirSync(outDir, { recursive: true });

for (const [name, photo] of Object.entries(PHOTOS)) {
  const source = path.join(root, 'client/public', photo.original);
  const { width: srcWidth = 0 } = await sharp(source).metadata();
  for (const width of photo.widths) {
    if (width > srcWidth) throw new Error(`${name}: ${width}px is wider than the ${srcWidth}px original`);
    const base = sharp(source).resize({ width, withoutEnlargement: true });
    const avif = path.join(outDir, `${name}-${width}.avif`);
    const webp = path.join(outDir, `${name}-${width}.webp`);
    await base.clone().avif({ quality: 52, effort: 6 }).toFile(avif);
    await base.clone().webp({ quality: photo.alpha ? 90 : 80, alphaQuality: 100, effort: 6 }).toFile(webp);
    console.log(`${name} ${width}px: avif ${(fs.statSync(avif).size / 1024).toFixed(0)} KB, webp ${(fs.statSync(webp).size / 1024).toFixed(0)} KB`);
  }
}
