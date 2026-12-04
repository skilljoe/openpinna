// Civic Signal Editorial component: the atlas keeps the geography, data markers, and interaction controls in one transform space.
import { useMemo, useState } from 'react';
import { Info, ArrowUpRight, LocateFixed, Minus, Plus, Search, X } from 'lucide-react';
import { allEvidence, EvidenceItem, formatAmount } from '@/lib/openpinnaData';

const markerClass = (item: EvidenceItem, selected: boolean) => {
  const size = item.region === 'Canada' ? Math.max(16, Math.min(29, 16 + item.amount * 1.2)) : Math.max(12, Math.min(34, 12 + Math.log10(item.amount + 1) * 6));
  return { width: size, height: size, left: `${item.x}%`, top: `${item.y}%`, transform: 'translate(-50%, -50%)', zIndex: selected ? 20 : item.region === 'Canada' ? 12 : 5 } as React.CSSProperties;
};

export function MapExplorer() {
  const [selected, setSelected] = useState<EvidenceItem>(allEvidence.find((item) => item.id === 'NY') ?? allEvidence[0]);
  const [region, setRegion] = useState<'all' | 'United States' | 'Canada'>('all');
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState(1);
  const visible = useMemo(() => region === 'all' ? allEvidence : allEvidence.filter((item) => item.region === region), [region]);
  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    return visible.filter((item) => `${item.label} ${item.id}`.toLowerCase().includes(normalized)).slice(0, 6);
  }, [query, visible]);
  const choose = (item: EvidenceItem, focus = false) => {
    setSelected(item);
    setQuery('');
    if (focus) setZoom(item.region === 'Canada' ? 1.8 : 1.55);
  };
  return <div className="map-shell">
    <div className="map-toolbar">
      <div><p className="eyebrow">Evidence atlas · 2009–2023</p><h3>Follow the money. Read the context.</h3></div>
      <div className="map-filters" role="group" aria-label="Map region filter">
        {(['all', 'United States', 'Canada'] as const).map((key) => <button key={key} className={region === key ? 'filter active' : 'filter'} onClick={() => { setRegion(key); setQuery(''); }} aria-pressed={region === key}>{key === 'all' ? 'North America' : key}</button>)}
      </div>
    </div>
    <div className="map-tools" role="search">
      <div className="map-search-wrap"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a state or Canadian city" aria-label="Search a state or Canadian city" />{query && <button className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} /></button>}
        {matches.length > 0 && <div className="search-results">{matches.map((item) => <button key={item.id} onClick={() => choose(item, true)}><span>{item.label}</span><small>{formatAmount(item)} · {item.region === 'Canada' ? 'Canada' : 'U.S.'}</small></button>)}</div>}
        {query && matches.length === 0 && <div className="search-empty">No locations found in this view.</div>}
      </div>
      <div className="zoom-controls" aria-label="Map zoom controls"><button onClick={() => setZoom((value) => Math.max(1, +(value - .2).toFixed(1)))} aria-label="Zoom out" disabled={zoom <= 1}><Minus size={16} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom((value) => Math.min(2, +(value + .2).toFixed(1)))} aria-label="Zoom in" disabled={zoom >= 2}><Plus size={16} /></button><button onClick={() => setZoom(1)} aria-label="Reset map view" title="Reset map view"><LocateFixed size={16} /></button></div>
    </div>
    <div className="map-layout">
      <div className="atlas-map" aria-label="Stylized map of U.S. state and Canadian city misconduct-cost evidence">
        <div className="map-viewport"><div className="map-canvas" style={{ transform: `scale(${zoom})` }}><div className="map-grain" /><img className="north-america-silhouette" src="/brand/north-america-outline.svg" alt="Simplified North America map outline" /><div className="map-label map-label-canada">CANADA</div><div className="map-label map-label-us">UNITED STATES</div>{visible.map((item) => <button key={item.id} className={`map-marker ${item.region === 'Canada' ? 'canada-marker' : 'us-marker'} ${selected.id === item.id ? 'selected' : ''}`} style={markerClass(item, selected.id === item.id)} onClick={() => choose(item)} aria-label={`View ${item.label}, ${formatAmount(item)}`}><span>{item.region === 'Canada' ? 'CA' : item.id}</span></button>)}</div></div>
        <div className="map-legend"><span><i className="legend-dot us-dot" /> U.S. state</span><span><i className="legend-dot ca-dot" /> Canadian city</span></div>
      </div>
      <aside className="evidence-card" aria-live="polite"><div className="evidence-card-top"><span className={selected.region === 'Canada' ? 'tag canada-tag' : 'tag'}>{selected.region}</span><span className="confidence">{selected.confidence} confidence</span></div><p className="evidence-amount">{formatAmount(selected)}</p><h4>{selected.label}</h4><p className="evidence-note">{selected.notes}</p><dl className="evidence-meta"><div><dt>Timeframe</dt><dd>{selected.timeframe}</dd></div><div><dt>Source</dt><dd>{selected.source}</dd></div></dl><div className="evidence-caveat"><Info size={16} /><span>Values vary in coverage and methodology. Use this atlas as a public-interest starting point, not a complete accounting.</span></div><button className="focus-location" onClick={() => setZoom(selected.region === 'Canada' ? 1.8 : 1.55)}><LocateFixed size={15} /> Focus on {selected.label}</button><a className="text-link" href="#sources">Read methodology <ArrowUpRight size={15} /></a></aside>
    </div>
  </div>;
}
