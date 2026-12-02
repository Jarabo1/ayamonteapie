import { readFileSync, writeFileSync } from "fs";

const P = {
  marina: [37.2110553, -7.4071195],
  muelle: [37.2140437, -7.4104422],
  ribera: [37.2125417, -7.4069551],
  angustias: [37.2134377, -7.4092216],
  parque: [37.2125895, -7.4034414],
  noria: [37.218497, -7.4050699],
  laVilla: [37.2209206, -7.4071236],
  mirador: [37.2254285, -7.4082161],
  juan: [37.2148925, -7.4021275],
  olivo: [37.2148881, -7.4028939],
  lepanto: [37.2145044, -7.402681],
};

const routes = [
  {
    id: "r19",
    name: "Puerto deportivo y dársena",
    category: "urbana",
    description:
      "Ruta circular por el puerto deportivo de Ayamonte y la dársena, con vistas al Guadiana, al muelle de Portugal y al casco histórico.",
    difficulty: "Fácil",
    terrain: "Paseo portuario, asfalto y aceras",
    estimatedDurationMin: 60,
    wps: [P.marina, P.muelle, P.angustias, P.parque, P.ribera, P.marina],
  },
  {
    id: "r20",
    name: "Calles Juan Fernández, Olivo y Lepanto",
    category: "urbana",
    description:
      "Recorrido por las calles tradicionales Juan Fernández, Olivo y Lepanto, enlazando con el Barrio de La Villa y la zona de la Noria.",
    difficulty: "Fácil",
    terrain: "Urbano, aceras y calles estrechas",
    estimatedDurationMin: 55,
    wps: [P.juan, P.olivo, P.lepanto, P.laVilla, P.noria, P.juan],
  },
  {
    id: "r21",
    name: "Dársena, puerto y casco histórico",
    category: "urbana",
    description:
      "Ruta que une la dársena y el puerto deportivo con el casco histórico, La Villa y los miradores sobre el Guadiana.",
    difficulty: "Moderada",
    terrain: "Urbano variado, asfalto y adoquín",
    estimatedDurationMin: 100,
    wps: [P.marina, P.muelle, P.angustias, P.laVilla, P.mirador, P.noria, P.parque, P.ribera, P.marina],
  },
];

async function fetchRoute(wps) {
  const coords = wps.map((p) => `${p[1]},${p[0]}`).join(";");
  const url = `https://routing.openstreetmap.de/routed-foot/route/v1/foot/${coords}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url);
  const json = await res.json();
  if (json.code !== "Ok" || !json.routes?.length) throw new Error(json.code || "No route");
  const r = json.routes[0];
  const geometry = r.geometry.coordinates.map((c) => [c[1], c[0]]);
  const guidance = [];
  for (const leg of r.legs ?? []) {
    for (const step of leg.steps ?? []) {
      const name = (step.name || "").trim();
      const loc = step.maneuver?.location;
      if (!name || !loc) continue;
      const point = [loc[1], loc[0]];
      const last = guidance[guidance.length - 1];
      if (last && last.name === name) continue;
      guidance.push({ name, point });
    }
  }
  return { distance: r.distance, duration: r.duration, geometry, guidance };
}

const out = {};
for (const r of routes) {
  try {
    const data = await fetchRoute(r.wps);
    out[r.id] = data;
    console.log(r.id, (data.distance / 1000).toFixed(2), "km", data.guidance.length, "indicaciones");
  } catch (e) {
    console.error(r.id, "FAIL", e.message);
    process.exitCode = 1;
  }
  await new Promise((res) => setTimeout(res, 1200));
}

if (process.exitCode) process.exit(process.exitCode);

function toTs(r, data) {
  const km = (data.distance / 1000).toFixed(3);
  const dur = Math.round(data.duration / 60);
  const waypoints = JSON.stringify(r.wps);
  const geometry = JSON.stringify(data.geometry);
  const guidance = JSON.stringify(data.guidance);
  const indications = JSON.stringify(data.guidance.map((g) => g.name));
  return `  {
    id: ${JSON.stringify(r.id)},
    name: ${JSON.stringify(r.name)},
    category: ${JSON.stringify(r.category)},
    description: ${JSON.stringify(r.description)},
    difficulty: ${JSON.stringify(r.difficulty)},
    terrain: ${JSON.stringify(r.terrain)},
    estimatedDurationMin: ${dur || r.estimatedDurationMin},
    elevationGainM: undefined,
    elevationVerified: false,
    distanceKm: ${km},
    distanceVerified: true,
    startPoint: [${r.wps[0][0]}, ${r.wps[0][1]}],
    waypoints: ${waypoints},
    geometry: ${geometry},
    guidance: ${guidance},
    indications: ${indications},
    photos: [],
    verified: true,
  },`;
}

let ts = readFileSync("src/data/routes.ts", "utf8");
const idPos = ts.indexOf('id: "r19"');
if (idPos === -1) throw new Error("no r19 start");
const start = ts.lastIndexOf("  {", idPos);
const end = ts.lastIndexOf("];");
const block = routes.map((r) => toTs(r, out[r.id])).join("\n");
ts = ts.slice(0, start) + block + "\n" + ts.slice(end);
writeFileSync("src/data/routes.ts", ts);
console.log("written src/data/routes.ts");
