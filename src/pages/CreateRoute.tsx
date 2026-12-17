import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import MapView from "../components/MapView";
import RouteRecorder from "../components/RouteRecorder";
import { useUserLocation } from "../hooks/useUserLocation";
import { useRouteRecorder } from "../hooks/useRouteRecorder";
import { clearPendingRecordedRouteResult } from "../utils/routeRecorderEngine";
import { saveCustomRoute } from "../utils/storage";
import { haversineM, fetchFootRoute } from "../utils/geo";
import { fetchElevationGainM } from "../utils/elevation";
import type { Route, LatLng, Difficulty, GuidanceStep, RecordedRoute } from "../types";

type Mode = "manual" | "auto" | "random" | "streets" | "walk";

function offsetKm(origin: LatLng, km: number, angleRad: number): LatLng {
  const R = 6371;
  const d = km / R;
  const lat1 = (origin[0] * Math.PI) / 180;
  const lng1 = (origin[1] * Math.PI) / 180;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(angleRad));
  const lng2 = lng1 + Math.atan2(Math.sin(angleRad) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return [(lat2 * 180) / Math.PI, (lng2 * 180) / Math.PI];
}

export default function CreateRoute() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { pos } = useUserLocation();
  const rec = useRouteRecorder();
  const center = pos || [37.2169243, -7.3973623] as LatLng;

  const recorderBusy = rec.status === "recording" || rec.status === "paused" || rec.status === "processing";
  const hasRecorderWork = recorderBusy || rec.pendingResult !== null;
  const initialMode: Mode = searchParams.get("modo") === "caminando" || hasRecorderWork ? "walk" : "manual";
  const [mode, setMode] = useState<Mode>(initialMode);
  const [recorded, setRecorded] = useState(false);
  const [recordedTrackPoints, setRecordedTrackPoints] = useState(0);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [difficulty, setDifficulty] = useState<Difficulty>("Fácil");
  const [terrain, setTerrain] = useState("Urbano, asfalto");
  const [duration, setDuration] = useState(60);
  const [targetKm, setTargetKm] = useState(5);
  const [useTime, setUseTime] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [points, setPoints] = useState<LatLng[]>([]);
  const [geometry, setGeometry] = useState<LatLng[]>([]);
  const [distanceKm, setDistanceKm] = useState<number | null>(null);
  const [distanceVerified, setDistanceVerified] = useState(false);
  const [streets, setStreets] = useState<string[]>([]);
  const [guidance, setGuidance] = useState<GuidanceStep[]>([]);
  const [calculating, setCalculating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [startStreet, setStartStreet] = useState("");
  const [endStreet, setEndStreet] = useState("");

  function addPoint(p: LatLng) {
    setPoints((prev) => [...prev, p]);
    setGeometry([]);
    setDistanceKm(null);
    setDistanceVerified(false);
  }

  function undo() {
    setPoints((prev) => prev.slice(0, -1));
    setGeometry([]);
    setDistanceKm(null);
    setDistanceVerified(false);
    setStreets([]);
    setGuidance([]);
  }

  function clear() {
    setPoints([]);
    setGeometry([]);
    setDistanceKm(null);
    setDistanceVerified(false);
    setStreets([]);
    setGuidance([]);
  }

  function applyRecorded(r: RecordedRoute) {
    setPoints(r.points);
    setGeometry(r.geometry);
    setDistanceKm(r.distanceKm);
    setDistanceVerified(true);
    setStreets(r.streets);
    setGuidance(r.guidance);
    setName(r.proposedName);
    setDescription(r.proposedDescription);
    setDifficulty(r.difficulty);
    setDuration(r.durationMin);
    setRecorded(true);
    setRecordedTrackPoints(r.trackPoints);
    setError(r.warning || "");
  }

  function discardRecording() {
    if (!confirm("¿Descartar la ruta grabada?")) return;
    clearPendingRecordedRouteResult();
    setRecorded(false);
    setPoints([]);
    setGeometry([]);
    setDistanceKm(null);
    setDistanceVerified(false);
    setStreets([]);
    setGuidance([]);
    setName("");
    setDescription("");
    setRecordedTrackPoints(0);
    setError("");
  }

  function changeMode(next: Mode) {
    if (next === mode) return;
    if (mode === "walk" && recorderBusy) return;
    if (mode === "walk" && recorded) {
      if (!confirm("¿Salir del modo caminando y descartar la ruta grabada?")) return;
      clearPendingRecordedRouteResult();
      setRecorded(false);
      setRecordedTrackPoints(0);
      setPoints([]);
      setGeometry([]);
      setDistanceKm(null);
      setDistanceVerified(false);
      setStreets([]);
      setGuidance([]);
      setName("");
      setDescription("");
    }
    setMode(next);
    setError("");
  }

  const NEIGHBORHOODS: { name: string; coord: LatLng }[] = [
    { name: "Centro", coord: [37.2169243, -7.3973623] },
    { name: "Barrio Alto", coord: [37.222, -7.4] },
    { name: "La Villa", coord: [37.218, -7.406] },
    { name: "Isla Canela", coord: [37.186, -7.34] },
    { name: "Punta del Moral", coord: [37.195, -7.33] },
    { name: "Salinas del Duque", coord: [37.2, -7.355] },
    { name: "Vera", coord: [37.2, -7.38] },
    { name: "Vía Verde", coord: [37.218881, -7.376229] },
  ];

  async function generateCore(origin: LatLng, difficulty: Difficulty, target: number, label: string) {
    setGenerating(true);
    setError("");
    let best: { points: LatLng[]; geometry: LatLng[]; distance: number; streets: string[]; guidance: GuidanceStep[]; verified: boolean } | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const radius = (target / (2 * Math.PI)) * (0.45 + Math.random() * 0.35);
      const n = 4 + Math.floor(Math.random() * 3);
      const wps: LatLng[] = [origin];
      for (let i = 0; i < n; i++) {
        const angle = (i / n) * 2 * Math.PI + (Math.random() - 0.5) * 0.6;
        const d = Math.max(0.5, radius + (Math.random() - 0.5) * 1.0);
        wps.push(offsetKm(origin, d, angle));
      }
      wps.push(origin);
      try {
        const r = await fetchFootRoute(wps);
        const dist = r.distanceM / 1000;
        if (!best || Math.abs(dist - target) < Math.abs(best.distance - target)) {
          best = { points: wps, geometry: r.geometry, distance: dist, streets: r.streets, guidance: r.steps, verified: true };
        }
        if (Math.abs(dist - target) < target * 0.15) break;
      } catch {
        // try next
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    setGenerating(false);
    if (!best) {
      const radius = target / (2 * Math.PI);
      const wps: LatLng[] = [origin];
      for (let i = 0; i < 5; i++) {
        wps.push(offsetKm(origin, radius, (i / 5) * 2 * Math.PI));
      }
      wps.push(origin);
      let d = 0;
      for (let i = 1; i < wps.length; i++) d += haversineM(wps[i - 1], wps[i]);
      best = { points: wps, geometry: wps, distance: d / 1000, streets: [], guidance: [], verified: false };
      setError("No se pudo generar por calles; ruta aproximada en línea recta.");
    }
    setPoints(best.points);
    setGeometry(best.geometry);
    setDistanceKm(best.distance);
    setDistanceVerified(best.verified);
    setStreets(best.streets);
    setGuidance(best.guidance);
    setName(`Ruta ${label} ${best.distance.toFixed(1)} km`);
    setDescription(`Ruta generada ${label.toLowerCase()} (${difficulty}).`);
  }

  async function generateAuto() {
    const origin = pos || center;
    const speedKmh = difficulty === "Fácil" ? 4.5 : difficulty === "Moderada" ? 5.5 : 6.5;
    const km = useTime ? (duration / 60) * speedKmh : targetKm;
    const target = Math.max(2, Math.min(9.5, km));
    await generateCore(origin, difficulty, target, "automática");
  }

  async function generateRandom() {
    const nb = NEIGHBORHOODS[Math.floor(Math.random() * NEIGHBORHOODS.length)];
    const origin = nb.coord;
    const difficulties: Difficulty[] = ["Fácil", "Moderada", "Difícil"];
    const diff = difficulties[Math.floor(Math.random() * difficulties.length)];
    const target = Math.max(2, Math.min(9.5, 2 + Math.random() * 7));
    setDifficulty(diff);
    setTargetKm(Number(target.toFixed(1)));
    setUseTime(false);
    await generateCore(origin, diff, target, `aleatoria · ${nb.name}`);
  }

  async function geocodeStreet(q: string): Promise<LatLng | null> {
    try {
      const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q + ", Ayamonte, Huelva")}&limit=1`, { headers: { "Accept-Language": "es" } });
      const json = await res.json();
      if (Array.isArray(json) && json.length) return [Number(json[0].lat), Number(json[0].lon)];
    } catch {}
    return null;
  }

  async function generateByStreets() {
    if (!startStreet.trim() || !endStreet.trim()) { setError("Indica calle de salida y de llegada."); return; }
    setGenerating(true);
    setError("");
    const s = await geocodeStreet(startStreet);
    const e = await geocodeStreet(endStreet);
    if (!s || !e) { setGenerating(false); setError("No se pudieron localizar las calles."); return; }
    // generar varias rutas con desvíos para alargar el recorrido
    let best: { points: LatLng[]; geometry: LatLng[]; distance: number; streets: string[]; guidance: GuidanceStep[] } | null = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      const mid1 = offsetKm(s, (haversineM(s, e) / 1000) * 0.5, Math.random() * 2 * Math.PI);
      const mid2 = offsetKm(e, (haversineM(s, e) / 1000) * 0.3, Math.random() * 2 * Math.PI);
      const wps: LatLng[] = [s, mid1, mid2, e];
      try {
        const r = await fetchFootRoute(wps);
        const dist = r.distanceM / 1000;
        if (!best || dist > best.distance) {
          best = { points: wps, geometry: r.geometry, distance: dist, streets: r.streets, guidance: r.steps };
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 300));
    }
    setGenerating(false);
    if (!best) {
      // fallback directo
      try {
        const r = await fetchFootRoute([s, e]);
        best = { points: [s, e], geometry: r.geometry, distance: r.distanceM / 1000, streets: r.streets, guidance: r.steps };
      } catch {
        setError("No se pudo generar la ruta.");
        return;
      }
    }
    setPoints(best.points);
    setGeometry(best.geometry);
    setDistanceKm(best.distance);
    setDistanceVerified(true);
    setStreets(best.streets);
    setGuidance(best.guidance);
    setDifficulty("Moderada");
    setTargetKm(Number(best.distance.toFixed(1)));
    setName(`Ruta ${startStreet} → ${endStreet} (${best.distance.toFixed(1)} km)`);
    setDescription(`Ruta alargada de ${startStreet} a ${endStreet}, evitando el camino más corto.`);
  }

  async function calculate() {
    if (points.length < 2) { setError("Añade al menos 2 puntos."); return; }
    setCalculating(true);
    setError("");
    try {
      const wps = points[0][0] === points[points.length-1][0] && points[0][1] === points[points.length-1][1]
        ? points : [...points, points[0]];
      const r = await fetchFootRoute(wps);
      setGeometry(r.geometry);
      setDistanceKm(r.distanceM / 1000);
      setDistanceVerified(true);
      setStreets(r.streets);
      setGuidance(r.steps);
    } catch {
      // fallback haversine
      const wps = points[0][0] === points[points.length-1][0] && points[0][1] === points[points.length-1][1]
        ? points : [...points, points[0]];
      let d = 0;
      for (let i = 1; i < wps.length; i++) d += haversineM(wps[i - 1], wps[i]);
      setGeometry(wps);
      setDistanceKm(d / 1000);
      setDistanceVerified(false);
      setStreets([]);
      setGuidance([]);
      setError("No se pudo calcular la ruta por calles; se usa distancia en línea recta (pendiente de verificar).");
    } finally {
      setCalculating(false);
    }
  }

  async function save() {
    if (!name.trim()) { setError("Indica un nombre para la ruta."); return; }
    if (points.length < 2) { setError("Añade al menos 2 puntos."); return; }
    if (distanceKm === null) { setError("Calcula la ruta antes de guardarla."); return; }
    if (saving) return;
    setSaving(true);
    setError("");
    const geom = geometry.length ? geometry : [...points];
    let elevationGainM: number | undefined;
    let elevationVerified = false;
    try {
      const gain = await fetchElevationGainM(geom);
      if (gain !== null) {
        elevationGainM = gain;
        elevationVerified = true;
      }
    } catch {
      // Sin conexión con Open-Meteo: se guarda la ruta sin desnivel verificado.
    }
    const route: Route = {
      id: "custom-" + crypto.randomUUID(),
      name: name.trim(),
      category: "urbana",
      description: description.trim() || "Ruta creada por el usuario.",
      difficulty,
      terrain,
      estimatedDurationMin: duration,
      elevationGainM,
      elevationVerified,
      distanceKm,
      distanceVerified,
      startPoint: points[0],
      waypoints: points,
      geometry: geom,
      guidance: guidance.length ? guidance : undefined,
      indications: streets.length ? streets : (points.length > 1 ? points.map((_, i) => `Punto ${i + 1}`) : []),
      photos: [],
      verified: false,
      isCustom: true,
    };
    try {
      await saveCustomRoute(route);
      clearPendingRecordedRouteResult();
      navigate("/rutas");
    } catch {
      setError("No se pudo guardar la ruta en el dispositivo.");
      setSaving(false);
    }
  }

  const showForm = mode !== "walk" || recorded;

  return (
    <div>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Crear ruta</h2>
        <div className="row" style={{ marginBottom: 8 }}>
          <button className={"btn " + (mode === "manual" ? "btn-primary" : "btn-secondary")} onClick={() => changeMode("manual")} disabled={mode === "walk" && recorderBusy}>Manual</button>
          <button className={"btn " + (mode === "auto" ? "btn-primary" : "btn-secondary")} onClick={() => changeMode("auto")} disabled={mode === "walk" && recorderBusy}>Automática</button>
          <button className={"btn " + (mode === "random" ? "btn-primary" : "btn-secondary")} onClick={() => changeMode("random")} disabled={mode === "walk" && recorderBusy}>Aleatoria</button>
          <button className={"btn " + (mode === "streets" ? "btn-primary" : "btn-secondary")} onClick={() => changeMode("streets")} disabled={mode === "walk" && recorderBusy}>Por calles</button>
          <button className={"btn " + (mode === "walk" ? "btn-primary" : "btn-secondary")} onClick={() => changeMode("walk")}>🚶 Caminando</button>
        </div>
        {mode === "manual" && <p style={{ fontSize: "0.8rem", color: "#6b7280" }}>Toca el mapa para añadir puntos. Calcula la ruta real y guárdala.</p>}
        {mode === "random" && (
          <div>
            <p style={{ fontSize: "0.8rem", color: "#6b7280" }}>Genera una ruta aleatoria sin elegir puntos, teniendo en cuenta barrios y alrededores de Ayamonte (Centro, Barrio Alto, La Villa, Isla Canela, Punta del Moral, Salinas del Duque, Vera, Vía Verde). La distancia y dificultad también son aleatorias.</p>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn btn-primary" onClick={generateRandom} disabled={generating}>
                {generating ? "Generando..." : "Generar ruta aleatoria"}
              </button>
            </div>
          </div>
        )}
        {mode === "streets" && (
          <div>
            <p style={{ fontSize: "0.8rem", color: "#6b7280" }}>Indica la calle de salida y la de llegada. Se generará una ruta más larga que el camino más corto, pasando por desvíos.</p>
            <label>Calle de salida</label>
            <input value={startStreet} onChange={(e) => setStartStreet(e.target.value)} placeholder="Ej: Calle Sor Eloisa" />
            <label style={{ marginTop: 8 }}>Calle de llegada</label>
            <input value={endStreet} onChange={(e) => setEndStreet(e.target.value)} placeholder="Ej: Avenida de la Constitución" />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn btn-primary" onClick={generateByStreets} disabled={generating}>
                {generating ? "Generando..." : "Generar ruta larga"}
              </button>
            </div>
          </div>
        )}
        {mode === "auto" && (
          <div>
            <p style={{ fontSize: "0.8rem", color: "#6b7280" }}>Indica la distancia o el tiempo y la dificultad. La app genera la ruta por calles reales desde tu ubicación.</p>
            <div className="row">
              <button className={"btn " + (!useTime ? "btn-primary" : "btn-secondary")} onClick={() => setUseTime(false)}>Por distancia</button>
              <button className={"btn " + (useTime ? "btn-primary" : "btn-secondary")} onClick={() => setUseTime(true)}>Por tiempo</button>
            </div>
            {!useTime && (
              <div style={{ marginTop: 8 }}>
                <label>Distancia (km)</label>
                <input type="number" step="0.5" min="2" max="9" value={targetKm} onChange={(e) => setTargetKm(Number(e.target.value))} />
              </div>
            )}
            {useTime && (
              <div style={{ marginTop: 8 }}>
                <label>Tiempo (min)</label>
                <input type="number" min="20" max="120" value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
              </div>
            )}
            <div style={{ marginTop: 8 }}>
              <label>Dificultad</label>
              <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
                <option>Fácil</option>
                <option>Moderada</option>
                <option>Difícil</option>
              </select>
            </div>
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn btn-primary" onClick={generateAuto} disabled={generating}>
                {generating ? "Generando..." : "Generar ruta automáticamente"}
              </button>
            </div>
          </div>
        )}
        {mode === "walk" && recorded && (
          <p style={{ marginTop: 8, fontWeight: 600, color: "#2e7d5b" }}>
            ✅ Ruta grabada: {distanceKm?.toFixed(2)} km · {duration} min. Revisa el nombre y guarda.
          </p>
        )}
        {mode === "walk" && recorded && streets.length > 0 && (
          <div style={{ marginTop: 4 }}>
            <label>Calles del recorrido</label>
            <p style={{ fontSize: "0.85rem", color: "#374151", margin: "4px 0" }}>
              {streets.join(" → ")}
            </p>
          </div>
        )}
        {error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{error}</p>}

        {showForm && (
          <>
            <label>Nombre</label>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Mi ruta" />
            <label style={{ marginTop: 8 }}>Descripción</label>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Descripción (opcional)" />
            <div className="row" style={{ marginTop: 8 }}>
              <div style={{ flex: 1 }}>
                <label>Dificultad</label>
                <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as Difficulty)}>
                  <option>Fácil</option>
                  <option>Moderada</option>
                  <option>Difícil</option>
                </select>
              </div>
              <div style={{ flex: 1 }}>
                <label>Duración (min)</label>
                <input type="number" value={duration} onChange={(e) => setDuration(Number(e.target.value))} />
              </div>
            </div>
            <label style={{ marginTop: 8 }}>Terreno</label>
            <input value={terrain} onChange={(e) => setTerrain(e.target.value)} />
            {mode !== "walk" && (
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn btn-secondary" onClick={undo} disabled={points.length === 0}>Deshacer</button>
                <button className="btn btn-secondary" onClick={clear} disabled={points.length === 0}>Limpiar</button>
              </div>
            )}
            {mode === "walk" && (
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn btn-secondary" onClick={discardRecording}>Descartar y grabar otra</button>
              </div>
            )}
            {mode === "manual" && (
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn btn-primary" onClick={calculate} disabled={points.length < 2 || calculating}>
                  {calculating ? "Calculando..." : "Calcular ruta real"}
                </button>
              </div>
            )}
            {distanceKm !== null && (
              <p style={{ marginTop: 8, fontWeight: 600 }}>
                Distancia: {distanceKm.toFixed(2)} km · {mode === "walk" ? `${recordedTrackPoints} puntos GPS` : `${points.length} puntos`}
              </p>
            )}
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn btn-primary" onClick={save} disabled={saving}>
                {saving ? "Guardando…" : "Guardar ruta"}
              </button>
            </div>
          </>
        )}
      </div>
      {mode === "walk" && !recorded ? (
        <RouteRecorder onFinished={applyRecorded} />
      ) : (
        <MapView
          center={center}
          onMapClick={mode === "manual" ? addPoint : undefined}
          waypoints={mode === "walk" ? undefined : points}
          routeGeometry={geometry.length ? geometry : undefined}
          startPoint={mode === "walk" ? points[0] : undefined}
          height="60vh"
          fitBounds={geometry.length > 1}
        />
      )}
    </div>
  );
}