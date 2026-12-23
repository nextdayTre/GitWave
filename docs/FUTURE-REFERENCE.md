# GitWave — Future Reference & Open Horizons

> **Premise:** Software engineering, version control, and AI collaboration carry a deep visual bias. GitWave began by treating Git history as a wavetable; the next horizon treats **intentional sound design, physical acoustics, and tactile emergence** as first-class, non-proprietary interfaces welcoming both sighted and non-sighted builders.

This document records exploratory ideas, audio-engineering directions, and open architectural questions from our collaborative sessions so future human and AI contributors can pick up any thread cleanly. Items marked **Exploratory / Undecided** are deliberate starting points for research and community iteration rather than locked specs.

---

## 1. Intentional, Motion-Coupled Sound Design & Non-Sighted Beta Testing

Slice 1 (`src/core/sonify.ts`, `src/audio/engine.js`) proved that GitWave's real wavetables and Floating Agent Oscillator can speak cleanly offline with an **Earcon-First** default. The next acoustic leap is moving from discrete triggered grains to **fluid, continuous motion-coupled synthesis**:

- **True Continuous Wavetable Morphing:** Crossfade continuously across the 48 real `WavetableData` depth frames (`src/core/wavetable.ts`) and live `evaluateAgentSlice()` Z-scan planes (`src/core/agent.ts`) using Web Audio `PeriodicWave` interpolation or an offline `AudioWorklet`, so scrubbing or orbiting literally sweeps harmonic partials in real time.
- **Kinetic Modulation Matching Visual Motion:** Couple continuous **frequency shifting**, **resonant filter movement** (cutoff & Q tracking curve slope/churn velocity), and **dynamic stereo field width** directly to waveform motion and stage gesture envelopes — so eyes-closed listening mirrors the exact fluidity seen on screen.
- **Screen-Reader Speech-Pocket Mixing:** Carve a gentle spectral pocket around the core human speech intelligibility band (~`800 Hz – 3.2 kHz`) during active cues so continuous synth motion never masks NVDA, JAWS, or VoiceOver voices.
- **Real Beta Testing with Non-Sighted Engineers (Essential Gate):**
  - Validate listening fatigue over multi-hour coding sessions (Earcon-First cadence vs. continuous ambient bed).
  - Validate onboarding clarity: can a blind newcomer understand what a project is doing in under 30 seconds without knowing Git CLI jargon?
  - Validate keyboard ergonomics, live-region timing, and refreshable Braille conciseness alongside real daily screen-reader workflows.

---

## 2. Agent-Driven Studio Sound Design (REAPER MCP + Serum 2 / Arturia Pigments)

Rather than hand-coding every timbre in raw browser math alone, an AI collaborator can drive **REAPER** directly over the **REAPER MCP server** to design, audition, analyze, and render bespoke patches from studio synthesizers like **Serum 2** and **Arturia Pigments**:

### Proposed Collaborative Workflow
1. **Patch Authoring via MCP:** Agent loads Serum 2 or Pigments onto REAPER tracks (`fx_add`), inspects exposed parameters (`fx_get_params`), sculpts modulation curves and filter movement (`fx_set_param_by_name`, `envelope_add_points`), and programs test motifs (`midi_insert_notes_batch`).
2. **Objective Acoustic QA inside REAPER:** Agent verifies loudness (`analyze_loudness`), spectral balance (`analyze_frequency_spectrum` — confirming speech-pocket clarity and zero harsh resonances), stereo width (`analyze_stereo_field`), and headroom (`analyze_clipping`) before bouncing (`bounce_stems` / `project_export_audio`).
3. **Two Clean Ways to Ship Studio Sound Inside GitWave:**
   - **A. Ultra-Compact Harmonic Wavetable Extraction (Offline Single-File `gitwave.html`):** Extract single-cycle or multi-frame Fourier partial tables (`16–32` frames) from Serum 2 / Pigments renders. Because partial tables store only compact harmonic coefficients (kilobytes, not megabytes), the standalone zero-network `gitwave.html` inherits genuine studio-synth timbral DNA without bloating the file.
   - **B. Optional Studio Sound Packs & Impulse Responses (Tauri Desktop):** Load locally bounced earcon stems, gesture sweeps, or subtle space Impulse Responses (`ConvolverNode`) from an optional user/community `soundpacks/` folder in the desktop app, keeping the core instrument lightweight and fork-friendly.

---

## 3. Acoustic Null-Test Verification (Cover Art Synthesis & Physical Integrity)

> **Status:** Exploratory / Research-Ready Physics Concept

### The Problem: Sighted Bias in Integrity Checkpoints
Standard software verification asks users to visually inspect 64-character SHA-256 hex strings (`e3b0c44298fc...`) or trust proprietary cloud badges. For a blind user (and honestly most sighted users), listening to a screen reader spell out 64 hex characters is hostile UX.

### The Physics-Rooted Idea: Phase-Inversion Null Testing
In audio engineering, a **phase-inversion null test** (`Signal_A + (-1 × Signal_B) = 0`) is an objective, ear-readable physical truth check:
- If two digital signals are bit-identical, summing one with the inverted copy produces **absolute physical silence (`-∞ dBFS`)**.
- Any mismatch, corruption, or tampering immediately breaks cancellation and **becomes directly audible** as residual sound.

### How This Connects GitWave's `.png` Cover Jacket & `.wav` Cartridge
1. **Deterministic Acoustic Seal (Start / End Bookend):**
   - Synthesize a short (`1–2 s`) deterministic **Acoustic Seal** directly from the `.png` Cover Art Jacket (using GitWave's existing deterministic Schroeder-phase additive engine in `src/core/cartridge.ts`) and append/prepend it to the companion `.wav` cartridge.
2. **Ear-Readable Verification Flow:**
   - When a user imports a `.png` + `.wav` pair (or compares two versions of a repository cartridge), GitWave deterministically re-synthesizes the expected Acoustic Seal from the `.png`, **phase-inverts it (`× -1`)**, and sums it sample-for-sample against the `.wav`'s seal:
     - **Verified Match:** Complete digital null (**silence**, followed by a clean confirmation chime).
     - **Version Mismatch / Manipulation:** Cancellation fails and the **residual difference itself is heard immediately**.

### Important Physics & Security Nuances (Honest Boundaries)
- **Closing the Hidden-Payload Gap:** If the Acoustic Seal were synthesized *only* from visible Cover Art pixels, an attacker could leave the cover image unchanged while silently tampering with the embedded `GWFS` source code chunk. **Clean solution:** Seed/modulate the deterministic Acoustic Seal partials from **both** the Cover Art plane **and** the SHA-256 digest of the `GWFS` + `GWAV` payload. That way, even a **1-bit change in source code** shifts the seal partials and **fails the null test audibly**, while still requiring zero visual hex reading!
- **Lossless Digital vs. Analog Air:** Exact `-∞ dBFS` sample-level nulling requires lossless PCM (`.wav`) and lossless `.png` (Tier 1 digital exchange). Over room air (speaker → mic) or lossy audio codecs (MP3/AAC), phase rotation and room acoustics prevent exact cancellation; those channels continue to rely on spectral correlation and AllWave's CRC16-CCITT L2 framing.

---

## 4. Hybrid Non-Proprietary Repository Network ("Pinterest + Spotify" for Code)

> **Status:** Exploratory / Undecided Architecture

Because GitWave's Persistent Synthesis turns a repository into two universal, non-executable cultural artifacts — a **collectible `.png` Album Cover** and a **playable `.wav` Audio Track** — it hints at a simpler, non-proprietary discovery layer beyond traditional Git hosting:

- **Visual + Tactile Browsing ("Pinterest" Layer):** Repositories presented as album covers whose 3D wavetable artwork is literally drawn by real project history, browsable on open static boards, personal sites, or federated feeds without requiring a GitHub account or CLI fluency.
- **Auditory Browsing ("Spotify" Layer):** Repositories streamed as short Audio Glances + Agent Oscillator sonic signatures so blind and sighted explorers alike can *listen* through open-source projects, feel their rhythm, and pick up any project simply by saving its `.png` jacket or `.wav` cartridge.
- **Built-In Physical Trust:** Dropping a downloaded `.png` + `.wav` pair into offline GitWave boots the repository in ~0.1 s, unpacks CRC-verified source files read-only into a fresh directory, and (with Thread 3) lets the user verify integrity by ear via a Null Test.
- **Open / Undecided Questions for Future Exploration:**
  - Distribution layer: pure static JSON/RSS feeds, ActivityPub federation, IPFS/content-addressed storage, or simple user-hosted directories?
  - Scope discipline: keeping capsules human-scale (like albums or PICO-8 cartridges) rather than trying to compete with enterprise monorepo CI/CD platforms.
  - Community moderation & attribution without introducing a proprietary central gatekeeper.

---

## 5. Sparse-Green 3D Tactile Surface (Hardware North Star)

Captured as the long-term physical interface contract bridging AllWave, the Agent Oscillator, and future tactile Braille/reading surfaces:

- **Unified Mental Model:** A flat spectrogram / wavetable desk surface where **black = flat resting plane (`0` displacement)** and **sparse green binarized foreground (`> 0`) physically emerges and oscillates into 3D** under a blind user's fingertips.
- **Why Sparsity Matters:** Just as green-on-black binarization and Canny outlining preserve acoustic headroom in AllWave (`docs/PERSISTENT-SYNTHESIS.md`), sparsity prevents tactile overload — fingertips feel clean ridges, strokes, and live oscillator waveforms rather than muddy surface noise.
- **Software Bridge Already Seeded:** `src/core/sonify.ts` (`stimulusFieldFromSlots`, `stimulusFieldFromSlice`) and `window.gitwave.getStimulusField()` already expose normalized sparse `[0..1]` stimulus arrays, and the optional `Sub Feel (45–160 Hz)` monitor-cone layer lets builders prototype physical displacement today with ordinary studio speakers.
