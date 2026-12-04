// Civic Signal Editorial component: Google Maps supplies the geographic truth and attribution; OpenPinna supplies the evidence layer.
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Info, LocateFixed, Minus, Plus, Search, X } from 'lucide-react';
import { MapView } from '@/components/Map';
import { allEvidence, EvidenceItem, formatAmount } from '@/lib/openpinnaData';

type LatLng = { lat: number; lng: number };

const geo: Record<string, LatLng> = {
  AL:{lat:32.806671,lng:-86.79113}, AK:{lat:61.370716,lng:-152.404419}, AZ:{lat:33.729759,lng:-111.431221}, AR:{lat:34.969704,lng:-92.373123}, CA:{lat:36.116203,lng:-119.681564}, CO:{lat:39.059811,lng:-105.311104}, CT:{lat:41.597782,lng:-72.755371}, DE:{lat:39.318523,lng:-75.507141}, FL:{lat:27.766279,lng:-81.686783}, GA:{lat:33.040619,lng:-83.643074}, HI:{lat:21.094318,lng:-157.498337}, ID:{lat:44.240459,lng:-114.478828}, IL:{lat:40.349457,lng:-88.986137}, IN:{lat:39.849426,lng:-86.258278}, IA:{lat:42.011539,lng:-93.210526}, KS:{lat:38.5266,lng:-96.726486}, KY:{lat:37.66814,lng:-84.670067}, LA:{lat:31.169546,lng:-91.867805}, ME:{lat:44.693947,lng:-69.381927}, MD:{lat:39.063946,lng:-76.802101}, MA:{lat:42.230171,lng:-71.530106}, MI:{lat:43.326618,lng:-84.536095}, MN:{lat:45.694454,lng:-93.900192}, MS:{lat:32.741646,lng:-89.678696}, MO:{lat:38.456085,lng:-92.288368}, MT:{lat:46.921925,lng:-110.454353}, NE:{lat:41.12537,lng:-98.268082}, NV:{lat:38.313515,lng:-117.055374}, NH:{lat:43.452492,lng:-71.563896}, NJ:{lat:40.298904,lng:-74.521011}, NM:{lat:34.840515,lng:-106.248482}, NY:{lat:42.165726,lng:-74.948051}, NC:{lat:35.630066,lng:-79.806419}, ND:{lat:47.528912,lng:-99.784012}, OH:{lat:40.388783,lng:-82.764915}, OK:{lat:35.565342,lng:-96.928917}, OR:{lat:44.572021,lng:-122.070938}, PA:{lat:40.590752,lng:-77.209755}, RI:{lat:41.680893,lng:-71.51178}, SC:{lat:33.856892,lng:-80.945007}, SD:{lat:44.299782,lng:-99.438828}, TN:{lat:35.747845,lng:-86.692345}, TX:{lat:31.054487,lng:-97.563461}, UT:{lat:40.150032,lng:-111.862434}, VT:{lat:44.045876,lng:-72.710686}, VA:{lat:37.769337,lng:-78.169968}, WA:{lat:47.400902,lng:-121.490494}, WV:{lat:38.491226,lng:-80.954456}, WI:{lat:44.268543,lng:-89.616508}, WY:{lat:42.755966,lng:-107.30249},
  TOR:{lat:43.6532,lng:-79.3832}, EDM:{lat:53.5461,lng:-113.4938}, VAN:{lat:49.2827,lng:-123.1207}, MTL:{lat:45.5017,lng:-73.5673}, CAL:{lat:51.0447,lng:-114.0719}, OTT:{lat:45.4215,lng:-75.6972}, WPG:{lat:49.8951,lng:-97.1384}, QUE:{lat:46.8139,lng:-71.208}, HAM:{lat:43.2557,lng:-79.8711}, HAL:{lat:44.6488,lng:-63.5752}
};

const initialCenter = { lat: 42, lng: -99 };

export function GoogleMapExplorer() {
  const mapRef = useRef<google.maps.Map | null>(null);
  const markerRefs = useRef<google.maps.marker.AdvancedMarkerElement[]>([]);
  const [mapReady, setMapReady] = useState(false);
  const [selected, setSelected] = useState<EvidenceItem>(allEvidence.find((item) => item.id === 'NY') ?? allEvidence[0]);
  const [region, setRegion] = useState<'all' | 'United States' | 'Canada'>('all');
  const [query, setQuery] = useState('');
  const visible = useMemo(() => region === 'all' ? allEvidence : allEvidence.filter((item) => item.region === region), [region]);
  const matches = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return [];
    return visible.filter((item) => `${item.label} ${item.id}`.toLowerCase().includes(normalized)).slice(0, 6);
  }, [query, visible]);

  const focus = (item: EvidenceItem, closeSearch = true) => {
    setSelected(item);
    if (closeSearch) setQuery('');
    const map = mapRef.current;
    const position = geo[item.id];
    if (map && position) {
      map.panTo(position);
      map.setZoom(item.region === 'Canada' ? 5 : 5);
    }
  };

  useEffect(() => {
    if (!mapReady || !mapRef.current) return;
    markerRefs.current.forEach((marker) => { marker.map = null; });
    markerRefs.current = visible.map((item) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = `google-marker ${item.region === 'Canada' ? 'canada-marker' : 'us-marker'} ${selected.id === item.id ? 'selected' : ''}`;
      node.setAttribute('aria-label', `View ${item.label}, ${formatAmount(item)}`);
      node.textContent = item.region === 'Canada' ? 'CA' : item.id;
      node.addEventListener('click', () => focus(item, true));
      return new google.maps.marker.AdvancedMarkerElement({ map: mapRef.current, position: geo[item.id], title: item.label, content: node });
    });
    return () => { markerRefs.current.forEach((marker) => { marker.map = null; }); };
  }, [mapReady, visible, selected.id]);

  return <div className="map-shell">
    <div className="map-toolbar"><div><p className="eyebrow">Evidence atlas · 2009–2023</p><h3>Follow the money. Read the context.</h3></div><div className="map-filters" role="group" aria-label="Map region filter">{(['all', 'United States', 'Canada'] as const).map((key) => <button key={key} className={region === key ? 'filter active' : 'filter'} onClick={() => { setRegion(key); setQuery(''); }} aria-pressed={region === key}>{key === 'all' ? 'North America' : key}</button>)}</div></div>
    <div className="map-tools" role="search"><div className="map-search-wrap"><Search size={17} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search a state or Canadian city" aria-label="Search a state or Canadian city" />{query && <button className="clear-search" onClick={() => setQuery('')} aria-label="Clear search"><X size={15} /></button>}{matches.length > 0 && <div className="search-results">{matches.map((item) => <button key={item.id} onClick={() => focus(item)}><span>{item.label}</span><small>{formatAmount(item)} · {item.region === 'Canada' ? 'Canada' : 'U.S.'}</small></button>)}</div>}{query && matches.length === 0 && <div className="search-empty">No locations found in this view.</div>}</div><div className="zoom-controls" aria-label="Map zoom controls"><button onClick={() => mapRef.current?.setZoom(Math.max(3, (mapRef.current.getZoom() ?? 4) - 1))} aria-label="Zoom out"><Minus size={16} /></button><span>Map</span><button onClick={() => mapRef.current?.setZoom(Math.min(8, (mapRef.current.getZoom() ?? 4) + 1))} aria-label="Zoom in"><Plus size={16} /></button><button onClick={() => { mapRef.current?.setCenter(initialCenter); mapRef.current?.setZoom(3.7); }} aria-label="Reset map view" title="Reset map view"><LocateFixed size={16} /></button></div></div>
    <div className="map-layout"><div className="google-map-frame" aria-label="Interactive Google map showing U.S. states and Canadian city evidence markers"><MapView className="google-map-surface" initialCenter={initialCenter} initialZoom={3.7} onMapReady={(map) => { mapRef.current = map; setMapReady(true); }} /><div className="map-legend"><span><i className="legend-dot us-dot" /> U.S. state</span><span><i className="legend-dot ca-dot" /> Canadian city</span></div></div><aside className="evidence-card" aria-live="polite"><div className="evidence-card-top"><span className={selected.region === 'Canada' ? 'tag canada-tag' : 'tag'}>{selected.region}</span><span className="confidence">{selected.confidence} confidence</span></div><p className="evidence-amount">{formatAmount(selected)}</p><h4>{selected.label}</h4><p className="evidence-note">{selected.notes}</p><dl className="evidence-meta"><div><dt>Timeframe</dt><dd>{selected.timeframe}</dd></div><div><dt>Source</dt><dd>{selected.source}</dd></div></dl><div className="evidence-caveat"><Info size={16} /><span>Values vary in coverage and methodology. Use this atlas as a public-interest starting point, not a complete accounting.</span></div><button className="focus-location" onClick={() => focus(selected, true)}><LocateFixed size={15} /> Focus on {selected.label}</button><a className="text-link" href="#sources">Read methodology <ArrowUpRight size={15} /></a></aside></div>
  </div>;
}
