import { useEffect, useRef, useState } from "react";
import MapView from "./MapView";
import { START_POINT } from "../data/routes";
import { fetchFootRoute, formatDistance, formatDuration, haversineM, pathDistanceM } from "../utils/geo";
import { clearRouteDraft, readRouteDraft, writeRouteDraft } from "../utils/routeDraft";
import type { Difficulty, GuidanceStep, LatLng, TrackPoint } from "../types";

const MAX_ACCURACY_M = 60;
const MAX_WALK_SPEED_KMH = 25;
const MIN_POINT_DISTANCE_M = 4;
const GEOCODE_INTERVAL_MS = 12000;
const SAMPLE_STEP_M = 50;
const MAX_WAYPOINTS = 60;

type RecState = "idle" | "recording" | "paused" | "processing";

export interface RecordedRoute {
  points: LatLng[];
  geometry: LatLng[];
  distanceKm: number;
  durationMin: number;
  streets: string[];
  guidance: GuidanceStep[];
  proposedName: string;
  proposedDescription: string;
  difficulty: Difficulty;
  trackPoints: number;
  warning?: string;
}

function samePoint(a: LatLng, b: LatLng): boolean {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

/** Reduce el trazado GPS a pocos puntos para que OSRM lo ajuste a las calles. */
function sampleWaypoints(points: TrackPoint[], stepM = SAMPLE_STEP_M, max = MAX_WAYPOINTS): LatLng[] {
  const first: LatLng = [points[0].lat, points[0].lng];
  const last: LatLng = [points[points.length - 1].lat, points[points.length - 1].lng];
  if (points.length <= 2) return [first, last];
  const out: LatLng[] = [first];
  let acc = 0;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const cur = points[i];
    acc += haversineM([prev.lat, prev.lng], [cur.lat, cur.lng]);
    if (acc >= stepM) {
      out.push([cur.lat, cur.lng]);
      acc = 0;
    }
  }
  if (!samePoint(out[out.length - 1], last)) out.push(last);
  if (out.length <= max) return out;
  const stride = Math.ceil(out.length / max);
  const reduced: LatLng[] = [];
  for (let i = 0; i < out.length; i += stride) reduced.push(out[i]);
  if (!samePoint(reduced[reduced.length - 1], last)) reduced.push(last);
  return reduced;
}

function proposeName(streets: string[], date: Date): string {
  const clean = streets.filter((s) => s && !/^recorrido grabado/i.test(s));
  if (clean.length >= 2) {
    const a = clean[0];
    const b = clean[clean.length - 1];
    return a === b ? `Ruta caminada por ${a}` : `Ruta caminada: ${a} → ${b}`;
  }
  if (clean.length === 1) return `Ruta caminada por ${clean[0]}`;
  return `Ruta caminada el ${date.toLocaleDateString("es-ES")}`;
}

function difficultyFor(distanceKm: number): Difficulty {
  if (distanceKm < 5) return "Fácil";
  if (distanceKm < 10) return "Moderada";
  return "Difícil";
}

export default function RouteRecorder({
  onFinished,
  onActiveChange,
}: {
  onFinished: (route: RecordedRoute) => void;
  onActiveChange?: (active: boolean) => void;
}) {
  const [state, setState] = useState<RecState>("idle");
  const [points, setPoints] = useState<TrackPoint[]>([]);
  const [distanceM, setDistanceM] = useState(0);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [street, setStreet] = useState("");
  const [streets, setStreets] = useState<string[]>([]);
  const [pos, setPos] = useState<LatLng | null>(null);
  const [error, setError] = useState("");
  const [restored, setRestored] = useState(false);

  const watchRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const wakeRef = useRef<any>(null);
  const pointsRef = useRef<TrackPoint[]>([]);
  const distanceRef = useRef(0);
  const startedAtRef = useRef(0);
  const pausedMsRef = useRef(0);
  const pausedAtRef = useRef(0);
  const lastGeocodeRef = useRef(0);
  const streetsRef = useRef<string[]>([]);
  const streetRef = useRef("");
  const stateRef = useRef<RecState>("idle");

  function setRecState(next: RecState) {
    stateRef.current = next;
    setState(next);
    onActiveChange?.(next === "recording" || next === "paused" || next === "processing");
  }

  function stopWatch() {
    if (watchRef.current !== null) {
      navigator.geolocation.clearWatch(watchRef.current);
      watchRef.current = null;
    }
  }

  function stopTimer() {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }

  function releaseWakeLock() {
    try { wakeRef.current?.release(); } catch {}
    wakeRef.current = null;
  }

  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator) {
        wakeRef.current = await (navigator as any).wakeLock.request("screen");
      }
    } catch {}
  }

  function tickElapsed() {
    const base = stateRef.current === "paused" ? pausedAtRef.current : Date.now();
    setElapsedSec(Math.max(0, (base - startedAtRef.current - pausedMsRef.current) / 1000));
  }

  function startTimer() {
    stopTimer();
    tickElapsed();
    timerRef.current = window.setInterval(tickElapsed, 1000);
  }

  function persist(forcePaused = false) {
    const st = stateRef.current;
    if (st !== "recording" && st !== "paused") return;
    const isPaused = st === "paused" || forcePaused;
    const pausedAt = isPaused
      ? st === "paused"
        ? pausedAtRef.current || Date.now()
        : Date.now()
      : 0;
    writeRouteDraft({
      startedAt: startedAtRef.current,
      pausedMs: pausedMsRef.current,
      pausedAt,
      points: pointsRef.current,
      streets: streetsRef.current,
      currentStreet: streetRef.current,
    });
  }

  function geocode(p: LatLng) {
    const now = Date.now();
    if (now - lastGeocodeRef.current < GEOCODE_INTERVAL_MS) return;
    lastGeocodeRef.current = now;
    fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&addressdetails=1&lat=${p[0]}&lon=${p[1]}`,
      { headers: { "Accept-Language": "es" } },
    )
      .then((r) => r.json())
      .then((json) => {
        const name =
          json?.address?.road ||
          json?.address?.pedestrian ||
          json?.address?.footway ||
          json?.address?.path ||
          json?.name;
        if (!name) return;
        streetRef.current = name;
        setStreet(name);
        const arr = streetsRef.current;
        if (arr[arr.length - 1] !== name) {
          arr.push(name);
          setStreets([...arr]);
        }
      })
      .catch(() => {});
  }

  function onPosition(p: GeolocationPosition) {
    if (stateRef.current !== "recording") return;
    const accuracy = p.coords.accuracy ?? 999;
    if (accuracy > MAX_ACCURACY_M) return;

    const pt: TrackPoint = {
      lat: p.coords.latitude,
      lng: p.coords.longitude,
      accuracy,
      timestamp: p.timestamp || Date.now(),
    };
    const prev = pointsRef.current[pointsRef.current.length - 1];
    if (prev) {
      const dist = haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]);
      const dt = (pt.timestamp - prev.timestamp) / 1000;
      if (dt > 0 && (dist / 1000) / (dt / 3600) > MAX_WALK_SPEED_KMH) return;
      if (dist < MIN_POINT_DISTANCE_M) {
        setPos([pt.lat, pt.lng]);
        return;
      }
      distanceRef.current += dist;
      setDistanceM(distanceRef.current);
    }

    pointsRef.current.push(pt);
    setPoints([...pointsRef.current]);
    setPos([pt.lat, pt.lng]);
    geocode([pt.lat, pt.lng]);
  }

  function onGeoError(e: GeolocationPositionError) {
    setError(`No se pudo obtener la ubicación: ${e.message}`);
    stopWatch();
    stopTimer();
    releaseWakeLock();
    setRecState(pointsRef.current.length >= 2 ? "paused" : "idle");
  }

  function startWatch() {
    if (!navigator.geolocation) {
      setError("La geolocalización no está disponible en este dispositivo.");
      return;
    }
    watchRef.current = navigator.geolocation.watchPosition(onPosition, onGeoError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 20000,
    });
  }

  function start() {
    setError("");
    setRestored(false);
    pointsRef.current = [];
    distanceRef.current = 0;
    streetsRef.current = [];
    streetRef.current = "";
    startedAtRef.current = Date.now();
    pausedMsRef.current = 0;
    pausedAtRef.current = 0;
    lastGeocodeRef.current = 0;
    setPoints([]);
    setDistanceM(0);
    setElapsedSec(0);
    setStreet("");
    setStreets([]);
    setPos(null);
    setRecState("recording");
    startWatch();
    startTimer();
    requestWakeLock();
    persist();
  }

  function pause() {
    if (stateRef.current !== "recording") return;
    pausedAtRef.current = Date.now();
    stopWatch();
    stopTimer();
    releaseWakeLock();
    tickElapsed();
    setRecState("paused");
    persist();
  }

  function resume() {
    if (stateRef.current !== "paused") return;
    pausedMsRef.current += Date.now() - pausedAtRef.current;
    pausedAtRef.current = 0;
    setRestored(false);
    setRecState("recording");
    startWatch();
    startTimer();
    requestWakeLock();
    persist();
  }

  function reset() {
    stopWatch();
    stopTimer();
    releaseWakeLock();
    clearRouteDraft();
    pointsRef.current = [];
    distanceRef.current = 0;
    streetsRef.current = [];
    streetRef.current = "";
    setPoints([]);
    setDistanceM(0);
    setElapsedSec(0);
    setStreet("");
    setStreets([]);
    setPos(null);
    setError("");
    setRestored(false);
    setRecState("idle");
  }

  function cancel() {
    if (pointsRef.current.length && !confirm("¿Descartar la grabación actual?")) return;
    reset();
  }

  async function finish() {
    if (stateRef.current !== "recording" && stateRef.current !== "paused") return;
    const wasPaused = stateRef.current === "paused";
    const pausedExtra = wasPaused ? Date.now() - pausedAtRef.current : 0;
    const elapsed = Math.max(1, (Date.now() - startedAtRef.current - pausedMsRef.current - pausedExtra) / 1000);
    stopWatch();
    stopTimer();
    releaseWakeLock();
    setRecState("processing");
    setError("");

    const pts = pointsRef.current;
    const raw: LatLng[] = pts.map((p) => [p.lat, p.lng] as LatLng);
    const walkedM = pathDistanceM(raw);
    if (pts.length < 2 || walkedM < 30) {
      setError("Camina al menos 30 metros para poder crear la ruta.");
      setRecState(pts.length >= 2 ? "paused" : "idle");
      return;
    }

    const waypoints = sampleWaypoints(pts);
    let geom = raw;
    let distM = walkedM;
    let routeStreets = streetsRef.current;
    let guidance: GuidanceStep[] = [];
    let warning = "";
    try {
      const r = await Promise.race([
        fetchFootRoute(waypoints),
        new Promise<never>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), 15000)),
      ]);
      if (r.distanceM > 0 && r.geometry.length >= 2) {
        geom = r.geometry;
        distM = r.distanceM;
        if (r.streets.length) routeStreets = r.streets;
        guidance = r.steps;
      }
    } catch {
      warning = "No se pudo ajustar la ruta a las calles; se guarda el trazado GPS.";
    }

    const distanceKm = distM / 1000;
    const first = geom[0] ?? raw[0];
    const last = geom[geom.length - 1] ?? raw[raw.length - 1];
    const durationMin = Math.max(1, Math.round(elapsed / 60));
    const cleanStreets = routeStreets.length ? routeStreets : ["Recorrido grabado con GPS"];
    const now = new Date();

    clearRouteDraft();
    onFinished({
      points: [first, last],
      geometry: geom,
      distanceKm,
      durationMin,
      streets: cleanStreets,
      guidance,
      proposedName: proposeName(cleanStreets, now),
      proposedDescription: `Ruta grabada caminando el ${now.toLocaleDateString("es-ES")}: ${distanceKm.toFixed(2)} km en ${durationMin} min.`,
      difficulty: difficultyFor(distanceKm),
      trackPoints: pts.length,
      warning,
    });
  }

  useEffect(() => {
    const saved = readRouteDraft();
    if (!saved || !Array.isArray(saved.points) || saved.points.length === 0) return;
    const pts = saved.points;
    const last = pts[pts.length - 1];
    pointsRef.current = pts;
    distanceRef.current = pathDistanceM(pts.map((p) => [p.lat, p.lng] as LatLng));
    streetsRef.current = Array.isArray(saved.streets) ? saved.streets : [];
    streetRef.current = saved.currentStreet || streetsRef.current[streetsRef.current.length - 1] || "";
    startedAtRef.current = saved.startedAt;
    pausedMsRef.current = saved.pausedMs || 0;
    pausedAtRef.current = saved.pausedAt || Date.now();
    setPoints(pts);
    setDistanceM(distanceRef.current);
    setStreets(streetsRef.current);
    setStreet(streetRef.current);
    setPos([last.lat, last.lng]);
    setElapsedSec(Math.max(0, (pausedAtRef.current - saved.startedAt - (saved.pausedMs || 0)) / 1000));
    setRestored(true);
    setRecState("paused");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Guarda la grabación cada 10 s y al ocultar la pestaña para no perderla.
  useEffect(() => {
    if (state !== "recording" && state !== "paused") return;
    const iv = window.setInterval(() => persist(), 10000);
    const onVis = () => {
      if (document.visibilityState === "hidden") persist(true);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(iv);
      document.removeEventListener("visibilitychange", onVis);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => {
    return () => {
      persist(true);
      stopWatch();
      stopTimer();
      releaseWakeLock();
      onActiveChange?.(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (state !== "recording" && state !== "paused") return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [state]);

  const livePath = points.length > 1 ? points.map((p) => [p.lat, p.lng] as LatLng) : undefined;

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Crear ruta caminando</h3>

      {state === "idle" && (
        <>
          <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
            Pulsa “Empezar a grabar” y camina. La app irá guardando tu recorrido y las calles por las que pases.
            Al finalizar se creará una ruta que podrás revisar y guardar.
          </p>
          <button className="btn btn-primary" onClick={start}>📍 Empezar a grabar</button>
          {error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{error}</p>}
        </>
      )}

      {(state === "recording" || state === "paused") && (
        <>
          {restored && state === "paused" && (
            <p style={{ color: "#2e7d5b", fontSize: "0.85rem", fontWeight: 600 }}>
              Grabación recuperada. Pulsa Reanudar para continuar o Finalizar para crear la ruta.
            </p>
          )}
          <div className="stat-grid">
            <div className="stat"><div className="val">{formatDistance(distanceM)}</div><div className="lbl">Distancia</div></div>
            <div className="stat"><div className="val">{formatDuration(elapsedSec)}</div><div className="lbl">Tiempo</div></div>
            <div className="stat"><div className="val">{points.length}</div><div className="lbl">Puntos</div></div>
          </div>

          <p style={{ margin: "8px 0", fontSize: "0.9rem" }}>
            Calle actual: <strong>{street || "detectando…"}</strong>
          </p>

          {streets.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: "0.8rem", color: "#6b7280" }}>Calles detectadas</div>
              <ol style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: "0.85rem" }}>
                {streets.map((s, i) => <li key={i}>{s}</li>)}
              </ol>
            </div>
          )}

          <div className="row">
            {state === "recording" ? (
              <button className="btn btn-secondary" onClick={pause}>⏸ Pausar</button>
            ) : (
              <button className="btn btn-secondary" onClick={resume}>▶ Reanudar</button>
            )}
            <button className="btn btn-primary" onClick={finish}>⏹ Finalizar y crear ruta</button>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn btn-danger" onClick={cancel}>Cancelar</button>
          </div>

          <p style={{ fontSize: "0.75rem", color: "#6b7280", marginTop: 8 }}>
            No cierres la app mientras grabas. La pantalla se mantendrá activa si el navegador lo permite.
          </p>
          {error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{error}</p>}
        </>
      )}

      {state === "processing" && (
        <p style={{ margin: "0 0 8px" }}>Creando la ruta por las calles recorridas…</p>
      )}

      <div style={{ marginTop: 10 }}>
        <MapView
          center={pos || START_POINT}
          routeGeometry={livePath}
          userPos={pos || undefined}
          height="45vh"
          follow={state === "recording"}
        />
      </div>
    </div>
  );
}
