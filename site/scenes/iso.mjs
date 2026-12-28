// Isometric drawing helpers shared by the two scenes. Zero dependencies.
// World axes: x runs down the belt (screen right and down), y runs toward the viewer
// (screen left and down), z is up. One world unit is K screen pixels.
export const K = 36;

/** Round to one decimal, the precision of every coordinate in the SVG. */
export const r = (n) => Math.round(n * 10) / 10;

/** Drawing helpers for a world whose origin sits at screen point (ox, oy). */
export function projection(ox = 0, oy = 0) {
  const iso = (x, y, z = 0) => [ox + (x - y) * K, oy + (x + y) * K / 2 - z * K];
  const P = (x, y, z) => iso(x, y, z).map(r).join(',');
  const poly = (cls, ...pts) => `<polygon class="${cls}" points="${pts.map((p) => P(...p)).join(' ')}"/>`;

  // An extruded box: top, left (+y face) and right (+x face) polygons.
  // litLeft marks the left face as the one that lights up when the card reaches the machine.
  function box(x, y, w, d, h, cls, z = 0, litLeft = false) {
    const X = x + w, Y = y + d, Z = z + h;
    return poly(`${cls} top`, [x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z])
      + poly(`${cls} left${litLeft ? ' lit' : ''}`, [x, Y, z], [X, Y, z], [X, Y, Z], [x, Y, Z])
      + poly(`${cls} right`, [X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z]);
  }

  // Affine transforms that draw local 2D shapes (one unit = one world unit) onto a face plane.
  const onLeft = (x, Y, z) => { const [e, f] = iso(x, Y, z); return `matrix(${K} ${K / 2} 0 ${-K} ${r(e)} ${r(f)})`; };
  const onTop = (x, y, z) => { const [e, f] = iso(x, y, z); return `matrix(${K} ${K / 2} ${-K} ${K / 2} ${r(e)} ${r(f)})`; };

  const label = (x, y, z, text, cls = 'tag', dx = 0, dy = -10, anchor = 'middle') => {
    const [sx, sy] = iso(x, y, z);
    return `<text class="${cls}" x="${r(sx + dx)}" y="${r(sy + dy)}" text-anchor="${anchor}">${text}</text>`;
  };

  return { iso, P, poly, box, onLeft, onTop, label };
}

// Machine geometry shared by both scenes: footprint, height, and the gap to the belt.
// Machines stand behind the belt, so a machine's y is -(GAP + D).
export const MACHINE = { W: 1.5, D: 1.5, H: 1.3, GAP: 0.3 };
export const BELT = { y0: 0, y1: 1.2, h: 0.4 };

/**
 * The one detail that tells each machine apart, keyed by factory stage name.
 * Each takes the machine's back left corner (x, y) and returns SVG drawn on top of its box.
 */
export function machineDetails({ poly, box, onLeft, onTop }) {
  const { W, D, H } = MACHINE;
  return {
    // A printer: a slot on top with a sheet coming out.
    feature: (x, y) => poly('slot', [x + 0.3, y + 0.6, H], [x + 1.2, y + 0.6, H], [x + 1.2, y + 0.8, H], [x + 0.3, y + 0.8, H])
      + poly('sheet', [x + 0.4, y + 0.7, H], [x + 1.1, y + 0.7, H], [x + 1.1, y + 0.7, H + 0.55], [x + 0.4, y + 0.7, H + 0.55]),
    // A drafting table: a sheet with lines on top.
    plan: (x, y) => poly('sheet', [x + 0.2, y + 0.2, H], [x + 1.3, y + 0.2, H], [x + 1.3, y + 1.3, H], [x + 0.2, y + 1.3, H])
      + `<g class="ink-lines" transform="${onTop(x, y, H)}"><path d="M0.4 0.5 H1.1 M0.4 0.8 H1.0 M0.4 1.05 H0.8"/></g>`,
    // A clipboard on the front face.
    evidence: (x, y) => `<g transform="${onLeft(x, y + D, 0)}"><rect class="sheet" x="0.4" y="0.25" width="0.7" height="0.8"/><rect class="clip" x="0.6" y="0.95" width="0.3" height="0.15"/></g>`,
    // A press: a head on a short column.
    implement: (x, y) => box(x + 0.4, y + 0.4, 0.7, 0.7, 0.5, 'machine', H + 0.35) + box(x + 0.65, y + 0.65, 0.2, 0.2, 0.35, 'machine', H),
    // A filing cabinet: two drawers with handles.
    'agents-md': (x, y) => `<g class="drawers" transform="${onLeft(x, y + D, 0)}"><path d="M0.1 0.45 H1.4 M0.1 0.9 H1.4"/><path class="handle" d="M0.6 0.68 H0.9 M0.6 1.12 H0.9"/></g>`,
    // A magnifier lying on top.
    review: (x, y) => `<g transform="${onTop(x, y, H)}"><circle class="lens" cx="0.65" cy="0.65" r="0.36"/><path class="handle-line" d="M0.92 0.92 L1.3 1.3"/></g>`,
    // A camera: a viewfinder on top and a lens on the front.
    'evidence-capture': (x, y) => box(x + 0.2, y + 0.3, 0.4, 0.5, 0.25, 'machine', H)
      + `<g transform="${onLeft(x, y + D, 0)}"><circle class="lens-dark" cx="0.85" cy="0.65" r="0.32"/><circle class="lens-glass" cx="0.85" cy="0.65" r="0.14"/></g>`,
    // A mailbox: a mail slot and a raised flag.
    'pull-request': (x, y) => `<g transform="${onLeft(x, y + D, 0)}"><rect class="mail-slot" x="0.35" y="0.85" width="0.8" height="0.12"/></g>`
      + poly('flag-post', [x + W, y + 0.3, H - 0.2], [x + W + 0.08, y + 0.3, H - 0.2], [x + W + 0.08, y + 0.3, H + 0.5], [x + W, y + 0.3, H + 0.5])
      + poly('flag', [x + W + 0.08, y + 0.3, H + 0.5], [x + W + 0.08, y + 0.75, H + 0.5], [x + W + 0.08, y + 0.75, H + 0.22], [x + W + 0.08, y + 0.3, H + 0.22]),
  };
}
