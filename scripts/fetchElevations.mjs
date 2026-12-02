// Calcula el desnivel acumulado de las rutas estáticas con la API de elevación
// de Open-Meteo (gratuita y sin clave) y genera src/data/elevations.ts.
//
// Uso: node scripts/fetchElevations.mjs
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { fileURLToPath, pathToFileURL } from "url";

const GEOMETRY_STEP_M = 80;
const API_CHUNK = 90;
const ASCENT_THRESHOLD_M = 1.5;

const routesPath = fileURLToPath(new URL("../src/data/routes.ts", import.meta.url));
const outPath = fileURLToPath(new URL("../src/data/elevations.ts", import.meta.url));
const cachePath = fileURLToPath(new URL("./.elevations-cache.json", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function haversineM(a, b) {
  const R = 6371000;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLng = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Toma un punto cada `stepM` metros, incluyendo siempre el último. */
function sampleGeometry(geom, stepM) {
  if (!geom || geom.length < 2) return [];
  const out = [geom[0]];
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

async function fetchElevations(points) {
  const lats = points.map((p) => p[0].toFixed(6)).join(",");
  const lngs = points.map((p) => p[1].toFixed(6)).join(",");
  const url = `https://api.open-meteo.com/v1/elevation?latitude=${lats}&longitude=${lngs}`;
  let lastError;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.elevation) || json.elevation.length !== points.length) {
        throw new Error(`Respuesta inesperada (${json.elevation?.length ?? "?"} puntos)`);
      }
      return json.elevation;
    } catch (err) {
      lastError = err;
      const retryAfter = Number(err?.retryAfter) || 0;
      const wait = Math.max(retryAfter, String(err?.message).includes("429") ? 15000 : 800) * attempt;
      console.warn(`  reintento ${attempt} en ${Math.round(wait / 1000)} s (${err.message})`);
      await sleep(wait);
    }
  }
  throw lastError;
}

function smooth(values) {
  if (values.length < 3) return values;
  return values.map((_, i) => {
    const a = values[Math.max(0, i - 1)];
    const b = values[i];
    const c = values[Math.min(values.length - 1, i + 1)];
    return (a + b + c) / 3;
  });
}

/** Suma solo las subidas superiores al umbral para filtrar el ruido del modelo. */
function ascentGainM(elevations) {
  const s = smooth(elevations);
  let gain = 0;
  for (let i = 1; i < s.length; i++) {
    const d = s[i] - s[i - 1];
    if (d > ASCENT_THRESHOLD_M) gain += d;
  }
  return Math.round(gain);
}

// Node puede importar .ts directamente (type stripping), pero no resuelve
// imports sin extensión. Generamos una copia temporal sin imports y con
// routeElevations vacío para reutilizar las geometrías.
const tmpPath = fileURLToPath(new URL("./.routes.tmp.ts", import.meta.url));
const src = "const routeElevations: Record<string, number> = {};\n" +
  readFileSync(routesPath, "utf8").replace(/^import .*$/gm, "");
writeFileSync(tmpPath, src, "utf8");
const { routes } = await import(`${pathToFileURL(tmpPath).href}?v=${Date.now()}`);
unlinkSync(tmpPath);

const results = existsSync(cachePath)
  ? JSON.parse(readFileSync(cachePath, "utf8"))
  : {};
for (const route of routes) {
  if (results[route.id] !== undefined) {
    console.log(`${route.id.padEnd(4)} ${String(results[route.id]).padStart(4)} m  (caché)`);
    continue;
  }
  const sampled = sampleGeometry(route.geometry, GEOMETRY_STEP_M);
  if (sampled.length < 2) {
    console.warn(`- ${route.id}: sin geometría, se omite`);
    continue;
  }
  const elevations = [];
  for (let i = 0; i < sampled.length; i += API_CHUNK) {
    const chunk = sampled.slice(i, i + API_CHUNK);
    elevations.push(...(await fetchElevations(chunk)));
    await sleep(1200);
  }
  const gain = ascentGainM(elevations);
  results[route.id] = gain;
  writeFileSync(cachePath, JSON.stringify(results, null, 2), "utf8");
  console.log(`${route.id.padEnd(4)} ${String(gain).padStart(4)} m  (${sampled.length} puntos)`);
}

const ids = Object.keys(results).sort((a, b) => {
  const na = Number(a.replace(/\D/g, ""));
  const nb = Number(b.replace(/\D/g, ""));
  return na - nb || a.localeCompare(b);
});
const lines = ids.map((id) => `  ${JSON.stringify(id)}: ${results[id]},`).join("\n");

const content = `// Generado por scripts/fetchElevations.mjs — no editar a mano.
// Desnivel acumulado calculado con Open-Meteo Elevation API sobre la geometría.
export const routeElevations: Record<string, number> = {
${lines}
};
`;
writeFileSync(outPath, content, "utf8");
if (existsSync(cachePath)) unlinkSync(cachePath);
console.log(`\nEscrito ${outPath} con ${ids.length} rutas.`);
