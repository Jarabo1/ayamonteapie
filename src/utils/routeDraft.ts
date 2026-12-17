import type { RecordedRoute, TrackPoint } from "../types";
import { haversineM } from "./geo";

const STORAGE_KEY = "ayp-active-route-recording";
const PENDING_ROUTE_KEY = "ayp-pending-recorded-route";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const ROUTE_DRAFT_EVENT = "ayp-route-draft";

export interface StoredRouteDraft {
  startedAt: number;
  pausedMs: number;
  pausedAt: number; // 0 mientras se está grabando; marca de pausa solo si el usuario pausó
  points: TrackPoint[];
  streets: string[];
  currentStreet: string;
  lastPointAt?: number;
}

/** Devuelve la grabación de ruta sin terminar guardada, si sigue siendo válida. */
export function readRouteDraft(): StoredRouteDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as StoredRouteDraft;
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

export function writeRouteDraft(draft: StoredRouteDraft): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(draft));
    window.dispatchEvent(new Event(ROUTE_DRAFT_EVENT));
  } catch {
    // Sin espacio o almacenamiento bloqueado: la grabación sigue en memoria.
  }
}

export function clearRouteDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.dispatchEvent(new Event(ROUTE_DRAFT_EVENT));
  } catch {}
}

/** Distancia acumulada de la grabación, en metros. */
export function routeDraftDistanceM(draft: StoredRouteDraft | null): number {
  if (!draft || draft.points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < draft.points.length; i++) {
    const a = draft.points[i - 1];
    const b = draft.points[i];
    total += haversineM([a.lat, a.lng], [b.lat, b.lng]);
  }
  return total;
}

/** Ruta ya grabada pendiente de revisar y guardar (sobrevive a recargas y cierres). */
export function readPendingRecordedRoute(): RecordedRoute | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(PENDING_ROUTE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as { createdAt?: number; route?: RecordedRoute };
    if (!stored || typeof stored.createdAt !== "number" || !stored.route) {
      window.localStorage.removeItem(PENDING_ROUTE_KEY);
      return null;
    }
    if (Date.now() - stored.createdAt > MAX_AGE_MS) {
      window.localStorage.removeItem(PENDING_ROUTE_KEY);
      return null;
    }
    return stored.route;
  } catch {
    return null;
  }
}

export function writePendingRecordedRoute(route: RecordedRoute): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PENDING_ROUTE_KEY, JSON.stringify({ createdAt: Date.now(), route }));
  } catch {
    // Sin espacio: la ruta queda pendiente solo en memoria.
  }
}

export function clearPendingRecordedRoute(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(PENDING_ROUTE_KEY);
  } catch {}
}
