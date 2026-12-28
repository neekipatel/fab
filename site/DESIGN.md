# fab website design

How the site looks and why. [AGENTS.md](AGENTS.md) covers how to edit, check and publish it. Read this before you change a colour, a typeface, the layout or the motion. Many choices below were made by the owner after seeing alternatives side by side. Don't reopen them without asking.

## The brief

- **Audience:** developers who already use a coding agent (Claude Code, Codex, OpenCode, Pi) and have never heard of fab.
- **Job:** in a few seconds, show what fab does (a GitHub issue or an idea goes in, a pull request comes out, and you approve two documents on the way), then get them to run three commands: `npx skills add neekipatel/fab`, `/fab-onboard`, `/fab <issue or idea>`.
- **Tone:** modern, clean, visual. It's an open-source tool, so there's no pricing, no sign-up, and no marketing claims.

## The idea: the page is the factory floor

fab is a software factory, so the page shows one. The hero is an isometric factory floor. As you scroll, one issue rides a conveyor belt:

- it starts at a loading dock marked `/fab`;
- it passes eight machines, one per factory stage, and two gates where you approve;
- it ends in a tray marked "yours to merge".

A side panel names each station as the card reaches it. This is the page's one memorable element. Everything around it stays quiet: plain text sections, hairline rules, no cards, no decoration.

The floor is not a picture of fab. It is fab's own factory:

- the machines are the stages of `skills/fab/factory.yaml`, in order;
- the gates are its two gates;
- each station's text says which skill runs there.

The second section, "Change the factory in one file", shows that the same floor is a YAML file you can edit.

## How we got here

Five rounds of prototypes, each reviewed by the owner. The prototypes themselves were never committed; this is the record.

1. **Six directions:**
   - Line: an industrial assembly line.
   - Session: a dark terminal that types out a whole run.
   - Signatures: editorial, with documents getting approval stamps.
   - Robot: the heart-antennae robot as the brand.
   - Blueprint: a drafting-sheet schematic.
   - Floor: the outlier, an isometric floor you scroll through.

   **Floor won.** The owner also asked to keep the yellow robot from Robot ("he looks cute"). It stands beside the belt.
2. **Six palettes on the floor:** Paper, Daylight, Riso, Night shift, Peach, and Thermal as the out-there one.
3. **Eight more:** four pastels on off-white (Sorbet, Mint, Lavender, Cloud) and four Tron-style neon grids on dark (Grid, Ember, Synth, Circuit). **The owner chose light backgrounds with pastel colours over dark and neon.**
4. **Six orange pastels on an off-white that is not tinted blue or lavender:** Apricot, Melon, Creamsicle, Cantaloupe, Tangerine, Clay. **Tangerine won.**
5. **Tangerine as the base,** with these changes:
   - The loading dock says `/fab`. The install command and `/fab-onboard` live in the hero and in "Three commands", not on the floor.
   - The floor labels, the side panel and the jump list all use the same names, in the same order.
   - Step 3, "Run it", shows its two commands joined by an "or" pill.
   - The skills are listed in order.
   - The "Change the factory in one file" section was added.
   - The belt went from charcoal to mint (see below).

### Decisions the owner made after seeing alternatives

| Element | Chosen | Rejected, and why |
|---|---|---|
| Background | Near-neutral off-white `#FAFAF9` | Off-whites tinted blue or lavender; dark and neon backgrounds |
| Machines | Tangerine pastel oranges | Apricot, melon, creamsicle, cantaloupe, clay |
| Belt | Mint `#CFEDE0` with white dashes | Charcoal (too heavy). Stone blended into the floor. Lilac competed with the blue gates. |
| A toggle that is on | Light orange `#FFCFA8` (the "or" pill colour) with a white check circle | A dark check circle on strong orange ("the black on orange doesn't look great"). Mint toggles and mint added-lines: an overreach, undone. |
| Floor labels | `refresh agents.md`, `evidence capture`, `pull request` | The stage keys `agents-md`, `evidence-capture`, `pull-request` |
| The dock | `/fab` | `/fab-onboard`, and an `npx skills add` crate label |
| Palette picker | One palette, no picker | The 21-palette switcher used for exploring |

**The lesson from the toggles:** when the owner asks for an alternative to one thing, change that thing. The toggle feedback asked for a lighter orange, like an element already on the page. The first fix restyled more than that, and it had to be undone.

## Colour

All colours are tokens at the top of `public/site.css`, grouped by what they paint. Don't use raw colours in rules.

| Group | Tokens | Values | Role |
|---|---|---|---|
| Page | `--page`, `--slab`, `--paper` | `#FAFAF9`, `#F0EFEB`, `#FFFFFF` | Background, the floor slab, code and YAML boxes |
| Text | `--ink`, `--ink-2`, `--rule` | `#22201E`, `#625E59`, `#E4E2DD` | Text, secondary text, hairlines |
| Controls | `--btn`, `--btn-hover`, `--focus` | `#FFB47F`, `#FFC79E`, `#6683EC` | Copy button, hover, keyboard focus ring |
| Machines | `--mach-t`, `--mach-l`, `--mach-r`, `--lit` | `#FFCFA8`, `#FFB47F`, `#FA9A5C`, `#FFE97A` | Top, left, right faces; `--lit` is the left face once the card has arrived |
| Belt | `--belt-t`, `--belt-l`, `--belt-r` | `#CFEDE0`, `#B2E0CB`, `#92CFB3` | Mint, the complement of the orange machines |
| Gates | `--gate-t`, `--gate-l`, `--gate-r`, `--gate`, `--ok` | `#D3DEFF`, `#ADC0FF`, `#87A0F5`, `#6683EC`, `#4DB880` | The only blue on the floor, so the two stops for a person stand out; green check when open |
| Work item | `--item-*`, `--tag-bg` | white card, `#22201E` tag | A plain white card with a dark tag, "issue #27" then "PR #28" |
| Robot | `--robot`, `--robot-ink`, `--heart`, `--eye` | `#FFCF33`, `#1B1F3B`, `#FF5C5C`, `#CFE4FF` | The robot keeps its own colours and stroke |
| Edits | `--added` | `#FFF1E6` | Added lines in the YAML excerpt, with a `--mach-r` bar |

The machine oranges are reused for UI so the page and the floor read as one system:

- The "or" pill and a toggle that is on use `--mach-t`.
- The Copy button uses `--btn`, the same as `--mach-l`.
- Added YAML lines get a `--mach-r` bar.
- The "Copied" state uses the belt's light mint.

Large areas of strong orange with a dark fill on top look heavy. Reach for the lighter orange first.

**Contrast, measured** (WCAG AA needs 4.5:1 for text and 3:1 for UI):

| Pair | Ratio |
|---|---|
| `--ink` on `--page` | 15.5 |
| `--ink-2` on `--page` | 6.2 |
| `--ink` on `--btn` | 9.3 |
| `--ink` on `--mach-t` | 11.4 |
| `--ink-2` on `--added` | 5.8 |
| Floor labels (`--ink`) on `--slab` | 14.1 |
| White on `--tag-bg` | 16.2 |
| `--focus` ring on `--page` | 3.3 |

White on `--ok` is only 2.5:1, so it is used for the check glyph on the gates and never for text.

## Type

- **Schibsted Grotesk** (400, 500, 700) for everything you read. A grotesk with some character in the bold weights; the headline relies on it.
- **JetBrains Mono** (400, 500) for commands, YAML, station meta lines, and every label on the floor. The floor labels are mono because they name things you type or see in a terminal.
- **Scale:** ratio 1.25 on a 17px body. The tokens are `--t-1` to `--t5`:
  - 13px: fine print
  - 15px: mono, captions
  - 17px: body
  - 21px: lead
  - 26px: station headings
  - h2: 28–33px, fluid
  - h1: 38–64px, fluid
- **The headline** is 700 weight, -0.03em tracking, at most 14ch: "Follow one issue through the factory."
- **Rules:**
  - Sentence case everywhere.
  - No all-caps labels, no eyebrow labels above headings, and no accented single word in a headline.
  - Prose stays under about 62ch.

## Layout

The sections, top to bottom:

1. **Nav:** the robot head with "fab", then Get started and GitHub.
2. **Intro:** the headline, the lead, the install command with Copy, and a scroll hint.
3. **The floor** (`#floor`): an 800vh section with a sticky stage. The scene is on the left and the side panel on the right: the station text, then the jump list.
4. **Change the factory in one file** (`#customize`): three toggles, then the close-up floor beside the YAML excerpt.
5. **Three commands to your first pull request** (`#start`): numbered, because they are a sequence. Beside them sit "Works with your agent" and three facts.
6. **The 14 skills:** two columns that read top to bottom. The order is fab-onboard, fab, the eight stage skills in factory order, then the helpers.
7. **Footer.**

**Widths:**

- Content wraps at 1320px.
- From 1100px wide, the walk stage widens to 1640px and gives the scene 70% of it, so the floor labels stay readable.

**Breakpoints:**

| Width | What changes |
|---|---|
| 1100px and up | Wide walk |
| 960px and below | Skills in one column |
| 900px and below | The stage stacks: scene on top, panel below. The camera follows the card. The jump list becomes a horizontal strip. "Change the factory" stacks too. |
| 520px and below | Smaller YAML text and larger close-up labels |
| 480px and below | The agents table drops its example column |
| 420px and below | Compact install box |
| Height 760px and below (wider than 900px) | Tighter panel |

Everything is left-aligned. Section openings are a 1px `--rule` line, never a card or a shadow. Command boxes, the YAML box and the install box share a 1.5px ink border with a 6px radius. Pills are fully rounded.

## The scenes

Both scenes are SVG strings drawn by zero-dependency scripts in `scenes/`, in a true isometric projection:

```text
iso(x, y, z) = [OX + (x - y) * K,  OY + (x + y) * K / 2 - z * K]      K = 36 px per world unit
```

- **World axes:** x runs down the belt (screen right and down), y runs toward the viewer (screen left and down), and z is up.
- **Placement:** the floor's origin sits at (170, 175) in a 1200 × 700 viewBox. The close-up uses origin (0, 0) and its own viewBox.
- **Parts:** everything is built from extruded boxes (top, left and right faces) plus flat shapes mapped onto a face with `onLeft` and `onTop`.
- **Drawing order:** strictly back to front, because SVG has no depth buffer. The order is:
  1. the slab
  2. the dock
  3. the machines
  4. the far gate posts
  5. the belt
  6. the tray
  7. the card
  8. the near gate posts and bars
  9. the robot
  10. the labels
  11. the card's tag
- **Machines:** each is a 1.5 × 1.5 × 1.3 box behind the belt with one detail that says what it does:

  | Machine | Detail |
  |---|---|
  | feature | a printer |
  | plan | a drafting table |
  | evidence | a clipboard |
  | implement | a press |
  | refresh agents.md | a filing cabinet |
  | review | a magnifier |
  | evidence capture | a camera |
  | pull request | a mailbox with its flag up |

  The close-up adds a security review machine with a shield.
- **Lines:** outlines are `--stroke` at 1.25px and don't scale with the scene. The robot keeps its own heavier stroke.
- **Labels:** each sits at its machine's back right corner, in mono at 17px. On phones the close-up's labels grow to 20px, because that scene renders small.

## Motion

There are two kinds of motion: the scroll walk, and changes you trigger. There is no other motion: no fade-ins, no hover lifts, no autoplay.

**The walk.**

- Scroll progress through `#floor`, from 0 to 1, maps onto 12 stations: the dock, eight machines, two gates, and the tray.
- At each station the card waits for the first 55% of that station's scroll, then moves to the next with an ease-in-out curve.
- A machine's face turns yellow from its station on.
- A gate's bar swings up halfway through its "you approve" station, and a green check appears.
- At the tray, the card becomes PR #28 and the robot waves. The robot blinks now and then.
- The belt's dashes move with the scroll.
- On narrow screens, a 620 × 362 camera window follows the card instead of showing the whole floor.

**The toggles.**

- **Add a security review:** the end of the line slides one slot down the belt, then the new machine drops in. Removing it runs the same steps backwards.
- **Add a gate before the pull request:** the posts appear and the bar swings down across the belt.
- **Run review on Opus:** an "opus" tag pops up over the review machine.
- **The YAML excerpt:** each added line flashes light orange once.

**Reduced motion.**

- No walk: the floor shows its finished state, with every machine lit, both gates open and the pull request in the tray.
- Every station's text is stacked under the floor.
- The toggles still work, without animation.

The same static state is the no-JavaScript fallback. Without JavaScript, the toggles and the Copy button are hidden, and all three YAML edits show.

## Words

- **Voice:** plain verbs, sentence case, second person ("You approve the plan"). Say what each thing does; don't sell it.
- **Facts only:** everything comes from the README, the skills, or `factory.yaml` (AGENTS.md lists the sources). No metrics, testimonials, logos or badges.
- **Names:**
  - "fab" is lowercase.
  - Write "pull request" in full. "PR" appears only on the card's tag.
  - On the floor and in the panel, the stages are feature, plan, evidence, implement, refresh agents.md, review, evidence capture and pull request.
  - The example work item is issue #27, which becomes PR #28.
- **Commands** are always in `code`. Alternatives are separate boxes joined by the "or" pill.

## Accessibility

- **Structure:** landmarks (`header`, `nav`, `main`, `section`s with headings, `footer`), and one `h1`.
- **Focus:** a visible 3px ring in `--focus` on everything you can tab to.
- **The floor:**
  - Both scenes are `role="img"`, with a `<title>` and a `<desc>` that say what they show.
  - The jump list marks the current station with `aria-current="step"`. Each gate's button names which approval it is.
- **The toggles** are buttons with `aria-pressed`. A polite live region announces each edit, and another announces the copy.
- **Fallbacks:**
  - With reduced motion or without JavaScript, the page is complete and static.
  - Nothing overflows horizontally at 375px wide; long commands scroll inside their own box.

## Images

- **`favicon.svg`** is the robot's head. The nav wordmark uses the same file.
- **`apple-touch-icon.png`** is the robot's head on white, rendered at 180px.
- **`social.png`** is the link preview: the finished floor on the left, with the wordmark and headline in the empty space at the top right. If the headline or the floor changes, regenerate it from `social.html` (see AGENTS.md).
