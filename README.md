# تیونر — Guitar tuner (PWA)

A microphone guitar tuner for the browser: phone, iPad and Mac. Pluck one
string for a precise reading, or strum all six to see every string at once.
Installable to the home screen and works offline.

## Run locally

Any static file server works. The microphone needs `https://` or `localhost`.

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## How it works

| File | Role |
| --- | --- |
| `capture-worklet.js` | Audio-thread tap: batches microphone samples. |
| `worker.js` + `dsp.js` | Analysis off the main thread: low-pass, YIN pitch with an aperiodicity check and an octave (subharmonic) check, then a phase-vocoder refinement that reads the fundamental partial to a fraction of a cent, onset/attack handling, a noise-floor gate, and a one-spectrum analysis that reads all six strings of a strum. |
| `app.js` | Audio graph, UI state, dial, strobe, live string, headstock, guided mode, settings, reference tones, wake lock and iOS audio-session handling. |
| `head3d.js` (built from `src/head3d.js`) | The headstock as a real 3D model with [three.js](https://threejs.org) (MIT): bevelled lacquered maple, rosewood fretboard, bone nut, chrome tuners lit by a built-in photo studio, strings wound round their posts, shadows. Shows the plucked string vibrating and an arrow round the post that says which way to turn. Falls back to the SVG drawing without WebGL. |
| `headstock.js` | The headstock drawing: generated maple and rosewood textures, chrome tuners, wound strings, nut and string tree. Two generic shapes: six in line (Strat/Tele style) and three a side (most set-neck electrics and acoustics), chosen in settings. |
| `bg.js` | Living WebGL background that follows the tuner state (CSS gradient fallback). |
| `sw.js` | Offline cache, network-first so updates arrive. **Bump `VERSION` on every release.** |

## Screen

- **Dial:** note and cents; a green ring fills while the string stays in tune and closes after 0.8 s ("tuned", with a short chime).
- **Live string:** the microphone signal drawn as a vibrating string.
- **Strobe:** drifts right when sharp, left when flat, stands still in tune.
- **Headstock:** six tuning keys, in line or three a side; colour shows each string's state, a check marks tuned strings. Tap a key to lock onto that string.
- **Guided mode:** walks from string 6 to string 1 and moves on by itself once each is tuned.

Readings are "in tune" within ±3 cents everywhere. In a strum, B and high E
share partials with the lower strings, so their readings are marked
approximate (dashed). Pluck those strings on their own for a precise reading.

## Keyboard (Mac)

`Space` mic on/off · `1`–`6` lock a string (1 = high E) · `0` or `A` automatic · `G` guided mode · `T` reference tone

## Building the 3D model

The site needs no build step. Only `head3d.js` is bundled, from `src/head3d.js`:

```bash
npm install
npm run build
```

## Tests

```bash
node tests/dsp.test.js
```

The tests measure accuracy on synthetic plucked strings: single strings at
several noise levels, strums with known detuning, false strum detection,
and a phone-mic case (weak fundamental over 50 Hz mains hum). Worst error
on single strings is under 1 cent.

Font: [Vazirmatn](https://github.com/rastikerdar/vazirmatn) (SIL OFL, see `fonts/OFL.txt`).
