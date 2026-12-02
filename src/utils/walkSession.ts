import { haversineM } from "./geo";
import type { TrackPoint } from "../types";

const STORAGE_KEY = "ayp-active-walk";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const WALK_SESSION_EVENT = "ayp-walk-session";

export interface StoredWalkSession {
  status: "running" | "paused";
  startedAt: number;
  pausedMs: number;
  pausedAt: number;
  points: TrackPoint[];
  maxSpeedKmh: number;
  routeId?: string;
  routeName?: string;
}

/** Devuelve la caminata sin terminar guardada, si sigue siendo válida. */
export function readWalkSession(): StoredWalkSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as StoredWalkSession;
    if (!s || !Array.isArray(s.points) || typeof s.startedAt !== "number") {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    if (Date.now() - s.startedAt > MAX_AGE_MS) {
      window.localStorage.removeItem(STORAGE_KEY);
      return null;
    }
    return s;
  } catch {
    return null;
  }
}

export function writeWalkSession(session: StoredWalkSession): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    window.dispatchEvent(new Event(WALK_SESSION_EVENT));
  } catch {
    // Sin espacio o almacenamiento bloqueado: la caminata sigue en memoria.
  }
}

export function clearWalkSession(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(WALK_SESSION_EVENT));
  } catch {}
}

/** Distancia acumulada de la sesión guardada, en metros. */
export function walkSessionDistanceM(session: StoredWalkSession | null): number {
  if (!session || session.points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < session.points.length; i++) {
    const a = session.points[i - 1];
    const b = session.points[i];
    total += haversineM([a.lat, a.lng], [b.lat, b.lng]);
  }
  return total;
}
