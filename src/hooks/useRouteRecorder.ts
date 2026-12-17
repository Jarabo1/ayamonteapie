import { useSyncExternalStore } from "react";
import {
  getRouteRecorderSnapshot,
  subscribeRouteRecorder,
  type RouteRecorderSnapshot,
} from "../utils/routeRecorderEngine";

/** Suscribe un componente al estado global de la grabación de ruta. */
export function useRouteRecorder(): RouteRecorderSnapshot {
  return useSyncExternalStore(
    subscribeRouteRecorder,
    getRouteRecorderSnapshot,
    getRouteRecorderSnapshot,
  );
}
