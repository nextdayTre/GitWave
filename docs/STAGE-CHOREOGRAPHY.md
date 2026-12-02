# GitWave — Stage Choreography

> **The stage does not have to be still.** Today it shows what the repository *is*.
> After a Git operation it should also show what just *happened* — in the same
> language: nine verbs, one 3D wavetable, no chrome.

This is the design map for **stage gestures**: a deterministic, read-only
choreography in which a Git operation becomes kinetic wave modulation, and the
stage's status line becomes a chyron instead of a spinner.

It is a design contract, like [DESIGN.md](DESIGN.md): if a value, a verb or a
channel changes, it changes here first.

---

## 1. The argument

The stage is the instrument's face. It already owns the strongest grammar in the
product — a 32-slot window, a 3D sheet, an amber travelling position frame, warmth
that means attention. A toast or a spinner in the corner would be a second, weaker
language bolted onto it.

So a Git operation is not announced *next to* the stage. It is **played on** the
stage:

- `clone` unwinds the history into place from the read head backwards;
- `fetch` reaches a ghost surface in and lets it stop short;
- `pull` passes that ghost through the sheet;
- `push` casts the front slice forward and releases a departing copy;
- `merge` folds the sheet into two halves and locks them into one;
- `rebase` lifts the sheet, slides it back through time and lands it again;
- `branch` opens a seam along the newest edge;
- `conflict` collides the halves and holds them apart, shimmering;
- `commit` strikes one sample at the head and rings.

The chyron says `MERGING · three-way merge · 46%`. The shape says the same thing
without words. That redundancy is the point: **motion is the status**.

Three properties keep it an instrument and not a toy:

1. **Deterministic.** A pose is a pure function of `(verb, elapsed)`. Given the
   same frame index, the same pixels — so a capture, a test or a shared link can
   freeze any instant.
2. **Truthful.** A gesture never invents progress, data or an outcome. Every
   gesture lands exactly on the neutral pose, and every caption describes a verb
   that either was requested or was actually observed.
3. **Bounded.** Nine verbs, eight channels, four phases maximum. The language is
   small enough to learn in a minute and read at a glance.

---

## 2. The read-only constraint, and the three sources

GitWave does not write to Git. It never has. That is not a limitation to design
around — it is what makes the gesture system honest. A verb can arrive from three
places, and all three share the same choreography:

| source | who starts it | what it can honestly claim | shipped |
|---|---|---|---|
| **attended** | a person (`?gesture=`, the bridge, the CLI, MCP) | "show me this verb" — a rehearsal, not a claim about the repo | **yes** |
| **observed** | the live snapshot watcher (`tools/live-server.mjs` → `applyLiveState`) | "this verb's delta just appeared in the data" | **yes** |
| **performed** | a future, explicitly guarded action slice | "we ran this, here is the real progress" | no — designed for |

The important architectural consequence: **the stage never asks where a gesture
came from.** It receives `{ id, detail, clock }`. Observation computes the id from
a snapshot delta; a rehearsal passes the id directly; a future performed verb will
pass the same shape with real progress. Adding the guarded action slice later does
not touch the choreography.

### What "observed" may and may not say

Observation is conservative. It names a verb only when the delta is unambiguous;
otherwise it plays nothing. A silent instrument is better than a decorative lie.

The live server already ships the deltas: new commits, new merge commits, new
refs, and the `ahead`/`behind` summary. The detector reads them in precedence
order:

| observed transition | gesture | why |
|---|---|---|
| a repository appears (a different `repo.id` while the live companion is already attached) | `clone` | the history arrived as a whole |
| a new merge commit appears | `merge` | two parents are now in the graph |
| new commits, and `behind` decreased | `pull` | the upstream history was absorbed |
| new commits, and `ahead` increased | `commit` | local work landed |
| new commits, no upstream change | `fetch` | objects arrived without moving the head |
| `ahead` went from > 0 to 0 | `push` | the remote caught up with us |
| `behind` went from > 0 to 0, no new commits | `pull` | a fast-forward |
| a new ref appears with no commit change | `branch` | a pointer was created |
| anything else | *nothing* | not nameable with confidence |

`git fetch` and `git pull` can be indistinguishable from a bare snapshot (both
add commits). The detector prefers `pull` when the upstream count moved and
`fetch` when it did not. When the evidence is genuinely ambiguous it chooses the
weaker claim — never a stronger one.

Two guards keep the observed path quiet and cheap: the first attach of the live
companion is a connection, not a clone (so it plays nothing), and a poll whose
signature has not changed is skipped before any set is built. In a large
repository the watcher can poll as often as it likes; the stage only wakes when
something actually moved.

---

## 3. The vocabulary

Nine verbs, grouped by the direction of history they express. The grouping is not
decoration: verbs in a family share channel signatures, so the *shape* of the
motion tells you which way time moved.

| family | verb | tone | duration | phases | physics |
|---|---|---|---|---|---|
| **arrival** | `clone` | `ok` | 3600 ms | contact · unwind · resolve · settle | the stack materialises from the read head backwards while a shear draws it in |
| | `fetch` | `open` | 2600 ms | reach · hold · recede | a ghost surface reaches in, stops short and withdraws |
| | `pull` | `ok` | 3000 ms | reach · absorb · settle | the ghost passes through the sheet and the back layers compress |
| **departure** | `push` | `ok` | 2600 ms | gather · cast · settle | the front slice lifts, drives forward and releases a departing copy |
| **synthesis** | `merge` | `ok` | 3400 ms | separate · interleave · lock | the sheet folds into two halves that interleave and lock |
| **replay** | `rebase` | `review` | 3400 ms | lift · replay · land | the sheet lifts, slides back through time and re-lands |
| **branching** | `branch` | `agent` | 2600 ms | seam · split · hold | a seam opens along the newest edge and one half swings out |
| | `conflict` | `risk` | 3200 ms | collide · hold · release | the halves collide, stop at a gap and shimmer in place |
| **event** | `commit` | `open` | 1400 ms | strike · ring | one sample strikes the read head and rings outward |

**Tone is the existing palette, never a new hue.** `ok` is mint, `open` is amber,
`risk` is coral, `agent` is violet, `review` is blue — the same meanings as
[DESIGN.md](DESIGN.md) §3. A gesture does not introduce a colour; it borrows the
semantic token its outcome already owns.

**Why these nine.** They are the operations a person actually feels: the whole
history arriving, the remote reaching in, the local work leaving, histories
synthesising or replaying, a pointer forking, a collision, a single sample. Verbs
that only a machine notices (`gc`, `fsck`, `prune`, `stash`, `tag`) are deliberately
absent. Every extra verb dilutes the read-at-a-glance property.

---

## 4. Anatomy of a pose

A gesture is a **timeline** of phases over a set of **channels**. The renderer
consumes channels; it does not know what a `merge` is.

### Channels

| channel | neutral | range | what it does to the sheet |
|---|---|---|---|
| `unwind` | 1 | 0–1 | how much of the depth stack is materialised (1 = all) |
| `shear` | 0 | −1–1 | lateral offset per depth layer |
| `roll` | 0 | −0.6–0.6 | per-layer twist about the vertical axis (radians) |
| `fold` | 0 | −1–1 | compression of the back layers toward zero |
| `lift` | 0 | −1–1 | whole-surface vertical translation |
| `spread` | 1 | 0.6–1.6 | depth-spread multiplier |
| `breath` | 1 | 0–2.4 | ambient breath multiplier |
| `glow` | 1 | 0–2.2 | stage glow multiplier |
| `split` | 0 | 0–1 | lateral seam: each half folds about the centre |
| `ghost` | 0 | 0–1 | opacity of the travelling second surface |
| `ghostGap` | 0 | −1.2–1.4 | the ghost's depth offset (positive = toward the viewer) |
| `beacon` | 0 | 0–1 | highlight strength on `beaconSlot` |
| `drive` | 0 | −1–1 | nudge to the wavetable position (direction of the read head) |

### The four invariants

1. **Neutral at rest and at the end.** `gesturePose(id, t >= 1)` returns exactly
   `NEUTRAL_POSE` for every channel. The surface always recovers, and a test
   enforces it channel by channel. No gesture can leave the instrument deformed.
2. **Bounded.** Every channel is clamped before it reaches the renderer. A pose
   can never hand the canvas a `NaN` or an out-of-range value.
3. **Clock-free.** The core reads no wall clock and no randomness. The caller
   owns `startedAt`; a capture pins `frozenT` and reproduces the frame.
4. **Landing is not a claim.** A gesture ending does not assert that the
   repository changed. The data is untouched; only the reading was kinetic.

### The fold, not the stretch

The `split` channel originally pushed the two halves apart along the surface's x
axis. It read as a *stretch* — one wide sheet — because the shift was proportional
to the sample position and the projection is oblique.

The corrected transform folds each half **about the seam**, as a rotation of the
layer's local axis by `±0.8·split` radians, composed with the `roll` twist. This
is what makes `merge` read as two histories converging and `conflict` read as two
histories refusing to. It is also cheaper: the two fold angles are precomputed
once per frame and composed with the per-layer twist using the angle-addition
identity, so there is no per-sample trigonometry.

---

## 5. The chyron

The caption is the accessible half of the motion, and it is deliberately a
**chyron**, not a toast: it lives in the stage viewport, bottom-left, above the
knobs, and it never covers the wave.

```
● MERGING   three-way merge            ▬▬▬▬▬▬▬▭▭▭   46%
```

- **Verb** in the gesture's tone, uppercase, `--mono`, `0.1em` tracking.
- **Subject** in `--dim`: the phase label by default, or a plain-text detail from
  the caller (`feature/x → main`, `3 commits`).
- **Progress** as a 2 px track and a right-aligned percentage, both in the tone.
  Progress is always real elapsed time — never a fabricated ease.
- **Tone** is a `data-tone` attribute selecting one of the five existing tokens
  through a CSS custom property. No new colour enters the file.
- **Accessibility.** The caption is a polite live region (`role="status"`). Its
  text changes only on a phase boundary — the percentage is `aria-hidden` — so a
  screen reader hears three or four meaningful sentences, not sixty per second.
  The canvas summary in the accessible label is unchanged by gestures.
- **Reduced motion.** The gesture still *happens*: the chyron appears, the phase
  text advances, and the surface holds one representative pose
  (`frozenT = 0.55`) instead of animating. Reduced motion removes movement, never
  the feature.
- **Static captures.** `?static=1` already freezes the ambient breath. With
  `?gesture=<id>&at=<0..1>` it also freezes the pose, so every screenshot in this
  document is reproducible.

---

## 6. Using it

### In the browser

```
gitwave.html?fresh&gesture=merge              # play it once, then settle
gitwave.html?fresh&static=1&gesture=clone&at=0.32   # a reproducible frame
gitwave.html?fresh&gesture=pull&detail=origin/main  # with a subject
```

An unknown gesture id is ignored without breaking boot (verified).

### From an agent or a script

```js
// in-page bridge
gitwave.playGesture("merge", { detail: "feature/x → main" });
gitwave.getGesture();   // { id, phase, progress, tone, done }
gitwave.listGestures(); // the catalogue, with phases and physics
gitwave.stopGesture();
```

```powershell
# live companion, same bridge over localhost
node tools/gitwave-cli.mjs gestures
node tools/gitwave-cli.mjs gesture clone --detail "Orbit Notes"
node tools/gitwave-cli.mjs gesture push --at 0.4
```

The MCP server exposes the same thing through `gitwave_steer_ui`'s `gesture`
field. It is a *view* command: nothing is written, fetched or executed.

### Observed gestures

No configuration. With `npm run live` (or the desktop app) open on the stage, a
snapshot delta that names a verb plays it — a pull that lands, a push that
empties the ahead count, a merge commit, a new branch. If the stage is not
visible (rack, browser, diff), observation stays silent rather than switching
the user's view.

---

## 7. Anti-goals

- **No confetti, no particles, no sound.** The wave is the celebration.
- **No fake progress.** A gesture's percentage is elapsed time. A performed
  verb's real progress is a future slice's problem, and the pose will not change
  shape to accommodate it.
- **No autoplay from a shared link.** Gestures are ephemeral and are not encoded
  in `#gw=`. A link restores a view, never a performance.
- **No writes.** A gesture is not an operation; it is the instrument's reading of
  one.
- **No mode theft.** An observed gesture does not switch the user out of the rack
  or the inspector. Only an explicit attended request opens the stage.
- **No gesture for a still repository.** Nothing changed, nothing plays.

---

## 8. Implementation map

| file | role |
|---|---|
| `src/core/gesture.ts` | the catalogue, the nine envelopes, `gesturePose`, `gestureStatusText`, `detectGesture` — pure, clock-free, tested |
| `src/app.ts` | `GestureRun` state, `startGesture` / `stopGesture` / `currentGesturePose`, the state mirror entry |
| `src/render/depth.js` | channel application in the projection + painter; the ghost pass; the beacon |
| `src/ui/caption.js` | the chyron, the polite live region, phase announcements |
| `src/index.html`, `src/styles/app.css` | the caption node and its token-only styling |
| `src/main.js` | `?gesture=`, `?at=`, `?detail=`; the frame loop; the static/reduced-motion freeze |
| `src/bridge.ts` | `playGesture` / `getGesture` / `listGestures` / `stopGesture`; the observed wiring |
| `tools/mcp-server.mjs`, `tools/gitwave-cli.mjs` | agent access to the same vocabulary |
| `tests/gesture.test.ts` | catalogue, bounds, neutral landing, determinism, observed precedence |

### Adding a verb

1. Add the id to `GestureId`, and a `GestureDef` with phases that start at 0 and
   strictly increase.
2. Write one envelope in `ENVELOPES`: channels in, channels out, ending at neutral.
3. Add it to the catalogue test expectations if the count changes.
4. Give it a tone that already exists. If it needs a new colour, it is the wrong
   verb.
5. Capture one frame with `?gesture=<id>&at=0.4` and look at it. If the motion
   does not read without the chyron, change the envelope, not the caption.

### Proving it

```powershell
npm test                     # includes the gesture suite
node tools/verify.mjs        # 81 headless checks, 23 screenshots
```

`verify.mjs` pins a merge frame at 42 %, checks the state mirror, the chyron text
and its aria label, the strip alignment under a gesture, and that an unknown id
is ignored. The three gesture screenshots are regenerated on every run.

---

## 9. Captures

Twelve frozen phases — six of `clone`, six of `merge` — compressed into one loop:

![gesture motion](gesture-motion.gif)

| clone, 32 % | merge, 30 % | conflict, 62 % |
|---|---|---|
| ![clone](screenshots/gesture-clone.png) | ![merge](screenshots/gesture-merge.png) | ![conflict](screenshots/gesture-conflict.png) |

The clone frame is a partially unwound stack, still sheared and rolled in. The
merge frame is the sheet folded into two halves about to interleave. The conflict
frame holds the halves apart under a coral chyron and a coral beacon.

---

## 10. Roadmap

1. **The guarded performed slice.** `fetch` / `pull` / `push` become explicit,
   previewed actions (HANDOFF roadmap item 5). The pose gains a real
   `progress` source; nothing else changes.
2. **One verb, two oscillators.** The Floating Agent Oscillator already has
   `cloning`, `merging`, `pushing` and `syncing` activities. An agent that plays
   `merge` should also set its own pod to `merging`, so the stage and the avatar
   move in the same vocabulary. A `verb → activity` map is the whole feature.
3. **A gesture log.** Keep the last N observed verbs with their timestamps in the
   tray, so a session has a rhythm you can re-read.
4. **Per-verb audio.** Deliberately not planned. The instrument is visual; sound
   would make it a toy.
5. **A gesture in the tour.** One chapter could play `clone` on the demo so a new
   visitor sees the stage breathe before they understand the wavetable.
