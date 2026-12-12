// Джерело GPS за окремим інтерфейсом, щоб його можна було замінити (напр. на EasyWay).
// Інтерфейс: { name, attribution, fetchVehicles(): Promise<{timestamp, vehicles[]}>, fetchTripUpdates(): Promise<{timestamp, trips[]}> }
import { decodeFeed } from "./gtfsrt.js";

const BASE = "https://track.ua-gis.com/gtfs/lviv";

async function feed(path) {
  const r = await fetch(`${BASE}/${path}`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return decodeFeed(new Uint8Array(await r.arrayBuffer()));
}

export const uaGisProvider = {
  name: "ua-gis",
  attribution: "Відкриті дані Львівської міської ради, CC BY 4.0",
  async fetchVehicles() {
    const f = await feed("vehicle_position");
    return {
      timestamp: f.timestamp,
      vehicles: f.entities.filter((e) => e.vehicle?.position).map((e) => ({
        id: e.vehicle.vehicle?.id ?? e.id,
        plate: e.vehicle.vehicle?.plate ?? null,
        tripId: e.vehicle.trip?.tripId ?? null,
        routeId: e.vehicle.trip?.routeId ?? null,
        directionId: e.vehicle.trip?.directionId ?? null,
        lat: e.vehicle.position.lat,
        lon: e.vehicle.position.lon,
        bearing: e.vehicle.position.bearing ?? null,
        speed: e.vehicle.position.speed ?? null,
        timestamp: e.vehicle.timestamp ?? f.timestamp,
        stopSequence: e.vehicle.stopSequence ?? null,
      })),
    };
  },
  async fetchTripUpdates() {
    const f = await feed("trip_updates");
    return {
      timestamp: f.timestamp,
      trips: f.entities.filter((e) => e.tripUpdate?.trip).map((e) => ({
        tripId: e.tripUpdate.trip.tripId,
        routeId: e.tripUpdate.trip.routeId,
        timestamp: e.tripUpdate.timestamp ?? f.timestamp,
        stops: e.tripUpdate.stops.map((s) => ({ stopId: s.stopId, seq: s.stopSequence, time: s.arrival?.time ?? s.departure?.time ?? null, delay: s.arrival?.delay ?? null })),
      })),
    };
  },
};
