import { NavLink, Outlet, useLocation } from "react-router-dom";
import { useEffect, useState } from "react";
import { readWalkSession, walkSessionDistanceM, WALK_SESSION_EVENT } from "../utils/walkSession";
import type { StoredWalkSession } from "../utils/walkSession";
import { readRouteDraft, routeDraftDistanceM, ROUTE_DRAFT_EVENT } from "../utils/routeDraft";
import type { StoredRouteDraft } from "../utils/routeDraft";
import { formatDistance } from "../utils/geo";

const tabs = [
  { to: "/", label: "Inicio", icon: "🏠" },
  { to: "/rutas", label: "Rutas", icon: "🗺️" },
  { to: "/mapa", label: "Mapa", icon: "📍" },
  { to: "/caminar", label: "Caminar", icon: "🚶" },
  { to: "/estadisticas", label: "Stats", icon: "📊" },
  { to: "/historial", label: "Historial", icon: "📜" },
  { to: "/crear", label: "Crear", icon: "✏️" },
];

export default function Layout({ children }: { children: React.ReactNode }) {
  const [dark, setDark] = useState<boolean>(localStorage.getItem("theme") === "dark");
  const [large, setLarge] = useState<boolean>(localStorage.getItem("largeText") === "1");
  const [hc, setHc] = useState<boolean>(localStorage.getItem("highContrast") === "1");
  const location = useLocation();
  const [activeWalk, setActiveWalk] = useState<StoredWalkSession | null>(() => readWalkSession());
  const [activeDraft, setActiveDraft] = useState<StoredRouteDraft | null>(() => readRouteDraft());
  useEffect(() => {
    const update = () => {
      setActiveWalk(readWalkSession());
      setActiveDraft(readRouteDraft());
    };
    window.addEventListener(WALK_SESSION_EVENT, update);
    window.addEventListener(ROUTE_DRAFT_EVENT, update);
    window.addEventListener("focus", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener(WALK_SESSION_EVENT, update);
      window.removeEventListener(ROUTE_DRAFT_EVENT, update);
      window.removeEventListener("focus", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("dark", dark);
    localStorage.setItem("theme", dark ? "dark" : "light");
  }, [dark]);
  useEffect(() => {
    document.body.classList.toggle("large-text", large);
    localStorage.setItem("largeText", large ? "1" : "0");
  }, [large]);
  useEffect(() => {
    document.body.classList.toggle("high-contrast", hc);
    localStorage.setItem("highContrast", hc ? "1" : "0");
  }, [hc]);
  return (
    <div className="app">
      <header className="topbar">
        <h1>AYAMONTE A PIE</h1>
        <div style={{ position: "absolute", right: 12, top: 12, display: "flex", gap: 6 }}>
          <button onClick={() => setDark(!dark)} style={{ background: "rgba(255,255,255,.2)", border: "none", borderRadius: 8, padding: "4px 8px", color: "white", cursor: "pointer" }}>{dark ? "☀️" : "🌙"}</button>
          <button onClick={() => setLarge(!large)} style={{ background: "rgba(255,255,255,.2)", border: "none", borderRadius: 8, padding: "4px 8px", color: "white", cursor: "pointer" }}>A+</button>
          <button onClick={() => setHc(!hc)} style={{ background: "rgba(255,255,255,.2)", border: "none", borderRadius: 8, padding: "4px 8px", color: "white", cursor: "pointer" }}>HC</button>
        </div>
      </header>
      <main className="content">{children ?? <Outlet />}</main>
      {activeWalk && location.pathname !== "/caminar" && (
        <NavLink to="/caminar" className="walk-banner" aria-label="Volver a la caminata sin terminar">
          <span>🚶 Caminata sin terminar</span>
          <span>{formatDistance(walkSessionDistanceM(activeWalk))} · Volver →</span>
        </NavLink>
      )}
      {activeDraft && location.pathname !== "/crear" && (
        <NavLink
          to="/crear?modo=caminando"
          className="walk-banner"
          style={activeWalk ? { bottom: 118 } : undefined}
          aria-label="Volver a la grabación de ruta sin terminar"
        >
          <span>📍 Ruta sin terminar</span>
          <span>{formatDistance(routeDraftDistanceM(activeDraft))} · Volver →</span>
        </NavLink>
      )}
      <nav className="bottomnav">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} className={({ isActive }) => "navitem" + (isActive ? " active" : "")} end={t.to === "/"}>
            <span className="navicon">{t.icon}</span>
            <span className="navlabel">{t.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}