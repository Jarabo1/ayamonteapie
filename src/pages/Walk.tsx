import { useState, useRef, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import MapView from "../components/MapView";
import { START_POINT } from "../data/routes";
import { haversineM, formatDistance, formatDuration, formatSpeed, estimateCalories } from "../utils/geo";
import { saveWalk, getAllCustomRoutes, getChosenRouteId, getKV, getEmergencyContact, getSafetySettings } from "../utils/storage";
import { readWalkSession, writeWalkSession, clearWalkSession } from "../utils/walkSession";
import { routes as staticRoutes } from "../data/routes";
import type { TrackPoint, LatLng, Route, GuidanceStep, EmergencyContact } from "../types";

const MAX_ACCURACY = 30; // meters
const MAX_JUMP_SPEED_KMH = 15;

export default function Walk() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<"idle" | "running" | "paused" | "finished">("idle");
  const [points, setPoints] = useState<TrackPoint[]>([]);
  const [pos, setPos] = useState<LatLng | null>(null);
  const [error, setError] = useState<string>("");
  const [, setTick] = useState(0);
  const [summary, setSummary] = useState<{ distanceM: number; durationSec: number; avgSpeedKmh: number; maxSpeedKmh: number; calories: number } | null>(null);
  const [chosenRoute, setChosenRoute] = useState<Route | null>(null);
  const [instruction, setInstruction] = useState<string>("");
  const [weightKg, setWeightKg] = useState<number>(70);
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(true);
  const [autoPause, setAutoPause] = useState<boolean>(true);
  const [emergencyContact, setEmergencyContact] = useState<EmergencyContact | null>(null);
  const [offRouteAlert, setOffRouteAlert] = useState<boolean>(true);
  const [offRouteAlertM, setOffRouteAlertM] = useState<number>(50);
  const [offRouteM, setOffRouteM] = useState<number | null>(null);
  const [sosOpen, setSosOpen] = useState<boolean>(false);
  const [restored, setRestored] = useState<boolean>(false);
  useEffect(() => { autoPauseRef.current = autoPause; }, [autoPause]);

  function currentPosition(): LatLng | null {
    if (pos) return pos;
    const pts = pointsRef.current;
    if (pts.length) return [pts[pts.length - 1].lat, pts[pts.length - 1].lng];
    return null;
  }

  function sosText(p: LatLng | null): string {
    const who = emergencyContact?.name ? `Soy ${emergencyContact.name}. ` : "";
    const url = p ? `https://maps.google.com/?q=${p[0]},${p[1]}` : "";
    return p ? `${who}Necesito ayuda. Mi ubicación: ${url}` : `${who}Necesito ayuda.`;
  }

  async function shareLocation() {
    const p = currentPosition();
    const text = sosText(p);
    if (navigator.share) {
      try { await navigator.share({ title: "SOS Ayamonte a Pie", text }); return; } catch {}
    }
    const url = p ? `https://maps.google.com/?q=${p[0]},${p[1]}` : "";
    if (url) window.open(url, "_blank");
  }

  function callNumber(phone: string) {
    const clean = phone.replace(/[^\d+]/g, "");
    if (clean) window.location.href = `tel:${clean}`;
  }

  function sendSms() {
    if (!emergencyContact?.phone) return;
    const phone = emergencyContact.phone.replace(/[^\d+]/g, "");
    if (!phone) return;
    const body = encodeURIComponent(sosText(currentPosition()));
    const sep = /iPhone|iPad|iPod/i.test(navigator.userAgent) ? "&" : "?";
    window.location.href = `sms:${phone}${sep}body=${body}`;
  }

  useEffect(() => { chosenRouteRef.current = chosenRoute; }, [chosenRoute]);

  // Mantener la pantalla activa mientras se camina (Wake Lock) y re-adquirir al volver a primer plano.
  useEffect(() => {
    async function reacquire() {
      if (status !== "running") return;
      if (document.visibilityState !== "visible") return;
      try {
        if ("wakeLock" in navigator) {
          wakeLockRef.current?.release?.();
          wakeLockRef.current = await (navigator as any).wakeLock.request("screen");
        }
      } catch {}
    }
    const onVis = () => { if (document.visibilityState === "visible") reacquire(); };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [status]);

  function speak(text: string) {
    if (!voiceEnabled) return;
    if (!("speechSynthesis" in window)) return;
    try {
      if (navigator.vibrate) navigator.vibrate(200);
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "es-ES";
      u.rate = 1;
      window.speechSynthesis.speak(u);
    } catch {}
  }

  function bearing(a: LatLng, b: LatLng): number {
    const toRad = (x: number) => (x * Math.PI) / 180;
    const y = Math.sin(toRad(b[1] - a[1])) * Math.cos(toRad(b[0]));
    const x = Math.cos(toRad(a[0])) * Math.sin(toRad(b[0])) - Math.sin(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.cos(toRad(b[1] - a[1]));
    return (Math.atan2(y, x) * 180) / Math.PI;
  }
  function turnDir(geom: LatLng[], i: number): string {
    if (i <= 0 || i >= geom.length - 1) return "recto";
    const b1 = bearing(geom[i - 1], geom[i]);
    const b2 = bearing(geom[i], geom[i + 1]);
    let diff = b2 - b1;
    while (diff > 180) diff -= 360;
    while (diff < -180) diff += 360;
    // El rumbo crece en sentido horario: un incremento es un giro a la derecha.
    if (diff > 30) return "derecha";
    if (diff < -30) return "izquierda";
    return "recto";
  }

  function nearestOnPath(pos: LatLng, geom: LatLng[]): { idx: number; distM: number } {
    let idx = 0;
    let distM = Infinity;
    for (let i = 0; i < geom.length; i++) {
      const d = haversineM(pos, geom[i]);
      if (d < distM) { distM = d; idx = i; }
    }
    return { idx, distM };
  }

  function buildGuidance(r: Route, geom: LatLng[]): GuidanceStep[] {
    if (r.guidance && r.guidance.length) return r.guidance;
    if (!r.indications || !r.indications.length) return [];
    return r.indications.map((name, i) => ({
      name,
      point: geom[Math.min(geom.length - 1, Math.round((i / r.indications.length) * (geom.length - 1)))],
    }));
  }

  // Si el usuario empieza cerca del final del trazado, se recorre la ruta al revés
  // para que las indicaciones sigan el sentido real de la marcha.
  function orientRouteToStart(r: Route, p: LatLng): Route {
    const geom = r.geometry;
    if (!geom || geom.length < 2) return r;
    const dStart = haversineM(p, geom[0]);
    const dEnd = haversineM(p, geom[geom.length - 1]);
    if (dEnd + 10 >= dStart) return r;
    return {
      ...r,
      geometry: [...geom].reverse(),
      guidance: r.guidance?.length ? [...r.guidance].reverse() : r.guidance,
      indications: [...r.indications].reverse(),
    };
  }

  function guide(pos: LatLng) {
    let r = chosenRouteRef.current;
    if (!r || !r.geometry || r.geometry.length < 2) return;
    if (!orientedRef.current) {
      orientedRef.current = true;
      const oriented = orientRouteToStart(r, pos);
      if (oriented !== r) {
        r = oriented;
        chosenRouteRef.current = r;
        setChosenRoute(r);
      }
    }
    const geom = r.geometry;
    if (!geom || geom.length < 2) return;
    const { idx: best, distM: bestD } = nearestOnPath(pos, geom);

    const threshold = offRouteAlertRef.current ? Math.max(40, offRouteAlertMRef.current) : 40;
    if (bestD > threshold) {
      if (offRouteAlertRef.current) {
        setOffRouteM(bestD);
        if (!offRouteWarnedRef.current) {
          offRouteWarnedRef.current = true;
          const meters = Math.round(bestD / 10) * 10;
          lastSpokenAtRef.current = Date.now();
          speak(`Atención: te has alejado ${meters} metros de la ruta. Recalculando ruta.`);
        }
      }
      if (!recalcRef.current) {
        recalcRef.current = true;
        const end = geom[geom.length - 1];
        import("../utils/geo").then(({ fetchFootRoute }) => {
          fetchFootRoute([pos, end]).then((rr) => {
            if (chosenRouteRef.current) {
              chosenRouteRef.current = {
                ...chosenRouteRef.current,
                geometry: rr.geometry,
                guidance: rr.steps.length ? rr.steps : chosenRouteRef.current.guidance,
                indications: rr.streets.length ? rr.streets : chosenRouteRef.current.indications,
              };
              setChosenRoute(chosenRouteRef.current);
              lastSpokenIdxRef.current = -1;
              lastSpokenAtRef.current = Date.now();
            }
          }).catch(() => {}).finally(() => { recalcRef.current = false; });
        });
      }
      return;
    }
    if (bestD < threshold - 15) {
      offRouteWarnedRef.current = false;
      setOffRouteM(null);
    }

    const guidance = buildGuidance(r, geom);
    if (!guidance.length) return;

    // Posición de cada calle a lo largo del recorrido, para avisar antes de llegar.
    const cum: number[] = new Array(geom.length).fill(0);
    for (let k = 1; k < geom.length; k++) cum[k] = cum[k - 1] + haversineM(geom[k - 1], geom[k]);
    const currentAlong = cum[best];

    let nextIdx = -1;
    let nextAlong = 0;
    let nextPointIdx = best;
    for (let i = 0; i < guidance.length; i++) {
      const p = nearestOnPath(guidance[i].point, geom).idx;
      if (p < best) continue;
      nextIdx = i;
      nextPointIdx = p;
      nextAlong = cum[p];
      break;
    }
    if (nextIdx === -1) {
      setInstruction(`Has llegado al final de la ruta: ${r.name}.`);
      return;
    }

    const aheadM = nextAlong - currentAlong;
    const step = guidance[nextIdx];
    const dir = turnDir(geom, nextPointIdx);
    const dirWord = dir === "izquierda" ? "gira a la izquierda" : dir === "derecha" ? "gira a la derecha" : "continúa recto";
    const meters = Math.max(0, Math.round(aheadM / 10) * 10);
    const text = meters >= 20
      ? `En ${meters} metros, ${dirWord} hacia ${step.name}.`
      : `Ahora ${dirWord} hacia ${step.name}.`;

    setInstruction(text);
    currentInstructionRef.current = text;

    // Avisar con antelación (unos 60 m), sin repetir la misma calle ni solapar avisos.
    const now = Date.now();
    if (aheadM <= 60 && nextIdx > lastSpokenIdxRef.current && now - lastSpokenAtRef.current > 6000) {
      lastSpokenIdxRef.current = nextIdx;
      lastSpokenAtRef.current = now;
      speak(text);
    }
  }

  const startedAtRef = useRef<number>(0);
  const statusRef = useRef<typeof status>(status);
  useEffect(() => { statusRef.current = status; }, [status]);

  useEffect(() => {
    (async () => {
      const saved = readWalkSession();
      if (saved) {
        pointsRef.current = saved.points;
        setPoints(saved.points);
        startedAtRef.current = saved.startedAt;
        pausedMsRef.current = saved.pausedMs;
        const last = saved.points[saved.points.length - 1];
        pausedAtRef.current = saved.status === "paused" && saved.pausedAt
          ? saved.pausedAt
          : last?.timestamp || Date.now();
        maxSpeedRef.current = saved.maxSpeedKmh || 0;
        if (last) setPos([last.lat, last.lng]);
        setStatus("paused");
        statusRef.current = "paused";
        setRestored(true);
        orientedRef.current = true;
        setInstruction("Caminata recuperada. Pulsa REANUDAR para continuar.");
      }
      const savedChosenId = await getChosenRouteId();
      // Al recuperar una caminata se respeta la ruta con la que se empezó;
      // una caminata libre no debe heredar la ruta elegida después.
      const targetRouteId = saved ? (saved.routeId ?? null) : savedChosenId;
      if (targetRouteId) {
        const custom = await getAllCustomRoutes();
        const all = [...staticRoutes, ...custom];
        const r = all.find((x) => x.id === targetRouteId) || null;
        setChosenRoute(r);
        chosenRouteRef.current = r;
      }
      const w = await getKV<number>("weightKg");
      if (w) setWeightKg(w);
      setEmergencyContact(await getEmergencyContact());
      const safety = await getSafetySettings();
      setOffRouteAlert(safety.offRouteAlert);
      setOffRouteAlertM(safety.offRouteAlertM);
      offRouteAlertRef.current = safety.offRouteAlert;
      offRouteAlertMRef.current = safety.offRouteAlertM;
    })();
  }, []);
  const pausedAtRef = useRef<number>(0);
  const pausedMsRef = useRef<number>(0);
  const pointsRef = useRef<TrackPoint[]>([]);
  const watchIdRef = useRef<number | null>(null);
  const wakeLockRef = useRef<any>(null);
  const maxSpeedRef = useRef<number>(0);
  const lastSpokenIdxRef = useRef<number>(-1);
  const lastSpokenAtRef = useRef<number>(0);
  const lastMoveRef = useRef<number>(0);
  const autoPauseRef = useRef<boolean>(true);
  const recalcRef = useRef<boolean>(false);
  const chosenRouteRef = useRef<Route | null>(null);
  const currentInstructionRef = useRef<string>("");
  const offRouteAlertRef = useRef<boolean>(true);
  const offRouteAlertMRef = useRef<number>(50);
  const offRouteWarnedRef = useRef<boolean>(false);
  const orientedRef = useRef<boolean>(false);

  useEffect(() => { offRouteAlertRef.current = offRouteAlert; }, [offRouteAlert]);
  useEffect(() => { offRouteAlertMRef.current = offRouteAlertM; }, [offRouteAlertM]);

  function persistSession(forcePaused = false) {
    const st = statusRef.current;
    if (st !== "running" && st !== "paused") return;
    const isPaused = st === "paused" || forcePaused;
    const pausedAt = isPaused
      ? st === "paused"
        ? pausedAtRef.current || Date.now()
        : Date.now()
      : 0;
    writeWalkSession({
      status: isPaused ? "paused" : "running",
      startedAt: startedAtRef.current,
      pausedMs: pausedMsRef.current,
      pausedAt,
      points: pointsRef.current,
      maxSpeedKmh: maxSpeedRef.current,
      routeId: chosenRouteRef.current?.id,
      routeName: chosenRouteRef.current?.name,
    });
  }

  // Guarda la sesión cada 10 s para poder recuperarla si se cierra la app.
  useEffect(() => {
    if (status !== "running" && status !== "paused") return;
    const iv = window.setInterval(() => persistSession(), 10000);
    return () => window.clearInterval(iv);
  }, [status]);

  // Al salir de la pantalla se pausa y se guarda. El retardo evita el falso
  // desmontaje que hace React StrictMode en desarrollo.
  const leaveTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    return () => {
      leaveTimerRef.current = window.setTimeout(() => {
        leaveTimerRef.current = null;
        persistSession(true);
        if (watchIdRef.current !== null) {
          navigator.geolocation.clearWatch(watchIdRef.current);
          watchIdRef.current = null;
        }
        releaseWakeLock();
        if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      }, 0);
    };
  }, []);

  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (statusRef.current === "running" || statusRef.current === "paused") {
        e.preventDefault();
        e.returnValue = "";
      }
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  useEffect(() => {
    let iv: any = null;
    if (status === "running") {
      lastMoveRef.current = Date.now();
      iv = setInterval(() => {
        setTick((t) => t + 1);
        if (autoPauseRef.current && lastMoveRef.current && Date.now() - lastMoveRef.current > 60000) {
          pause();
        }
      }, 1000);
    }
    return () => { if (iv) clearInterval(iv); };
  }, [status]);

  const elapsedSec = (() => {
    if (status === "idle" || status === "finished") return 0;
    const base = status === "paused" ? pausedAtRef.current : Date.now();
    return Math.max(0, (base - startedAtRef.current - pausedMsRef.current) / 1000);
  })();

  const distanceM = (() => {
    const pts = pointsRef.current;
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += haversineM([pts[i-1].lat, pts[i-1].lng], [pts[i].lat, pts[i].lng]);
    return d;
  })();

  const avgSpeedKmh = elapsedSec > 0 ? (distanceM / 1000) / (elapsedSec / 3600) : 0;

  async function requestWakeLock() {
    try {
      if ("wakeLock" in navigator) {
        wakeLockRef.current = await (navigator as any).wakeLock.request("screen");
      }
    } catch {}
  }

  function releaseWakeLock() {
    try { wakeLockRef.current?.release(); } catch {}
    wakeLockRef.current = null;
  }

  function start() {
    if (!navigator.geolocation) { setError("Geolocalización no soportada"); return; }
    setError("");
    pointsRef.current = [];
    setPoints([]);
    setSummary(null);
    setRestored(false);
    maxSpeedRef.current = 0;
    startedAtRef.current = Date.now();
    pausedMsRef.current = 0;
    pausedAtRef.current = 0;
    orientedRef.current = false;
    lastSpokenIdxRef.current = -1;
    lastSpokenAtRef.current = 0;
    offRouteWarnedRef.current = false;
    setOffRouteM(null);
    setStatus("running");
    statusRef.current = "running";
    persistSession();
    requestWakeLock();
    const r = chosenRouteRef.current;
    if (r) {
      const first = r.guidance?.length ? r.guidance[0].name : r.indications?.length ? r.indications[0] : "el punto de salida";
      speak(`Iniciando caminata por la ruta ${r.name}. Dirígete hacia ${first}.`);
      currentInstructionRef.current = `Dirígete hacia ${first}.`;
      setInstruction(currentInstructionRef.current);
      lastSpokenIdxRef.current = 0;
    } else {
      speak("Caminata libre iniciada.");
    }

    const id = navigator.geolocation.watchPosition(
      (p) => {
        const pt: TrackPoint = {
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracy: p.coords.accuracy,
          timestamp: p.timestamp || Date.now(),
          speed: p.coords.speed ?? undefined,
        };
        setPos([pt.lat, pt.lng]);
        guide([pt.lat, pt.lng]);
        // filter accuracy
        if (pt.accuracy > MAX_ACCURACY) return;
        const prev = pointsRef.current[pointsRef.current.length - 1];
        if (prev) {
          const dt = (pt.timestamp - prev.timestamp) / 1000;
          const dist = haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]);
          if (dt > 0) {
            const speedKmh = (dist / 1000) / (dt / 3600);
            if (speedKmh > MAX_JUMP_SPEED_KMH) return; // anomaly
          }
          if (dist < 2) return; // ignore tiny jitter
          lastMoveRef.current = Date.now();
        }
        // compute instantaneous speed
        if (prev) {
          const dt = (pt.timestamp - prev.timestamp) / 1000;
          if (dt > 0) {
            const sp = (haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]) / 1000) / (dt / 3600);
            if (sp > maxSpeedRef.current) maxSpeedRef.current = sp;
          }
        }
        pointsRef.current = [...pointsRef.current, pt];
        setPoints(pointsRef.current);
      },
      (e) => setError(e.message),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
    watchIdRef.current = id;
  }

  function pause() {
    if (statusRef.current !== "running") return;
    pausedAtRef.current = Date.now();
    setStatus("paused");
    statusRef.current = "paused";
    persistSession();
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    releaseWakeLock();
  }

  function resume() {
    if (statusRef.current !== "paused") return;
    pausedMsRef.current += Date.now() - pausedAtRef.current;
    setStatus("running");
    statusRef.current = "running";
    setRestored(false);
    orientedRef.current = true;
    persistSession();
    requestWakeLock();
    const id = navigator.geolocation.watchPosition(
      (p) => {
        const pt: TrackPoint = {
          lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy,
          timestamp: p.timestamp || Date.now(), speed: p.coords.speed ?? undefined,
        };
        setPos([pt.lat, pt.lng]);
        guide([pt.lat, pt.lng]);
        if (pt.accuracy > MAX_ACCURACY) return;
        const prev = pointsRef.current[pointsRef.current.length - 1];
        if (prev) {
          const dt = (pt.timestamp - prev.timestamp) / 1000;
          const dist = haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]);
          if (dt > 0 && (dist/1000)/(dt/3600) > MAX_JUMP_SPEED_KMH) return;
          if (dist < 2) return;
          lastMoveRef.current = Date.now();        }
        if (prev) {
          const dt = (pt.timestamp - prev.timestamp) / 1000;
          if (dt > 0) {
            const sp = (haversineM([prev.lat, prev.lng], [pt.lat, pt.lng]) / 1000) / (dt / 3600);
            if (sp > maxSpeedRef.current) maxSpeedRef.current = sp;
          }
        }
        pointsRef.current = [...pointsRef.current, pt];
        setPoints(pointsRef.current);
      },
      (e) => setError(e.message),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
    );
    watchIdRef.current = id;
  }

  async function finish() {
    if (statusRef.current === "finished") return;
    const wasPaused = statusRef.current === "paused";
    statusRef.current = "finished";
    if (watchIdRef.current !== null) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    releaseWakeLock();
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    const endedAt = Date.now();
    // Si se finaliza en pausa, ese tiempo también debe descontarse.
    const totalPausedMs = pausedMsRef.current + (wasPaused ? Math.max(0, endedAt - pausedAtRef.current) : 0);
    pausedMsRef.current = totalPausedMs;
    const dur = Math.max(0, (endedAt - startedAtRef.current - totalPausedMs) / 1000);
    const dist = distanceM;
    const walk = {
      id: crypto.randomUUID(),
      startedAt: startedAtRef.current,
      endedAt,
      durationSec: dur,
      movingSec: dur,
      distanceM: dist,
      avgSpeedKmh: dur > 0 ? (dist/1000)/(dur/3600) : 0,
      maxSpeedKmh: maxSpeedRef.current,
      calories: estimateCalories(dur, weightKg),
      points: pointsRef.current,
      routeId: chosenRouteRef.current?.id,
      routeName: chosenRouteRef.current?.name,
    };
    setSummary({ distanceM: dist, durationSec: dur, avgSpeedKmh: walk.avgSpeedKmh, maxSpeedKmh: walk.maxSpeedKmh, calories: walk.calories });
    setStatus("finished");
    try {
      await saveWalk(walk);
      clearWalkSession();
    } catch {
      setError("No se pudo guardar la caminata en el dispositivo.");
    }
  }

  function reset() {
    statusRef.current = "idle";
    clearWalkSession();
    setStatus("idle");
    setPoints([]);
    pointsRef.current = [];
    setSummary(null);
    setError("");
    setInstruction("");
    currentInstructionRef.current = "";
  }

  const displayDistance = summary ? summary.distanceM : distanceM;
  const displayDuration = summary ? summary.durationSec : elapsedSec;
  const displayAvg = summary ? summary.avgSpeedKmh : avgSpeedKmh;
  const displayMax = summary ? summary.maxSpeedKmh : maxSpeedRef.current;
  const center: LatLng = pos || START_POINT;
  const startMarker: LatLng = points.length
    ? ([points[0].lat, points[0].lng] as LatLng)
    : (chosenRoute?.startPoint || pos || START_POINT);
  const walked: LatLng[] = points.map((p) => [p.lat, p.lng]);
  const hasLocation = !!pos || points.length > 0;

  return (
    <div>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Caminata GPS</h2>
        {chosenRoute && (
          <p style={{ fontSize: "0.85rem", color: "#2e7d5b", margin: "4px 0" }}>
            Ruta elegida: <strong>{chosenRoute.name}</strong> — guía por voz activa.
          </p>
        )}
        {emergencyContact?.phone && (
          <p style={{ fontSize: "0.85rem", color: "#374151", margin: "4px 0" }}>
            Contacto de emergencia: <strong>{emergencyContact.name || emergencyContact.phone}</strong>
          </p>
        )}
        <label style={{ fontSize: "0.85rem" }}>
          <input type="checkbox" checked={voiceEnabled} onChange={(e) => setVoiceEnabled(e.target.checked)} /> Guía por voz
        </label>
        <label style={{ fontSize: "0.85rem", marginLeft: 12 }}>
          <input type="checkbox" checked={autoPause} onChange={(e) => setAutoPause(e.target.checked)} /> Auto-pausa si te detienes
        </label>
        {error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>GPS: {error}</p>}
        {restored && status === "paused" && (
          <p style={{ color: "#2e7d5b", fontSize: "0.85rem", fontWeight: 600 }}>
            Caminata recuperada. Pulsa REANUDAR para continuar donde lo dejaste.
          </p>
        )}
        <p style={{ fontSize: "0.8rem", color: "#6b7280" }}>
          Si sales de esta pantalla, la caminata se pausa y queda guardada: podrás continuar desde el aviso de la parte inferior.
        </p>
      </div>

      <MapView
        center={center}
        userPos={pos}
        walked={walked.length ? walked : undefined}
        routeGeometry={chosenRoute?.geometry}
        startPoint={startMarker}
        height="45vh"
        follow
      />

      <div className="walk-stats">
        <div className="walk-stat"><div className="v">{formatDistance(displayDistance)}</div><div className="l">Distancia</div></div>
        <div className="walk-stat"><div className="v">{formatDuration(displayDuration)}</div><div className="l">Duración</div></div>
        <div className="walk-stat"><div className="v">{formatSpeed(displayAvg)}</div><div className="l">Vel. media</div></div>
        <div className="walk-stat"><div className="v">{formatSpeed(displayMax)}</div><div className="l">Vel. máx</div></div>
      </div>

      {chosenRoute && offRouteM !== null && (status === "running" || status === "paused") && (
        <div className="card" style={{ borderLeft: "4px solid #dc2626", background: "#fef2f2" }}>
          <strong>⚠️ Te has alejado de la ruta</strong>
          <div style={{ fontSize: "0.85rem", color: "#7f1d1d", marginTop: 4 }}>
            Estás a {Math.round(offRouteM)} m del recorrido. Recalculando…
          </div>
        </div>
      )}

      {chosenRoute && instruction && (status === "running" || status === "paused") && (
        <div className="card" style={{ borderLeft: "4px solid #2e7d5b" }}>
          <div style={{ fontSize: "0.75rem", color: "#6b7280", textTransform: "uppercase", letterSpacing: 1 }}>
            Próxima indicación
          </div>
          <div style={{ fontSize: "1.05rem", fontWeight: 600, margin: "4px 0 8px" }}>{instruction}</div>
          <button
            className="btn btn-secondary"
            onClick={() => speak(currentInstructionRef.current || instruction)}
          >
            🔊 Repetir indicación
          </button>
        </div>
      )}

      <div className="card">
        {status === "idle" && (
          <button className="btn btn-primary track-btn" onClick={start}>▶ INICIAR CAMINATA</button>
        )}
        {status === "running" && (
          <div className="row">
            <button className="btn btn-secondary" onClick={pause}>⏸ PAUSAR</button>
            <button className="btn btn-danger" onClick={finish}>⏹ FINALIZAR</button>
          </div>
        )}
        {status === "paused" && (
          <div className="row">
            <button className="btn btn-primary" onClick={resume}>▶ REANUDAR</button>
            <button className="btn btn-danger" onClick={finish}>⏹ FINALIZAR</button>
          </div>
        )}
        {status === "finished" && summary && (
          <div>
            <p><strong>Caminata guardada.</strong> {formatDistance(summary.distanceM)} en {formatDuration(summary.durationSec)}.</p>
            <div className="row">
              <button className="btn btn-secondary" onClick={() => navigate("/historial")}>Ver historial</button>
              <button className="btn btn-primary" onClick={reset}>Nueva caminata</button>
            </div>
          </div>
        )}
      </div>
      <div className="card">
        <p style={{ margin: 0, fontSize: "0.8rem", color: "#6b7280" }}>
          Puntos registrados: {points.length} · Calorías est.: {estimateCalories(elapsedSec, weightKg)} (aprox.)
        </p>
        <div style={{ marginTop: 8 }}>
          <button className="btn btn-danger" onClick={() => setSosOpen(true)}>🆘 SOS / Compartir ubicación</button>
        </div>
      </div>

      {(status === "running" || status === "paused") && (
        <button
          className="btn btn-danger"
          aria-label="Abrir menú SOS"
          onClick={() => setSosOpen(true)}
          style={{
            position: "fixed",
            right: 16,
            bottom: 84,
            zIndex: 1200,
            width: "auto",
            borderRadius: 999,
            padding: "12px 18px",
            boxShadow: "0 6px 20px rgba(0,0,0,0.3)",
            fontSize: "1rem",
          }}
        >
          🆘 SOS
        </button>
      )}

      {sosOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Ayuda de emergencia"
          onClick={() => setSosOpen(false)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.55)",
            zIndex: 2000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 16,
          }}
        >
          <div
            className="card"
            style={{ maxWidth: 420, width: "100%", margin: 0 }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ marginTop: 0 }}>🆘 Ayuda</h3>
            <p style={{ fontSize: "0.85rem", color: "#6b7280", marginTop: 0 }}>
              {hasLocation ? "Tu ubicación está lista para compartir." : "Aún no hay ubicación GPS disponible."}
            </p>
            <div style={{ display: "grid", gap: 8 }}>
              <button className="btn btn-danger" onClick={() => callNumber("112")}>📞 Llamar al 112</button>
              {emergencyContact?.phone ? (
                <>
                  <button className="btn btn-primary" onClick={() => callNumber(emergencyContact.phone)}>
                    📞 Llamar a {emergencyContact.name || "contacto"}
                  </button>
                  <button className="btn btn-secondary" onClick={sendSms}>
                    💬 Enviar SMS con ubicación
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-secondary"
                  onClick={() => { setSosOpen(false); navigate("/estadisticas"); }}
                >
                  ⚙️ Configurar contacto de emergencia
                </button>
              )}
              <button className="btn btn-secondary" onClick={shareLocation}>📍 Compartir ubicación</button>
              <button className="btn btn-secondary" onClick={() => setSosOpen(false)}>Cerrar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}