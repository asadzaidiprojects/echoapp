# Echo

Hold the button to record. Let go and it plays straight back. Tap to hear it again.

A replacement for the Echo app on Google Play (`uk.co.projectneon.echo`), as a small
web app you install to the home screen. No build step, no dependencies, no account,
and nothing leaves the phone: recordings live only in memory until the next one.

| Do this | It does |
|---|---|
| Hold | Records |
| Let go | Plays it back |
| Tap | Replays the last recording |
| Tap while playing | Stops |
| Space bar | Same as the button, on a computer |

## Why it shouldn't break

- Records raw audio through Web Audio instead of `MediaRecorder`, so there are no
  codec differences between phones and no encoding delay before playback.
- Keeps the microphone open while the app is on screen, so recording starts the
  instant you press. It lets go of it when the app goes to the background.
- If another app takes the microphone, or the phone suspends audio, the next press
  reopens it instead of recording silence.
- Echo cancellation is off, which stops Android switching playback to the quiet
  earpiece speaker.
- Works offline once opened.

## Run it

The microphone only works over `https://` (or `localhost`).

```sh
python3 -m http.server 8000   # then open http://localhost:8000
```

To use it on a phone, put this folder on any static host with HTTPS — GitHub Pages,
Vercel or Netlify — open the URL in Chrome, then **⋮ → Add to Home screen**
(Safari: **Share → Add to Home Screen**).

When you change a file, bump `VERSION` in `sw.js` so installed copies update.

## Files

- `index.html` — the page and styles
- `app.js` — button handling, recording and playback
- `recorder-worklet.js` — collects microphone samples on the audio thread
- `sw.js` — offline cache
- `manifest.webmanifest`, `icon-*.png` — home-screen install
