// The Leaflet part of the Impact Atlas: tiles and markers. Leaflet needs a browser, so this module
// loads only in the browser (LeafletMapExplorer imports it lazily); the rest of the atlas, including
// the figure card, is rendered into each page's HTML at build time.
import { useEffect } from 'react';
import { MapContainer, Marker, TileLayer, useMap } from 'react-leaflet';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MAP_VIEW, headline, headlineFigure, placeName, type AtlasPlace } from '@/lib/atlas';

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

type Props = { places: AtlasPlace[]; selectedId: string; onSelect: (place: AtlasPlace) => void; onReady: (map: L.Map) => void };

export default function LeafletCanvas({ places, selectedId, onSelect, onReady }: Props) {
  return <MapContainer className="leaflet-map-surface" center={MAP_VIEW.center} zoom={MAP_VIEW.zoom} minZoom={2} maxZoom={10} scrollWheelZoom={false} zoomControl={false} attributionControl>
    <MapBridge onReady={onReady} />
    <TileLayer attribution='&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors' url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" />
    {places.map((p) => <Marker key={p.id} position={[p.lat, p.lng]} icon={markerIcon(p, selectedId === p.id)} title={`${placeName(p)}: ${headline(p)}`} alt={`${placeName(p)}: ${headline(p)}`} eventHandlers={{ click: () => onSelect(p) }} zIndexOffset={p.state || p.country === 'CA' ? 1000 : 0} />)}
  </MapContainer>;
}
