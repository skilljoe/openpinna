// Civic Signal Editorial component: OpenStreetMap provides the aligned geographic surface and visible attribution; OpenPinna provides the evidence layer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { ArrowUpRight, Info, LocateFixed, Minus, Plus, Search, X } from 'lucide-react';
import { allEvidence, EvidenceItem, formatAmount } from '@/lib/openpinnaData';

type LatLng = [number, number];

const geo: Record<string, LatLng> = {
  AL:[32.806671,-86.79113], AK:[61.370716,-152.404419], AZ:[33.729759,-111.431221], AR:[34.969704,-92.373123], CA:[36.116203,-119.681564], CO:[39.059811,-105.311104], CT:[41.597782,-72.755371], DE:[39.318523,-75.507141], FL:[27.766279,-81.686783], GA:[33.040619,-83.643074], HI:[21.094318,-157.498337], ID:[44.240459,-114.478828], IL:[40.349457,-88.986137], IN:[39.849426,-86.258278], IA:[42.011539,-93.210526], KS:[38.5266,-96.726486], KY:[37.66814,-84.670067], LA:[31.169546,-91.867805], ME:[44.693947,-69.381927], MD:[39.063946,-76.802101], MA:[42.230171,-71.530106], MI:[43.326618,-84.536095], MN:[45.694454,-93.900192], MS:[32.741646,-89.678696], MO:[38.456085,-92.288368], MT:[46.921925,-110.454353], NE:[41.12537,-98.268082], NV:[38.313515,-117.055374], NH:[43.452492,-71.563896], NJ:[40.298904,-74.521011], NM:[34.840515,-106.248482], NY:[42.165726,-74.948051], NC:[35.630066,-79.806419], ND:[47.528912,-99.784012], OH:[40.388783,-82.764915], OK:[35.565342,-96.928917], OR:[44.572021,-122.070938], PA:[40.590752,-77.209755], RI:[41.680893,-71.51178], SC:[33.856892,-80.945007], SD:[44.299782,-99.438828], TN:[35.747845,-86.692345], TX:[31.054487,-97.563461], UT:[40.150032,-111.862434], VT:[44.045876,-72.710686], VA:[37.769337,-78.169968], WA:[47.400902,-121.490494], WV:[38.491226,-80.954456], WI:[44.268543,-89.616508], WY:[42.755966,-107.30249],
  TOR:[43.6532,-79.3832], EDM:[53.5461,-113.4938], VAN:[49.2827,-123.1207], MTL:[45.5017,-73.5673], CAL:[51.0447,-114.0719], OTT:[45.4215,-75.6972], WPG:[49.8951,-97.1384], QUE:[46.8139,-71.208], HAM:[43.2557,-79.8711], HAL:[44.6488,-63.5752]
};

const continentCenter: LatLng = [43, -100];
const createIcon = (item: EvidenceItem, selected: boolean) => {
  const size = item.region === 'Canada' ? 30 : Math.max(23, Math.min(38, 20 + Math.log10(item.amount + 1) * 7));
  return L.divIcon({ className: 'openpinna-leaflet-icon', html: `<span class="leaflet-marker-pin ${item.region === 'Canada' ? 'canada-pin' : 'us-pin'} ${selected ? 'selected' : ''}" style="width:${size}px;height:${size}px">${item.region === 'Canada' ? 'CA' : item.id}</span>`, iconSize: [size, size], iconAnchor: [size / 2, size / 2], popupAnchor: [0, -size / 2] });
};

function MapBridge({ onReady }: { onReady: (map: L.Map) => void }) {
  const map = useMap();
  useEffect(() => { onReady(map); }, [map, onReady]);
  return null;
}

export function LeafletMapExplorer() {
  const mapRef = useRef<L.Map | null>(null);
  useEffect(() => {
    const elements = document.querySelectorAll<HTMLElement>('.map-shell .map-motion-reveal');
    if (!('IntersectionObserver' in window)) {
      elements.forEach((element) => element.classList.add('is-visible'));
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    }, { threshold: 0.1, rootMargin: '0px 0px -6% 0px' });
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, []);
  const [selected, setSelected] = useState<EvidenceItem>(allEvidence.find((item) => item.id === 'NY') ?? allEvidence[0]);
  const [region, setRegion] = useState<'all' | 'United States' | 'Canada'>('all');
  const [query, setQuery] = useState('');
  const visible = useMemo(() => region === 'all' ? allEvidence : allEvidence.filter((item) => item.region === region), [region]);
  const matches = useMemo(() => { const normalized = query.trim().toLowerCase(); if (!normalized) return []; return visible.filter((item) => `${item.label} ${item.id}`.toLowerCase().includes(normalized)).slice(0, 6); }, [query, visible]);
  const focus = (item: EvidenceItem, closeSearch = true) => { setSelected(item); if (closeSearch) setQuery(''); mapRef.current?.flyTo(geo[item.id], item.region === 'Canada' ? 5 : 5, { duration: .55 }); };
  return <div className="map-shell map-motion-surface">
    <div className="map-toolbar map-motion-reveal map-reveal-up"><div><p className="eyebrow">Evidence atlas · 2009–2023</p><h3>Follow the money. Read the context.</h3></div><div className="map-filters" role="group" aria-label="Map region filter">{(['all', 'United States', 'Canada'] as const).map((key) => <button key={key} className={region === key ? 'filter active' : 'filter'} onClick={() => { setRegion(key); setQuery(''); }} aria-pressed={region === key}>{key === 'all' ? 'North America' : key}</button>)}</div></div>
    <div className="map-tools map-motion-reveal map-reveal-up map-reveal-delay-1" role="search"><div className="map-search-wrap"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a state or Canadian city" aria-label="Search a state or Canadian city" />{query && <button className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} /></button>}{matches.length > 0 && <div className="search-results">{matches.map((item) => <button key={item.id} onClick={() => focus(item)}><span>{item.label}</span><small>{formatAmount(item)} · {item.region === 'Canada' ? 'Canada' : 'U.S.'}</small></button>)}</div>}{query && matches.length === 0 && <div className="search-empty">No locations found in this view.</div>}</div><div className="zoom-controls" aria-label="Map zoom controls"><button onClick={() => mapRef.current?.zoomOut()} aria-label="Zoom out"><Minus size={16} /></button><span>Map</span><button onClick={() => mapRef.current?.zoomIn()} aria-label="Zoom in"><Plus size={16} /></button><button onClick={() => mapRef.current?.setView(continentCenter, 3.7)} aria-label="Reset map view" title="Reset map view"><LocateFixed size={16} /></button></div></div>
    <div className="map-layout"><div className="leaflet-map-frame map-motion-reveal map-reveal-left map-reveal-delay-1" aria-label="Interactive OpenStreetMap showing U.S. states and Canadian city evidence markers"><MapContainer className="leaflet-map-surface" center={continentCenter} zoom={3.7} minZoom={2} maxZoom={10} scrollWheelZoom={true} zoomControl={false} attributionControl={true}><MapBridge onReady={(map) => { mapRef.current = map; }} /><TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />{visible.map((item) => <Marker key={item.id} position={geo[item.id]} icon={createIcon(item, selected.id === item.id)} eventHandlers={{ click: () => focus(item, true) }}><Popup><strong>{item.label}</strong><br />{formatAmount(item)} · {item.timeframe}</Popup></Marker>)}</MapContainer><div className="map-legend"><span><i className="legend-dot us-dot" /> U.S. state</span><span><i className="legend-dot ca-dot" /> Canadian city</span></div></div><aside className="evidence-card map-motion-reveal map-reveal-right map-reveal-delay-2" aria-live="polite"><div className="evidence-card-top"><span className={selected.region === 'Canada' ? 'tag canada-tag' : 'tag'}>{selected.region}</span><span className="confidence">{selected.confidence} confidence</span></div><p className="evidence-amount">{formatAmount(selected)}</p><h4>{selected.label}</h4><p className="evidence-note">{selected.notes}</p><dl className="evidence-meta"><div><dt>Timeframe</dt><dd>{selected.timeframe}</dd></div><div><dt>Source</dt><dd>{selected.source}</dd></div></dl><div className="evidence-caveat"><Info size={16} /><span>Values vary in coverage and methodology. Use this atlas as a public-interest starting point, not a complete accounting.</span></div><button className="focus-location" onClick={() => focus(selected, true)}><LocateFixed size={15} /> Focus on {selected.label}</button><a className="text-link" href="#sources">Read methodology <ArrowUpRight size={15} /></a></aside></div>
  </div>;
}
