import { openDB } from "idb";
import type { Walk, Route, EmergencyContact, SafetySettings } from "../types";

const DB_NAME = "ayamonte-a-pie";
const DB_VERSION = 2;

async function db() {
  return openDB(DB_NAME, DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains("walks")) {
        const store = db.createObjectStore("walks", { keyPath: "id" });
        store.createIndex("startedAt", "startedAt");
      }
      if (!db.objectStoreNames.contains("kv")) {
        db.createObjectStore("kv");
      }
      if (!db.objectStoreNames.contains("routes")) {
        db.createObjectStore("routes", { keyPath: "id" });
      }
    },
  });
}

export async function saveWalk(walk: Walk): Promise<void> {
  const d = await db();
  await d.put("walks", walk);
}

export async function getAllWalks(): Promise<Walk[]> {
  const d = await db();
  const all = await d.getAll("walks");
  return all.sort((a, b) => b.startedAt - a.startedAt);
}

export async function deleteWalk(id: string): Promise<void> {
  const d = await db();
  await d.delete("walks", id);
}

export async function clearWalks(): Promise<void> {
  const d = await db();
  await d.clear("walks");
}

export async function getKV<T>(key: string): Promise<T | undefined> {
  const d = await db();
  return d.get("kv", key);
}

export async function setKV(key: string, value: unknown): Promise<void> {
  const d = await db();
  await d.put("kv", value, key);
}

export async function getChosenRouteId(): Promise<string | null> {
  const d = await db();
  const v = await d.get("kv", "chosenRouteId");
  return (v ?? null) as string | null;
}

export async function setChosenRouteId(id: string | null): Promise<void> {
  const d = await db();
  if (id) await d.put("kv", id, "chosenRouteId");
  else await d.delete("kv", "chosenRouteId");
}

export async function getFavorites(): Promise<string[]> {
  const d = await db();
  const v = await d.get("kv", "favorites");
  return (v ?? []) as string[];
}

export async function toggleFavorite(id: string): Promise<string[]> {
  const d = await db();
  const cur = ((await d.get("kv", "favorites")) ?? []) as string[];
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
  await d.put("kv", next, "favorites");
  return next;
}

export async function getEmergencyContact(): Promise<EmergencyContact | null> {
  const d = await db();
  const v = await d.get("kv", "emergencyContact");
  if (!v || (!v.name && !v.phone)) return null;
  return v as EmergencyContact;
}

export async function setEmergencyContact(contact: EmergencyContact): Promise<void> {
  const d = await db();
  if (!contact.name.trim() && !contact.phone.trim()) await d.delete("kv", "emergencyContact");
  else await d.put("kv", contact, "emergencyContact");
}

export async function getSafetySettings(): Promise<SafetySettings> {
  const d = await db();
  const offRouteAlert = (await d.get("kv", "offRouteAlert")) as boolean | undefined;
  const offRouteAlertM = (await d.get("kv", "offRouteAlertM")) as number | undefined;
  return {
    offRouteAlert: offRouteAlert ?? true,
    offRouteAlertM: offRouteAlertM ?? 50,
  };
}

export async function setSafetySettings(settings: SafetySettings): Promise<void> {
  const d = await db();
  await d.put("kv", settings.offRouteAlert, "offRouteAlert");
  await d.put("kv", settings.offRouteAlertM, "offRouteAlertM");
}

export async function saveCustomRoute(route: Route): Promise<void> {
  const d = await db();
  await d.put("routes", route);
}

export async function getAllCustomRoutes(): Promise<Route[]> {
  const d = await db();
  const all = await d.getAll("routes");
  return all.sort((a, b) => a.name.localeCompare(b.name));
}

export async function deleteCustomRoute(id: string): Promise<void> {
  const d = await db();
  await d.delete("routes", id);
}

export async function exportBackup(): Promise<string> {
  const d = await db();
  const walks = await d.getAll("walks");
  const routes = await d.getAll("routes");
  const keys = await d.getAllKeys("kv");
  const kv: Record<string, unknown> = {};
  for (const k of keys) kv[String(k)] = await d.get("kv", k);
  return JSON.stringify({ walks, routes, kv }, null, 2);
}

export async function importBackup(json: string): Promise<void> {
  const data = JSON.parse(json);
  const d = await db();
  if (Array.isArray(data.walks)) for (const w of data.walks) await d.put("walks", w);
  if (Array.isArray(data.routes)) for (const r of data.routes) await d.put("routes", r);
  if (data.kv && typeof data.kv === "object") {
    for (const k of Object.keys(data.kv)) await d.put("kv", data.kv[k], k);
  }
}