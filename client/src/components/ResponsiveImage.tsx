// Serves a site photo as AVIF or WebP at the width the screen needs (see lib/photos.ts and
// scripts/images.ts), with the original file as the fallback. Width and height are set so the
// page doesn't jump while the image loads.
import type { ImgHTMLAttributes } from 'react';
import { PHOTOS, srcSet, type PhotoName } from '@/lib/photos';

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src' | 'srcSet' | 'width' | 'height'> & { name: PhotoName; alt: string; sizes: string; priority?: boolean };

export function ResponsiveImage({ name, alt, sizes, priority = false, ...img }: Props) {
  const photo = PHOTOS[name];
  return <picture className="responsive-picture">
    <source type="image/avif" srcSet={srcSet(name, 'avif')} sizes={sizes} />
    <source type="image/webp" srcSet={srcSet(name, 'webp')} sizes={sizes} />
    <img src={photo.original} alt={alt} width={photo.width} height={photo.height} loading={priority ? 'eager' : 'lazy'} decoding={priority ? 'sync' : 'async'} {...img} />
  </picture>;
}
