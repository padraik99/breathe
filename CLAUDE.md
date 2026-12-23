# Working on Breathe

Notes for whoever picks this up next — including a future me with no memory of
building it.

## Shape of the project

`index.html` **is** the application. One self-contained file: markup, CSS,
synthesized audio and canvas animation, no dependencies, no build step. Open it,
edit it, reload it.

It must stay self-contained. It is installed to an iPhone Home Screen and used
at bedtime, often on a plane or with no signal — one external `src` or `href`
and it breaks offline. No CDNs, no font hosts, no audio files. Sounds are
generated at runtime by Web Audio, which is why the whole app is under 90 KB.

Patrick works on Windows and publishes with GitHub Desktop. He does not run
build tools, so **nothing unverified should reach him.**

## Before handing over any change

```
node tools/check.mjs
```

Checks the inline script parses, that nothing external crept in, that every
pattern has the fields the UI reads, and that the README table still matches the
app. It must exit 0.

If a rhythm, duration or pattern changed:

```
node tools/sync-readme.mjs
```

The README's pattern table is **generated** from the `PATTERNS` array. Do not
hand-edit it — it drifted badly once already. The reasoning under *Why these
patterns* is hand-written and stays that way: evidence does not change when a
number in the code does.

Then update `CHANGELOG.md` while the reasoning is still warm, and write the
commit message from the actual diff (`git status`, `git log`) rather than memory.

## How the interface is put together

The home screen is a dial, not a list, and it carries three separate jobs at
three radii. **Outer ring (r>148 in svg units): the length** — sixty ticks, an arc
that fills from twelve o'clock, absolute angle-to-minutes mapping. **Inner band
(120<r<148): the world** — companion and voice chosen as a pair from `WORLDS`, a
relative drag with a 50° detent, the band painted with that world's gradient.
**Dots on the inner band: the protocol** — equidistant, all one colour, the live
one wearing a `.halo` that breathes at six a minute; they are tapped, never
turned. Position on the ring carries no meaning, which is what stops it looking
lopsided. `#shapeStrip` flashes the chosen pattern's shape for 2.8s on any change
and then gets out of the way. The `all` category falls back to `#listView`.

The split is deliberate: rotary gestures suit continuous quantities and taps suit
discrete choices. An earlier build had the ring selecting patterns, which is why
it needed carets to explain itself.

Colour is driven entirely by `body[data-cat=…]` custom properties. `--tint` is not
decoration: it is fed to a `source-atop` fill over the canvas so the companion is
warmed toward the category accent without touching the background. Sleep runs warm
on purpose — melanopsin peaks near 480 nm, so a cyan bedtime screen suppresses
melatonin more than an amber one.

Session length is a *target*, not a cutoff. `realLength()` walks the pattern
forward and returns the end of the first exhale at or after the requested time, so
a session never stops mid-out-breath. Dive tables ignore it — they set their own.

## Two bugs that have already happened

- **An unescaped apostrophe** in a pattern's `why` string terminated the literal
  and broke the entire inline script. The menu still rendered; sessions silently
  refused to start. Pattern prose is full of apostrophes — use `’` inside single
  quoted strings, and let `check.mjs` confirm it.
- **A container with no size.** `#listView` was nested inside `#dial`, which
  collapses to 0×0 when its SVG is hidden, so the ALL list rendered into nothing.
  Absolutely positioned children need an ancestor that still has dimensions.
- **Gravity and current swapped** in the tentacle simulation: the lateral force
  was four times gravity, so the tentacles blew sideways like a gale. Gravity
  dominates; the current is a sway. And the flow must vary *along* the rope, not
  only over time — a single lateral force just produces a straight rope leaning.
- **Silence that wasn't silent.** The unlock clip was filled with `0x00`, which
  in unsigned 8-bit PCM is full-scale negative, not silence — a DC offset looping
  every 0.15s. Inaudible on desktop only because `volume` was set to 0.001; iOS
  ignores that, so it clicked on every loop boundary on the phone and nowhere
  else. Anything that only misbehaves on the phone is worth suspecting the media
  element for.
- **`offsetTop` measured against the wrong ancestor.** `.list` is not positioned,
  so its children's `offsetTop` included the header height and the list scrolled
  past the selected pattern. Measure with `getBoundingClientRect()` against the
  scroll box.

- **One scope, not seven.** `build2.py` concatenates every `_*.js` into a
  single IIFE, so a top-level `var` in one file is in scope in all of them.
  `LS` was the localStorage key in `_state.js` and the layout scale in the
  visual files; the layout code won on the first frame and every `save()` for
  weeks wrote to a key called `"0.5"`. Nothing threw, and reading the storage
  code showed nothing wrong — the read was fine, the write went elsewhere.
  `tools/check.mjs` now fails on any top-level name declared in two files.
  Short names in separate files are not separate names.

## Things that look like mistakes but are not

- **System fonts, not Google Fonts.** The app must work offline.
- **"No audio files" is stricter than the real constraint.** The real rule is
  *no external requests*. A recorded breath inlined as a base64 data URI would
  not break offline use — it would cost roughly 30 KB per sample against a
  123 KB app. That is a size choice, not a correctness one, and it is worth
  reconsidering if synthesis ever stops being good enough.
- **The base64 PNG in `<head>`.** That is the Home Screen icon; it has to be
  inline for the same reason.
- **The one-second silent WAV.** iOS mutes Web Audio when the ringer switch is
  off, which would silence a bedtime app. Playing a silent `<audio>` element
  flips the session to `playback`. Removing it breaks sound for half the users.
  It must be **genuinely** silent: 8-bit WAV data is *unsigned*, so silence is
  `0x80`, not `0x00`. And do not rely on `element.volume` to hide a mistake —
  iOS ignores programmatic volume on media elements entirely.
- **Evidence notes that undercut their own pattern.** Box breathing's note says
  it moves HRV less than resonance; the O₂ table's says tables are not more
  intense than plain maximal holds. That honesty is the point of the app, not an
  oversight. Two patterns have already been cut for failing it — 4-7-8 and a
  "Charge" upregulation pattern. Do not quietly reinstate them.

## Sound is measured, not adjusted by feel

I cannot hear the app. Neither can anyone reviewing a diff. When a sound changes,
render the old and new versions through an `OfflineAudioContext` in headless
Chromium, dump the samples, and compare spectra in numpy — `audit.js` and
`an*.py` do exactly this and are worth keeping.

The thing to measure against is the **shruti bed**. It is the loudest and
harmonically densest background, so anything that survives it survives the
others. Two lessons already paid for:

- **Match the analysis band to where the sound actually lives.** A first pass
  put band edges at 1200 Hz, straight through the metronome's peak, and
  concluded the change had made things worse by 13 dB. Re-measured on the
  sound's real band it was 12 dB better. Band edges are not neutral.
- **"Too quiet" is often "same pitch as the bed."** The pre-cue's old
  fundamental was 293.7 Hz; the shruti's third harmonic is 293.66 Hz. No amount
  of gain would have separated them. Check for collisions with the bed's
  partials before reaching for the volume.

**Noise alone is weather, not rain.** The rain bed was filtered noise with the
breath sweeping its filter and gain — which is exactly how you synthesize a
gust. An ear listening for rain is listening for *impacts*; without them there
is nothing to identify. The bed now carries about 35 discrete drops a second in
three looping buffers of awkward length, with the wash dropped to a fifth of
its old level so the impacts are not buried, and `droneBreath()` leaves rain
alone. Do not re-add breath modulation to it.

Cues that must be heard over the bed get `duckBed()`. The metronome deliberately
does not — ducking once a second would make the bed pump.

**The transition cue is noise on purpose.** A pitched cue must satisfy two
constraints simultaneously — a hole in the bed's harmony, and one level that
works under a dense background and over silence — and they pull against each
other. Three pitched versions failed, each on a different one. Noise has no
fundamental, so only the level is left, and `bedLevel()` measures that off an
`AnalyserNode` on the drone bus instead of guessing. Do not replace it with a
tone without re-reading this paragraph; the beds differ by 11 dB, and the
thrum is the loud one, not the shruti.

## The Drifter is drawn, and should stay drawn

Its bell is built from two independent beziers meeting across a short flat
crown — not one curve mirrored, which is what made it read as a half-circle.
Shape notes taken from the footage: about 1.5:1 wide to tall, seventeen small
uneven lappets, a darker margin band, thirteen radial canals fanning from
across the crown rather than one vertex, and a slow idle tilt because a real
bell is never square to the camera.

Do not chase photorealism with it. The Nettles film will always win that, and
the drawing earns its place by doing the thing film cannot — breathing exactly
in phase with the session. If it ever stops being worth its code, cut it; the
film covers the role.

## The films, and the fractals

`#reef` and `#moon` are real jellyfish, graded and slowed — two species, both
choices in `VIS_META`, not layers behind anything. When one is selected the
canvas draws nothing (`VIS.reef` and `VIS.moon` are no-ops) and the film is the
subject. `isFilm()` and `film()` decide which; only the selected one is ever
given a decoder, because two decoding at once is wasted battery.

**Dissolve** and **Filigree** are escape-time Julia sets, ported from the
September study. `juliaPaint()` renders into a buffer at 35% of the screen and
upscales once with `imageSmoothingQuality='low'` — bilinear is both cheaper and
blurrier, which is the look. The mathematics costs about 0.4 ms a frame; an
earlier build spent 111 ms a frame upscaling at 'high' three times over. Do not
"improve" the blit.

`isFractal()` suppresses the `--tint` wash for them. That wash warms a *drawn*
creature toward the category accent; at 46% over a full-screen render it floods
the palette the sets are already built in.

It runs free: no attempt is made to lock it to the breath. A free clip drifts
about 1% of elapsed time, which over a session is most of a breath; a
`playbackRate` control loop fixes that, was built and measured, and was
rejected. An animal contracting precisely on every exhale for twelve minutes
stops reading as alive. The pacing does not depend on it — the elapsed ring
thickens and brightens with the lungs and is still drawn over the footage.

Footage shot in blue water must be graded. The nettles were 53.6% blue by
share of frame, right at melanopsin's peak and the exact hue the Sleep palette
avoids; the channel mixer in `CHANGELOG` brings them to 22.7%. Do not skip it,
and do not flatten to a duotone — the blue negative space separates the
animals.

**But judge it by absolute blue, not by share of frame.** Share is meaningless
on a near-black image. Ember is 49.7% blue by share and ships ungraded, because
its blue channel averages 11/255 against the graded nettles' 25 and the
ungraded nettles' 142. A dark red animal on black emits less blue light than a
dimmed blue one, whatever the ratio says. Measure the channel mean, not the
proportion.

`#ember` is also the one clip built from two passages: its source cycles its
lighting red to blue over about sixteen seconds, so the two red runs are
crossfaded together and the tail folded back over the head. If it is ever
recut, keep it out of the blue half — that half is both dim and the wrong hue.

## The sources are gone, and index.html is the truth

The `_*.js` files and `build2.py` that once assembled this app lived only in a
scratch container and were never committed. They no longer exist. That is no
loss: `index.html` **is** the application, exactly as the top of this file
says. Edit it directly. If a build step is ever reintroduced, commit it.

They left a mess behind: `TIMBRES` and `BEDS` were each declared twice in the
one scope, because two of the old parts both defined them. Identical copies,
so nothing broke — but an edit to the first would have vanished. `check.mjs`
now reads the shipped inline script for duplicate top-level declarations, and
that check took three attempts to actually work: it scanned files that no
longer existed, then a bracket-depth parser recorded nothing for `var X = [`,
then a `!seen.has(name)` test skipped names *because* they had been seen. A
guard is worthless until you have watched it fail on the bug it is for.

## Settings is reachable from a pause, and only from a pause

`#setBtn` lives in the session chrome and is shown by `#chrome.paused`. Anything
the settings sheet does mid-session has to account for `paused` being true as
well as `running`:

- the background audition schedules its own `stopDrone` on `!running || paused`,
  or a paused session sits there playing a bed;
- swapping a companion calls `reefStart()` only when `running && !paused`, and
  `setPaused(false)` puts the film back on screen if it is not already there.

If you add a control that previews something, check it against a paused session
as well as the home screen. Those are two different states and only one of them
is obvious.

## rr.html is a separate tool

`rr.html` compares two heart-rate straps beat by beat over Web Bluetooth. It
shares nothing with `index.html` and is checked by `node tools/rr-test.mjs`,
which runs its analysis against simulated straps with known beats.

Two things learned the hard way, both in `CHANGELOG`:

- **Never pair beats by time.** A Polar H10 delivers each interval 2–3 s after
  a Coospo delivers the same one, and a stretch between drop-outs cannot be
  anchored closely enough to tell neighbouring beats apart. Beats are paired by
  aligning the interval sequences; time only centres the search band.
- **Run the tests across seeds**, not once: `for s in $(seq 1 200); do SEED=$s
  node tools/rr-test.mjs; done`. Seed 7 passed through several versions that
  failed a quarter of the others.

Real recordings are personal data. Do not commit them to this public repo.

## counter/ is a separate tool too

`counter/index.html` is a tap counter for another person's breathing. It shares
nothing with `index.html` and `check.mjs` does not cover it: run a full count in
a browser after any change. It never raises an alarm from a number, on purpose:
pauses are normal in sleep apnea. Keep its "get the nurse" wording intact.

## Safety content is not decoration

The dive tables carry a warning about hypoxic blackout and about
hyperventilation before breath-holding. People die from exactly this. Do not
shorten it for layout reasons.
