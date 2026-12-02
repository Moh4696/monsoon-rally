// Solid colliders: trees, posts, walls, the shed, the gate.
// Physics resolves the car against these; they are never passed through.
//
// Shapes (all in world XZ, with a vertical extent y0..y1):
//   { type: 'capsule', x, z, r, y0, y1 }                  vertical trunk / post
//   { type: 'box', x, z, hx, hz, angle, y0, y1 }         oriented box; local X axis
//        is (cos angle, sin angle) in (x, z), half extents hx (along local X) and
//        hz (along local Z).
// Add `name` to make a collider findable by the debug tools (impact tests).

const CELL = 8;
const key = (ix, iz) => (ix * 73856093) ^ (iz * 19349663);

export function createColliders() {
  const list = [];
  const grid = new Map();

  function aabb(c) {
    if (c.type === 'capsule') {
      return [c.x - c.r, c.z - c.r, c.x + c.r, c.z + c.r];
    }
    const ca = Math.abs(Math.cos(c.angle)), sa = Math.abs(Math.sin(c.angle));
    const ex = c.hx * ca + c.hz * sa, ez = c.hx * sa + c.hz * ca;
    return [c.x - ex, c.z - ez, c.x + ex, c.z + ez];
  }

  function insert(c) {
    const [x0, z0, x1, z1] = aabb(c);
    for (let ix = Math.floor(x0 / CELL); ix <= Math.floor(x1 / CELL); ix++) {
      for (let iz = Math.floor(z0 / CELL); iz <= Math.floor(z1 / CELL); iz++) {
        const k = key(ix, iz);
        let bucket = grid.get(k);
        if (!bucket) grid.set(k, (bucket = []));
        bucket.push(c);
      }
    }
  }

  function remove(c) {
    const i = list.indexOf(c);
    if (i >= 0) list.splice(i, 1);
    for (const bucket of grid.values()) {
      const j = bucket.indexOf(c);
      if (j >= 0) bucket.splice(j, 1);
    }
    c._dead = true;
  }

  /** Register a collider. Returns the collider (with id). */
  function add(c) {
    if (c.y0 === undefined) c.y0 = -1e4;
    if (c.y1 === undefined) c.y1 = 1e4;
    c.id = list.length;
    list.push(c);
    insert(c);
    return c;
  }

  /** Straight wall between two points, `thickness` metres thick. */
  function addWall(x0, z0, x1, z1, thickness = 0.4, y0, y1, name) {
    const dx = x1 - x0, dz = z1 - z0;
    const len = Math.hypot(dx, dz);
    return add({
      type: 'box',
      x: (x0 + x1) / 2,
      z: (z0 + z1) / 2,
      hx: len / 2,
      hz: thickness / 2,
      angle: Math.atan2(dz, dx),
      y0,
      y1,
      name,
    });
  }

  /** All colliders whose cells touch the circle (x, z, r). */
  function query(x, z, r, out = []) {
    out.length = 0;
    const seen = new Set();
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++) {
      for (let iz = Math.floor((z - r) / CELL); iz <= Math.floor((z + r) / CELL); iz++) {
        const bucket = grid.get(key(ix, iz));
        if (!bucket) continue;
        for (const c of bucket) {
          if (seen.has(c.id)) continue;
          seen.add(c.id);
          out.push(c);
        }
      }
    }
    return out;
  }

  /**
   * Deepest overlap of a sphere (px,py,pz,r) with any collider.
   * Writes {depth, nx, nz, collider} into `out` (n = push direction for the
   * sphere, in XZ) and returns true when something is hit. A sphere fully
   * inside a collider gets pushed out along the shortest axis.
   */
  function sphereHit(px, py, pz, r, out) {
    const near = query(px, pz, r + 0.5, _tmp);
    let best = 0;
    out.depth = 0;
    out.collider = null;
    for (const c of near) {
      if (py + r < c.y0 || py - r > c.y1) continue;
      if (c.type === 'capsule') {
        const dx = px - c.x, dz = pz - c.z;
        const d = Math.hypot(dx, dz);
        const pen = c.r + r - d;
        if (pen > best) {
          best = pen;
          out.depth = pen;
          if (d > 1e-6) {
            out.nx = dx / d;
            out.nz = dz / d;
          } else {
            out.nx = 1;
            out.nz = 0;
          }
          out.collider = c;
        }
      } else {
        const ca = Math.cos(c.angle), sa = Math.sin(c.angle);
        const dx = px - c.x, dz = pz - c.z;
        // into box space
        const lx = dx * ca + dz * sa;
        const lz = -dx * sa + dz * ca;
        const cx = Math.max(-c.hx, Math.min(c.hx, lx));
        const cz = Math.max(-c.hz, Math.min(c.hz, lz));
        let nx = lx - cx, nz = lz - cz;
        let d = Math.hypot(nx, nz);
        let pen;
        if (d > 1e-6) {
          pen = r - d;
          nx /= d;
          nz /= d;
        } else {
          // centre is inside: push out along the shallowest axis
          const ex = c.hx - Math.abs(lx), ez = c.hz - Math.abs(lz);
          if (ex < ez) {
            nx = Math.sign(lx) || 1;
            nz = 0;
            pen = ex + r;
          } else {
            nx = 0;
            nz = Math.sign(lz) || 1;
            pen = ez + r;
          }
        }
        if (pen > best) {
          best = pen;
          out.depth = pen;
          out.nx = nx * ca - nz * sa;
          out.nz = nx * sa + nz * ca;
          out.collider = c;
        }
      }
    }
    return out.depth > 0;
  }

  /** Is the point inside the collider footprint? (used by the impact tests) */
  function contains(c, x, z) {
    if (c.type === 'capsule') return Math.hypot(x - c.x, z - c.z) < c.r;
    const ca = Math.cos(c.angle), sa = Math.sin(c.angle);
    const dx = x - c.x, dz = z - c.z;
    return Math.abs(dx * ca + dz * sa) < c.hx && Math.abs(-dx * sa + dz * ca) < c.hz;
  }

  const _tmp = [];
  return {
    add,
    addWall,
    remove,
    query,
    sphereHit,
    contains,
    list,
    get count() {
      return list.length;
    },
    byName: (name) => list.find((c) => c.name === name),
  };
}
