// Impact Atlas map: OpenStreetMap tiles with OpenPinna's verified-record layer on top.
// Filled markers carry a figure read in an official record; hollow markers are places whose
// official record is still being compiled, shown without any estimate.
import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowUpRight, Info, LocateFixed, Minus, Plus, Search, X } from 'lucide-react';
import { ATLAS_AS_OF_LABEL as asOf, COMPILING_LABEL, atlasPlaces, countryName, headline, placeName, type AtlasPlace, type Country } from '@/lib/atlas';

const continentCenter: L.LatLngTuple = [43, -100];

function markerIcon(place: AtlasPlace, selected: boolean) {
  const verified = place.status === 'verified';
  const size = verified ? Math.round(Math.max(30, Math.min(48, 14 + Math.log10(place.amount) * 4))) : 24;
  const classes = ['leaflet-marker-pin', place.country === 'CA' ? 'canada-pin' : 'us-pin', verified ? 'is-verified' : 'is-compiling', selected ? 'selected' : ''].join(' ');
  return L.divIcon({
    className: 'openpinna-leaflet-icon',
    html: `<span class="${classes}" style="width:${size}px;height:${size}px">${place.code}</span>`,
    iconSize: [size, size], iconAnchor: [size / 2, size / 2],
  });
}

function MapBridge({ onReady }: { onReady: (map: L.Map) => void }) {
  const map = useMap();
  useEffect(() => { onReady(map); }, [map, onReady]);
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
    return visible.filter((p) => `${p.label} ${p.code} ${p.state ?? ''} ${p.status === 'verified' ? p.agency : ''}`.toLowerCase().includes(q)).slice(0, 6);
  }, [query, visible]);
  const focus = (place: AtlasPlace) => { setSelected(place); setQuery(''); mapRef.current?.flyTo([place.lat, place.lng], 5, { duration: 0.55 }); };

  return <div className="map-shell map-motion-surface">
    <div className="map-toolbar map-motion-reveal map-reveal-up">
      <div><p className="eyebrow">Impact atlas · official records</p><h3>What harm costs a community.</h3></div>
      <div className="map-filters" role="group" aria-label="Map region filter">{(['all', 'US', 'CA'] as const).map((key) => <button key={key} type="button" className={region === key ? 'filter active' : 'filter'} onClick={() => { setRegion(key); setQuery(''); }} aria-pressed={region === key}>{key === 'all' ? 'North America' : countryName(key)}</button>)}</div>
    </div>
    <div className="map-tools map-motion-reveal map-reveal-up map-reveal-delay-1" role="search">
      <div className="map-search-wrap"><Search size={17} aria-hidden /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search a city, state or province" aria-label="Search a city, state or province" />{query && <button type="button" className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} aria-hidden /></button>}{matches.length > 0 && <div className="search-results">{matches.map((p) => <button type="button" key={p.id} onClick={() => focus(p)}><span>{placeName(p)}</span><small>{headline(p)}</small></button>)}</div>}{query && matches.length === 0 && <div className="search-empty">No places found in this view.</div>}</div>
      <div className="zoom-controls" aria-label="Map zoom controls"><button type="button" onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out"><Minus size={16} aria-hidden /></button><span>Map</span><button type="button" onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in"><Plus size={16} aria-hidden /></button><button type="button" onClick={() => mapRef.current?.setView(continentCenter, 3.7)} aria-label="Reset map view" title="Reset map view"><LocateFixed size={16} aria-hidden /></button></div>
    </div>
    <div className="map-layout">
      <div className="leaflet-map-frame map-motion-reveal map-reveal-left map-reveal-delay-1" role="region" aria-label="Map of North American cities and states with official records">
        <MapContainer className="leaflet-map-surface" center={continentCenter} zoom={3.7} minZoom={2} maxZoom={10} scrollWheelZoom={false} zoomControl={false} attributionControl>
          <MapBridge onReady={(map) => { mapRef.current = map; }} />
          <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
          {visible.map((p) => <Marker key={p.id} position={[p.lat, p.lng]} icon={markerIcon(p, selected.id === p.id)} title={`${placeName(p)}: ${headline(p)}`} alt={`${placeName(p)}: ${headline(p)}`} eventHandlers={{ click: () => focus(p) }} zIndexOffset={p.status === 'verified' ? 1000 : 0} />)}
        </MapContainer>
        <div className="map-legend"><span><i className="legend-dot verified-dot" /> Official record</span><span><i className="legend-dot compiling-dot" /> Record being compiled</span><span><i className="legend-dot ca-dot" /> Canada</span></div>
      </div>
      <aside className="evidence-card map-motion-reveal map-reveal-right map-reveal-delay-2" aria-live="polite">
        <div className="evidence-card-top"><span className={selected.country === 'CA' ? 'tag canada-tag' : 'tag'}>{countryName(selected.country)}</span><span className="confidence">{selected.status === 'verified' ? 'Official record' : 'Being compiled'}</span></div>
        {selected.status === 'verified' ? <>
          <p className="evidence-amount">{headline(selected)}</p>
          <h4>{placeName(selected)} · {selected.agency}</h4>
          <p className="evidence-note"><strong>{selected.measure}.</strong> {selected.definition}</p>
          <dl className="evidence-meta"><div><dt>Period</dt><dd>{selected.period}</dd></div><div><dt>Source</dt><dd><a href={selected.sourceUrl} target="_blank" rel="noreferrer">{selected.source} <ArrowUpRight size={12} aria-hidden /></a></dd></div>{selected.also.map((a) => <div key={a.label}><dt>{a.label}</dt><dd>{a.value}</dd></div>)}</dl>
        </> : <>
          <p className="evidence-amount evidence-pending">{COMPILING_LABEL}</p>
          <h4>{placeName(selected)}</h4>
          <p className="evidence-note">We show a figure only after reading it in an official record, such as a city comptroller, law department or police board report. This place stays on the map, and its figure will be added with a link to the record once we have read it.</p>
        </>}
        {selected.context?.length ? <dl className="evidence-meta evidence-context">{selected.context.map((c) => <div key={c.label}><dt>Context, not an official figure</dt><dd>{c.label}: {c.value}</dd></div>)}</dl> : null}
        <div className="evidence-caveat"><Info size={16} aria-hidden /><span>Each city measures something different, so figures are never added up or ranked. Records read {asOf}.</span></div>
        <button type="button" className="focus-location" onClick={() => focus(selected)}><LocateFixed size={15} aria-hidden /> Focus on {selected.label}</button>
        <a className="text-link" href="/data#method">How we source figures <ArrowUpRight size={15} aria-hidden /></a>
      </aside>
    </div>
  </div>;
}
