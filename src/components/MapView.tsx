import { MapContainer, TileLayer, Marker, Polyline, useMap, useMapEvents } from "react-leaflet";
import L from "leaflet";
import { useEffect, useRef } from "react";
import type { LatLng } from "../types";

const startIcon = L.divIcon({
  className: "start-marker",
  html: '<div style="background:#2e7d5b;color:white;border-radius:50%;width:34px;height:34px;display:flex;align-items:center;justify-content:center;font-weight:bold;border:3px solid white;box-shadow:0 2px 6px rgba(0,0,0,.4)">S</div>',
  iconSize: [34, 34],
  iconAnchor: [17, 17],
});

const userIcon = L.divIcon({
  className: "user-marker",
  html: '<div style="background:#2b6cb0;color:white;border-radius:50%;width:22px;height:22px;border:3px solid white;box-shadow:0 2px 6px rgba(0,0,0,.4)"></div>',
  iconSize: [22, 22],
  iconAnchor: [11, 11],
});

function FitBounds({ fitBounds, routeGeometry, walked }: { fitBounds: boolean; routeGeometry?: LatLng[]; walked?: LatLng[] }) {
  const map = useMap();
  const lastKey = useRef("");
  const pts: LatLng[] = [];
  if (routeGeometry) pts.push(...routeGeometry);
  if (walked && walked.length) pts.push(...walked);
  const mid = pts.length ? pts[Math.floor(pts.length / 2)] : null;
  const key = pts.length < 2
    ? ""
    : `${pts.length}|${pts[0][0]},${pts[0][1]}|${mid![0]},${mid![1]}|${pts[pts.length - 1][0]},${pts[pts.length - 1][1]}`;
  useEffect(() => {
    if (!fitBounds || !key || lastKey.current === key) return;
    lastKey.current = key;
    const b = L.latLngBounds(pts.map((p) => L.latLng(p[0], p[1])));
    map.fitBounds(b, { padding: [20, 20] });
    // `pts` se reconstruye en cada render; `key` resume si el trazado cambió.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, fitBounds, key]);
  return null;
}

function CenterSync({ center, follow }: { center: LatLng; follow: boolean }) {
  const map = useMap();
  const first = useRef(true);
  const lat = center[0];
  const lng = center[1];
  useEffect(() => {
    // El MapContainer ya se crea centrado; evita un salto en el primer render.
    if (first.current) {
      first.current = false;
      return;
    }
    const target = L.latLng(lat, lng);
    if (follow) map.panTo(target, { animate: true, duration: 0.6 });
    else map.setView(target, map.getZoom(), { animate: false });
  }, [map, lat, lng, follow]);
  return null;
}

function ClickHandler({ onMapClick }: { onMapClick?: (p: LatLng) => void }) {
  useMapEvents({ click: (e) => onMapClick?.([e.latlng.lat, e.latlng.lng]) });
  return null;
}

export interface MapViewProps {
  center: LatLng;
  zoom?: number;
  routeGeometry?: LatLng[];
  walked?: LatLng[];
  userPos?: LatLng | null;
  startPoint?: LatLng | null;
  waypoints?: LatLng[];
  height?: string;
  onMapClick?: (p: LatLng) => void;
  fitBounds?: boolean;
  /** Sigue al usuario cuando cambia el centro (útil durante la caminata). */
  follow?: boolean;
}

export default function MapView({
  center, zoom = 15, routeGeometry, walked, userPos, startPoint, waypoints, height = "60vh", onMapClick, fitBounds = false, follow = false,
}: MapViewProps) {
  return (
    <div style={{ height, width: "100%", borderRadius: 12, overflow: "hidden" }}>
      <MapContainer center={center} zoom={zoom} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {onMapClick && <ClickHandler onMapClick={onMapClick} />}
        {fitBounds && <FitBounds fitBounds={fitBounds} routeGeometry={routeGeometry} walked={walked} />}
        <CenterSync center={center} follow={follow} />
        {startPoint && <Marker position={startPoint} icon={startIcon} title="PUNTO DE SALIDA" />}
        {routeGeometry && routeGeometry.length > 1 && (
          <Polyline positions={routeGeometry} color="#2e7d5b" weight={4} opacity={0.8} />
        )}
        {walked && walked.length > 1 && (
          <Polyline positions={walked} color="#2b6cb0" weight={4} opacity={0.9} />
        )}
        {waypoints && waypoints.map((w, i) => (
          <Marker key={i} position={w} icon={L.divIcon({
            className: "wp-marker",
            html: `<div style="background:#d4a373;color:#1f2937;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-weight:bold;border:2px solid white;box-shadow:0 2px 4px rgba(0,0,0,.3);font-size:12px">${i + 1}</div>`,
            iconSize: [24, 24],
            iconAnchor: [12, 12],
          })} title={`Punto ${i + 1}`} />
        ))}
        {userPos && <Marker position={userPos} icon={userIcon} title="Tu posición" />}
      </MapContainer>
    </div>
  );
}
