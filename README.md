# Echo

Hold the button to record. Let go and it plays straight back. Tap to hear it again.

**Live:** https://asadzaidiprojects.github.io/echoapp/

A replacement for the Echo app on Google Play (`uk.co.projectneon.echo`), as an installable
web app. No account, and nothing leaves the phone.

| Do this                | It does                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------- |
| Hold the button        | Records                                                                                                 |
| Let go                 | Plays it back                                                                                           |
| Tap                    | Replays the last recording                                                                              |
| Tap while playing      | Stops                                                                                                   |
| **Echo: Off / On**     | Adds an echo to playback (remembered)                                                                   |
| **Save**               | Keeps the recording on the phone                                                                        |
| **Share**              | Sends it as a `.wav` file (WhatsApp, Messages, email…); downloads it on browsers that can't share files |
| Tap a saved recording  | Plays it; the button then replays that one                                                              |
| **✕** then **Delete?** | Deletes a saved recording                                                                               |
| Space bar              | Same as the button, on a computer                                                                       |

## Install on a phone

Open the link in Chrome, then **⋮ → Add to Home screen** (iPhone Safari: **Share → Add to
Home Screen**). It works offline after the first visit.

## How it works

- **Recording** uses an `AudioWorklet` to capture raw samples instead of `MediaRecorder`, so
  there are no codec differences between phones and no encoding delay before playback.
- **The microphone** stays open while the app is on screen, so recording starts the instant
  you press. It is released when the app goes to the background, and reopened on the next
  press if another app took it.
- **Echo cancellation is off**, which stops Android routing playback to the quiet earpiece.
- **The echo effect** is a feedback delay (280 ms, 45% feedback) on playback.
- **Sharing** encodes the recording as a 16-bit WAV and opens the phone's share sheet (Web
  Share API). Where files can't be shared, it downloads the file instead.
- **Recording only shows once sound arrives** from the microphone, so a slow-starting mic
  can't cost the start of a recording. If none arrives within 3 s, or audio can't start
  (for example during a call), the app says so instead of hanging.
- **Saved recordings** are stored in IndexedDB as 16-bit PCM, and the app asks the browser
  to keep its storage persistent.
- **Offline support and updates** come from a Workbox service worker generated at build time.

```
src/
  main.ts              UI: button state machine, saved list, echo toggle
  audio.ts             AudioEngine: microphone, recording, playback, echo
  recorder-worklet.ts  Runs on the audio thread; batches mic samples to the page
  recorder-protocol.ts Typed messages between the two
  storage.ts           RecordingStore over IndexedDB (idb)
  lib.ts               Pure helpers: formatting, PCM conversion, tap-vs-hold rules
tests/
  unit/                Vitest: helpers, and storage against fake-indexeddb
  e2e/                 Playwright: the built app with a fake microphone
```

## Development

Needs Node 24 and pnpm (`corepack enable`).

```sh
pnpm install
pnpm dev          # http://localhost:5173 — the microphone works on localhost
pnpm check        # everything CI runs: types, lint, unit, build, end-to-end
```

| Script           | Runs                                                        |
| ---------------- | ----------------------------------------------------------- |
| `pnpm typecheck` | `tsc` (strict) for the app, the audio worklet and the tests |
| `pnpm lint`      | ESLint (typescript-eslint strict, type-aware) and Prettier  |
| `pnpm format`    | Prettier, writing fixes                                     |
| `pnpm test`      | Vitest unit tests                                           |
| `pnpm test:e2e`  | Playwright on the production build                          |
| `pnpm build`     | Type check, then build to `dist/`                           |

The end-to-end tests run in desktop Chromium, an emulated Pixel 7 with real touch holds, and
Firefox. Each test fails on any console error, and one runs axe for WCAG 2.1 AA.

Headless browsers have no sound card, so their audio clock runs slower than real time, and
the tests check recording lengths loosely for that reason. iPhone Safari isn't covered:
Playwright's WebKit has no fake microphone. Try it on a real iPhone after changes to
`audio.ts`.

## Deployment and security

Pushing to `main` runs CI. Only if everything passes does it build and deploy to GitHub Pages.
Pull requests run the same checks.

- **Content Security Policy:** only the app's own files can load. No inline scripts or
  styles, and no third parties. It's set in a `<meta>` tag at build time because GitHub
  Pages can't send headers.
- **No `innerHTML`:** all text goes in through `textContent`.
- **Dependencies:** two at runtime (`idb`, `workbox-window`). `pnpm audit` runs in CI, and
  Dependabot updates packages and Actions weekly. `pnpm-workspace.yaml` forces a patched
  `glob` under `workbox-build`, which is only used at build time.
- **CI:** CodeQL scans the code and workflows. Every Action is pinned to a commit SHA, and
  workflow tokens are read-only by default.
