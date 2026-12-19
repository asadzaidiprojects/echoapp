'use strict';

// Echo: hold to record, let go to hear it back, tap to hear it again.
//
// Audio is captured as raw samples through Web Audio rather than
// MediaRecorder, so there are no codec differences between phones, no
// encoding delay, and playback starts the instant the button is released.

const MIN_HOLD_MS = 300;      // shorter than this counts as a tap (replay)
const MAX_RECORD_SEC = 300;   // stop on its own after 5 minutes

const btn = document.getElementById('btn');
const statusEl = document.getElementById('status');

let ctx = null;          // AudioContext
let stream = null;       // microphone MediaStream
let micSource = null;    // MediaStreamAudioSourceNode
let recorder = null;     // AudioWorkletNode
let workletLoaded = false;

let state = 'idle';      // idle | waiting | recording | playing
let pressId = 0;         // increments on each press, so stale async work can tell it's stale
let pressedAt = 0;
let chunks = [];
let recordTimer = null;
let tickTimer = null;
let lastClip = null;     // AudioBuffer of the last recording
let player = null;       // AudioBufferSourceNode currently playing
let micGranted = false;
let holding = false;     // finger (or space bar) is down
let tappedToStop = false;

function setStatus(html) { statusEl.innerHTML = html; }
function setState(s) {
  state = s;
  document.body.className = s;
  btn.textContent = { idle: 'Hold', waiting: '…', recording: 'Recording', playing: 'Playing' }[s];
}
function fmt(sec) {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}
function idleHint() {
  if (lastClip) {
    setStatus(`Last recording <strong>${fmt(lastClip.duration)}</strong><br>Tap to replay, or hold to record again.`);
  } else {
    setStatus('Hold the button and speak.<br>Let go to hear it back.');
  }
}

// ---------- audio setup ----------

async function ensureContext() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    ctx = new AC({ latencyHint: 'interactive' });
  }
  // Phones suspend the context when the app goes to the background or a call
  // comes in. Resuming has to happen inside a tap, which is where we are.
  if (ctx.state !== 'running') {
    try { await ctx.resume(); } catch (_) { /* reported by the caller */ }
  }
  if (!workletLoaded) {
    await ctx.audioWorklet.addModule('recorder-worklet.js');
    workletLoaded = true;
  }
}

function micIsLive() {
  return stream && stream.getAudioTracks().some(t => t.readyState === 'live');
}

async function ensureMic() {
  if (micIsLive() && recorder) return;
  releaseMic();
  stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      // Off: these distort the voice, and echo cancellation makes Android
      // route playback to the quiet "phone call" speaker.
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: true,
    },
  });
  micGranted = true;
  // If another app takes the microphone, drop ours and reopen on the next press.
  for (const t of stream.getAudioTracks()) {
    t.addEventListener('ended', () => { if (state !== 'recording') releaseMic(); });
  }
  micSource = ctx.createMediaStreamSource(stream);
  recorder = new AudioWorkletNode(ctx, 'recorder', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1],
  });
  recorder.port.onmessage = onRecorderMessage;
  micSource.connect(recorder);
  // Some browsers only run nodes that lead to the speakers. The recorder
  // outputs silence, so this is inaudible.
  recorder.connect(ctx.destination);
}

function releaseMic() {
  if (micSource) { try { micSource.disconnect(); } catch (_) {} }
  if (recorder) { try { recorder.disconnect(); } catch (_) {} recorder.port.onmessage = null; }
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = micSource = recorder = null;
}

// ---------- recording ----------

let onRecordingDone = null;
let doneFallback = null;

function onRecorderMessage(e) {
  if (e.data.samples) chunks.push(e.data.samples);
  if (e.data.done) recordingDone();
}

function recordingDone() {
  clearTimeout(doneFallback);
  const cb = onRecordingDone;
  onRecordingDone = null;
  if (cb) cb();
}

// Ask the audio thread to stop and hand over its last samples, then run cb.
// If it never answers (the phone suspended audio), go on with what we have.
function stopRecorder(cb) {
  clearInterval(tickTimer);
  clearTimeout(recordTimer);
  setState('waiting');
  onRecordingDone = cb;
  doneFallback = setTimeout(recordingDone, 1000);
  recorder.port.postMessage('stop');
}

// Throw away a recording in progress without waiting (app went to background).
function abortRecording() {
  clearInterval(tickTimer);
  clearTimeout(recordTimer);
  clearTimeout(doneFallback);
  onRecordingDone = null;
  if (recorder) recorder.port.postMessage('stop');
  chunks = [];
}

function startRecording() {
  chunks = [];
  pressedAt = performance.now();
  recorder.port.postMessage('start');
  setState('recording');
  setStatus('Recording <strong>0:00</strong>');
  tickTimer = setInterval(() => {
    setStatus(`Recording <strong>${fmt((performance.now() - pressedAt) / 1000)}</strong>`);
  }, 250);
  recordTimer = setTimeout(() => finishRecording(), MAX_RECORD_SEC * 1000);
}

function finishRecording() {
  if (state !== 'recording') return;
  const heldMs = performance.now() - pressedAt;
  stopRecorder(() => {
    if (heldMs < MIN_HOLD_MS) {
      // A tap, not a hold: keep the previous recording and replay it.
      chunks = [];
      if (lastClip) play(lastClip); else { setState('idle'); setStatus('Hold the button down while you speak.'); }
      return;
    }
    const length = chunks.reduce((n, c) => n + c.length, 0);
    if (length === 0) {
      setState('idle');
      setStatus('Nothing was recorded. Check the microphone isn\'t in use by another app, then try again.');
      releaseMic();
      return;
    }
    const buf = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let offset = 0;
    for (const c of chunks) { data.set(c, offset); offset += c.length; }
    chunks = [];
    lastClip = buf;
    play(buf);
  });
}

// ---------- playback ----------

function play(buf) {
  stopPlayback();
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  src.onended = () => {
    if (player !== src) return;
    player = null;
    setState('idle');
    idleHint();
  };
  player = src;
  setState('playing');
  setStatus(`Playing <strong>${fmt(buf.duration)}</strong><br>Tap to stop, or hold to record again.`);
  src.start();
}

function stopPlayback() {
  if (!player) return;
  const p = player;
  player = null;
  p.onended = null;
  try { p.stop(); } catch (_) {}
}

// ---------- button ----------

async function onPress(e) {
  e.preventDefault();
  if (state === 'waiting' || state === 'recording') return;
  try { btn.setPointerCapture(e.pointerId); } catch (_) {}

  const wasPlaying = state === 'playing';
  stopPlayback();
  const id = ++pressId;
  holding = true;
  setState('waiting');

  try {
    await ensureContext();
    const firstTime = !micGranted;
    await ensureMic();
    if (id !== pressId) return;
    if (!holding) {
      // Let go while we were getting the mic (e.g. the permission prompt).
      setState('idle');
      if (firstTime) setStatus('Microphone ready.<br>Now hold the button and speak.');
      else if (wasPlaying) idleHint();           // tap during playback = stop
      else if (lastClip) play(lastClip);         // quick tap = replay
      else idleHint();
      return;
    }
    if (wasPlaying) tappedToStop = true;
    startRecording();
  } catch (err) {
    if (id !== pressId) return;
    setState('idle');
    showError(err);
  }
}

function onRelease(e) {
  if (!holding) return;
  holding = false;
  if (state === 'recording') {
    const heldMs = performance.now() - pressedAt;
    if (tappedToStop && heldMs < MIN_HOLD_MS) {
      // A tap while it was playing just stops the playback.
      tappedToStop = false;
      stopRecorder(() => { chunks = []; setState('idle'); idleHint(); });
      return;
    }
    tappedToStop = false;
    finishRecording();
  }
}

function showError(err) {
  console.error(err);
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    setStatus('Echo needs the microphone.<br>Allow it in your browser\'s site settings, then tap again.');
  } else if (name === 'NotFoundError') {
    setStatus('No microphone found.');
  } else if (name === 'NotReadableError') {
    setStatus('The microphone is busy in another app.<br>Close it and tap again.');
  } else if (!window.isSecureContext) {
    setStatus('Echo must be opened over https:// to use the microphone.');
  } else {
    setStatus('Something went wrong starting the microphone. Tap to try again.');
  }
  releaseMic();
}

btn.addEventListener('pointerdown', onPress);
btn.addEventListener('pointerup', onRelease);
btn.addEventListener('pointercancel', onRelease);
btn.addEventListener('lostpointercapture', onRelease);
btn.addEventListener('contextmenu', e => e.preventDefault());

// Space bar works too, for desktop use.
document.addEventListener('keydown', e => {
  if (e.code === 'Space' && !e.repeat) onPress(Object.assign(e, { pointerId: undefined }));
});
document.addEventListener('keyup', e => { if (e.code === 'Space') onRelease(e); });

// Free the microphone when the app is in the background, so the phone's
// "mic in use" indicator goes away and other apps can use it.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    holding = false;
    tappedToStop = false;
    abortRecording();
    stopPlayback();
    releaseMic();
    pressId++;           // cancel a press still waiting for the mic
    setState('idle');
    idleHint();
  }
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
