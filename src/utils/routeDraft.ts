import type { TrackPoint } from "../types";
import { haversineM } from "./geo";

const STORAGE_KEY = "ayp-active-route-recording";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const ROUTE_DRAFT_EVENT = "ayp-route-draft";

export interface StoredRouteDraft {
  startedAt: number;
  pausedMs: number;
  pausedAt: number;
  points: TrackPoint[];
  streets: string[];
  currentStreet: string;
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
