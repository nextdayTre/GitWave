# GitWave

**Repositories as waveforms — every commit is a sample.**

GitWave is a single-file, offline, **read-only** history instrument. It renders a
repository window as thirty-two time slots, one monotone wave per ref, a version dial for
releases, an LFO transport that plays the history, and an amber *tension vector* for open
pull requests. Open **Rack** to see every saved filter as its own
small 3D wavetable — merge history, a branch, a person — and **open** expands one into a
large, fluid surface. **Find** morphs the surfaces to the commits you are looking for, and
**+** pins a search as a new module.

On **Stage**, a glowing amber frame travels through the wavetable. The 2D scope
below it shows the same window of commits. Switch to **Calendar** for a top-down
view of daily activity, with a small hourly waveform for each active day.

**Live demo:** https://nextdaytre.github.io/GitWave/

**Or open `gitwave.html` locally in any browser.** No install, server or network. It works
from `file://`; the demo history is embedded.

![GitWave, default view](docs/screenshots/signal.png)

## What you are looking at

| layer | meaning |
|---|---|
| **32 slots** | the window split into time slices — the wavetable frame |
| **2D wave height** | the slot's churn level, `0–15`, log-scaled and bounded (the register view) |
| **3D surface** | the same data as a wavetable: frames joined into a translucent sheet, no axis |
| **amber frame** | the travelling wavetable position through the 3D surface |
| **one wave per ref** | trunk (mint) and branches (cool hues); a wave exists only over its lifetime |
| **warm hues** | attention — amber = open/aging, coral = stale/conflict; never identity |
| **violet** | agent authorship (`◈` in the strip and the focus card) |
| **blue** | review state |
| **amber line** | the read head: where the window ends |
| **flags / diamonds** | releases / merge commits |
| **oscillator module** | one saved filter rendered as its own small 3D surface |
| **rack** | integration / branch / individual side by side, each a filter |
| **split** | open a module, then `+author` / `+ref` to add its children |
| **find** | a commit filter — `author:`, `ref:`, `pr:`, `agent`, `merged`, dates, text |
| **stage gesture** | a Git verb (clone, merge, pull…) played as kinetic modulation on the 3D sheet |

The questions it answers: **where am I in the versions, how much changed, what is waiting
for attention, and where did *this* person or change touch the year?**

## Gestures

| gesture | effect |
|---|---|
| wheel over the wave | travel one slot (Shift = a day, Ctrl/Cmd = zoom the span) |
| drag the wave | scrub the read head |
| click a slot / commit | focus it; the card names the exact commit |
| version dial | jump the read head to a release (`now` is the last stop) |
| click the amber tension vector | list the open pull requests |
| drag the pad | filter by age × size; wheel widens the filter |
| **`/` then type** | search commits; the surfaces and the strip morph |
| **Enter / Shift+Enter** | step to the next / previous match |
| **`D`** | switch between Calendar and Stage or Rack |
| **click a module** | solo its filter (the strip follows) |
| **open / rack** | expand a module into the large surface / go back |
| **`+author` / `+ref`** | split the open filter into child modules |
| **`+` pin find** | save the current search as a new module |
| **agent** | `gitwave.html?fresh&spawn=author:maya&name=Maya` spawns a module from a filter |
| `Space` | play / pause the LFO transport |
| `←` / `→`, `Home` / `End` | older / newer / oldest / newest |
| `Alt+1…8` | focus a visible ref |
| `T` / `P` / `?` | theme / PR tray / help |

Everything is **read-only**. `copy show`, `copy log` and `copy link` put text on the
clipboard; nothing is executed and there is no network call.

## Calendar

**4 weeks** shows Monday through Sunday for the week at the read head and the
three preceding weeks. Use the arrows to move a week at a time. **Month** shows
every date in a calendar month and moves by whole months. **Latest** returns
to the repository snapshot. All dates and hours use UTC.

Search filters the daily totals and waveforms. Commit counts include merges.
Hourly waves and lines added or removed exclude merges to avoid double counting.
Diamonds identify agent contributions. Select a date to see its focused commit.
Double-click an active day or use the button below the grid to inspect that day's
matching commits and diffs. Use the arrow keys within the grid to move between
dates and Page Up or Page Down to browse months.

Open `gitwave.html?calendar` or `gitwave.html?calendar=month` directly. The bridge
accepts `setMode("calendar")` and the older `setMode("2d")`. The original enlarged
wave register is still available with `gitwave.html?register=1`.

## Collaborator oscillators

GitWave remembers the selected theme and last active oscillator locally across
restarts. The oscillator returns idle with its saved tuning. Use `?fresh` to try
a session without loading or saving those preferences.

Open **agent → ⚙** to recall **Astra** (cyan FM Glass), **Antigravity** (violet
Lissajous), or create a profile with **+ new**. The name can change independently
of the ID. The pod docks below Sources. Drag its header to float it and
double-click the header to return. Press `A` to hide or show it.

[See Astra and Antigravity credited together on a sample Orbit Notes commit](docs/screenshots/agent-credits.png).

Give each collaborator, including a subagent, a stable ID of up to 32 characters.
Use the same ID on return. Sending only the ID recalls the saved tuning.

```powershell
node tools/gitwave-cli.mjs agent --id astra
node tools/gitwave-cli.mjs agent --id astra-review --name "Review" --formula interference --color id1
```

The in-page bridge offers `window.gitwave.listAgentProfiles()` and
`window.gitwave.setAgent({id: "astra", visible: true})`. The MCP tool
`gitwave_set_agent_oscillator` accepts the same ID and tuning. Each stdio server
remembers its selected ID for activity updates. Separate clients can also set
`GITWAVE_AGENT_ID` per process. One pod shows the current collaborator at a time.

In a commit's **diff**, choose **+ Credit** to save a local copy of the current
signature for that repository and SHA. Switch profiles to credit another
collaborator. **− Remove** reverses a local credit. The strip and diff show
the credits, and the rack and stage draw miniature signatures along the active
slice. The stage names the signatures at the selected slot. A snapshot's explicit
`agent.model` can also resolve to a matching profile ID. Connecting an agent
alone never attributes work or changes Git authorship, churn or search results.

Profiles and credits use local storage in this app or browser. Blocked storage
and `?fresh` use session memory. Activity and task text are temporary. Shared
links carry one signature as a preview, with **save as** to keep a separate
copy. They do not include your profile collection or commit credits.

## Stage gestures

The stage can also show what just *happened*. A Git verb is played on the 3D wavetable as a
deterministic pose: `clone` unwinds the history into place, `fetch` lets a ghost surface stop
short, `merge` folds the sheet in two and locks it, `conflict` holds the halves apart under a
coral chyron. The chyron names the verb, the phase and the real elapsed progress, and a
polite live region announces it once per phase.

```
gitwave.html?fresh&gesture=merge
gitwave.html?fresh&static=1&gesture=clone&at=0.32
```

Nine verbs — `clone`, `fetch`, `pull`, `push`, `merge`, `rebase`, `branch`, `conflict`,
`commit`. Each pose is pure and bounded, lands exactly neutral at the end, and reads no wall
clock, so any frame can be frozen for a screenshot or a test. With the live companion or the
desktop app, a snapshot delta that names a verb plays it automatically — a pull that lands, a
push that empties the ahead count, a merge commit, a new branch.

GitWave still never runs Git. An observed gesture **narrates** what already happened; an
attended one (`?gesture=`, `window.gitwave.playGesture`, `gitwave-cli gesture`, MCP) is a
rehearsal. Contract: [docs/STAGE-CHOREOGRAPHY.md](docs/STAGE-CHOREOGRAPHY.md).

The preview is twelve frozen phases — six of `clone`, six of `merge`:

![gesture motion](docs/gesture-motion.gif)

| clone, 32 % | merge, 30 % | conflict, 62 % |
|---|---|---|
| ![clone](docs/screenshots/gesture-clone.png) | ![merge](docs/screenshots/gesture-merge.png) | ![conflict](docs/screenshots/gesture-conflict.png) |

## Persistent Synthesis & Soundloading

GitWave can also bounce a file, curated repository bundle, or commit history into two
offline, non-executable artifacts: a playable **48 kHz / 24-bit Spectral WAV cartridge**
(`.wav`) and a **1024×1024 Offline Cover Jacket** (`.png`) with embedded `GWAV`, `AQLX`,
and `GWFS` chunks for instant drag-and-drop reboot.

Instead of a network **download**, a **Soundload** transfers code through open air as
sound. Put a smartphone in **airplane mode**, open any live spectrogram app (and screen-record
if you want to keep it), and play a bounced GitWave cartridge out of a speaker — the
source code scrolls across the screen directly out of the audio spectrum with zero Wi-Fi,
Bluetooth, cables, or proprietary decoder.

Full philosophy and architecture: [docs/PERSISTENT-SYNTHESIS.md](docs/PERSISTENT-SYNTHESIS.md).

## The demo

The bundled history is **Orbit Notes**, a deterministic fictional repository spanning
May–November 2026: 168 commits, six refs, three releases (`v0.9.0`, `v1.0.0`, `v1.1.0`),
two merges, five pull requests (two merged, two open, one draft) and 46 agent-authored
commits (22 on trunk, 24 on a draft branch). Snapshot time is fixed at
**2026-11-01 18:00 UTC**, so colours, links and screenshots never drift. See
[docs/DEMO.md](docs/DEMO.md).

Nine themes ship: **Emerald Signal** (`signal`, default), **Kilohearts Blue** (`kilohearts`),
**Neon Purple** (`velvet`), **Cyan Circuit** (`circuit`), **Acid Lime** (`acid`),
**Classic Orange** (`ember`), **Spectral Violet** (`spectral`), **BitWave Mint** (`bitwave`),
and **Graphite Mono** (`mono`).

| 3D oscillator rack (Emerald Signal) | 3D + 2D stage (Neon Purple) | Floating 3D browser (Kilohearts Blue) |
|---|---|---|
| ![rack](docs/screenshots/rack.png) | ![velvet](docs/screenshots/velvet.png) | ![kilohearts](docs/screenshots/kilohearts.png) |

| Acid Lime rack | Calendar (Cyan Circuit) | Classic Orange |
|---|---|---|
| ![acid](docs/screenshots/acid.png) | ![Four weeks of daily waveforms](docs/screenshots/calendar.png) | ![ember](docs/screenshots/ember.png) |

The rack is alive. The surfaces breathe and the amber wavetable-position frame travels
through each one; the live page runs the ambient at 30 fps (rack) and 60 fps (expanded).
This preview is ten frozen phases, compressed:

![rack motion](docs/rack-motion.gif)

| search: author:maya (rack) | tension tray | agent lens |
|---|---|---|
| ![search](docs/screenshots/search.png) | ![tension](docs/screenshots/tension.png) | ![agents](docs/screenshots/agents.png) |

## Build and verify

Node ≥ 23.6 for the build and tests (they use native TypeScript type-stripping).

```powershell
npm install
npm test                     # 148 DOM-free unit tests
npm run typecheck            # the DOM-free core
npm run build                # src/ -> gitwave.html (single file)
node tools/make-demo.mjs --check   # the fixture is current
node tools/verify.mjs        # headless Chrome: 89 checks + 24 screenshots
```

`tools/verify.mjs` reads the page's own hidden mirrors (`#gitwave-state`,
`#gitwave-selftest`) without a driver, proves a `#gw=` link restores a view (including the
3D and rack flags), asserts the strip is column-aligned to the curve (observed 0.01 px, in
2D **and** the expanded 3D), checks the opening rack, the search count, the agent spawn and a
pinned stage gesture, and captures 24 screenshots including Calendar (with `?static=1`,
so the fluid surfaces are frozen at a representative phase and the captures stay
reproducible).

## Where the truth lives

| path | role |
|---|---|
| `src/core/model.ts` | parse, validate, freeze and index a `.gitwave` document |
| `src/core/samples.ts` | windows, 32 slots, the churn scale, filtered ref waves |
| `src/core/calendar.ts` | UTC weeks, months, daily totals and hourly waveforms |
| `src/core/refs.ts` | lifetimes, pull-request derivation, age and tension |
| `src/core/search.ts` | the query language and the matching commits |
| `src/core/split.ts` | turning a filter into its author/ref children |
| `src/core/depth.ts` | the time-depth slice stack |
| `src/core/geometry.ts` | the one slot geometry shared by canvas and strip |
| `src/core/theme.ts` | the four palettes, the depth token and the colour contracts |
| `src/core/view.ts` | the only mutable thing: window, refs, focus, theme, motion, depth, query, modules |
| `src/core/share.ts` | the `#gw=` view codec |
| `src/app.ts` | the runtime context, the metric and the derived frame |
| `src/render/depth.js` | the 3D surface and the small module renderer |
| `src/render/rack.js` | the oscillator rack: modules, solo, open, pin |
| `src/render/` | canvas, strip, tension pad, readout |
| `src/ui/` | controls, find, legend, tray, help, keyboard, clipboard |
| `src/data/demo.gitwave.json` | the bundled deterministic history |
| `tools/make-demo.mjs` | the fixture generator (`--check` fails on drift) |
| `docs/DESIGN.md` | the visual contract |
| `docs/GIT-MODEL.md` | the data mapping, search grammar and schemas |
| `docs/DEMO.md` | the demo story and how to replace it |
| `AGENTS.md` | honest onboarding for agents working on GitWave |

## v0.4 scope

Shipped: the 2D instrument, the **fluid 3D oscillator rack**, the expanded surface with a
travelling wavetable frame, **visual search**, **author/ref splits**, the **agent spawn
URL**, four themes, the transport, the tension tray, import / save of `.gitwave`, `#gw=`
links, 79 tests, the headless verifier, twelve screenshots.

Next: the zero-dependency local-repo exporter (PRs = unmerged branches, optional `gh`
enrichment at export time), the refs cards view, and a compare (base/head) mode. Then the
agent bridge — `window.gitwave`, CLI, MCP, manifest. No Git writes, no network, no
telemetry.

## Sister, not fork

GitWave imports nothing from BitWave and shares no package. The monotone cubic spline, the
token discipline and the single-file build pattern are re-derived. BitWave remains the
register instrument; GitWave is the history instrument.
