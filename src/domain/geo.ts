export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** City traffic average of 20 km/h. */
const MINUTES_PER_KM = 3;

export function etaMinutes(prepMinutes: number, from: { lat: number; lng: number }, to: { lat: number; lng: number }) {
  return prepMinutes + Math.ceil(distanceKm(from, to) * MINUTES_PER_KM);
}
