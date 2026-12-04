// Impact Atlas map: OpenStreetMap tiles with OpenPinna's figures on top. Each marker shows the
// place's largest figure; its style says what kind of figure it is (official record, reported
// figure or OpenPinna estimate). The card lists every figure for the place with its own source.
import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowUpRight, Info, LocateFixed, Minus, Plus, Search, X, ArrowRight } from 'lucide-react';
import { ATLAS_AS_OF_LABEL as asOf, KIND_EXPLAINER, KIND_LABEL, atlasPlaces, countryName, figureMoney, headline, headlineFigure, placeName, type AtlasPlace, type Country, type Figure } from '@/lib/atlas';

const continentCenter: L.LatLngTuple = [43, -100];

function markerIcon(place: AtlasPlace, selected: boolean) {
  const top = headlineFigure(place);
  const size = Math.round(Math.max(24, Math.min(48, Math.log10(Math.max(top.amount, 1e5)) * 6 - 10)));
  const classes = ['leaflet-marker-pin', place.country === 'CA' ? 'canada-pin' : 'us-pin', `is-${top.kind}`, selected ? 'selected' : ''].join(' ');
  return L.divIcon({
    className: 'openpinna-leaflet-icon',
    html: `<span class="${classes}" style="width:${size}px;height:${size}px">${place.code}</span>`,
    iconSize: [size, size], iconAnchor: [size / 2, size / 2],
  });
}

function SourceLink({ figure }: { figure: Figure }) {
  return figure.sourceUrl ? <a href={figure.sourceUrl} target="_blank" rel="noreferrer">{figure.source} <ArrowUpRight size={12} aria-hidden /></a> : <span>{figure.source}</span>;
}

function MapBridge({ onReady }: { onReady: (map: L.Map) => void }) {
  const map = useMap();
  useEffect(() => { onReady(map); }, [map, onReady]);
  // The map fills its row, which grows with the figure card, so keep Leaflet's size in step.
  useEffect(() => {
    if (!('ResizeObserver' in window)) return;
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [map]);
  return null;
}

export function LeafletMapExplorer() {
  const mapRef = useRef<L.Map | null>(null);
  useEffect(() => {
    const elements = document.querySelectorAll<HTMLElement>('.map-shell .map-motion-reveal');
    if (!('IntersectionObserver' in window)) { elements.forEach((el) => el.classList.add('is-visible')); return; }
    const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (entry.isIntersecting) { entry.target.classList.add('is-visible'); observer.unobserve(entry.target); }
    }), { threshold: 0.1, rootMargin: '0px 0px -6% 0px' });
    elements.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  const [selected, setSelected] = useState<AtlasPlace>(atlasPlaces.find((p) => p.id === 'NYC') ?? atlasPlaces[0]);
  const [region, setRegion] = useState<'all' | Country>('all');
  const [query, setQuery] = useState('');
  const visible = useMemo(() => (region === 'all' ? atlasPlaces : atlasPlaces.filter((p) => p.country === region)), [region]);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return visible.filter((p) => `${p.label} ${p.code} ${p.state ?? ''} ${p.figures.map((f) => f.agency ?? '').join(' ')}`.toLowerCase().includes(q)).slice(0, 6);
  }, [query, visible]);
  const top = headlineFigure(selected);
  const others = selected.figures.filter((f) => f !== top).sort((a, b) => b.amount - a.amount);
  const focus = (place: AtlasPlace) => { setSelected(place); setQuery(''); mapRef.current?.flyTo([place.lat, place.lng], 5, { duration: 0.55 }); };

  return <div className="map-shell map-motion-surface">
    <div className="map-toolbar map-motion-reveal map-reveal-up">
      <div><p className="eyebrow">Impact atlas · records, reports and estimates</p><h3>What harm costs a community.</h3></div>
      <div className="map-filters" role="group" aria-label="Map region filter">{(['all', 'US', 'CA'] as const).map((key) => <button key={key} type="button" className={region === key ? 'filter active' : 'filter'} onClick={() => { setRegion(key); setQuery(''); }} aria-pressed={region === key}>{key === 'all' ? 'North America' : countryName(key)}</button>)}</div>
    </div>
    <div className="map-tools map-motion-reveal map-reveal-up map-reveal-delay-1" role="search">
      <div className="map-search-wrap"><Search size={17} aria-hidden /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a city, state or province" aria-label="Search a city, state or province" />{query && <button type="button" className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} aria-hidden /></button>}{matches.length > 0 && <div className="search-results">{matches.map((p) => <button type="button" key={p.id} onClick={() => focus(p)}><span>{placeName(p)}</span><small>{headline(p)}</small></button>)}</div>}{query && matches.length === 0 && <div className="search-empty">No places found in this view.</div>}</div>
      <div className="zoom-controls" aria-label="Map zoom controls"><button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out"><Minus size={16} aria-hidden /></button><span>Map</span><button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in"><Plus size={16} aria-hidden /></button><button type="button" onClick={() => mapRef.current?.setView(continentCenter, 3.7)} aria-label="Reset map view" title="Reset map view"><LocateFixed size={16} aria-hidden /></button></div>
    </div>
    <div className="map-layout">
      <div className="leaflet-map-frame map-motion-reveal map-reveal-left map-reveal-delay-1" role="region" aria-label="Map of North American cities, states and provinces with settlement figures">
        <MapContainer className="leaflet-map-surface" center={continentCenter} zoom={3.7} minZoom={2} maxZoom={10} scrollWheelZoom={false} zoomControl={false} attributionControl>
          <MapBridge onReady={(map) => { mapRef.current = map; }} />
          <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
          {visible.map((p) => <Marker key={p.id} position={[p.lat, p.lng]} icon={markerIcon(p, selected.id === p.id)} title={`${placeName(p)}: ${headline(p)}`} alt={`${placeName(p)}: ${headline(p)}`} eventHandlers={{ click: () => focus(p) }} zIndexOffset={p.state || p.country === 'CA' ? 1000 : 0} />)}
        </MapContainer>
        <div className="map-legend"><span><i className="legend-dot official-dot" /> {KIND_LABEL.official}</span><span><i className="legend-dot reported-dot" /> {KIND_LABEL.reported}</span><span><i className="legend-dot estimate-dot" /> {KIND_LABEL.estimate}</span><span><i className="legend-dot ca-dot" /> Canada</span></div>
      </div>
      <aside className="evidence-card map-motion-reveal map-reveal-right map-reveal-delay-2" aria-live="polite">
        <div className="evidence-card-top"><span className={selected.country === 'CA' ? 'tag canada-tag' : 'tag'}>{countryName(selected.country)}</span><span className={`confidence kind-${top.kind}`}>{KIND_LABEL[top.kind]}</span></div>
        <p className="evidence-amount">{figureMoney(top)}</p>
        <h4>{placeName(selected)}{top.agency ? ` · ${top.agency}` : ''}</h4>
        <p className="evidence-note"><strong>{top.measure}.</strong> {top.definition ?? top.note ?? KIND_EXPLAINER[top.kind]}</p>
        <dl className="evidence-meta"><div><dt>Period</dt><dd>{top.period}</dd></div><div><dt>Source</dt><dd><SourceLink figure={top} /></dd></div>{top.also?.map((a) => <div key={a.label}><dt>{a.label}</dt><dd>{a.value}</dd></div>)}</dl>
        {others.length > 0 && <div className="evidence-others"><p className="evidence-others-title">Other figures for {selected.label}</p><ul>{others.map((f) => <li key={`${f.source}-${f.amount}`}><span className={`kind-chip kind-${f.kind}`}>{KIND_LABEL[f.kind]}</span><strong>{figureMoney(f)}</strong><span>{f.measure} · {f.period}</span><SourceLink figure={f} /></li>)}</ul></div>}
        <div className="evidence-caveat"><Info size={16} aria-hidden /><span>{KIND_EXPLAINER[top.kind]} Each figure measures something different over a different period, so figures are never added up or ranked. Checked {asOf}.</span></div>
        <button type="button" className="focus-location" onClick={() => focus(selected)}><LocateFixed size={15} aria-hidden /> Focus on {selected.label}</button>
        <a className="text-link" href="/data#method">How we source figures <ArrowRight size={15} aria-hidden /></a>
      </aside>
    </div>
  </div>;
}
