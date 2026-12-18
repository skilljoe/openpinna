// Impact Atlas data. Each place carries one or more figures, each tied to its own period and
// source and labelled by kind:
// - official: read in a government record (checked against data/atlas-sources.csv by atlas.test.ts)
// - reported: published by a news organization or research group, linked where possible
// - estimate: OpenPinna's own estimate from compiled public reporting, checked by the team
// The map headline is the place's largest figure, shown with that figure's kind, period and source.
// Figures measure different things, so they are never added together or ranked.
import data from '../data/atlas.json' with { type: 'json' };

export type Currency = 'USD' | 'CAD';
export type Country = 'US' | 'CA';
export type Kind = 'official' | 'reported' | 'estimate';
export type Note = { label: string; value: string; source?: string; sourceUrl?: string };

export type Figure = {
  kind: Kind;
  amount: number;
  currency: Currency;
  period: string;
  measure: string;
  source: string;
  sourceUrl?: string;
  definition?: string;
  agency?: string;
  note?: string;
  approximate?: boolean;
  also?: Note[];
};
export type AtlasPlace = { id: string; code: string; label: string; state?: string; country: Country; lat: number; lng: number; figures: Figure[] };
export type OfficialFigure = Figure & { kind: 'official'; agency: string; definition: string; sourceUrl: string; also: Note[] };
// A place's primary official record, for the Data page ledger and the source list.
export type VerifiedPlace = AtlasPlace & OfficialFigure;

export const ATLAS_AS_OF: string = data.asOf;
export const ATLAS_AS_OF_LABEL = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${data.asOf}T00:00:00Z`));
export const atlasPlaces = data.places as AtlasPlace[];

export const KIND_LABEL: Record<Kind, string> = { official: 'Official record', reported: 'Reported figure', estimate: 'OpenPinna estimate' };
export const KIND_EXPLAINER: Record<Kind, string> = {
  official: 'Read in a government record, such as a comptroller, law department or police budget report.',
  reported: 'Published by a news organization or research group from public records.',
  estimate: 'Estimated by OpenPinna from compiled public reporting and checked by our team. Directional, not an audited total.',
};

export const headlineFigure = (p: AtlasPlace): Figure => p.figures.reduce((best, f) => (f.amount > best.amount ? f : best));
export const verifiedPlaces: VerifiedPlace[] = atlasPlaces.flatMap((p) => {
  const f = p.figures.find((x): x is OfficialFigure => x.kind === 'official');
  return f ? [{ ...p, ...f }] : [];
});

export const countryName = (c: Country) => (c === 'CA' ? 'Canada' : 'United States');

// $309.5M, C$21.59M, $2.27M: millions, currency always shown. A billion or more reads in
// billions ($1.70B, not $1704M), so no figure looks capped at "1000M".
// Precise form for ledgers ($309.51M, $1.704B); compact form for the map ($45.0M, $1.70B).
export function formatMoney(amount: number, currency: Currency, approximate = false, compact = false) {
  const prefix = `${approximate ? '~' : ''}${currency === 'CAD' ? 'C$' : '$'}`;
  const millions = amount / 1_000_000;
  const digits = compact ? (millions >= 100 ? 0 : millions >= 1 ? 1 : 2) : (millions >= 100 ? 1 : 2);
  const inMillions = millions.toFixed(digits);
  if (Number(inMillions) >= 1000) return `${prefix}${(millions / 1000).toFixed(compact ? 2 : 3)}B`;
  return `${prefix}${inMillions}M`;
}
export const figureMoney = (f: Figure) => formatMoney(f.amount, f.currency, f.approximate, true);

export const placeName = (p: AtlasPlace) => (p.state ? `${p.label}, ${p.state}` : p.label);
export const headline = (p: AtlasPlace) => figureMoney(headlineFigure(p));

// Opening view of the atlas map: all of North America.
export const MAP_VIEW = { center: [43, -100] as [number, number], zoom: 3.7 };
