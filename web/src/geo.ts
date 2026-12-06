// Weather location: only from the browser's own permission, rounded to ~1 km, kept in memory only.
export type GeoState = "granted" | "denied" | "prompt" | "unsupported" | "error" | "unknown";
export interface Coords {
  lat: number;
  lon: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Asks the browser for the position (shows its pop-up if it hasn't been answered yet). */
export function askPosition(timeout = 15000): Promise<{ state: GeoState; coords?: Coords }> {
  return new Promise((resolve) => {
    if (!("geolocation" in navigator)) return resolve({ state: "unsupported" });
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ state: "granted", coords: { lat: round(p.coords.latitude), lon: round(p.coords.longitude) } }),
      (e) => resolve({ state: e.code === 1 ? "denied" : "error" }),
      { enableHighAccuracy: false, maximumAge: 600000, timeout },
    );
  });
}

/** Reads the permission without any pop-up; gets the position only if it's already allowed. */
export async function silentPosition(onChange?: (state: GeoState) => void): Promise<{ state: GeoState; coords?: Coords }> {
  if (!("geolocation" in navigator)) return { state: "unsupported" };
  let state: GeoState = "unknown";
  try {
    const status = await navigator.permissions.query({ name: "geolocation" as PermissionName });
    state = status.state as GeoState;
    if (onChange) status.onchange = () => onChange(status.state as GeoState);
  } catch {
    /* Safari < 16 has no permissions API for geolocation */
  }
  if (state !== "granted") return { state };
  return askPosition(10000);
}
