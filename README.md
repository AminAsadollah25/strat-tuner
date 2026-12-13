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
| `worker.js` + `dsp.js` | Analysis off the main thread: low-pass, YIN pitch with an aperiodicity check, onset/attack handling, a noise-floor gate, and a one-spectrum analysis that reads all six strings of a strum. |
| `app.js` | Audio graph, UI state, gauge and string lanes, settings, reference tones, wake lock and iOS audio-session handling. |
| `sw.js` | Offline cache, network-first so updates arrive. **Bump `VERSION` on every release.** |

Readings are "in tune" within ±3 cents everywhere. In a strum, B and high E
share partials with the lower strings, so their readings are marked
approximate (dashed). Pluck those strings on their own for a precise reading.

## Keyboard (Mac)

`Space` mic on/off · `1`–`6` lock a string (1 = high E) · `0` or `A` automatic · `T` reference tone

## Tests

```bash
node tests/dsp.test.js
```

The tests measure accuracy on synthetic plucked strings: single strings at
several noise levels, strums with known detuning, and false strum
detection.

Font: [Vazirmatn](https://github.com/rastikerdar/vazirmatn) (SIL OFL, see `fonts/OFL.txt`).
