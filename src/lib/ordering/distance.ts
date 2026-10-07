/** A point on the map, in degrees. */
export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const radians = (degrees: number) => (degrees * Math.PI) / 180;

/** Straight-line distance between two points (haversine), in kilometres. */
export function distanceKm(from: LatLng, to: LatLng): number {
  const dLat = radians(to.lat - from.lat);
  const dLng = radians(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(from.lat)) * Math.cos(radians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Stores ordered from the nearest to `here`, each with its distance. A store without a location keeps
 * its place after every store that has one, so it can still be picked.
 */
export function byDistance<T extends { lat: number | null; lng: number | null }>(stores: readonly T[], here: LatLng): (T & { km: number | null })[] {
  return stores
    .map((store, index) => ({
      store: { ...store, km: store.lat === null || store.lng === null ? null : distanceKm(here, { lat: store.lat, lng: store.lng }) },
      index,
    }))
    .sort((a, b) => {
      if (a.store.km === null || b.store.km === null) return a.store.km === null ? (b.store.km === null ? a.index - b.index : 1) : -1;
      return a.store.km - b.store.km;
    })
    .map(({ store }) => store);
}

/** "0,8" or "12" — one decimal under 10 km, in the guest's language. */
export function formatKm(km: number, locale: "id" | "en"): string {
  return new Intl.NumberFormat(locale === "id" ? "id-ID" : "en-US", { maximumFractionDigits: km < 10 ? 1 : 0 }).format(km);
}
