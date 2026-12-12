// Мінімальний декодер GTFS-Realtime (protobuf) без залежностей: лише поля, які потрібні застосунку.
// Працює в Deno (Edge Function) і Node (тести).

class Reader {
  constructor(buf, start = 0, end = buf.length) { this.b = buf; this.p = start; this.end = end; }
  more() { return this.p < this.end; }
  varint() {
    let r = 0n, s = 0n, byte;
    do { byte = this.b[this.p++]; r |= BigInt(byte & 0x7f) << s; s += 7n; } while (byte & 0x80);
    return r;
  }
  int() { return Number(BigInt.asIntN(64, this.varint())); }
  uint() { return Number(this.varint()); }
  bytes() { const n = this.uint(); const s = this.p; this.p += n; return [s, this.p]; }
  str() { const [s, e] = this.bytes(); return new TextDecoder().decode(this.b.subarray(s, e)); }
  f32() { const v = new DataView(this.b.buffer, this.b.byteOffset + this.p, 4).getFloat32(0, true); this.p += 4; return v; }
  skip(wire) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.p += 8;
    else if (wire === 2) this.bytes();
    else if (wire === 5) this.p += 4;
    else throw new Error("непідтримуваний тип поля " + wire);
  }
  // Ітерація полів повідомлення: fn(номер, тип) має прочитати поле або повернути false, щоб його пропустити.
  each(fn) {
    while (this.more()) {
      const key = this.uint();
      const field = key >>> 3, wire = key & 7;
      if (fn(field, wire) === false) this.skip(wire);
    }
  }
  sub([s, e]) { return new Reader(this.b, s, e); }
}

function trip(r) {
  const t = {};
  r.each((f) => {
    if (f === 1) t.tripId = r.str();
    else if (f === 3) t.startDate = r.str();
    else if (f === 5) t.routeId = r.str();
    else if (f === 6) t.directionId = r.uint();
    else return false;
  });
  return t;
}

function stopTimeEvent(r) {
  const e = {};
  r.each((f) => {
    if (f === 1) e.delay = r.int();
    else if (f === 2) e.time = r.int();
    else return false;
  });
  return e;
}

function stopTimeUpdate(r) {
  const u = {};
  r.each((f) => {
    if (f === 1) u.stopSequence = r.uint();
    else if (f === 2) u.arrival = stopTimeEvent(r.sub(r.bytes()));
    else if (f === 3) u.departure = stopTimeEvent(r.sub(r.bytes()));
    else if (f === 4) u.stopId = r.str();
    else return false;
  });
  return u;
}

function tripUpdate(r) {
  const t = { stops: [] };
  r.each((f) => {
    if (f === 1) t.trip = trip(r.sub(r.bytes()));
    else if (f === 2) t.stops.push(stopTimeUpdate(r.sub(r.bytes())));
    else if (f === 4) t.timestamp = r.uint();
    else return false;
  });
  return t;
}

function position(r) {
  const p = {};
  r.each((f, w) => {
    if (f === 1 && w === 5) p.lat = r.f32();
    else if (f === 2 && w === 5) p.lon = r.f32();
    else if (f === 3 && w === 5) p.bearing = r.f32();
    else if (f === 5 && w === 5) p.speed = r.f32();
    else return false;
  });
  return p;
}

function vehicleDescriptor(r) {
  const v = {};
  r.each((f) => {
    if (f === 1) v.id = r.str();
    else if (f === 2) v.label = r.str();
    else if (f === 3) v.plate = r.str();
    else return false;
  });
  return v;
}

function vehiclePosition(r) {
  const v = {};
  r.each((f) => {
    if (f === 1) v.trip = trip(r.sub(r.bytes()));
    else if (f === 2) v.position = position(r.sub(r.bytes()));
    else if (f === 3) v.stopSequence = r.uint();
    else if (f === 4) v.status = r.uint();
    else if (f === 5) v.timestamp = r.uint();
    else if (f === 7) v.stopId = r.str();
    else if (f === 8) v.vehicle = vehicleDescriptor(r.sub(r.bytes()));
    else return false;
  });
  return v;
}

/** Повертає { timestamp, entities: [{ id, tripUpdate?, vehicle? }] }. */
export function decodeFeed(buf) {
  const r = new Reader(buf instanceof Uint8Array ? buf : new Uint8Array(buf));
  const out = { timestamp: 0, entities: [] };
  r.each((f) => {
    if (f === 1) {
      const h = r.sub(r.bytes());
      h.each((hf) => { if (hf === 3) out.timestamp = h.uint(); else return false; });
    } else if (f === 2) {
      const e = r.sub(r.bytes());
      const ent = {};
      e.each((ef) => {
        if (ef === 1) ent.id = e.str();
        else if (ef === 3) ent.tripUpdate = tripUpdate(e.sub(e.bytes()));
        else if (ef === 4) ent.vehicle = vehiclePosition(e.sub(e.bytes()));
        else return false;
      });
      out.entities.push(ent);
    } else return false;
  });
  return out;
}
