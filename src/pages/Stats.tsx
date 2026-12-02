import { useEffect, useState } from "react";
import { getAllWalks, getKV, setKV, getEmergencyContact, setEmergencyContact, getSafetySettings, setSafetySettings } from "../utils/storage";
import { formatDuration, formatSpeed } from "../utils/geo";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import type { Walk, SafetySettings } from "../types";

function dayKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function computeStreaks(walks: Walk[]): { current: number; best: number; activeDays: number } {
  const days = new Set(walks.map((w) => dayKey(w.startedAt)));
  const activeDays = days.size;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const cursor = new Date(today);
  if (!days.has(dayKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1);
  let current = 0;
  while (days.has(dayKey(cursor.getTime()))) {
    current++;
    cursor.setDate(cursor.getDate() - 1);
  }

  const sorted = Array.from(days).sort();
  let best = 0;
  let run = 0;
  let prevKey = "";
  for (const key of sorted) {
    const d = new Date(key + "T00:00:00");
    const prev = new Date(d);
    prev.setDate(d.getDate() - 1);
    run = prevKey && dayKey(prev.getTime()) === prevKey ? run + 1 : 1;
    if (run > best) best = run;
    prevKey = key;
  }
  return { current, best, activeDays };
}

function sumKm(walks: Walk[], from: number, to: number): number {
  return walks.filter((w) => w.startedAt >= from && w.startedAt < to).reduce((s, w) => s + w.distanceM, 0) / 1000;
}

function CompareRow({ label, cur, prev, prevLabel }: { label: string; cur: number; prev: number; prevLabel: string }) {
  const diff = cur - prev;
  const pct = prev > 0 ? (diff / prev) * 100 : null;
  const arrow = diff > 0.001 ? "▲" : diff < -0.001 ? "▼" : "▬";
  const color = diff > 0.001 ? "#2e7d5b" : diff < -0.001 ? "#b91c1c" : "#6b7280";
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "6px 0", borderBottom: "1px solid #f3f4f6" }}>
      <div>
        <div style={{ fontWeight: 600 }}>{label}</div>
        <div style={{ fontSize: 12, color: "#6b7280" }}>vs {prevLabel}: {prev.toFixed(2)} km</div>
      </div>
      <div style={{ textAlign: "right" }}>
        <div style={{ fontWeight: 700 }}>{cur.toFixed(2)} km</div>
        <div style={{ fontSize: 12, color }}>
          {arrow} {pct === null ? (cur > 0 ? "nuevo" : "—") : `${Math.abs(pct).toFixed(0)}%`}
        </div>
      </div>
    </div>
  );
}

export default function Stats() {
  const [walks, setWalks] = useState<Walk[]>([]);
  const [weight, setWeight] = useState<number>(70);
  const [goalKm, setGoalKm] = useState<number>(10);
  const [emergencyName, setEmergencyName] = useState<string>("");
  const [emergencyPhone, setEmergencyPhone] = useState<string>("");
  const [contactSaved, setContactSaved] = useState<boolean>(false);
  const [offRouteAlert, setOffRouteAlert] = useState<boolean>(true);
  const [offRouteAlertM, setOffRouteAlertM] = useState<number>(50);
  useEffect(() => {
    getAllWalks().then(setWalks);
    getKV<number>("weightKg").then((w) => { if (w) setWeight(w); });
    getKV<number>("goalKm").then((g) => { if (g) setGoalKm(g); });
    getEmergencyContact().then((c) => { if (c) { setEmergencyName(c.name); setEmergencyPhone(c.phone); } });
    getSafetySettings().then((s) => { setOffRouteAlert(s.offRouteAlert); setOffRouteAlertM(s.offRouteAlertM); });
  }, []);

  async function saveEmergencyContact() {
    await setEmergencyContact({ name: emergencyName.trim(), phone: emergencyPhone.trim() });
    setContactSaved(true);
  }

  async function updateSafety(next: Partial<SafetySettings>) {
    const s: SafetySettings = { offRouteAlert, offRouteAlertM, ...next };
    setOffRouteAlert(s.offRouteAlert);
    setOffRouteAlertM(s.offRouteAlertM);
    await setSafetySettings(s);
  }

  const totalKm = walks.reduce((s, w) => s + w.distanceM, 0) / 1000;
  const totalSec = walks.reduce((s, w) => s + w.durationSec, 0);
  const avgDist = walks.length ? totalKm / walks.length : 0;
  const avgSpeed = walks.length ? walks.reduce((s, w) => s + w.avgSpeedKmh, 0) / walks.length : 0;
  const bestDist = walks.length ? Math.max(...walks.map((w) => w.distanceM)) / 1000 : 0;
  const bestDur = walks.length ? Math.max(...walks.map((w) => w.durationSec)) : 0;
  const _now = new Date();
  const _start = new Date(_now); _start.setDate(_now.getDate() - _now.getDay()); _start.setHours(0,0,0,0);
  const weeklyKm = walks.filter((w) => w.startedAt >= _start.getTime()).reduce((s,w)=>s+w.distanceM,0)/1000;

  const streak = computeStreaks(walks);
  const bestSpeed = walks.length ? Math.max(...walks.map((w) => w.avgSpeedKmh)) : 0;

  const today = new Date();
  const weekStart = new Date(today);
  weekStart.setDate(today.getDate() - today.getDay());
  weekStart.setHours(0, 0, 0, 0);
  const prevWeekStart = new Date(weekStart);
  prevWeekStart.setDate(weekStart.getDate() - 7);
  const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
  const prevMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const endTs = Date.now() + 1;
  const thisWeekKm = sumKm(walks, weekStart.getTime(), endTs);
  const prevWeekKm = sumKm(walks, prevWeekStart.getTime(), weekStart.getTime());
  const thisMonthKm = sumKm(walks, monthStart.getTime(), endTs);
  const prevMonthKm = sumKm(walks, prevMonthStart.getTime(), monthStart.getTime());

  // weekly (last 7 days)
  const now = new Date();
  const days: { name: string; km: number }[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    const key = d.toDateString();
    const km = walks
      .filter((w) => new Date(w.startedAt).toDateString() === key)
      .reduce((s, w) => s + w.distanceM, 0) / 1000;
    days.push({ name: d.toLocaleDateString("es-ES", { weekday: "short" }), km: Number(km.toFixed(2)) });
  }

  // monthly (last 4 weeks)
  const weeks: { name: string; km: number }[] = [];
  for (let i = 3; i >= 0; i--) {
    const start = new Date(now);
    start.setDate(start.getDate() - (i + 1) * 7);
    const end = new Date(now);
    end.setDate(end.getDate() - i * 7);
    const km = walks
      .filter((w) => w.startedAt >= start.getTime() && w.startedAt < end.getTime())
      .reduce((s, w) => s + w.distanceM, 0) / 1000;
    weeks.push({ name: `S${4 - i}`, km: Number(km.toFixed(2)) });
  }

  return (
    <div>
      <div className="card"><h2 style={{ marginTop: 0 }}>Estadísticas personales</h2></div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Logros</h3>
        <ul style={{ margin: 0, paddingLeft: 18 }}>
          {walks.length >= 1 && <li>Primera caminata completada</li>}
          {totalKm >= 5 && <li>Más de 5 km acumulados</li>}
          {totalKm >= 25 && <li>Más de 25 km acumulados</li>}
          {walks.length >= 10 && <li>10 caminatas realizadas</li>}
          {bestDist >= 10 && <li>Récord de 10 km en una caminata</li>}
          {streak.best >= 3 && <li>Racha de 3 días caminando</li>}
          {streak.best >= 7 && <li>Racha de 7 días caminando 🔥</li>}
          {bestSpeed >= 6 && <li>Ritmo de 6 km/h en una caminata</li>}
          {weeklyKm >= goalKm && goalKm > 0 && <li>Objetivo semanal cumplido 🎯</li>}
          {walks.length === 0 && <li>Aún sin logros: ¡sal a caminar!</li>}
        </ul>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Seguridad</h3>
        <p style={{ fontSize: "0.85rem", color: "#6b7280", marginTop: 0 }}>
          El contacto se usará en el botón SOS durante la caminata.
        </p>
        <label>Nombre del contacto de emergencia</label>
        <input
          value={emergencyName}
          placeholder="Ej. María"
          onChange={(e) => { setEmergencyName(e.target.value); setContactSaved(false); }}
        />
        <label style={{ marginTop: 8 }}>Teléfono</label>
        <input
          type="tel"
          value={emergencyPhone}
          placeholder="Ej. +34 600 000 000"
          onChange={(e) => { setEmergencyPhone(e.target.value); setContactSaved(false); }}
        />
        <div className="row" style={{ marginTop: 8, alignItems: "center" }}>
          <button className="btn btn-primary" style={{ width: "auto" }} onClick={saveEmergencyContact}>
            Guardar contacto
          </button>
          {contactSaved && <span style={{ color: "#2e7d5b", fontSize: "0.85rem" }}>Guardado ✓</span>}
        </div>
        <hr style={{ margin: "14px 0", border: 0, borderTop: "1px solid #e5e7eb" }} />
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <input
            type="checkbox"
            checked={offRouteAlert}
            onChange={(e) => updateSafety({ offRouteAlert: e.target.checked })}
          />
          Avisar si me alejo de la ruta
        </label>
        <label style={{ marginTop: 8 }}>Distancia de aviso</label>
        <select
          value={offRouteAlertM}
          disabled={!offRouteAlert}
          onChange={(e) => updateSafety({ offRouteAlertM: Number(e.target.value) })}
        >
          <option value={30}>30 m</option>
          <option value={50}>50 m</option>
          <option value={100}>100 m</option>
          <option value={150}>150 m</option>
        </select>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Ajustes</h3>
        <label>Peso (kg) para calorías</label>
        <input type="number" value={weight} onChange={async (e) => { const v = Number(e.target.value); setWeight(v); await setKV("weightKg", v); }} />
        <label style={{ marginTop: 8 }}>Objetivo semanal (km)</label>
        <input type="number" value={goalKm} onChange={async (e) => { const v = Number(e.target.value); setGoalKm(v); await setKV("goalKm", v); }} />
      </div>
      <div className="stat-grid">
        <div className="stat"><div className="val">{totalKm.toFixed(1)}</div><div className="lbl">km totales</div></div>
        <div className="stat"><div className="val">{walks.length}</div><div className="lbl">caminatas</div></div>
        <div className="stat"><div className="val">{formatDuration(totalSec)}</div><div className="lbl">tiempo total</div></div>
        <div className="stat"><div className="val">{avgDist.toFixed(2)}</div><div className="lbl">km media</div></div>
        <div className="stat"><div className="val">{formatSpeed(avgSpeed)}</div><div className="lbl">vel. media</div></div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Rachas</h3>
        <div className="stat-grid">
          <div className="stat"><div className="val">{streak.current}</div><div className="lbl">días seguidos</div></div>
          <div className="stat"><div className="val">{streak.best}</div><div className="lbl">mejor racha</div></div>
          <div className="stat"><div className="val">{streak.activeDays}</div><div className="lbl">días activos</div></div>
        </div>
        <p style={{ fontSize: "0.85rem", color: "#6b7280", margin: "8px 0 0" }}>
          {streak.current > 0
            ? `¡Llevas ${streak.current} ${streak.current === 1 ? "día" : "días"} seguido${streak.current === 1 ? "" : "s"} caminando!`
            : "Camina hoy para empezar una racha."}
        </p>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Récords personales</h3>
        <div className="stat-grid">
          <div className="stat"><div className="val">{bestDist.toFixed(2)}</div><div className="lbl">mejor distancia (km)</div></div>
          <div className="stat"><div className="val">{formatDuration(bestDur)}</div><div className="lbl">mejor duración</div></div>
          <div className="stat"><div className="val">{formatSpeed(bestSpeed)}</div><div className="lbl">mejor vel. media</div></div>
          <div className="stat"><div className="val">{streak.best}</div><div className="lbl">mejor racha (días)</div></div>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Comparativa</h3>
        <CompareRow label="Esta semana" cur={thisWeekKm} prev={prevWeekKm} prevLabel="semana anterior" />
        <CompareRow label="Este mes" cur={thisMonthKm} prev={prevMonthKm} prevLabel="mes anterior" />
      </div>
      <div className="card">
        <h3>Actividad semanal (km)</h3>
        <div className="chart-wrap">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={days}>
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip />
              <Bar dataKey="km" fill="#2e7d5b" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
      <div className="card">
        <h3>Actividad mensual (km por semana)</h3>
        <div className="chart-wrap">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={weeks}>
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip />
              <Bar dataKey="km" fill="#2b6cb0" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}