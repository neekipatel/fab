# site/ AGENTS.md

The fab website: one static page published to GitHub Pages at https://neekipatel.github.io/fab/. Its job is to make a developer who has never heard of fab understand it in a few seconds and run three commands. It is not part of the shipped skills; the installer ignores this folder.

Read [DESIGN.md](DESIGN.md) before you change how anything looks: it records the design system, the reasons behind it, and the directions the owner already rejected.

## Layout

```text
site/
├── AGENTS.md        # this file: how to edit, check, and publish the site
├── DESIGN.md        # the design system and the decisions behind it
├── build.mjs        # regenerates the SVG scenes inside the pages (--check to verify)
├── serve.mjs        # local server that mirrors GitHub Pages: /fab/ base path, 404.html
├── social.html      # source of public/social.png (not published)
├── scenes/
│   ├── iso.mjs      # isometric projection, boxes, labels, and the eight machine drawings
│   ├── floor.mjs    # the factory floor the page scrolls through
│   └── closeup.mjs  # the end of the belt in "Change the factory in one file"
└── public/          # published as is: everything here is on the web
    ├── index.html   # the page; the two scenes inside it are generated
    ├── site.css     # all styles; the tokens at the top are the design system
    ├── site.js      # Copy button, factory.yaml toggles, the scroll walk
    ├── 404.html     # GitHub Pages serves it for any missing address
    ├── favicon.svg  # the robot head; also the wordmark in the nav
    ├── apple-touch-icon.png  # 180 x 180, rendered from favicon.svg
    └── social.png   # 1200 x 630 link preview (og:image), rendered from social.html
```

`.github/workflows/pages.yml` publishes `site/public`. `tests/site.test.mjs` checks the site as part of `npm test`.

## Run it locally

```bash
node site/serve.mjs
```

Then open http://localhost:4173/fab/ (pass another port as the first argument). It serves `public/` under `/fab/` exactly as Pages does, answers missing addresses with `404.html`, and never caches. There is no watch step: edit, then reload.

## Making changes

- **Text, sections, links:** edit `public/index.html` by hand. Everything outside the scene markers is plain HTML.
- **Styles:** edit `public/site.css`. Use the tokens at the top; do not add raw colours in rules. A new colour is a new token with a comment saying what it is for.
- **Behaviour:** edit `public/site.js`. Zero dependencies, no modules, no framework; it loads with `defer`.
- **The scenes:** never edit the SVG between `<!-- scene:NAME: ... -->` and `<!-- /scene:NAME -->`. Edit `scenes/floor.mjs` or `scenes/closeup.mjs` (shared parts in `scenes/iso.mjs`), then run:

  ```bash
  node site/build.mjs
  ```

  It rewrites the scene blocks in `public/index.html` and `social.html`. `node site/build.mjs --check` changes nothing and exits 1 when a page is out of date; the tests and the deploy run it.
- **After a scene or headline change**, regenerate `public/social.png` (below) so link previews match.

### What the script, the CSS, and the scenes agree on

Rename any of these in all three places or the walk breaks silently:

| Name | Where it comes from | What uses it |
|---|---|---|
| `html.js`, `html.walk` | inline script in the `<head>` of `index.html` | CSS: no-JS and reduced-motion fallbacks |
| `.station[data-station=N]`, `.machine.lit` | `floor.mjs` | `site.js` adds `is-on` from station N on; CSS lights the face |
| `.gate[data-gate=N]`, `.bar`, `.ok` | `floor.mjs` | `site.js` `gateStep` maps gate N to its "you approve" station |
| `#belt-path` and its `data-stops` | `floor.mjs` (12 lengths, one per station) | `site.js` moves `#card` and `#card-label` along it |
| `.card-issue`, `.card-pr` | `floor.mjs` | CSS swaps them when `.floor` gets `is-done` |
| `.stations > li[data-step]`, `.jump button[data-go]` | `index.html`, 12 of each, in floor order | `site.js` sets `is-active` and `aria-current` |
| `#customize.is-model / is-stage / is-gate` | `site.js` toggles | CSS shows `.ln.add[data-edit]` lines and the `.ed-*` groups of `closeup.mjs` |
| `.ed-shift` distance `translate(79.2px, 39.6px)` | one machine slot, `S` in `closeup.mjs` (2.2 x K) | `site.css`; change both together |

### Adding or removing a factory stage or gate

The page shows the bundled factory (`skills/fab/factory.yaml`); `tests/site.test.mjs` fails until the page matches it. When the factory changes:

1. `scenes/floor.mjs`: add the machine to `MACHINES` (and a drawing to `machineDetails` in `iso.mjs`), a label to `SHOWN` if its name differs from the stage key, its stop to `STOPS_X`, and widen the belt and slab if it no longer fits. Renumber `data-station` so it matches the station order. Update the `<desc>` text.
2. `public/index.html`: add the station `<li data-step>` and the jump button `data-go`, renumber both, and fix every "Stage N of M" and "Gate N of M". Add the skill to "The N skills" in factory order.
3. `public/site.js`: update `gateStep` if a gate moved. The station count comes from `data-stops`.
4. `public/site.css`: the walk is `800vh` for 12 stations; keep roughly 65vh per station.
5. Rebuild (`node site/build.mjs`), regenerate `social.png`, and check the walk end to end in a browser.

### Regenerating the images

Both are screenshots of the live files at 1x. With any browser automation (or Chrome DevTools device mode):

- `public/social.png`: open `site/social.html` as a file at a 1200 x 630 viewport and save the viewport.
- `public/apple-touch-icon.png`: with `node site/serve.mjs` running, open `http://localhost:4173/fab/favicon.svg#svgView(viewBox(-4,-4,34,34))` at a 180 x 180 viewport and save the viewport.

## Facts the page states, and where they come from

Everything on the page must be true of fab today. No invented features, metrics, logos, testimonials or stats. When one of these changes in the repository, change the page in the same pull request.

| On the page | Source of truth |
|---|---|
| `npx skills add neekipatel/fab`, the `-a`, `-y`, `-g` flags, Node.js 22.20, `gh`, git | README "Install" |
| Claude Code `/`, Codex `$`, OpenCode `@`, Pi `/skill:` | README "Start a skill in your agent" |
| `~/.agents/fab/factory.yaml`, repository `.agents/factory.yaml` overrides it | `skills/fab-onboard/SKILL.md`, `skills/fab/SKILL.md` |
| The eight stages, their skills, the two gates | `skills/fab/factory.yaml` (tested) |
| The 14 skills and their one-line descriptions | `skills/` (tested) and the README skill table |
| The YAML excerpt in "Change the factory" | `skills/fab/references/authoring.md` |
| `/retro`, "Run `/fab` with nothing after it" | README |

`tests/site.test.mjs` checks the scenes are current, the skills list, the stations and gates against the factory, the install command, and that every local link and `#anchor` resolves. It does not check prose; read the README diff when it changes.

## Check before you finish

```bash
node --test tests/site.test.mjs
```

Then look at it in a browser through `node site/serve.mjs`, at 1440 x 900 and at 375 x 812:

- The walk from the dock to the tray: machines light up, both gates open, the card becomes PR #28 in the tray, the side panel and the jump list follow, no horizontal scroll on a phone.
- The three toggles in "Change the factory in one file", on and off, in any order.
- With `prefers-reduced-motion: reduce`: no walk, the finished floor, every station's text stacked.
- With JavaScript off: the same static floor, no Copy button or toggles, all three edits shown.
- `/fab/anything` shows the 404 page with styles. The console is clean.

To open the walk partway through while testing, run this in the page (0 is the dock, 1 the tray):

```js
const f = document.getElementById('floor'), p = 0.5;
scrollTo(0, f.offsetTop + p * (f.offsetHeight - innerHeight));
```

## Publishing

`.github/workflows/pages.yml` runs on every push to `main` that touches `site/`, `tests/site.test.mjs`, or the workflow, and on demand from the Actions tab. It runs the site tests, then uploads `site/public` and deploys it. Nothing is built at deploy time; what is in `public/` is what ships.

- One-time setup: in the repository, Settings > Pages > Build and deployment > Source: GitHub Actions.
- GitHub Pages caches files for about 10 minutes, so a deploy can take that long to show.
- The site lives under `/fab/`. Keep every URL in `index.html` relative. Only the canonical and `og:` URLs are absolute.
- A custom domain changes four things: the canonical and `og:url`/`og:image` URLs in `index.html`, the `<base href>` in `404.html`, and `BASE` in `serve.mjs` (and a `public/CNAME` file).

## Conventions

- Zero dependencies, like the rest of the repository: Node.js ESM for the scripts, plain HTML, CSS and JS for the page. No framework, no bundler, no npm packages. Only the scenes are generated.
- The one external request is Google Fonts (Schibsted Grotesk, JetBrains Mono), loaded in each page's `<head>`.
- Keep the page fast and light: inline SVG for every illustration, no raster images on the page itself.
- Copy follows the voice in DESIGN.md: sentence case, plain verbs, "pull request" spelled out.
- Change only what was asked. When the owner asks for a different colour for one element, change that element; do not restyle what surrounds it.
