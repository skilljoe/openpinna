// Impact Atlas data. Every number comes from a verified row of data/atlas-sources.csv
// (checked by atlas.test.ts). Places without a verified official record stay on the map
// as "Official record being compiled", with no estimate.
import data from '@/data/atlas.json';

export type Currency = 'USD' | 'CAD';
export type Country = 'US' | 'CA';
export type Note = { label: string; value: string; source?: string; sourceUrl?: string };

type Base = { id: string; code: string; label: string; state?: string; country: Country; lat: number; lng: number; context?: Note[] };
export type VerifiedPlace = Base & {
  status: 'verified';
  agency: string;
  amount: number;
  currency: Currency;
  period: string;
  measure: string;
  definition: string;
  source: string;
  sourceUrl: string;
  also: Note[];
};
export type CompilingPlace = Base & { status: 'compiling' };
export type AtlasPlace = VerifiedPlace | CompilingPlace;

export const ATLAS_AS_OF: string = data.asOf;
export const ATLAS_AS_OF_LABEL = new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(`${data.asOf}T00:00:00Z`));
export const verifiedPlaces: VerifiedPlace[] = (data.verified as Omit<VerifiedPlace, 'status'>[]).map((p) => ({ ...p, status: 'verified' as const }));
export const compilingPlaces: CompilingPlace[] = (data.compiling as Omit<CompilingPlace, 'status'>[]).map((p) => ({ ...p, status: 'compiling' as const }));
export const atlasPlaces: AtlasPlace[] = [...verifiedPlaces, ...compilingPlaces];

export const COMPILING_LABEL = 'Official record being compiled';
export const countryName = (c: Country) => (c === 'CA' ? 'Canada' : 'United States');

// $309.5M, C$21.6M, $2.3M: one decimal in millions, currency always shown.
export function formatMoney(amount: number, currency: Currency) {
  const prefix = currency === 'CAD' ? 'C$' : '$';
  const millions = amount / 1_000_000;
  return `${prefix}${millions.toFixed(millions >= 100 ? 1 : 2)}M`;
}

export const placeName = (p: AtlasPlace) => (p.state && p.country === 'CA' ? `${p.label}, ${p.state}` : p.label);
export const headline = (p: AtlasPlace) => (p.status === 'verified' ? formatMoney(p.amount, p.currency) : COMPILING_LABEL);
