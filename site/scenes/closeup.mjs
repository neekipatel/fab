// The close-up of the end of the belt in the "Change the factory in one file" section of index.html.
// Exports closeupScene(), the <svg> as a string. node site/build.mjs splices it into the page.
// Same projection and machines as the floor. Every edit is drawn in its "on" state, and classes on
// #customize (is-model, is-stage, is-gate) hide or move these groups (see site.css):
//   .ed-model  the opus tag over the review machine
//   .ed-ins    the security review machine and the belt piece under it (.ed-drop: it drops in)
//   .ed-shift  everything after the insertion point; slides one slot (S) down the belt
//   .ed-gate   the gate before the pull request machine, with its bar (.mini-bar)
import { BELT, MACHINE, machineDetails, projection, r } from './iso.mjs';

const S = 2.2;                  // one machine slot along the belt; .ed-shift moves by S world units
const X = { review: 0, capture: 2.2, security: 4.4 };
const PR = 4.4;                 // the pull request machine before the insert; it ends at PR + S
const SPLIT = 3.8;              // the belt splits here: fixed before, sliding after
const GATE = PR - 0.45;
const BELT_END = PR + 2.6;
const TRAY = { x: PR + 2.8, y: -0.1, w: 1.8, d: 1.4, h: 0.3 };
// Bounds: the belt comes in from the left edge; the right edge leaves room for the tray label with the insert on.
const VB = { x: -70, y: -132, w: 670, h: 384 };

export function closeupScene() {
  const { iso, P, poly, box, onLeft, onTop, label } = projection();
  const parts = machineDetails(projection());
  const { W, D, H, GAP } = MACHINE;
  const MY = -GAP - D;
  const out = [];
  const add = (s) => out.push(s);

  const detail = {
    review: (x) => parts.review(x, MY),
    capture: (x) => parts['evidence-capture'](x, MY),
    // Only on the close-up: a shield with a check on the front face.
    security: (x) => `<g transform="${onLeft(x, MY + D, 0)}"><path class="sheet" d="M0.55 1.08 L0.87 0.96 V0.62 Q0.87 0.32 0.55 0.16 Q0.23 0.32 0.23 0.62 V0.96 Z"/><path class="shield-check" d="M0.4 0.64 L0.52 0.5 L0.72 0.78"/></g>`,
    pr: (x) => parts['pull-request'](x, MY),
  };
  const machine = (x, extra = '') => box(x, MY, W, D, H, 'machine') + extra;
  const beltPiece = (x0, x1) => `<g class="belt">${box(x0, BELT.y0, x1 - x0, BELT.y1 - BELT.y0, BELT.h, 'belt')}</g>`
    + `<path class="belt-run" d="M${P(x0 + 0.2, 0.6, BELT.h)} L${P(x1 - 0.2, 0.6, BELT.h)}"/>`;

  add(`<svg class="scene mini-scene" viewBox="${VB.x} ${VB.y} ${VB.w} ${VB.h}" role="img" aria-labelledby="mini-title mini-desc" xmlns="http://www.w3.org/2000/svg">`);
  add(`<title id="mini-title">The end of the factory floor</title>`);
  add(`<desc id="mini-desc">The last machines on the belt: review, evidence capture and pull request, then the tray. Each edit to factory.yaml changes this floor: the review machine gets a model tag, a security review machine joins the belt after evidence capture, or a gate stops the belt before the pull request.</desc>`);
  // The belt fades in from the left edge: it carries on from the rest of the floor.
  add(`<defs><linearGradient id="mini-fade-g" gradientUnits="userSpaceOnUse" x1="${VB.x}" y1="0" x2="${VB.x + 70}" y2="0"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>`
    + `<mask id="mini-fade" maskUnits="userSpaceOnUse" x="${VB.x}" y="${VB.y}" width="${VB.w}" height="${VB.h}"><rect x="${VB.x}" y="${VB.y}" width="${VB.w}" height="${VB.h}" fill="url(#mini-fade-g)" style="stroke:none"/></mask></defs>`);
  add('<g mask="url(#mini-fade)">');
  const slab = [iso(-3, -2.4), iso(PR + S + 5.2, -2.4), iso(PR + S + 5.2, 1.8), iso(-3, 1.8)];
  add(`<polygon class="slab" points="${slab.map(([a, b]) => `${r(a)},${r(b)}`).join(' ')}"/>`);

  // Back to front: machines, far gate post, belt, tray, card, near gate post and bar, labels.
  add(machine(X.review, detail.review(X.review)) + machine(X.capture, detail.capture(X.capture)));
  add(`<g class="ed-ins ed-drop">${machine(X.security, detail.security(X.security))}</g>`);
  add(`<g class="ed-shift">${machine(PR, detail.pr(PR))}</g>`);
  add(`<g class="ed-shift"><g class="ed-gate">${box(GATE - 0.1, -0.45, 0.2, 0.2, 1.3, 'post')}</g></g>`);
  add(beltPiece(-1.2, SPLIT));
  add(`<g class="ed-ins">${beltPiece(SPLIT, SPLIT + S)}</g>`);
  add(`<g class="ed-shift">${beltPiece(SPLIT, BELT_END)}`
    + `<g class="tray">${box(TRAY.x, TRAY.y, TRAY.w, TRAY.d, TRAY.h, 'tray')}${poly('tray-well', [TRAY.x + 0.15, TRAY.y + 0.15, TRAY.h], [TRAY.x + TRAY.w - 0.15, TRAY.y + 0.15, TRAY.h], [TRAY.x + TRAY.w - 0.15, TRAY.y + TRAY.d - 0.15, TRAY.h], [TRAY.x + 0.15, TRAY.y + TRAY.d - 0.15, TRAY.h])}</g></g>`);
  // The issue on its way, in front of evidence capture.
  add(box(2.5, 0.15, 0.9, 0.9, 0.14, 'card', BELT.h)
    + `<g transform="${onTop(2.5, 0.15, BELT.h + 0.14)}"><circle class="glyph" cx="0.45" cy="0.45" r="0.24"/><circle class="glyph-dot" cx="0.45" cy="0.45" r="0.07"/></g>`);
  const [px, py] = iso(GATE, 1.55, 1.3).map(r);
  const [fx, fy] = iso(GATE, -0.35, 1.3).map(r);
  add(`<g class="ed-shift"><g class="ed-gate">${box(GATE - 0.1, 1.45, 0.2, 0.2, 1.3, 'post')}`
    + `<line class="mini-bar" x1="${px}" y1="${py}" x2="${fx}" y2="${fy}" style="transform-origin:${px}px ${py}px"/>`
    + label(GATE, 1.65, 0, 'you approve', 'tag gate-tag', -10, 24, 'end') + `</g></g>`);

  // Machine labels sit at each machine's back right corner, as on the floor.
  const mlabel = (x, text) => label(x + W, MY, H, text, 'tag', 8, -8, 'start');
  add(mlabel(X.review, 'review') + mlabel(X.capture, 'evidence capture'));
  add(`<g class="ed-ins ed-drop">${mlabel(X.security, 'security review')}</g>`);
  add(`<g class="ed-shift">${mlabel(PR, 'pull request')}${label(TRAY.x + TRAY.w, TRAY.y, 0, 'yours to merge', 'tag', 10, 4, 'start')}</g>`);

  // The model tag floats over the review machine.
  const [mx, my] = iso(X.review + W / 2, MY + D / 2, H).map(r);
  add(`<g transform="translate(${mx} ${r(my - 58)})"><g class="ed-model"><g class="card-tag"><rect x="-44" y="-14" width="88" height="24" rx="12"/><text x="0" y="3.5" text-anchor="middle">opus</text></g>`
    + `<path class="model-pin" d="M0 10 V30"/></g></g>`);
  add('</g></svg>');
  return out.join('\n');
}
