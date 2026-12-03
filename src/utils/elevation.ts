import type { LatLng } from "../types";

const ELEVATION_API = "https://api.open-meteo.com/v1/elevation";
const GEOMETRY_STEP_M = 80;
const API_CHUNK = 90;
const ASCENT_THRESHOLD_M = 1.5;

function haversineM(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const toRad = (x: number) => (x * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Toma un punto cada `stepM` metros, incluyendo siempre el último. */
function sampleGeometry(geom: LatLng[], stepM: number): LatLng[] {
  if (geom.length < 2) return [];
  const out: LatLng[] = [geom[0]];
  let acc = 0;
  for (let i = 1; i < geom.length; i++) {
    acc += haversineM(geom[i - 1], geom[i]);
    if (acc >= stepM) {
      out.push(geom[i]);
      acc = 0;
    }
  }
  const last = geom[geom.length - 1];
  const prev = out[out.length - 1];
  if (out.length === 1 || haversineM(prev, last) > 5) out.push(last);
  return out;
}

function smooth(values: number[]): number[] {
  if (values.length < 3) return values;
  return values.map((_, i) => {
    const a = values[Math.max(0, i - 1)];
    const b = values[i];
    const c = values[Math.min(values.length - 1, i + 1)];
    return (a + b + c) / 3;
  });
}

/** Suma solo las subidas superiores al umbral para filtrar el ruido del modelo. */
function ascentGainM(elevations: number[]): number {
  const s = smooth(elevations);
  let gain = 0;
  for (let i = 1; i < s.length; i++) {
    const diff = s[i] - s[i - 1];
    if (diff > ASCENT_THRESHOLD_M) gain += diff;
  }
  return Math.round(gain);
}

async function fetchChunk(points: LatLng[]): Promise<number[]> {
  const lat = points.map((p) => p[0].toFixed(6)).join(",");
  const lng = points.map((p) => p[1].toFixed(6)).join(",");
  const res = await fetch(`${ELEVATION_API}?latitude=${lat}&longitude=${lng}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const heights: number[] = json?.elevation ?? [];
  if (heights.length !== points.length) throw new Error("Respuesta inesperada de elevación");
  return heights;
}

/**
 * Calcula el desnivel acumulado positivo de un trazado con la API de elevación
 * de Open-Meteo (gratuita y sin clave). Devuelve null si no se puede consultar.
 */
export async function fetchElevationGainM(geometry: LatLng[]): Promise<number | null> {
  const sampled = sampleGeometry(geometry, GEOMETRY_STEP_M);
  if (sampled.length < 2) return null;

  const heights: number[] = [];
  for (let i = 0; i < sampled.length; i += API_CHUNK) {
    const chunk = sampled.slice(i, i + API_CHUNK);
    heights.push(...(await fetchChunk(chunk)));
  }
  return ascentGainM(heights);
}
