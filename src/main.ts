// Echo: hold to record, let go to hear it back, tap to hear it again.

import './style.css';
import { registerSW } from 'virtual:pwa-register';
import { AudioEngine } from './audio';
import {
  encodeWav,
  floatToInt16,
  formatDuration,
  int16ToFloat,
  micErrorMessage,
  recordingName,
  releaseAction,
  type ReleaseAction,
  wavFileName,
} from './lib';
import { render } from './render';
import { RecordingStore, type Recording } from './storage';

const MAX_RECORD_SEC = 300; // stops on its own after 5 minutes
const DELETE_CONFIRM_MS = 3000;
const ECHO_SETTING = 'echo';

type State = 'idle' | 'waiting' | 'recording' | 'playing';

const STATE_TEXT: Record<State, string> = {
  idle: 'Hold',
  waiting: '…',
  recording: 'Recording',
  playing: 'Playing',
};

function byId<T extends HTMLElement>(id: string, type: new () => T): T {
  const el = document.getElementById(id);
  if (!(el instanceof type)) throw new Error(`Missing #${id}`);
  return el;
}

const ui = {
  button: byId('btn', HTMLButtonElement),
  label: byId('status-label', HTMLSpanElement),
  value: byId('status-value', HTMLElement),
  hint: byId('status-hint', HTMLSpanElement),
  save: byId('save', HTMLButtonElement),
  share: byId('share', HTMLButtonElement),
  echo: byId('echo', HTMLButtonElement),
  list: byId('list', HTMLUListElement),
  announce: byId('announce', HTMLDivElement),
};

const audio = new AudioEngine();
const storePromise = RecordingStore.open();

/** One press of the button, from finger (or space bar) down to up. */
interface Press {
  released: boolean;
  /** The press interrupted playback. */
  wasPlaying: boolean;
}

let state: State = 'idle';
// The press in progress. Replaced on every press and cleared when the app goes
// to the background, so async work can tell when it has gone stale.
let press: Press | null = null;
let recordStartedAt = 0;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let maxTimer: ReturnType<typeof setTimeout> | undefined;

/** A recording: the audio as captured, and where it came from. */
interface Clip {
  dry: AudioBuffer;
  /** Its id in saved recordings, or null if it isn't saved. */
  id: number | null;
  recordedAt: Date;
  /** Play, save and share it with the echo effect. */
  echo: boolean;
  /** What you hear, kept once rendered. */
  heard: { echo: boolean; buffer: AudioBuffer } | null;
}

/** The last recording, or the saved one last played: what a tap replays. */
let current: Clip | null = null;
/** Bumped by every play and stop, so a render that finishes late can tell it's stale. */
let playRequest = 0;
/** The echo setting for new recordings: whatever was chosen last. */
let defaultEcho = readSetting(ECHO_SETTING) === 'on';
let storageOk = true;

// ---------- display ----------

function setStatus(label: string, value = '', hint = ''): void {
  ui.label.textContent = label;
  ui.value.textContent = value;
  ui.hint.textContent = hint;
}

function setState(next: State): void {
  const changed = next !== state;
  state = next;
  document.body.className = next;
  ui.button.textContent = STATE_TEXT[next];
  updateControls();
  if (changed && next !== 'waiting') ui.announce.textContent = STATE_TEXT[next];
}

function showIdle(): void {
  setState('idle');
  if (current) {
    setStatus('Last recording', formatDuration(current.dry.duration), 'Tap to replay, or hold to record again.');
  } else {
    setStatus('Hold the button and speak.', '', 'Let go to hear it back.');
  }
}

function updateControls(): void {
  const busy = state === 'recording' || state === 'waiting';
  const saved = current !== null && current.id !== null;
  ui.save.disabled = !storageOk || busy || !current || saved;
  ui.save.textContent = saved ? 'Saved ✓' : 'Save';
  ui.share.disabled = busy || !current;
  ui.share.textContent = canShareFiles ? 'Share' : 'Download';
  const echo = current?.echo ?? defaultEcho;
  ui.echo.textContent = echo ? 'Echo: On' : 'Echo: Off';
  ui.echo.setAttribute('aria-pressed', String(echo));
}

function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Private browsing can refuse storage; the setting just isn't remembered.
  }
}

// ---------- playback ----------

/** What you hear for a clip, rendered once and kept until its settings change. */
async function heard(clip: Clip): Promise<AudioBuffer> {
  if (clip.heard?.echo === clip.echo) return clip.heard.buffer;
  const echo = clip.echo;
  const buffer = await render(clip.dry, { echo });
  clip.heard = { echo, buffer };
  return buffer;
}

async function play(clip: Clip): Promise<void> {
  const request = ++playRequest;
  try {
    const buffer = await heard(clip);
    if (request !== playRequest) return; // a press or another play came first
    audio.play(buffer, showIdle);
    setState('playing');
    setStatus('Playing', formatDuration(clip.dry.duration), 'Tap to stop, or hold to record again.');
  } catch (err) {
    console.error(err);
    setState('idle');
    setStatus("Couldn't play that recording.");
  }
}

function stopPlayback(): void {
  playRequest++;
  audio.stopPlayback();
}

// ---------- recording ----------

function showRecording(): void {
  recordStartedAt = performance.now();
  setState('recording');
  setStatus('Recording', '0:00');
  tickTimer = setInterval(() => {
    ui.value.textContent = formatDuration((performance.now() - recordStartedAt) / 1000);
  }, 250);
  maxTimer = setTimeout(() => void finishRecording(), MAX_RECORD_SEC * 1000);
}

function clearTimers(): void {
  clearInterval(tickTimer);
  clearTimeout(maxTimer);
}

async function finishRecording(): Promise<void> {
  const thisPress = press;
  if (state !== 'recording' || !thisPress) return;
  clearTimers();
  const action = releaseAction({
    heldMs: performance.now() - recordStartedAt,
    wasPlaying: thisPress.wasPlaying,
    hasClip: current !== null,
  });
  setState('waiting');
  const samples = await audio.stopRecording();
  if (press !== thisPress) return; // the app went to the background meanwhile

  if (action !== 'keep') {
    onTap(action);
    return;
  }
  if (samples.length === 0) {
    audio.releaseMic(); // reopen it fresh on the next press
    setState('idle');
    setStatus('Nothing was recorded.', '', "Check the microphone isn't in use by another app, then try again.");
    return;
  }
  current = { dry: audio.createBuffer(samples), id: null, recordedAt: new Date(), echo: defaultEcho, heard: null };
  void play(current);
  void renderList();
}

/** A press too short to be a recording. */
function onTap(action: Exclude<ReleaseAction, 'keep'>): void {
  if (action === 'replay' && current) {
    void play(current);
  } else if (action === 'hint') {
    setState('idle');
    setStatus('Keep holding the button while you speak.', '', 'Let go to hear it back.');
  } else {
    showIdle();
  }
}

// ---------- the button ----------

async function onPress(pointerId?: number): Promise<void> {
  if (state === 'waiting' || state === 'recording') return;
  if (pointerId !== undefined) ui.button.setPointerCapture(pointerId);

  const thisPress: Press = { released: false, wasPlaying: state === 'playing' };
  press = thisPress;
  stopPlayback();
  setState('waiting');

  try {
    const firstTime = !audio.hasOpenedMic;
    await audio.openMic();
    if (press !== thisPress) return;
    if (!thisPress.released) await audio.startRecording(); // resolves once sound arrives
    if (press !== thisPress) return;
    if (thisPress.released) {
      audio.discardRecording();
      // Let go while the mic was opening, for example at the permission prompt.
      if (firstTime) {
        setState('idle');
        setStatus('Microphone ready.', '', 'Now hold the button and speak.');
        return;
      }
      const action = releaseAction({ heldMs: 0, wasPlaying: thisPress.wasPlaying, hasClip: current !== null });
      if (action !== 'keep') onTap(action);
      return;
    }
    showRecording();
  } catch (err) {
    if (press !== thisPress) return;
    console.error(err);
    audio.releaseMic();
    setState('idle');
    setStatus(micErrorMessage(err, window.isSecureContext));
  }
}

function onRelease(): void {
  if (!press || press.released) return;
  press.released = true;
  if (state === 'recording') void finishRecording();
}

ui.button.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  void onPress(e.pointerId);
});
ui.button.addEventListener('pointerup', onRelease);
ui.button.addEventListener('pointercancel', onRelease);
ui.button.addEventListener('lostpointercapture', onRelease);
ui.button.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

// The space bar works like the button, unless another control has focus.
function spaceIsForUs(e: KeyboardEvent): boolean {
  return e.code === 'Space' && (e.target === document.body || e.target === ui.button);
}
document.addEventListener('keydown', (e) => {
  if (!spaceIsForUs(e)) return;
  e.preventDefault();
  if (!e.repeat) void onPress();
});
document.addEventListener('keyup', (e) => {
  if (!spaceIsForUs(e)) return;
  e.preventDefault();
  onRelease();
});

// In the background: stop everything and free the microphone, so the phone's
// "mic in use" indicator goes away and other apps can use it.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) return;
  press = null; // cancels any press or stop still in progress
  clearTimers();
  audio.discardRecording();
  stopPlayback();
  audio.releaseMic();
  showIdle();
});

// ---------- echo ----------

// Echo belongs to the current recording (saved ones remember it), and new
// recordings start with whatever was chosen last.
ui.echo.addEventListener('click', () => void toggleEcho());

async function toggleEcho(): Promise<void> {
  const echo = !(current?.echo ?? defaultEcho);
  defaultEcho = echo;
  writeSetting(ECHO_SETTING, echo ? 'on' : 'off');
  const clip = current;
  if (clip) clip.echo = echo;
  updateControls();
  if (!clip) return;
  if (state === 'playing')
    void play(clip); // hear the difference straight away
  else void heard(clip).catch(() => undefined); // ready for Share, which must not wait
  if (clip.id !== null) {
    try {
      await (await storePromise).setEcho(clip.id, echo);
    } catch (err) {
      console.error(err);
      setStatus("Couldn't change the saved recording.");
    }
    await renderList();
  }
}

// ---------- saved recordings ----------

async function saveLast(): Promise<void> {
  const clip = current;
  if (clip?.id !== null) return; // nothing recorded, or already saved
  ui.save.disabled = true;
  try {
    const store = await storePromise;
    clip.id = await store.add({
      name: recordingName(clip.recordedAt),
      createdAt: clip.recordedAt.getTime(),
      duration: clip.dry.duration,
      sampleRate: clip.dry.sampleRate,
      pcm: floatToInt16(clip.dry.getChannelData(0)).buffer,
      echo: clip.echo,
    });
    // Ask the browser not to clear saved recordings when space runs low.
    void navigator.storage.persist().catch(() => false);
  } catch (err) {
    console.error(err);
    setStatus("Couldn't save.", '', 'The phone may be out of space.');
  }
  updateControls();
  await renderList();
}

async function playSaved(id: number): Promise<void> {
  if (state === 'recording' || state === 'waiting') return;
  try {
    const [store] = await Promise.all([storePromise, audio.prepare()]);
    const recording = await store.get(id);
    if (!recording) {
      await renderList();
      return;
    }
    current = {
      dry: audio.createBuffer(int16ToFloat(new Int16Array(recording.pcm)), recording.sampleRate),
      id,
      recordedAt: new Date(recording.createdAt),
      echo: recording.echo,
      heard: null,
    };
    await play(current);
    await renderList();
  } catch (err) {
    console.error(err);
    setStatus("Couldn't play that recording.");
  }
}

async function deleteSaved(id: number): Promise<void> {
  try {
    const store = await storePromise;
    await store.delete(id);
    // If it's the one loaded, it stays in memory and can be saved again straight away.
    if (current?.id === id) current.id = null;
  } catch (err) {
    console.error(err);
    setStatus("Couldn't delete that recording.");
  }
  updateControls();
  await renderList();
}

function messageRow(text: string): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'empty';
  li.textContent = text;
  return li;
}

function span(className: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}

function recordingRow(recording: Recording): HTMLLIElement {
  const li = document.createElement('li');
  if (recording.id === current?.id) li.className = 'current';
  const duration = formatDuration(recording.duration);

  const playBtn = document.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'item';
  const tri = span('tri', '▶');
  tri.setAttribute('aria-hidden', 'true');
  // Read out as "Play 19 Dec, 21:50, Echo, 0:05".
  playBtn.append(
    tri,
    span('visually-hidden', 'Play '),
    span('name', recording.name),
    ...(recording.echo ? [span('visually-hidden', ', '), span('tag', 'Echo')] : []),
    span('visually-hidden', ', '),
    span('dur', duration),
  );
  playBtn.addEventListener('click', () => void playSaved(recording.id));

  // Deleting takes two taps: the first asks, the second deletes.
  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'del';
  const deleteLabel = `Delete ${recording.name}`;
  del.textContent = '✕';
  del.setAttribute('aria-label', deleteLabel);
  let disarm: ReturnType<typeof setTimeout> | undefined;
  del.addEventListener('click', () => {
    if (disarm !== undefined) {
      clearTimeout(disarm);
      void deleteSaved(recording.id);
      return;
    }
    del.textContent = 'Delete?';
    del.setAttribute('aria-label', `${deleteLabel}? Tap again to confirm`);
    del.classList.add('armed');
    disarm = setTimeout(() => {
      disarm = undefined;
      del.textContent = '✕';
      del.setAttribute('aria-label', deleteLabel);
      del.classList.remove('armed');
    }, DELETE_CONFIRM_MS);
  });

  li.append(playBtn, del);
  return li;
}

async function renderList(): Promise<void> {
  let recordings: Recording[];
  try {
    const store = await storePromise;
    recordings = await store.list();
  } catch (err) {
    console.error(err);
    storageOk = false;
    updateControls();
    ui.list.replaceChildren(messageRow("Saving isn't available in this browser."));
    return;
  }
  ui.list.replaceChildren(
    ...(recordings.length > 0 ? recordings.map(recordingRow) : [messageRow('No saved recordings yet.')]),
  );
}

ui.save.addEventListener('click', () => void saveLast());

// ---------- sharing ----------
//
// Sends the recording as a WAV file through the phone's share sheet (WhatsApp,
// Messages, email…). Where files can't be shared, downloads it instead.

const canShareFiles = (() => {
  try {
    return navigator.canShare({ files: [new File([], 'test.wav', { type: 'audio/wav' })] });
  } catch {
    return false; // canShare is missing or refuses files
  }
})();

function toWavFile(buffer: AudioBuffer, recordedAt: Date): File {
  const wav = encodeWav(floatToInt16(buffer.getChannelData(0)), buffer.sampleRate);
  return new File([wav], wavFileName(recordedAt), { type: 'audio/wav' });
}

/** Shares what you hear, echo included. */
async function shareLast(): Promise<void> {
  const clip = current;
  if (!clip) return;
  // Sharing has to start soon after the tap, so use the render already made
  // for playback when there is one, and only render if there isn't.
  const buffer = clip.heard?.echo === clip.echo ? clip.heard.buffer : await heard(clip);
  const file = toWavFile(buffer, clip.recordedAt);
  if (!canShareFiles) {
    download(file);
    return;
  }
  try {
    await navigator.share({ files: [file], title: 'Echo recording' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return; // closed the share sheet
    console.error(err);
    setStatus("Couldn't share.", '', 'Try again, or save it and share later.');
  }
}

function download(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 10_000);
}

ui.share.addEventListener('click', () => void shareLast());

// ---------- start ----------

updateControls();
void renderList();
registerSW({ immediate: true });
