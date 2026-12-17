import { useEffect, useRef } from "react";
import MapView from "./MapView";
import { START_POINT } from "../data/routes";
import { formatDistance, formatDuration } from "../utils/geo";
import {
  cancelRouteRecording,
  finishRouteRecording,
  pauseRouteRecording,
  resumeRouteRecording,
  startRouteRecording,
} from "../utils/routeRecorderEngine";
import { useRouteRecorder } from "../hooks/useRouteRecorder";
import type { LatLng, RecordedRoute } from "../types";

export default function RouteRecorder({
  onFinished,
}: {
  onFinished: (route: RecordedRoute) => void;
}) {
  const rec = useRouteRecorder();
  const deliveredRef = useRef<RecordedRoute | null>(null);

  // La ruta terminada vive en el motor global para no perderse si se cambia de pantalla.
  useEffect(() => {
    if (!rec.pendingResult || deliveredRef.current === rec.pendingResult) return;
    deliveredRef.current = rec.pendingResult;
    onFinished(rec.pendingResult);
  }, [rec.pendingResult, onFinished]);

  function cancel() {
    if (rec.points.length && !confirm("¿Descartar la grabación actual?")) return;
    cancelRouteRecording();
  }

  const livePath: LatLng[] | undefined =
    rec.points.length > 1 ? rec.points.map((p) => [p.lat, p.lng] as LatLng) : undefined;

  return (
    <div className="card">
      <h3 style={{ marginTop: 0 }}>Crear ruta caminando</h3>

      {rec.status === "idle" && (
        <>
          {rec.pendingResult ? (
            <p style={{ margin: "0 0 8px" }}>Preparando la ruta grabada…</p>
          ) : (
            <>
              <p style={{ fontSize: "0.85rem", color: "#6b7280" }}>
                Pulsa “Empezar a grabar” y camina. La app irá guardando tu recorrido y las calles por las que pases.
                Al finalizar se creará una ruta que podrás revisar y guardar.
              </p>
              <button className="btn btn-primary" onClick={startRouteRecording}>📍 Empezar a grabar</button>
            </>
          )}
          {rec.error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{rec.error}</p>}
        </>
      )}

      {(rec.status === "recording" || rec.status === "paused") && (
        <>
          {rec.restored && rec.status === "recording" && (
            <p style={{ color: "#2e7d5b", fontSize: "0.85rem", fontWeight: 600 }}>
              Grabación recuperada: sigue registrando tu recorrido.
            </p>
          )}
          {rec.status === "paused" && (
            <p style={{ color: "#2e7d5b", fontSize: "0.85rem", fontWeight: 600 }}>
              {rec.restored ? "Grabación recuperada." : "Grabación en pausa."} Pulsa Reanudar para continuar o Finalizar para crear la ruta.
            </p>
          )}
          <div className="stat-grid">
            <div className="stat"><div className="val">{formatDistance(rec.distanceM)}</div><div className="lbl">Distancia</div></div>
            <div className="stat"><div className="val">{formatDuration(rec.elapsedSec)}</div><div className="lbl">Tiempo</div></div>
            <div className="stat"><div className="val">{rec.points.length}</div><div className="lbl">Puntos</div></div>
          </div>

          <p style={{ margin: "8px 0", fontSize: "0.9rem" }}>
            Calle actual: <strong>{rec.street || "detectando…"}</strong>
          </p>

          {rec.streets.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <div style={{ fontSize: "0.8rem", color: "#6b7280" }}>Calles detectadas</div>
              <ol style={{ margin: "4px 0 0", paddingLeft: 18, fontSize: "0.85rem" }}>
                {rec.streets.map((s, i) => <li key={i}>{s}</li>)}
              </ol>
            </div>
          )}

          <div className="row">
            {rec.status === "recording" ? (
              <button className="btn btn-secondary" onClick={pauseRouteRecording}>⏸ Pausar</button>
            ) : (
              <button className="btn btn-secondary" onClick={resumeRouteRecording}>▶ Reanudar</button>
            )}
            <button className="btn btn-primary" onClick={() => void finishRouteRecording()}>⏹ Finalizar y crear ruta</button>
          </div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="btn btn-danger" onClick={cancel}>Cancelar</button>
          </div>

          <p style={{ fontSize: "0.75rem", color: "#6b7280", marginTop: 8 }}>
            Puedes cambiar de pantalla: la grabación sigue activa. Mientras grabas la app intenta mantener la pantalla
            encendida para no perder la señal GPS. Si bloqueas el móvil o el sistema suspende la app, el recorrido queda
            guardado y se reanuda automáticamente al volver; evita cerrar la app desde segundo plano.
          </p>
          {rec.error && <p style={{ color: "#dc2626", fontSize: "0.85rem" }}>{rec.error}</p>}
        </>
      )}

      {rec.status === "processing" && (
        <p style={{ margin: "0 0 8px" }}>Creando la ruta por las calles recorridas…</p>
      )}

      <div style={{ marginTop: 10 }}>
        <MapView
          center={rec.pos || START_POINT}
          routeGeometry={livePath}
          userPos={rec.pos || undefined}
          height="45vh"
          follow={rec.status === "recording"}
        />
      </div>
    </div>
  );
}
