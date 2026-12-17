import { fetchFootRoute, haversineM, pathDistanceM } from "./geo";
import {
  clearPendingRecordedRoute,
  clearRouteDraft,
  readPendingRecordedRoute,
  readRouteDraft,
  writePendingRecordedRoute,
  writeRouteDraft,
} from "./routeDraft";
import type { StoredRouteDraft } from "./routeDraft";
import type { Difficulty, GuidanceStep, LatLng, RecordedRoute, TrackPoint } from "../types";

const MAX_ACCURACY_M = 60;
const MAX_WALK_SPEED_KMH = 25;
const MIN_POINT_DISTANCE_M = 4;
const GEOCODE_INTERVAL_MS = 12000;
const SAMPLE_STEP_M = 50;
const MAX_WAYPOINTS = 60;
const PERSIST_INTERVAL_MS = 1000;

export type RecorderStatus = "idle" | "recording" | "paused" | "processing";

export interface RouteRecorderSnapshot {
  status: RecorderStatus;
  points: TrackPoint[];
  distanceM: number;
  elapsedSec: number;
  street: string;
  streets: string[];
  pos: LatLng | null;
  error: string;
  restored: boolean;
  pendingResult: RecordedRoute | null;
}

const listeners = new Set<() => void>();

let initialized = false;

let status: RecorderStatus = "idle";
let points: TrackPoint[] = [];
let distanceM = 0;
let elapsedSec = 0;
let street = "";
let streets: string[] = [];
let pos: LatLng | null = null;
let error = "";
let restored = false;
let pendingResult: RecordedRoute | null = null;

let startedAt = 0;
let pausedMs = 0;
let pausedAt = 0;
let watchId: number | null = null;
let timerId: number | null = null;
let wakeLock: any = null;
let lastGeocodeAt = 0;
let lastPersistAt = 0;

let snapshot: RouteRecorderSnapshot = {
  status,
  points,
  distanceM,
  elapsedSec,
  street,
  streets,
  pos,
  error,
  restored,
  pendingResult,
};

function emit() {
  snapshot = {
    status,
    points,
    distanceM,
    elapsedSec,
    street,
    streets,
    pos,
    error,
    restored,
    pendingResult,
  };
  for (const listener of listeners) listener();
}

function samePoint(a: LatLng, b: LatLng): boolean {
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

/** Reduce el trazado GPS a pocos puntos para que OSRM lo ajuste a las calles. */
function sampleWaypoints(pts: TrackPoint[], stepM = SAMPLE_STEP_M, max = MAX_WAYPOINTS): LatLng[] {
  const first: LatLng = [pts[0].lat, pts[0].lng];
  const last: LatLng = [pts[pts.length - 1].lat, pts[pts.length - 1].lng];
  if (pts.length <= 2) return [first, last];
  const out: LatLng[] = [first];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const prev = pts[i - 1];
    const cur = pts[i];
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

function proposeName(names: string[], date: Date): string {
  const clean = names.filter((s) => s && !/^recorrido grabado/i.test(s));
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

function computeElapsed(): number {
  if (!startedAt) return 0;
  if (status === "paused") return Math.max(0, (pausedAt - startedAt - pausedMs) / 1000);
  if (status === "recording") return Math.max(0, (Date.now() - startedAt - pausedMs) / 1000);
  return elapsedSec;
}

function stopWatch() {
  if (watchId !== null) {
    if (typeof navigator !== "undefined" && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchId);
    }
    watchId = null;
  }
}

function startWatch(): boolean {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    error = "La geolocalización no está disponible en este dispositivo.";
    return false;
  }
  if (watchId !== null) return true;
  try {
    watchId = navigator.geolocation.watchPosition(onPosition, onGeoError, {
      enableHighAccuracy: true,
      maximumAge: 1000,
      timeout: 20000,
    });
    return true;
  } catch {
    watchId = null;
    error = "No se pudo iniciar el seguimiento GPS. Inténtalo de nuevo.";
    return false;
  }
}

function stopTimer() {
  if (timerId !== null) {
    window.clearInterval(timerId);
    timerId = null;
  }
}

function startTimer() {
  stopTimer();
  elapsedSec = computeElapsed();
  timerId = window.setInterval(() => {
    if (status !== "recording") return;
    elapsedSec = computeElapsed();
    emit();
  }, 1000);
}

function releaseWakeLock() {
  const current = wakeLock;
  wakeLock = null;
  try {
    current?.release?.();
  } catch {}
}

async function requestWakeLock() {
  if (status !== "recording") return;
  if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;
  if (wakeLock && !wakeLock.released) return;
  try {
    const sentinel = await (navigator as any).wakeLock.request("screen");
    if (status !== "recording") {
      try {
        await sentinel.release();
      } catch {}
      return;
    }
    wakeLock = sentinel;
    if (typeof sentinel.addEventListener === "function") {
      sentinel.addEventListener("release", () => {
        if (wakeLock === sentinel) wakeLock = null;
      });
    }
  } catch {
    // El navegador puede denegar el Wake Lock; seguimos grabando igualmente.
  }
}

function persist(force = false) {
  if (status !== "recording" && status !== "paused") return;
  const now = Date.now();
  if (!force && now - lastPersistAt < PERSIST_INTERVAL_MS) return;
  lastPersistAt = now;
  // Solo se marca pausa si el usuario la pidió; ocultar la pestaña no detiene la grabación.
  const draftPausedAt = status === "paused" ? pausedAt || now : 0;
  const last = points[points.length - 1];
  writeRouteDraft({
    startedAt,
    pausedMs,
    pausedAt: draftPausedAt,
    points,
    streets,
    currentStreet: street,
    lastPointAt: last?.timestamp,
  });
}

function geocode(p: LatLng) {
  const now = Date.now();
  if (now - lastGeocodeAt < GEOCODE_INTERVAL_MS) return;
  lastGeocodeAt = now;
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
      if (status !== "recording" && status !== "paused") return;
      street = name;
      if (streets[streets.length - 1] !== name) streets = [...streets, name];
      persist(false);
      emit();
    })
    .catch(() => {});
}

function onPosition(p: GeolocationPosition) {
  if (status !== "recording") return;
  const accuracy = p.coords.accuracy ?? 999;
  if (accuracy > MAX_ACCURACY_M) return;

  const pt: TrackPoint = {
    lat: p.coords.latitude,
    lng: p.coords.longitude,
    accuracy,
    timestamp: p.timestamp || Date.now(),
  };
  const prev = points.length ? points[points.length - 1] : null;
  if (prev) {
    const dist = haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]);
    const dt = (pt.timestamp - prev.timestamp) / 1000;
    if (dt > 0 && dist / 1000 / (dt / 3600) > MAX_WALK_SPEED_KMH) return;
    if (dist < MIN_POINT_DISTANCE_M) {
      pos = [pt.lat, pt.lng];
      emit();
      return;
    }
    distanceM += dist;
  }

  points = [...points, pt];
  pos = [pt.lat, pt.lng];
  if (error) error = "";
  geocode(pos);
  persist(false);
  emit();
}

function onGeoError(e: GeolocationPositionError) {
  if (status !== "recording") return;
  // Error de permiso: no tiene sentido seguir intentándolo.
  if (e.code === 1) {
    error = `No se pudo obtener la ubicación: ${e.message}`;
    stopWatch();
    stopTimer();
    releaseWakeLock();
    if (points.length >= 1) {
      pausedAt = Date.now();
      status = "paused";
      elapsedSec = computeElapsed();
      persist(true);
    } else {
      clearRouteDraft();
      clearActiveData();
      status = "idle";
    }
    emit();
    return;
  }
  // Timeout o señal perdida (frecuente al bloquear el móvil): seguimos grabando y reintentando.
  error = `Señal GPS temporalmente no disponible (${e.message}). Reintentando…`;
  emit();
}

function clearActiveData() {
  points = [];
  distanceM = 0;
  elapsedSec = 0;
  street = "";
  streets = [];
  pos = null;
  restored = false;
  startedAt = 0;
  pausedMs = 0;
  pausedAt = 0;
  lastGeocodeAt = 0;
  lastPersistAt = 0;
}

function restoreFromDraft(draft: StoredRouteDraft) {
  points = draft.points;
  startedAt = draft.startedAt;
  pausedMs = draft.pausedMs || 0;
  const last = points[points.length - 1];
  const wasPaused = typeof draft.pausedAt === "number" && draft.pausedAt > 0;
  streets = Array.isArray(draft.streets) ? draft.streets : [];
  street = draft.currentStreet || streets[streets.length - 1] || "";
  distanceM = pathDistanceM(points.map((p) => [p.lat, p.lng] as LatLng));
  pos = last ? [last.lat, last.lng] : null;
  restored = true;

  if (wasPaused) {
    pausedAt = Math.max(draft.pausedAt, startedAt);
    status = "paused";
    elapsedSec = Math.max(0, (pausedAt - startedAt - pausedMs) / 1000);
    return;
  }

  // La grabación estaba activa al ocultarse/cerrarse: se reanuda sola.
  pausedAt = 0;
  status = "recording";
  elapsedSec = computeElapsed();
  if (startWatch()) {
    startTimer();
    void requestWakeLock();
  } else {
    status = "paused";
    pausedAt = Date.now();
    elapsedSec = computeElapsed();
  }
}

export function subscribeRouteRecorder(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getRouteRecorderSnapshot(): RouteRecorderSnapshot {
  return snapshot;
}

export function startRouteRecording(): void {
  if (status !== "idle") return;
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    error = "La geolocalización no está disponible en este dispositivo.";
    emit();
    return;
  }
  stopWatch();
  stopTimer();
  releaseWakeLock();
  clearRouteDraft();
  if (pendingResult) {
    pendingResult = null;
    clearPendingRecordedRoute();
  }
  clearActiveData();
  error = "";
  startedAt = Date.now();
  status = "recording";
  startWatch();
  startTimer();
  void requestWakeLock();
  persist(true);
  emit();
}

export function pauseRouteRecording(): void {
  if (status !== "recording") return;
  pausedAt = Date.now();
  status = "paused";
  elapsedSec = computeElapsed();
  stopWatch();
  stopTimer();
  releaseWakeLock();
  persist(true);
  emit();
}

export function resumeRouteRecording(): void {
  if (status !== "paused") return;
  pausedMs += Math.max(0, Date.now() - pausedAt);
  pausedAt = 0;
  restored = false;
  error = "";
  status = "recording";
  startWatch();
  startTimer();
  void requestWakeLock();
  persist(true);
  emit();
}

export function cancelRouteRecording(): void {
  stopWatch();
  stopTimer();
  releaseWakeLock();
  clearRouteDraft();
  clearActiveData();
  error = "";
  status = "idle";
  emit();
}

export async function finishRouteRecording(): Promise<RecordedRoute | null> {
  if (status !== "recording" && status !== "paused") return null;
  const wasPaused = status === "paused";
  const endedAt = Date.now();
  const totalPausedMs = pausedMs + (wasPaused ? Math.max(0, endedAt - pausedAt) : 0);
  const elapsedFinal = Math.max(1, (endedAt - startedAt - totalPausedMs) / 1000);
  elapsedSec = elapsedFinal;
  pausedMs = totalPausedMs;
  pausedAt = endedAt;
  stopWatch();
  stopTimer();
  releaseWakeLock();
  status = "processing";
  error = "";
  emit();

  const pts = points;
  const raw: LatLng[] = pts.map((p) => [p.lat, p.lng] as LatLng);
  const walkedM = pathDistanceM(raw);
  if (pts.length < 2 || walkedM < 30) {
    error = "Camina al menos 30 metros para poder crear la ruta.";
    if (pts.length >= 2) {
      status = "paused";
      elapsedSec = computeElapsed();
      persist(true);
    } else {
      clearRouteDraft();
      clearActiveData();
      status = "idle";
    }
    emit();
    return null;
  }

  const waypoints = sampleWaypoints(pts);
  let geom = raw;
  let distM = walkedM;
  let routeStreets = streets;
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
  const durationMin = Math.max(1, Math.round(elapsedFinal / 60));
  const cleanStreets = routeStreets.length ? routeStreets : ["Recorrido grabado con GPS"];
  const now = new Date();

  const route: RecordedRoute = {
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
  };

  pendingResult = route;
  writePendingRecordedRoute(route);
  clearRouteDraft();
  clearActiveData();
  status = "idle";
  emit();
  return route;
}

export function clearPendingRecordedRouteResult(): void {
  const had = pendingResult !== null;
  pendingResult = null;
  clearPendingRecordedRoute();
  if (had) emit();
}

function resumeForeground(restartWatch: boolean) {
  if (status !== "recording") return;
  if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
  if (restartWatch) {
    stopWatch();
    if (!startWatch()) {
      emit();
      return;
    }
  } else if (watchId === null) {
    if (!startWatch()) {
      emit();
      return;
    }
  }
  void requestWakeLock();
  elapsedSec = computeElapsed();
  persist(true);
  emit();
}

function handleBeforeUnload(e: BeforeUnloadEvent) {
  if (status === "recording") {
    persist(true);
    e.preventDefault();
    e.returnValue = "";
  } else if (status === "paused") {
    persist(true);
  }
}

function handlePageHide() {
  if (status === "recording" || status === "paused") persist(true);
}

function handlePageShow() {
  resumeForeground(true);
}

function handleFocus() {
  resumeForeground(false);
}

function handleVisibility() {
  if (document.visibilityState === "hidden") {
    if (status === "recording" || status === "paused") persist(true);
    return;
  }
  resumeForeground(true);
}

function init() {
  if (initialized) return;
  initialized = true;
  if (typeof window === "undefined") return;

  const draft = readRouteDraft();
  if (draft && Array.isArray(draft.points) && draft.points.length > 0) {
    restoreFromDraft(draft);
    clearPendingRecordedRoute();
  } else {
    const pending = readPendingRecordedRoute();
    if (pending) pendingResult = pending;
  }
  emit();

  window.addEventListener("beforeunload", handleBeforeUnload);
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("pageshow", handlePageShow);
  window.addEventListener("focus", handleFocus);
  document.addEventListener("visibilitychange", handleVisibility);
}

if (typeof window !== "undefined") init();
