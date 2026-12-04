Brand and photography files used by the site.

In place:

- openpinna-logo.png: primary wordmark, transparent, 640px wide. Taken from the logo embedded in the OpenPinna pitch deck (same artwork as IMG_6562.PNG in the "Pinna collateral" Drive folder). Do not redraw or regenerate it.
- openpinna-mark.png: the symbol alone, 512×512, transparent. Also used as the logo in the homepage's Organization structured data.
- ../favicon.ico, ../favicon.png, ../apple-touch-icon.png: made from the mark.
- ../og/openpinna-1200x630.jpg: social share card, a plain brand graphic (white field, indigo type, magenta-to-indigo bar). No photography, nothing AI-generated.

- openpinna-hero.webp, openpinna-community.webp, openpinna-evidence.webp: the original photos, byte for byte as served by the live openpinna.ca (/manus-storage/ files of the same names with a .jpg extension, which were really WebP).

- responsive/: AVIF and WebP copies of the photos and logo at several widths, built from the files above by `pnpm images` (scripts/images.ts). The site serves these; the originals stay as the fallback and the source. After replacing a photo, run `pnpm images` and commit the output.

The Impact Atlas is an interactive Leaflet map on OpenStreetMap tiles. It needs no outline image.

Brand rule: use supplied assets, authentic photography or clean brand graphics. No AI-looking imagery.
