// Datos meteorológicos y de mareas de Ayamonte usando Open-Meteo (sin clave de API).
const LAT = 37.2169;
const LNG = -7.3974;

export interface WeatherNow {
  temperature: number;
  weatherCode: number;
  windKmh: number;
  humidity: number;
  tempMax: number;
  tempMin: number;
  sunrise: string; // HH:mm
  sunset: string; // HH:mm
}

export interface TideEvent {
  type: "pleamar" | "bajamar";
  time: Date;
  height: number;
}

const WEATHER_CODES: Record<number, { text: string; icon: string }> = {
  0: { text: "Despejado", icon: "☀️" },
  1: { text: "Mayormente despejado", icon: "🌤️" },
  2: { text: "Parcialmente nublado", icon: "⛅" },
  3: { text: "Nublado", icon: "☁️" },
  45: { text: "Niebla", icon: "🌫️" },
  48: { text: "Niebla con escarcha", icon: "🌫️" },
  51: { text: "Llovizna ligera", icon: "🌦️" },
  53: { text: "Llovizna", icon: "🌦️" },
  55: { text: "Llovizna intensa", icon: "🌧️" },
  56: { text: "Llovizna helada", icon: "🌧️" },
  57: { text: "Llovizna helada intensa", icon: "🌧️" },
  61: { text: "Lluvia ligera", icon: "🌦️" },
  63: { text: "Lluvia", icon: "🌧️" },
  65: { text: "Lluvia intensa", icon: "🌧️" },
  66: { text: "Lluvia helada", icon: "🌧️" },
  67: { text: "Lluvia helada intensa", icon: "🌧️" },
  71: { text: "Nieve ligera", icon: "🌨️" },
  73: { text: "Nieve", icon: "🌨️" },
  75: { text: "Nieve intensa", icon: "🌨️" },
  77: { text: "Granos de nieve", icon: "🌨️" },
  80: { text: "Chubascos ligeros", icon: "🌦️" },
  81: { text: "Chubascos", icon: "🌧️" },
  82: { text: "Chubascos fuertes", icon: "⛈️" },
  85: { text: "Chubascos de nieve", icon: "🌨️" },
  86: { text: "Chubascos de nieve fuertes", icon: "🌨️" },
  95: { text: "Tormenta", icon: "⛈️" },
  96: { text: "Tormenta con granizo", icon: "⛈️" },
  99: { text: "Tormenta con granizo fuerte", icon: "⛈️" },
};

export function describeWeather(code: number): { text: string; icon: string } {
  return WEATHER_CODES[code] ?? { text: "Sin datos", icon: "🌡️" };
}

const CACHE_TTL_MS = 15 * 60 * 1000;
let weatherCache: { at: number; data: WeatherNow } | null = null;
let tidesCache: { at: number; data: TideEvent[] } | null = null;

function hhmm(iso: string): string {
  return iso.length >= 16 ? iso.slice(11, 16) : iso;
}

export async function fetchWeather(force = false): Promise<WeatherNow> {
  if (!force && weatherCache && Date.now() - weatherCache.at < CACHE_TTL_MS) return weatherCache.data;
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LNG}` +
    `&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m` +
    `&daily=sunrise,sunset,temperature_2m_max,temperature_2m_min` +
    `&timezone=Europe%2FMadrid&forecast_days=1`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const data: WeatherNow = {
    temperature: json.current.temperature_2m,
    weatherCode: json.current.weather_code,
    windKmh: json.current.wind_speed_10m,
    humidity: json.current.relative_humidity_2m,
    tempMax: json.daily.temperature_2m_max[0],
    tempMin: json.daily.temperature_2m_min[0],
    sunrise: hhmm(json.daily.sunrise[0]),
    sunset: hhmm(json.daily.sunset[0]),
  };
  weatherCache = { at: Date.now(), data };
  return data;
}

export async function fetchTides(force = false): Promise<TideEvent[]> {
  if (!force && tidesCache && Date.now() - tidesCache.at < CACHE_TTL_MS) return tidesCache.data;
  const url =
    `https://marine-api.open-meteo.com/v1/marine?latitude=${LAT}&longitude=${LNG}` +
    `&hourly=sea_level_height_msl&timezone=Europe%2FMadrid&forecast_days=2`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const times: string[] = json.hourly?.time ?? [];
  const heights: number[] = json.hourly?.sea_level_height_msl ?? [];
  const events: TideEvent[] = [];
  for (let i = 1; i < heights.length - 1; i++) {
    const prev = heights[i - 1];
    const cur = heights[i];
    const next = heights[i + 1];
    if (cur > prev && cur >= next) {
      events.push({ type: "pleamar", time: new Date(times[i]), height: cur });
    } else if (cur < prev && cur <= next) {
      events.push({ type: "bajamar", time: new Date(times[i]), height: cur });
    }
  }
  tidesCache = { at: Date.now(), data: events };
  return events;
}

export function nextTides(events: TideEvent[], count = 3): TideEvent[] {
  const now = Date.now();
  // Solo mareas futuras: si ya no quedan en el horizonte, no mostramos las pasadas.
  return events.filter((e) => e.time.getTime() >= now).slice(0, count);
}
