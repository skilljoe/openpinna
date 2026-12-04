// Impact Atlas section: the cost of preventable harm, from official records, reported figures and
// labelled OpenPinna estimates, as the case for prevention.
import { ArrowUpRight } from 'lucide-react';
import { LeafletMapExplorer } from '@/components/LeafletMapExplorer';
import { verifiedPlaces } from '@/lib/atlas';

export function ImpactAtlasSection() {
  return <section className="impact-section section-pad" id="impact"><div className="shell">
    <div className="section-heading split-grid"><div><p className="eyebrow">03 · Impact atlas</p><h2>What harm costs<br /><span>a community.</span></h2></div><p className="section-aside">Every settlement is a person harmed, an officer's career affected and public money that could have gone to services. This map brings official figures together so cities and departments can see the cost of the status quo and plan for prevention.</p></div>
    <LeafletMapExplorer />
    <div className="methodology" id="sources"><p className="eyebrow">How to read the atlas</p><p>Every figure is labelled as one of three kinds: an official record read in a city's own documents, a figure reported by a named study or newsroom, or an OpenPinna estimate built from compiled public reporting. Each keeps its own period, definition and source. A marker shows the place's largest figure, and the card lists every other figure beside it. Figures are never added together or ranked, and currencies are never converted.</p>
      <div className="source-row"><span>Official records used</span>{verifiedPlaces.map((p) => <a key={p.id} href={p.sourceUrl} target="_blank" rel="noreferrer">{p.label} <ArrowUpRight size={14} aria-hidden /></a>)}<a href="https://github.com/skilljoe/openpinna/blob/main/data/atlas-sources.csv" target="_blank" rel="noreferrer">Full source ledger <ArrowUpRight size={14} aria-hidden /></a></div>
    </div>
  </div></section>;
}
