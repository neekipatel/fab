// The factory floor: the isometric scene the walk scrolls through, in index.html and social.html.
// Exports floorScene(), the <svg> as a string. node site/build.mjs splices it into the pages.
//
// What the page's script and CSS rely on (keep these when you change the drawing):
//   .station[data-station=N]  a machine; its left face (.lit) lights up from station N on
//   .gate[data-gate=N]        a gate; its .bar swings open, .ok shows, during its "you approve" station
//   #belt-path, data-stops    the path the card follows, and the length along it of each of the 12 stations
//   #card, #card-label        the work item and its tag, both moved along #belt-path
//   .card-issue, .card-pr     the work item before and after the tray
//   .robot .r-eye, .r-arm-r   the robot's blink and wave
import { BELT, MACHINE, machineDetails, projection, r } from './iso.mjs';

// Where the world origin sits in the 1200 x 700 viewBox.
const OX = 170, OY = 175;

// Machines along the belt: [factory stage, centre x, the station it lights up at].
const MACHINES = [
  ['feature', 3.6, 1], ['plan', 6.4, 3], ['evidence', 9.2, 5], ['implement', 11.4, 6],
  ['agents-md', 13.6, 7], ['review', 15.8, 8], ['evidence-capture', 18.0, 9], ['pull-request', 20.2, 10],
];
// Floor labels that differ from the stage name.
const SHOWN = { 'agents-md': 'refresh agents.md', 'evidence-capture': 'evidence capture', 'pull-request': 'pull request' };
// Gates: [x, number]. Gate 1 opens at station 2, gate 2 at station 4 (see gateStep in site.js).
const GATES = [[5.0, 1], [7.8, 2]];
const BELT_X = [1.6, 22.4];
const TRAY = { x: 22.6, y: -0.1, w: 1.8, d: 1.4, h: 0.3 };
// Card stops (world x) for the 12 stations: dock, feature, gate 1, plan, gate 2, evidence, ..., tray.
const STOPS_X = [0.2, 3.6, 4.1, 6.4, 6.9, 9.2, 11.4, 13.6, 15.8, 18.0, 20.2, 23.5];

export function floorScene() {
  const { iso, P, poly, box, onLeft, label } = projection(OX, OY);
  const detail = machineDetails(projection(OX, OY));
  const { W, D, H, GAP } = MACHINE;
  const CY = 0.6, CZ = BELT.h;  // the card's centre line on the belt
  const out = [];
  const add = (s) => out.push(s);

  const ext = [iso(-2.0, -2.6), iso(24.8, -2.6), iso(24.8, 2.0), iso(-2.0, 2.0)];
  add(`<svg class="scene" viewBox="0 0 1200 700" role="img" aria-labelledby="scene-title scene-desc" xmlns="http://www.w3.org/2000/svg">`);
  add(`<title id="scene-title">The fab factory floor</title>`);
  add(`<desc id="scene-desc">An isometric factory. A conveyor belt carries an issue card from a loading dock marked /fab past eight machines (feature, plan, evidence, implement, refresh agents.md, review, evidence capture, pull request) and two gates where you approve, to a tray labelled yours to merge. The yellow fab robot stands beside the belt.</desc>`);
  add(`<polygon class="slab" points="${ext.map(([a, b]) => `${r(a)},${r(b)}`).join(' ')}"/>`);

  // Loading dock with two crates.
  add(`<g class="dock">${box(-1.6, -2.2, 3.2, 3.8, 0.35, 'dock')}`);
  add(box(-1.3, -1.9, 1.2, 1.2, 1.0, 'crate', 0.35) + box(0.1, -1.7, 1.0, 1.0, 0.8, 'crate', 0.35));
  add(`<g class="crate-mark" transform="${onLeft(-1.3, -0.7, 0.35)}"><path d="M0.15 0.2 H1.05 M0.15 0.8 H1.05" /></g>`);
  add(`<g class="crate-mark" transform="${onLeft(0.1, -0.7, 0.35)}"><path d="M0.15 0.2 H0.85 M0.15 0.6 H0.85" /></g></g>`);

  // Machines behind the belt, each with a lit face and one detail.
  for (const [name, cx, idx] of MACHINES) {
    const x = cx - W / 2, y = -GAP - D;
    add(`<g class="station" data-station="${idx}">${box(x, y, W, D, H, 'machine', 0, true)}${detail[name](x, y)}</g>`);
  }

  // Gates: the far posts go behind the belt; the near posts and the bars go in front of the card.
  const gateFar = (gx) => box(gx - 0.1, -0.45, 0.2, 0.2, 1.3, 'post');
  const gateNear = (gx) => box(gx - 0.1, 1.45, 0.2, 0.2, 1.3, 'post');
  for (const [gx] of GATES) add(gateFar(gx));

  // The belt and its moving dashes.
  add(`<g class="belt">${box(BELT_X[0], BELT.y0, BELT_X[1] - BELT_X[0], BELT.y1 - BELT.y0, BELT.h, 'belt')}</g>`);
  add(`<path class="belt-run" d="M${P(BELT_X[0] + 0.2, CY, CZ)} L${P(BELT_X[1] - 0.2, CY, CZ)}"/>`);

  // The tray at the end.
  const t = TRAY;
  add(`<g class="tray">${box(t.x, t.y, t.w, t.d, t.h, 'tray')}${poly('tray-well', [t.x + 0.15, t.y + 0.15, t.h], [t.x + t.w - 0.15, t.y + 0.15, t.h], [t.x + t.w - 0.15, t.y + t.d - 0.15, t.h], [t.x + 0.15, t.y + t.d - 0.15, t.h])}</g>`);

  // The path the card follows (dock, belt, tray) and each station's length along it.
  const pathPts = [[STOPS_X[0], CY, 0.35], [BELT_X[0], CY, 0.35], [BELT_X[0], CY, CZ], [BELT_X[1], CY, CZ], [STOPS_X[11], CY, t.h]].map((p) => iso(...p));
  const segLen = pathPts.slice(1).map((p, i) => Math.hypot(p[0] - pathPts[i][0], p[1] - pathPts[i][1]));
  const total = segLen.reduce((a, b) => a + b, 0);
  const beltStart = segLen[0] + segLen[1];
  const stops = STOPS_X.map((x, i) => (i === 0 ? 0 : i === 11 ? total : beltStart + Math.hypot(...[0, 1].map((k) => iso(x, CY, CZ)[k] - iso(BELT_X[0], CY, CZ)[k]))));
  add(`<path id="belt-path" d="M${pathPts.map((p) => p.map(r).join(',')).join(' L')}" fill="none" stroke="none" data-stops="${stops.map((s) => r(s)).join(',')}"/>`);

  // The work item: an issue card and a pull-request card, drawn around (0,0) and moved by translate().
  const local = projection(0, 0);
  const end = pathPts[pathPts.length - 1];
  const cardBox = local.box(-0.45, -0.45, 0.9, 0.9, 0.14, 'card');
  const issueIcon = `<g transform="${local.onTop(-0.45, -0.45, 0.14)}"><circle class="glyph" cx="0.45" cy="0.45" r="0.24"/><circle class="glyph-dot" cx="0.45" cy="0.45" r="0.07"/></g>`;
  const prIcon = `<g transform="${local.onTop(-0.45, -0.45, 0.14)}"><path class="glyph" d="M0.3 0.25 V0.65 M0.62 0.32 V0.65 M0.62 0.32 Q0.62 0.2 0.45 0.2"/><circle class="glyph-dot" cx="0.3" cy="0.68" r="0.07"/><circle class="glyph-dot" cx="0.62" cy="0.68" r="0.07"/><circle class="glyph-dot" cx="0.3" cy="0.22" r="0.07"/></g>`;
  const tag = (text, w) => `<g class="card-tag"><rect x="${-w / 2}" y="28" width="${w}" height="22" rx="4"/><text x="0" y="43.5" text-anchor="middle">${text}</text></g>`;
  add(`<g id="card" transform="translate(${r(end[0])} ${r(end[1])})">`);
  add(`<g class="card-issue">${cardBox}${issueIcon}</g>`);
  add(`<g class="card-pr">${cardBox}${prIcon}</g></g>`);

  // Near posts and the bars, which pivot on the near post to open.
  for (const [gx, n] of GATES) {
    const [px, py] = iso(gx, 1.55, 1.3).map(r);
    const [fx, fy] = iso(gx, -0.35, 1.3).map(r);
    add(`<g class="gate" data-gate="${n}">${gateNear(gx)}`);
    add(`<line class="bar" x1="${px}" y1="${py}" x2="${fx}" y2="${fy}" style="transform-origin:${px}px ${py}px"/>`);
    add(`<g class="ok" transform="translate(${px - 22} ${py - 20})"><circle r="10"/><path d="M-4.5 0.5 L-1.2 3.8 L4.8 -3"/></g></g>`);
  }

  // The yellow fab robot in the foreground. Drawn in its own units around its feet, then scaled;
  // it keeps its own stroke weight (see .scene .robot in site.css).
  const [rx, ry] = iso(14, 7, 0).map(r);
  const heartD = 'M0 0C-6-6-16-12-16-19C-16-25-11-28-7-28C-3-28 0-24 0-21C0-24 3-28 7-28C11-28 16-25 16-19C16-12 6-6 0 0Z';
  const eye = (cx) => `<g class="r-eye"><circle class="r-eyeball" cx="${cx}" cy="-151" r="17"/><circle class="r-pupil" cx="${cx}" cy="-151" r="8"/><circle class="r-glint" cx="${cx + 3}" cy="-155" r="2.5"/></g>`;
  add(`<g class="robot" transform="translate(${rx} ${ry}) scale(0.6)">`
    + `<ellipse class="r-shadow" cx="0" cy="0" rx="120" ry="22"/>`
    + `<path class="r-line r-limb" d="M-60 -206V-231M60 -206V-231"/>`
    + `<path class="r-heart" d="${heartD}" transform="translate(-60 -231)"/><path class="r-heart" d="${heartD}" transform="translate(60 -231)"/>`
    + `<rect class="r-shell" x="-50" y="-84" width="100" height="32" rx="10"/>`
    + `<rect class="r-shell" x="-30" y="-54" width="18" height="30" rx="7"/><rect class="r-shell" x="12" y="-54" width="18" height="30" rx="7"/>`
    + `<rect class="r-foot" x="-38" y="-26" width="34" height="12" rx="6"/><rect class="r-foot" x="4" y="-26" width="34" height="12" rx="6"/>`
    + `<g class="r-arm r-arm-l"><path class="r-line r-limb" d="M-100 -141H-170"/><circle class="r-shell" cx="-184" cy="-141" r="14"/></g>`
    + `<g class="r-arm r-arm-r"><path class="r-line r-limb" d="M100 -141H170"/><circle class="r-shell" cx="184" cy="-141" r="14"/></g>`
    + `<rect class="r-shell" x="-100" y="-206" width="200" height="130" rx="28"/>`
    + eye(-45) + eye(45)
    + `<path class="r-line" d="M-17 -116Q0 -99 17 -116"/>`
    + `</g>`);

  // Labels on the floor, on top of everything but the card's tag.
  for (const [name, cx] of MACHINES) add(label(cx + W / 2, -GAP - D, H, SHOWN[name] ?? name, 'tag', 8, -8, 'start'));
  for (const [gx] of GATES) add(label(gx, 1.65, 0, 'you approve', 'tag gate-tag', -10, 24, 'end'));
  add(label(0.6, -1.2, 1.15, '/fab', 'tag crate-tag', 26, -18, 'start'));
  add(label(t.x + t.w, t.y, 0, 'yours to merge', 'tag', 10, 4, 'start'));
  // The card's tag rides on top of everything else.
  add(`<g id="card-label" transform="translate(${r(end[0])} ${r(end[1])})"><g class="card-issue">${tag('issue #27', 84)}</g><g class="card-pr">${tag('PR #28', 62)}</g></g>`);
  add('</svg>');
  return out.join('\n');
}

