// SampleForge Audio Engine and UI Interaction

var AC = null, buf = null;
var cuts = [];        // sorted [0..1] divider positions (not including 0)
var settings = [];    // [{detune,rate,vol}] per slice, length = numSlices()
var sel = -1;
var tracks = [];      // [{si, clips:[{start,dur}], mute, solo}]
var mixVols = {};     // {si: 0..1.5}
var nSteps = 16, bpm = 90, swingPct = 0;
var playing = false, curStep = 0, nextTime = 0;
var ticker = null;
var pitchFixed = false;
var COLORS = ['#ff3b69', '#9d4edd', '#00b4d8', '#06d6a0', '#ffd166', '#ff9f43', '#a29bfe'];
function col(i) { return COLORS[i % COLORS.length]; }

// ── WebAssembly Pitch Shifting Module ──────────────────────────────────────────
var pitchWasm = initPitchWasm();

function initPitchWasm() {
  if (!window.WebAssembly) return null;
  try {
    var b64 = 'AGFzbQEAAAABFwNgAABgAX8Bf2ALf39/f39/fX19fX0AAwQDAAECBQMBAAEGBwF/AUGACAsHLwQGbWVtb3J5AgAFcmVzZXQAAAVhbGxvYwABEnJlbmRlcl9maXhlZF9waXRjaAACCpIFAwcAQYAIJAALUAEEfyMAQQdqQXhxIQEgASAAakEHakF4cSECPwBBgIAEbCEDIAIgA0sEQCACIANrQf//A2pBgIAEbiEEIARAAEF/RgRAQQAPCwsgAiQAIAELtgQEB38JfQF/AX1BACELAkADQCALIARODQEgAiALQQJ0akMAAAAAOAIAIAMgC0ECdGpDAAAAADgCACALQQFqIQsMAAsLIABFIAJFciADRXIgAUECSCAEQQBMciAFQQBMcnIEQA8LIAhDbxKDOl8gCUNvEoM6X3IEQA8LIAVBLW0hDCAMQcAASARAQcAAIQwLIAVBCm0hDSANIAxBA2xIBEAgDEEDbCENCyAHIRIgEiABQQJrsl4EQCABQQJrsiESCyAGQwAAAABdBEBDAAAAACEGCyASIAZfBEAPC0EAIQ4CQANAIA4gBE4NASAGIA6yIAiUkiETQQAhDwJAA0AgDyANTg0BIA4gD2ogBE4NASAPsiANQQFrspUhFCAUQwAAAD9dBH0gFEMAAABAlAVDAACAPyAUk0MAAABAlAshFSAVQwAAAABeBEAgEyAPsiAJlJIhFiAWIAZdIBYgEmByDQIgFqghECAWIBCykyEXIAAgEEECdGoqAgAhGCAAIBBBAWpBAnRqKgIAIRkgGCAZIBiTIBeUkiEaIA4gD2ohESACIBFBAnRqIRsgGyAbKgIAIBogFZQgCpSSOAIAIAMgEUECdGohGyAbIBsqAgAgFZI4AgALIA9BAWohDwwACwsgDiAMaiEODAALC0EAIQsCQANAIAsgBE4NASADIAtBAnRqIRsgGyoCACEcIBxDF7fROF4EQCACIAtBAnRqIRsgGyAbKgIAIByVOAIACyALQQFqIQsMAAsLCw==';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new WebAssembly.Instance(new WebAssembly.Module(bytes), {}).exports;
  } catch(e) {
    console.warn('Pitch WASM unavailable; using JS fallback.', e);
    return null;
  }
}

// ── Util ──────────────────────────────────────────────────────────────────────
function numSlices() { return cuts.length + 1; }

function ensure() {
  if (!AC) {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    
    // DAW Master Bus (FL/Logic style)
    AC.mainOut = AC.createGain();
    AC.mainOut.connect(AC.destination);
    
    // Reverb Send
    AC.reverbBus = AC.createConvolver();
    var len = AC.sampleRate * 2.5;
    var ir = AC.createBuffer(2, len, AC.sampleRate);
    for(var i=0; i<len; i++) {
      ir.getChannelData(0)[i] = (Math.random()*2-1)*Math.pow(1 - i/len, 3);
      ir.getChannelData(1)[i] = (Math.random()*2-1)*Math.pow(1 - i/len, 3);
    }
    AC.reverbBus.buffer = ir;
    AC.reverbGain = AC.createGain();
    AC.reverbGain.gain.value = 0.15;
    AC.reverbBus.connect(AC.reverbGain);
    AC.reverbGain.connect(AC.mainOut);
    
    // Delay Send
    AC.delayBus = AC.createDelay();
    AC.delayBus.delayTime.value = 0.33;
    var fb = AC.createGain(); fb.gain.value = 0.35;
    AC.delayBus.connect(fb); fb.connect(AC.delayBus);
    AC.delayGain = AC.createGain();
    AC.delayGain.gain.value = 0;
    AC.delayBus.connect(AC.delayGain);
    AC.delayGain.connect(AC.mainOut);
  }
  if (AC.state === 'suspended') AC.resume();
}

function bounds(i) {
  var d = buf.duration;
  var s = (i === 0) ? 0 : cuts[i - 1] * d;
  var e = (i >= cuts.length) ? d : cuts[i] * d;
  return { s: s, dur: Math.max(0.001, e - s) };
}

function syncSettings() {
  var n = numSlices();
  while (settings.length < n) settings.push({ detune: 0, rate: 1, vol: 1 });
  settings.length = n;
}

// ── Tab switch ────────────────────────────────────────────────────────────────
function sw(t) {
  document.querySelectorAll('.tab').forEach(function(el) {
    el.classList.toggle('active', el.dataset.t === t);
  });
  document.querySelectorAll('.pane').forEach(function(el) {
    el.classList.toggle('active', el.id === t);
  });
  if (t === 'sequence') renderSeq();
  if (t === 'mix')      renderMix();
}

// ── File loading ──────────────────────────────────────────────────────────────
function onDrop(e) {
  e.preventDefault();
  document.getElementById('dz').classList.remove('over');
  loadFile(e.dataTransfer.files[0]);
}

async function loadFile(f) {
  if (!f) return;
  ensure();
  // textContent used for user-supplied filename — XSS safe
  document.getElementById('dztxt').textContent = 'Loading ' + f.name + '...';
  buf = await AC.decodeAudioData(await f.arrayBuffer());
  document.getElementById('dztxt').textContent =
    f.name + '  —  ' + buf.duration.toFixed(2) + 's  ·  ' + (buf.sampleRate / 1000).toFixed(1) + 'kHz';
  cuts = []; settings = []; sel = 0;
  syncSettings();
  drawWave();
  renderBar();
  document.getElementById('ctl').style.display = 'flex';
  document.getElementById('chopplay').style.display = 'flex';
  stopChopPlay(true);
  selectSlice(0);
}

// ── Waveform ──────────────────────────────────────────────────────────────────
function drawWave() {
  var cv = document.getElementById('wave');
  if (!cv) return;
  var W = cv.parentElement.clientWidth;
  cv.width = W;
  var H = 160;
  var cx = cv.getContext('2d');
  cx.fillStyle = '#0a0a14';
  cx.fillRect(0, 0, W, H);
  if (!buf) return;

  var d = buf.getChannelData(0);
  var step = Math.ceil(d.length / W);

  // shade slice regions
  for (var i = 0; i < numSlices(); i++) {
    var b = bounds(i);
    var x0 = Math.round((b.s / buf.duration) * W);
    var x1 = Math.round(((b.s + b.dur) / buf.duration) * W);
    cx.fillStyle = (i === sel) ? 'rgba(255, 59, 105, 0.12)' : 'rgba(255,255,255,.01)';
    cx.fillRect(x0, 0, x1 - x0, H);
  }

  // waveform bars
  cx.strokeStyle = 'rgba(157, 78, 221, 0.85)';
  cx.lineWidth = 1;
  cx.beginPath();
  for (var x = 0; x < W; x++) {
    var mn = 1, mx = -1;
    for (var j = 0; j < step; j++) {
      var v = d[x * step + j] || 0;
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    cx.moveTo(x + .5, ((1 - mn) / 2) * H);
    cx.lineTo(x + .5, ((1 - mx) / 2) * H);
  }
  cx.stroke();

  // center line
  cx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
  cx.lineWidth = 1;
  cx.beginPath();
  cx.moveTo(0, H / 2);
  cx.lineTo(W, H / 2);
  cx.stroke();

  // cut lines + labels (all text is hardcoded "S" + integer — no user input)
  cx.font = '9px "JetBrains Mono", monospace';
  cx.fillStyle = '#00b4d8';
  cx.fillText('S1', 4, 12);

  cuts.forEach(function(pt, ci) {
    var x = Math.round(pt * W);
    cx.strokeStyle = '#00b4d8';
    cx.lineWidth = 1.5;
    cx.beginPath();
    cx.moveTo(x, 0);
    cx.lineTo(x, H);
    cx.stroke();
    cx.fillStyle = '#00b4d8';
    cx.fillText('S' + (ci + 2), x + 4, 12);
  });

  // playhead
  if (chopPlayPos > 0 || chopPlaying) {
    var px = Math.round(chopPlayPos * W);
    cx.save();
    cx.globalAlpha = 0.95;
    cx.strokeStyle = '#ffffff';
    cx.lineWidth = 2;
    cx.beginPath();
    cx.moveTo(px, 0);
    cx.lineTo(px, H);
    cx.stroke();
    cx.fillStyle = '#ffffff';
    cx.beginPath();
    cx.moveTo(px - 5, 0);
    cx.lineTo(px + 5, 0);
    cx.lineTo(px, 9);
    cx.closePath();
    cx.fill();
    cx.restore();
  }
}

// ── Cuts ──────────────────────────────────────────────────────────────────────
var waveSeeking = false, waveSeekMoved = false, waveSeekStartX = 0, suppressWaveClick = false;

function wavePoint(e) {
  var cv = document.getElementById('wave');
  var r = cv.getBoundingClientRect();
  return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
}

function wavePointerDown(e) {
  if (!buf || e.button !== 0) return;
  waveSeeking = true;
  waveSeekMoved = false;
  waveSeekStartX = e.clientX;
  e.currentTarget.setPointerCapture(e.pointerId);
}

function wavePointerMove(e) {
  if (!waveSeeking) return;
  if (!waveSeekMoved && Math.abs(e.clientX - waveSeekStartX) < 4) return;
  waveSeekMoved = true;
  suppressWaveClick = true;
  seekChop(wavePoint(e));
  e.preventDefault();
}

function wavePointerUp(e) {
  if (!waveSeeking) return;
  if (waveSeekMoved) {
    suppressWaveClick = true;
    seekChop(wavePoint(e));
    e.preventDefault();
  }
  waveSeeking = false;
  try { e.currentTarget.releasePointerCapture(e.pointerId); } catch(err) {}
}

function addCut(e) {
  if (suppressWaveClick) { suppressWaveClick = false; return; }
  if (!buf) return;
  var pt = wavePoint(e);
  if (pt <= 0.005 || pt >= 0.995) return;
  cuts.push(pt);
  cuts.sort(function(a, b) { return a - b; });
  syncSettings();
  drawWave();
  renderBar();
}

function rmCut(e) {
  e.preventDefault();
  if (!buf || cuts.length === 0) return;
  var cv = document.getElementById('wave');
  var pt = wavePoint(e);
  var W = cv.width;
  var best = -1, bestD = 15 / W;
  cuts.forEach(function(c, i) {
    var d = Math.abs(c - pt);
    if (d < bestD) { bestD = d; best = i; }
  });
  if (best < 0) return;
  cuts.splice(best, 1);
  syncSettings();
  if (sel >= numSlices()) sel = numSlices() - 1;
  drawWave();
  renderBar();
  selectSlice(sel);
}

function clearSlices() {
  cuts = [];
  settings = [{ detune: 0, rate: 1, vol: 1 }];
  sel = 0;
  drawWave();
  renderBar();
  selectSlice(0);
}

function autoChop() {
  if (!buf) return;
  var d = buf.getChannelData(0);
  var fs = Math.floor(buf.sampleRate * 0.04);
  var E = [];
  for (var i = 0; i < d.length - fs; i += fs) {
    var e = 0;
    for (var j = 0; j < fs; j++) e += d[i + j] * d[i + j];
    E.push(e / fs);
  }
  var mean = E.reduce(function(a, b) { return a + b; }, 0) / E.length;
  var thresh = mean * 3;
  cuts = [];
  var last = -8;
  E.forEach(function(e, i) {
    if (e > thresh && i - last > 5) {
      var pt = (i * fs) / d.length;
      if (pt > 0.02 && pt < 0.97) { cuts.push(pt); last = i; }
    }
  });
  cuts = cuts.slice(0, 15);
  syncSettings();
  drawWave();
  renderBar();
  selectSlice(0);
}

// ── Slice bar (DOM-built, no innerHTML for dynamic content) ───────────────────
function renderBar() {
  var bar = document.getElementById('sbar');
  while (bar.firstChild) bar.removeChild(bar.firstChild);

  if (!buf) {
    var hint = document.createElement('span');
    hint.style.cssText = 'color:#555;font-size:10px';
    hint.textContent = 'Load audio then click waveform to add slice points';
    bar.appendChild(hint);
    return;
  }

  var n = numSlices();
  for (var i = 0; i < n; i++) {
    (function(idx) {
      var chip = document.createElement('div');
      chip.className = 'chip' + (idx === sel ? ' sel' : '');
      chip.dataset.idx = idx;
      chip.style.color = col(idx);

      var lbl = document.createElement('span');
      lbl.textContent = 'S' + (idx + 1) + ' ' + bounds(idx).dur.toFixed(2) + 's';
      chip.appendChild(lbl);

      if (idx > 0) {
        var x = document.createElement('span');
        x.className = 'chip-x';
        x.textContent = '×';
        x.addEventListener('click', function(e) {
          e.stopPropagation();
          cuts.splice(idx - 1, 1);
          syncSettings();
          if (sel >= numSlices()) sel = numSlices() - 1;
          drawWave(); renderBar(); selectSlice(sel);
        });
        chip.appendChild(x);
      }

      chip.addEventListener('click', function() {
        selectSlice(idx);
        preview(idx);
      });

      bar.appendChild(chip);
    })(i);
  }
}

// ── Slice controls ────────────────────────────────────────────────────────────
function selectSlice(i) {
  sel = i;
  syncSettings();
  renderBar();
  var s = settings[i];
  var lbl = document.getElementById('ctllabel');
  lbl.textContent = 'S' + (i + 1);
  lbl.style.color = col(i);
  document.getElementById('sl-pitch').value = s.detune;
  document.getElementById('vp').textContent = (s.detune > 0 ? '+' : '') + (s.detune / 100).toFixed(1) + 'st';
  document.getElementById('sl-speed').value = Math.round(s.rate * 100);
  document.getElementById('vs').textContent = s.rate.toFixed(2) + 'x';
  document.getElementById('sl-vol').value = Math.round(s.vol * 100);
  document.getElementById('vv').textContent = Math.round(s.vol * 100) + '%';
  if (chopPlaying) applyLiveControls();
}

function updatePitchModeButton() {
  var btn = document.getElementById('pitchmodebtn');
  if (!btn) return;
  btn.textContent = pitchFixed ? 'FIX SPEED ON' : 'FIX SPEED OFF';
  btn.classList.toggle('on', pitchFixed);
}

function togglePitchMode() {
  setPitchMode(!pitchFixed);
}

function setPitchMode(on) {
  if (chopPlaying) chopOffset = currentChopPos();
  pitchFixed = !!on;
  updatePitchModeButton();
  if (chopPlaying) startChopPlay();
  if (prevIdx >= 0) preview(prevIdx);
  applyLiveControls();
}

function setPitch(v) {
  if (sel < 0) return;
  syncSettings();
  settings[sel].detune = v;
  document.getElementById('vp').textContent = (v > 0 ? '+' : '') + (v / 100).toFixed(1) + 'st';
  if (pitchFixed) refreshFixedPitchPlayback();
  applyLiveControls();
}
function setSpeed(v) {
  if (sel < 0) return;
  syncSettings();
  settings[sel].rate = v / 100;
  document.getElementById('vs').textContent = (v / 100).toFixed(2) + 'x';
  if (pitchFixed) refreshFixedPitchPlayback();
  applyLiveControls();
}
function setVol(v) {
  if (sel < 0) return;
  syncSettings();
  settings[sel].vol = v / 100;
  document.getElementById('vv').textContent = v + '%';
  applyLiveControls();
}

// ── Preview ───────────────────────────────────────────────────────────────────
var prevSrc = null, prevGain = null, prevIdx = -1, prevVoice = null, liveVoices = [];

function forgetVoice(voice) {
  var i = liveVoices.indexOf(voice);
  if (i >= 0) liveVoices.splice(i, 1);
}

function finishVoice(voice) {
  if (!voice || voice.finished) return;
  voice.finished = true;
  forgetVoice(voice);
  if (voice.timer) { clearTimeout(voice.timer); voice.timer = null; }
  try { if (voice.gain) voice.gain.disconnect(); } catch(e) {}
  if (voice.done) voice.done();
}

function stopVoice(voice) {
  if (!voice) return;
  voice.finished = true;
  if (voice.timer) { clearTimeout(voice.timer); voice.timer = null; }
  if (voice.src) { try { voice.src.onended = null; voice.src.stop(); } catch(e) {} }
  (voice.grains || []).forEach(function(gr) {
    try { gr.src.onended = null; gr.src.stop(); } catch(e) {}
    try { gr.gain.disconnect(); } catch(err) {}
  });
  forgetVoice(voice);
  try { if (voice.gain) voice.gain.disconnect(); } catch(err2) {}
}

function rememberVoice(si, src, gain, done, volScale) {
  var voice = { si: si, src: src, gain: gain, done: done, volScale: volScale === undefined ? 1 : volScale };
  liveVoices.push(voice);
  src.onended = function() { finishVoice(voice); };
  return voice;
}

function applyVoiceControls(voice, st) {
  if (voice.granular) {
    if (AC.currentTime >= voice.anchorTime) {
      voice.anchorPos = voiceCurrentPos(voice);
      voice.anchorTime = AC.currentTime;
    }
    voice.rate = st.rate;
  } else if (voice.src && !voice.rendered) {
    applyParam(voice.src.detune, st.detune);
    applyParam(voice.src.playbackRate, st.rate);
  }
  if (voice.gain) applyParam(voice.gain.gain, st.vol * voice.volScale);
}

function preview(i) {
  if (!buf || i < 0 || i >= numSlices()) return;
  ensure();
  if (prevVoice) stopVoice(prevVoice);
  prevSrc = null;
  prevGain = null;
  var b = bounds(i);
  prevVoice = playSliceVoice(i, AC.currentTime, b.s, b.dur, AC.destination, 1, function() {
    prevSrc = null;
    prevGain = null;
    prevIdx = -1;
    prevVoice = null;
  });
  prevSrc = prevVoice.src || null;
  prevGain = prevVoice.gain || null;
  prevIdx = i;
}

// ── Full-sample chop player ───────────────────────────────────────────────────
var chopSrc = null, chopGain = null, chopTimer = null, chopPlaying = false, chopOffset = 0, chopStart = 0, chopRaf = null, chopPlayPos = 0, chopRate = 1, chopGrainNextTime = 0;
var chopGrains = [];

function controlSettings() {
  syncSettings();
  return settings[sel >= 0 ? sel : 0] || { detune: 0, rate: 1, vol: 1 };
}

function applyParam(param, value) {
  if (!param) return;
  try {
    param.cancelScheduledValues(AC.currentTime);
    param.setValueAtTime(value, AC.currentTime);
  } catch(e) {
    param.value = value;
  }
}

function renderFixedPitchBuffer(ctx, si, startSec, durSec) {
  if (!pitchWasm || !buf || !ctx) return null;
  var st = settings[si] || { detune: 0, rate: 1, vol: 1 };
  var speed = Math.max(0.01, st.rate);
  var ratio = Math.max(0.05, pitchRatio(st));
  var sr = buf.sampleRate;
  var startSample = Math.max(0, startSec * sr);
  var endSample = Math.min(buf.length - 1, (startSec + durSec) * sr);
  var outLen = Math.max(1, Math.ceil((durSec / speed) * sr));
  var rendered = ctx.createBuffer(buf.numberOfChannels, outLen, sr);

  for (var ch = 0; ch < buf.numberOfChannels; ch++) {
    var input = buf.getChannelData(ch);
    pitchWasm.reset();
    var inPtr = pitchWasm.alloc(input.length * 4);
    var outPtr = pitchWasm.alloc(outLen * 4);
    var normPtr = pitchWasm.alloc(outLen * 4);
    if (!inPtr || !outPtr || !normPtr) return null;
    
    // Always get buffer view AFTER allocations to prevent detachment if memory grew
    var mem = pitchWasm.memory.buffer;
    new Float32Array(mem, inPtr, input.length).set(input);
    pitchWasm.render_fixed_pitch(inPtr, input.length, outPtr, normPtr, outLen, sr, startSample, endSample, speed, ratio, 1);
    
    // Read view fresh
    var outMem = pitchWasm.memory.buffer;
    rendered.copyToChannel(new Float32Array(outMem, outPtr, outLen), ch);
  }

  return rendered;
}

function refreshFixedPitchPlayback() {
  if (chopPlaying) {
    chopOffset = currentChopPos();
    startChopPlay();
  }
  if (prevIdx >= 0) preview(prevIdx);
}

var GRAIN_HOP = 0.025, GRAIN_DUR = 0.085, GRAIN_LOOKAHEAD = 0.14;

function pitchRatio(st) {
  return Math.pow(2, st.detune / 1200);
}

function effectiveRate(st) {
  return Math.max(0.01, pitchFixed ? st.rate : st.rate * pitchRatio(st));
}

function voiceCurrentPos(voice) {
  if (!voice || !AC) return 0;
  return Math.min(voice.end, voice.anchorPos + Math.max(0, AC.currentTime - voice.anchorTime) * voice.rate);
}

function removeGrain(list, grain) {
  var i = list.indexOf(grain);
  if (i >= 0) list.splice(i, 1);
}

function setEnvelope(param, value, start, dur) {
  var fade = Math.min(0.012, dur / 3);
  try {
    param.setValueAtTime(0, start);
    param.linearRampToValueAtTime(value, start + fade);
    param.setValueAtTime(value, Math.max(start + fade, start + dur - fade));
    param.linearRampToValueAtTime(0, start + dur);
  } catch(e) {
    param.value = value;
  }
}

function scheduleGrain(voice, at, sourcePos, st) {
  var ratio = Math.max(0.05, pitchRatio(st));
  var sourceDur = Math.min(GRAIN_DUR * ratio, voice.end - sourcePos, buf.duration - sourcePos);
  if (sourceDur <= 0.002) return 0;
  var outDur = sourceDur / ratio;
  var src = AC.createBufferSource();
  var g = AC.createGain();
  var grain = { src: src, gain: g };
  voice.grains.push(grain);
  src.buffer = buf;
  src.playbackRate.value = ratio;
  setEnvelope(g.gain, 1, at, outDur);
  src.connect(g);
  g.connect(voice.gain);
  src.onended = function() {
    removeGrain(voice.grains, grain);
    try { g.disconnect(); } catch(e) {}
  };
  src.start(at, sourcePos, sourceDur);
  try { src.stop(at + outDur + 0.03); } catch(e2) {}
  return outDur;
}

function scheduleGranularVoice(voice) {
  if (!voice || voice.finished) return;
  var now = AC.currentTime;
  var limit = now + GRAIN_LOOKAHEAD;
  var lastDur = GRAIN_DUR;
  while (voice.nextTime < limit) {
    var st = settings[voice.si] || { detune: 0, rate: 1, vol: 1 };
    voice.rate = st.rate;
    var sourcePos = voice.anchorPos + Math.max(0, voice.nextTime - voice.anchorTime) * voice.rate;
    if (sourcePos >= voice.end) {
      voice.timer = setTimeout(function() { finishVoice(voice); }, Math.max(120, (voice.nextTime - now + lastDur + 0.04) * 1000));
      return;
    }
    lastDur = scheduleGrain(voice, voice.nextTime, sourcePos, st) || lastDur;
    voice.nextTime += GRAIN_HOP;
  }
  voice.timer = setTimeout(function() { scheduleGranularVoice(voice); }, GRAIN_HOP * 500);
}

function playSliceVoice(si, when, start, dur, destination, volScale, done) {
  var st = settings[si] || { detune: 0, rate: 1, vol: 1 };
  var g = AC.createGain();
  g.gain.value = st.vol * (volScale === undefined ? 1 : volScale);
  
  if (destination === AC.destination && AC.mainOut) {
    g.connect(AC.mainOut);
    g.connect(AC.reverbBus);
    g.connect(AC.delayBus);
  } else {
    g.connect(destination);
  }

  if (!pitchFixed) {
    var src = AC.createBufferSource();
    src.buffer = buf;
    src.detune.value = st.detune;
    src.playbackRate.value = st.rate;
    src.connect(g);
    src.start(when, start, dur);
    return rememberVoice(si, src, g, done, volScale);
  }

  var rendered = renderFixedPitchBuffer(AC, si, start, dur);
  if (rendered) {
    var wasmSrc = AC.createBufferSource();
    wasmSrc.buffer = rendered;
    wasmSrc.connect(g);
    wasmSrc.start(when);
    var wasmVoice = rememberVoice(si, wasmSrc, g, done, volScale);
    wasmVoice.rendered = true;
    return wasmVoice;
  }

  var voice = {
    si: si,
    gain: g,
    done: done,
    volScale: volScale === undefined ? 1 : volScale,
    granular: true,
    grains: [],
    start: start,
    end: start + dur,
    anchorPos: start,
    anchorTime: when,
    nextTime: when,
    rate: st.rate
  };
  liveVoices.push(voice);
  scheduleGranularVoice(voice);
  return voice;
}

function currentChopPos() {
  if (!buf) return 0;
  var pos = chopOffset;
  if (chopPlaying && AC) pos += Math.max(0, AC.currentTime - chopStart) * chopRate;
  return Math.max(0, Math.min(pos, buf.duration));
}

function applyLiveControls() {
  var st = controlSettings();
  liveVoices.slice().forEach(function(voice) {
    if (voice.si === sel) applyVoiceControls(voice, st);
  });
  if (chopPlaying) {
    chopOffset = currentChopPos();
    chopStart = AC.currentTime;
  }
  chopRate = effectiveRate(st);
  if (chopSrc && !pitchFixed) {
    applyParam(chopSrc.detune, st.detune);
    applyParam(chopSrc.playbackRate, st.rate);
  }
  if (chopGain) applyParam(chopGain.gain, st.vol);
}

function toggleChopPlay() {
  if (!buf) return;
  ensure();
  chopPlaying ? stopChopPlay() : startChopPlay();
}

function cleanupChopPlayback() {
  if (chopTimer) { clearTimeout(chopTimer); chopTimer = null; }
  if (chopSrc) { try { chopSrc.onended = null; chopSrc.stop(); } catch(e) {} chopSrc = null; }
  chopGrains.forEach(function(gr) {
    try { gr.src.onended = null; gr.src.stop(); } catch(e2) {}
    try { gr.gain.disconnect(); } catch(e3) {}
  });
  chopGrains = [];
  if (chopGain) { try { chopGain.disconnect(); } catch(e4) {} chopGain = null; }
}

function scheduleChopGrains() {
  if (!chopPlaying || !pitchFixed || !buf) return;
  var now = AC.currentTime;
  var limit = now + GRAIN_LOOKAHEAD;
  if (chopGrainNextTime < now) chopGrainNextTime = now;
  while (chopGrainNextTime < limit) {
    var st = controlSettings();
    chopRate = effectiveRate(st);
    var sourcePos = chopOffset + Math.max(0, chopGrainNextTime - chopStart) * chopRate;
    if (sourcePos >= buf.duration) {
      stopChopPlay(true);
      return;
    }
    scheduleGrain({ gain: chopGain, grains: chopGrains, end: buf.duration }, chopGrainNextTime, sourcePos, st);
    chopGrainNextTime += GRAIN_HOP;
  }
  chopTimer = setTimeout(scheduleChopGrains, GRAIN_HOP * 500);
}

function startChopPlay() {
  if (chopOffset >= buf.duration) chopOffset = 0;
  cleanupChopPlayback();
  if (chopRaf) { cancelAnimationFrame(chopRaf); chopRaf = null; }
  var st = controlSettings();
  chopRate = effectiveRate(st);
  chopGain = AC.createGain();
  chopGain.gain.value = st.vol;
  chopGain.connect(AC.destination);
  chopStart = AC.currentTime;
  chopPlaying = true;

  if (pitchFixed) {
    var rendered = renderFixedPitchBuffer(AC, sel >= 0 ? sel : 0, chopOffset, buf.duration - chopOffset);
    if (rendered) {
      chopSrc = AC.createBufferSource();
      chopSrc.buffer = rendered;
      chopSrc.connect(chopGain);
      chopSrc.start(0);
      chopSrc.onended = function() {
        if (chopPlaying) stopChopPlay(true);
      };
    } else {
      chopGrainNextTime = AC.currentTime;
      scheduleChopGrains();
    }
    var gbtn = document.getElementById('chopplaybtn');
    gbtn.textContent = '⏸ PAUSE';
    gbtn.classList.add('on');
    chopRafLoop();
    return;
  }

  chopSrc = AC.createBufferSource();
  chopSrc.buffer = buf;
  chopSrc.detune.value = st.detune;
  chopSrc.playbackRate.value = st.rate;
  chopSrc.connect(chopGain);
  chopSrc.start(0, chopOffset);
  chopSrc.onended = function() {
    if (chopPlaying) stopChopPlay(true);
  };
  var btn = document.getElementById('chopplaybtn');
  btn.textContent = '⏸ PAUSE';
  btn.classList.add('on');
  chopRafLoop();
}

function stopChopPlay(reset) {
  var nextOffset = reset ? 0 : currentChopPos();
  cleanupChopPlayback();
  chopOffset = nextOffset;
  if (reset) chopPlayPos = 0;
  chopPlaying = false;
  if (chopRaf) { cancelAnimationFrame(chopRaf); chopRaf = null; }
  var btn = document.getElementById('chopplaybtn');
  if (btn) { btn.textContent = '▶ PLAY'; btn.classList.remove('on'); }
  updateChopUI(chopOffset);
  drawWave();
}

function chopRafLoop() {
  if (!chopPlaying) return;
  var pos = currentChopPos();
  updateChopUI(pos);
  drawWave();
  chopRaf = requestAnimationFrame(chopRafLoop);
}

function seekChop(posNorm) {
  if (!buf) return;
  ensure();
  chopOffset = Math.max(0, Math.min(posNorm, 1)) * buf.duration;
  updateChopUI(chopOffset);
  drawWave();
  if (chopPlaying) startChopPlay();
}

function updateChopUI(pos) {
  var el = document.getElementById('choptimedisp');
  var seek = document.getElementById('chopseek');
  if (!buf) {
    if (el) el.textContent = '0.00 / 0.00s';
    if (seek) seek.value = 0;
    chopPlayPos = 0;
    return;
  }
  var clamped = Math.max(0, Math.min(pos || 0, buf.duration));
  chopPlayPos = buf.duration ? clamped / buf.duration : 0;
  if (el) el.textContent = clamped.toFixed(2) + ' / ' + buf.duration.toFixed(2) + 's';
  if (seek) seek.value = Math.round(chopPlayPos * 1000);
}

// ── Send to sequencer ─────────────────────────────────────────────────────────
function toSeq() {
  if (sel < 0) return;
  addTrack(sel);
  sw('sequence');
}

// ── Timeline (DOM-built) ──────────────────────────────────────────────────────
var clipDrag = null;

function clipLenSteps(si) {
  if (!buf) return 1;
  return Math.max(1, Math.min(nSteps, Math.ceil(bounds(si).dur / spd())));
}

function ensureTrackClips(tr) {
  if (!tr.clips) {
    tr.clips = [];
    if (tr.steps) {
      tr.steps.forEach(function(on, step) {
        if (on) tr.clips.push({ start: step, dur: clipLenSteps(tr.si) });
      });
    }
    delete tr.steps;
  }
  return tr.clips;
}

function clampClipStart(start, dur) {
  return Math.max(0, Math.min(nSteps - 1, start));
}

function nextClipStart(tr) {
  var clips = ensureTrackClips(tr).filter(function(c) { return c.start < nSteps; });
  if (clips.length === 0) return 0;
  var lastEnd = clips.reduce(function(m, c) { return Math.max(m, c.start + (c.dur || 1)); }, 0);
  if (lastEnd < nSteps) return lastEnd;
  for (var i = 0; i < nSteps; i++) {
    if (!clips.find(function(c) { return c.start === i; })) return i;
  }
  return 0;
}

function positionClip(el, clip) {
  var dur = Math.max(1, clip.dur || 1);
  var visibleDur = Math.max(1, Math.min(dur, nSteps - clip.start));
  el.style.left = (clip.start / nSteps * 100) + '%';
  el.style.width = (visibleDur / nSteps * 100) + '%';
}

function renderSeq() {
  tracks.forEach(ensureTrackClips);

  // timeline ruler
  var sn = document.getElementById('snums');
  sn.style.gridTemplateColumns = 'repeat(' + nSteps + ',1fr)';
  while (sn.firstChild) sn.removeChild(sn.firstChild);
  for (var i = 0; i < nSteps; i++) {
    var span = document.createElement('span');
    span.className = 'sn' + (i % 4 === 0 ? ' b' : '');
    span.textContent = i % 4 === 0 ? String(i + 1) : '·';
    sn.appendChild(span);
  }

  // slice bank
  var bank = document.getElementById('sbank');
  while (bank.firstChild) bank.removeChild(bank.firstChild);
  if (!buf || numSlices() === 0) {
    var msg = document.createElement('span');
    msg.style.cssText = 'color:#555;font-size:10px';
    msg.textContent = 'No slices';
    bank.appendChild(msg);
  } else {
    for (var si = 0; si < numSlices(); si++) {
      (function(sliceIdx) {
        var chip = document.createElement('div');
        chip.className = 'chip';
        chip.style.borderColor = col(sliceIdx);
        chip.style.color = col(sliceIdx);
        chip.style.marginBottom = '3px';
        chip.textContent = 'S' + (sliceIdx + 1) + ' ' + bounds(sliceIdx).dur.toFixed(2) + 's +';
        chip.addEventListener('click', function() { addTrack(sliceIdx); });
        bank.appendChild(chip);
      })(si);
    }
  }

  // timeline lanes
  var rowsEl = document.getElementById('rows');
  while (rowsEl.firstChild) rowsEl.removeChild(rowsEl.firstChild);

  if (tracks.length === 0) {
    var hint = document.createElement('span');
    hint.style.cssText = 'color:#555;font-size:10px';
    hint.textContent = 'Add slices above, then click the timeline to place clips';
    rowsEl.appendChild(hint);
    return;
  }

  tracks.forEach(function(tr, ti) {
    var clips = ensureTrackClips(tr);
    var row = document.createElement('div');
    row.className = 'seq-row';

    var lbl = document.createElement('span');
    lbl.className = 'row-label';
    lbl.style.color = col(tr.si);
    lbl.textContent = 'S' + (tr.si + 1);
    row.appendChild(lbl);

    var lane = document.createElement('div');
    lane.className = 'timeline-lane';
    lane.style.gridTemplateColumns = 'repeat(' + nSteps + ',1fr)';
    lane.id = 'lane' + ti;

    for (var step = 0; step < nSteps; step++) {
      (function(stepIdx, trackIdx) {
        var cell = document.createElement('div');
        cell.className = 'tcell' + (stepIdx % 4 === 0 ? ' beat' : '');
        cell.id = 'tc' + trackIdx + '_' + stepIdx;
        cell.addEventListener('click', function(e) {
          if (e.target !== cell) return;
          addTimelineClip(trackIdx, stepIdx);
        });
        lane.appendChild(cell);
      })(step, ti);
    }

    clips.forEach(function(clip, ci) {
      if (clip.start >= nSteps) return;
      var c = document.createElement('div');
      c.className = 'clip';
      c.style.background = col(tr.si);
      c.style.borderColor = col(tr.si);
      c.style.opacity = tr.mute ? '0.35' : '0.88';
      c.style.color = '#fff';
      c.textContent = 'S' + (tr.si + 1);
      c.title = 'Drag to move. Right-click to delete.';
      positionClip(c, clip);
      c.addEventListener('pointerdown', function(e) { clipPointerDown(e, ti, ci); });
      c.addEventListener('pointermove', clipPointerMove);
      c.addEventListener('pointerup', clipPointerUp);
      c.addEventListener('pointercancel', clipPointerUp);
      c.addEventListener('contextmenu', function(e) {
        e.preventDefault();
        deleteTimelineClip(ti, ci);
      });
      lane.appendChild(c);
    });

    row.appendChild(lane);

    var mBtn = document.createElement('button');
    mBtn.className = 'cbtn' + (tr.mute ? ' m on' : ' m');
    mBtn.textContent = 'M';
    mBtn.addEventListener('click', function() { toggleMute(ti); });
    row.appendChild(mBtn);

    var sBtn = document.createElement('button');
    sBtn.className = 'cbtn' + (tr.solo ? ' s on' : ' s');
    sBtn.textContent = 'S';
    sBtn.addEventListener('click', function() { toggleSolo(ti); });
    row.appendChild(sBtn);

    // Edit: re-assign which slice this track plays
    var edit = document.createElement('select');
    edit.className = 'rowsel';
    edit.title = 'Edit — change source slice';
    for (var es = 0; es < numSlices(); es++) {
      var opt = document.createElement('option');
      opt.value = es;
      opt.textContent = 'S' + (es + 1);
      if (es === tr.si) opt.selected = true;
      edit.appendChild(opt);
    }
    edit.addEventListener('change', function() { changeTrackSlice(ti, +this.value); });
    row.appendChild(edit);

    // Duplicate: copy this track with its clips
    var dupBtn = document.createElement('button');
    dupBtn.className = 'cbtn dup';
    dupBtn.textContent = '⧉';
    dupBtn.title = 'Duplicate track';
    dupBtn.addEventListener('click', function() { duplicateTrack(ti); });
    row.appendChild(dupBtn);

    // Delete: remove this track
    var delBtn = document.createElement('button');
    delBtn.className = 'cbtn del';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete track';
    delBtn.addEventListener('click', function() { deleteTrack(ti); });
    row.appendChild(delBtn);

    rowsEl.appendChild(row);
  });
}

function addTrack(si) {
  var tr = tracks.find(function(t) { return t.si === si; });
  if (!tr) {
    tr = { si: si, clips: [], mute: false, solo: false };
    tracks.push(tr);
  }
  addTimelineClip(tracks.indexOf(tr), nextClipStart(tr), true);
  renderSeq();
}

function addTimelineClip(ti, start, skipRender) {
  var tr = tracks[ti];
  if (!tr) return;
  var dur = clipLenSteps(tr.si);
  ensureTrackClips(tr).push({ start: clampClipStart(start, dur), dur: dur });
  if (!skipRender) renderSeq();
}

function deleteTimelineClip(ti, ci) {
  var tr = tracks[ti];
  if (!tr) return;
  ensureTrackClips(tr).splice(ci, 1);
  renderSeq();
}

function clipPointerDown(e, ti, ci) {
  var tr = tracks[ti];
  if (!tr) return;
  var clip = ensureTrackClips(tr)[ci];
  if (!clip) return;
  clipDrag = {
    ti: ti,
    ci: ci,
    startX: e.clientX,
    origStart: clip.start,
    lane: document.getElementById('lane' + ti),
    el: e.currentTarget
  };
  e.currentTarget.setPointerCapture(e.pointerId);
  e.stopPropagation();
  e.preventDefault();
}

// Throttled UI positions during dragging
function clipPointerMove(e) {
  if (!clipDrag) return;
  var tr = tracks[clipDrag.ti];
  var clip = tr && ensureTrackClips(tr)[clipDrag.ci];
  if (!clip || !clipDrag.lane) return;
  var r = clipDrag.lane.getBoundingClientRect();
  var stepDelta = Math.round(((e.clientX - clipDrag.startX) / r.width) * nSteps);
  clip.start = clampClipStart(clipDrag.origStart + stepDelta, clip.dur);
  positionClip(clipDrag.el, clip);
  e.preventDefault();
}

function clipPointerUp(e) {
  if (!clipDrag) return;
  try { e.currentTarget.releasePointerCapture(e.pointerId); } catch(err) {}
  clipDrag = null;
  renderSeq();
}

function toggleMute(ti) { tracks[ti].mute = !tracks[ti].mute; renderSeq(); }
function toggleSolo(ti) { tracks[ti].solo = !tracks[ti].solo; renderSeq(); }

function changeTrackSlice(ti, si) {
  var tr = tracks[ti];
  if (!tr || si < 0 || si >= numSlices()) return;
  tr.si = si;
  renderSeq();
}

function duplicateTrack(ti) {
  var tr = tracks[ti];
  if (!tr) return;
  var copy = {
    si: tr.si,
    clips: ensureTrackClips(tr).map(function(c) { return { start: c.start, dur: c.dur }; }),
    mute: tr.mute,
    solo: tr.solo
  };
  tracks.splice(ti + 1, 0, copy);
  renderSeq();
}

function deleteTrack(ti) {
  if (ti < 0 || ti >= tracks.length) return;
  tracks.splice(ti, 1);
  renderSeq();
}

function setSteps(n) {
  nSteps = n;
  document.getElementById('s16btn').classList.toggle('on', n === 16);
  document.getElementById('s32btn').classList.toggle('on', n === 32);
  renderSeq();
}

// ── Playback ──────────────────────────────────────────────────────────────────
function spd() { return 60 / bpm / 4; }
function swOff(step) { return (step % 2 === 1) ? (swingPct / 100) * spd() * 0.5 : 0; }

function togglePlay() {
  ensure();
  if (playing) { stop(); return; }
  playing = true; curStep = 0; nextTime = AC.currentTime + 0.05;
  document.getElementById('playbtn').textContent = 'PAUSE';
  document.getElementById('playbtn').classList.add('on');
  ticker = setInterval(sched, 20);
  rafHL();
}

function stop() {
  playing = false;
  clearInterval(ticker);
  document.getElementById('playbtn').textContent = 'PLAY';
  document.getElementById('playbtn').classList.remove('on');
  document.querySelectorAll('.tcell.cur').forEach(function(b) { b.classList.remove('cur'); });
  var pd = document.getElementById('posdisp');
  if (pd) { pd.textContent = '1.1'; pd.classList.remove('active'); }
  
  // Truncate all running preview voices on stop
  liveVoices.slice().forEach(stopVoice);
  liveVoices = [];
}

function sched() {
  if (!AC) return;
  
  // Resync to prevent overlapping audio explosion when tab recovers from sleep
  if (nextTime < AC.currentTime) {
    nextTime = AC.currentTime;
  }
  
  while (nextTime < AC.currentTime + 0.12) {
    fire(curStep, nextTime);
    advance();
  }
}

function fire(step, t) {
  if (!buf) return;
  var hasSolo = tracks.some(function(tr) { return tr.solo; });
  tracks.forEach(function(tr) {
    var clip = ensureTrackClips(tr).find(function(c) { return c.start === step % nSteps; });
    if (!clip) return;
    if (tr.mute) return;
    if (hasSolo && !tr.solo) return;
    var b = bounds(tr.si);
    var mv = mixVols[tr.si] !== undefined ? mixVols[tr.si] : 1;
    playSliceVoice(tr.si, t, b.s, b.dur, AC.destination, mv);
  });
}

function advance() {
  // Correctly oscillate swing offset back and forth to keep solid tempo grids (prevents cumulative drift)
  var swingVal = (swingPct / 100) * spd() * 0.5;
  var offset = (curStep % 2 === 0) ? swingVal : -swingVal;
  nextTime += spd() + offset;
  curStep = (curStep + 1) % nSteps;
}

var lastStep = -1;
function rafHL() {
  if (!playing) return;
  var step = (curStep - 1 + nSteps) % nSteps;
  if (step !== lastStep) {
    document.querySelectorAll('.tcell.cur').forEach(function(b) { b.classList.remove('cur'); });
    tracks.forEach(function(_, ti) {
      var b = document.getElementById('tc' + ti + '_' + step);
      if (b) b.classList.add('cur');
    });
    lastStep = step;
    var pd = document.getElementById('posdisp');
    if (pd) {
      pd.textContent = (Math.floor(step / 4) + 1) + '.' + (step % 4 + 1);
      pd.classList.add('active');
    }
  }
  requestAnimationFrame(rafHL);
}

// ── Mixer (DOM-built) ─────────────────────────────────────────────────────────
function renderMix() {
  var el = document.getElementById('chs');
  while (el.firstChild) el.removeChild(el.firstChild);

  if (tracks.length === 0) {
    var msg = document.createElement('span');
    msg.style.cssText = 'color:#555;padding:20px;font-size:10px';
    msg.textContent = 'Add slices to sequencer first';
    el.appendChild(msg);
    return;
  }

  tracks.forEach(function(tr, ti) {
    var v = Math.round((mixVols[tr.si] !== undefined ? mixVols[tr.si] : 1) * 100);
    var ch = document.createElement('div');
    ch.className = 'ch';

    var nm = document.createElement('div');
    nm.className = 'ch-name';
    nm.style.color = col(tr.si);
    nm.textContent = 'S' + (tr.si + 1);
    ch.appendChild(nm);

    var fw = document.createElement('div');
    fw.className = 'fwrap';

    var fv = document.createElement('span');
    fv.className = 'fval';
    fv.style.color = col(tr.si);
    fv.id = 'mv' + tr.si;
    fv.textContent = String(v);
    fw.appendChild(fv);

    var fd = document.createElement('input');
    fd.type = 'range';
    fd.className = 'fd';
    fd.min = '0'; fd.max = '150'; fd.value = String(v);
    fd.style.accentColor = col(tr.si);
    fd.addEventListener('input', (function(si, valEl) {
      return function() {
        mixVols[si] = +this.value / 100;
        valEl.textContent = this.value;
      };
    })(tr.si, fv));
    fw.appendChild(fd);
    ch.appendChild(fw);

    var btns = document.createElement('div');
    btns.className = 'chbtns';

    var mBtn = document.createElement('button');
    mBtn.className = 'cbtn' + (tr.mute ? ' m on' : ' m');
    mBtn.textContent = 'M';
    mBtn.addEventListener('click', function() { tracks[ti].mute = !tracks[ti].mute; renderMix(); });
    btns.appendChild(mBtn);

    var sBtn = document.createElement('button');
    sBtn.className = 'cbtn' + (tr.solo ? ' s on' : ' s');
    sBtn.textContent = 'S';
    sBtn.addEventListener('click', function() { tracks[ti].solo = !tracks[ti].solo; renderMix(); });
    btns.appendChild(sBtn);
    ch.appendChild(btns);

    el.appendChild(ch);
  });

  // Master strip
  var mst = document.createElement('div');
  mst.className = 'ch mst';
  var mstNm = document.createElement('div');
  mstNm.className = 'ch-name';
  mstNm.style.color = '#ffd166';
  mstNm.textContent = 'MST';
  mst.appendChild(mstNm);
  var mfw = document.createElement('div');
  mfw.className = 'fwrap';
  var mfv = document.createElement('span');
  mfv.className = 'fval';
  mfv.style.color = '#ffd166';
  mfv.textContent = AC && AC.mainOut ? Math.round(AC.mainOut.gain.value * 100) : '100';
  mfw.appendChild(mfv);
  var mfd = document.createElement('input');
  mfd.type = 'range'; mfd.className = 'fd'; mfd.min = '0'; mfd.max = '150'; mfd.value = mfv.textContent;
  mfd.style.accentColor = '#ffd166';
  mfd.addEventListener('input', function() { mfv.textContent = this.value; if(AC && AC.mainOut) AC.mainOut.gain.value = +this.value/100; });
  mfw.appendChild(mfd);
  mst.appendChild(mfw);
  el.appendChild(mst);

  // Reverb strip
  var rvb = document.createElement('div');
  rvb.className = 'ch mst';
  var rNm = document.createElement('div');
  rNm.className = 'ch-name'; rNm.style.color = '#06d6a0'; rNm.textContent = 'RVB';
  rvb.appendChild(rNm);
  var rfw = document.createElement('div'); rfw.className = 'fwrap';
  var rfv = document.createElement('span'); rfv.className = 'fval'; rfv.style.color = '#06d6a0'; 
  rfv.textContent = AC && AC.reverbGain ? Math.round(AC.reverbGain.gain.value * 100) : '15';
  rfw.appendChild(rfv);
  var rfd = document.createElement('input'); rfd.type = 'range'; rfd.className = 'fd'; rfd.min = '0'; rfd.max = '100'; rfd.value = rfv.textContent;
  rfd.style.accentColor = '#06d6a0';
  rfd.addEventListener('input', function() { rfv.textContent = this.value; if(AC && AC.reverbGain) AC.reverbGain.gain.value = +this.value/100; });
  rfw.appendChild(rfd); rvb.appendChild(rfw); el.appendChild(rvb);

  // Delay strip
  var dly = document.createElement('div');
  dly.className = 'ch mst';
  var dNm = document.createElement('div');
  dNm.className = 'ch-name'; dNm.style.color = '#00b4d8'; dNm.textContent = 'DLY';
  dly.appendChild(dNm);
  var dfw = document.createElement('div'); dfw.className = 'fwrap';
  var dfv = document.createElement('span'); dfv.className = 'fval'; dfv.style.color = '#00b4d8';
  dfv.textContent = AC && AC.delayGain ? Math.round(AC.delayGain.gain.value * 100) : '0';
  dfw.appendChild(dfv);
  var dfd = document.createElement('input'); dfd.type = 'range'; dfd.className = 'fd'; dfd.min = '0'; dfd.max = '100'; dfd.value = dfv.textContent;
  dfd.style.accentColor = '#00b4d8';
  dfd.addEventListener('input', function() { dfv.textContent = this.value; if(AC && AC.delayGain) AC.delayGain.gain.value = +this.value/100; });
  dfw.appendChild(dfd); dly.appendChild(dfw); el.appendChild(dly);
}

// ── Export ────────────────────────────────────────────────────────────────────
function scheduleExportSlice(ctx, dest, si, at, b, volScale) {
  var s = settings[si] || { detune: 0, rate: 1, vol: 1 };
  var vol = s.vol * (volScale === undefined ? 1 : volScale);
  
  var g = ctx.createGain();
  g.gain.value = vol;
  
  // Connect to ctx effects paths if they exist
  if (ctx.mainOut && ctx.reverbBus && ctx.delayBus) {
    g.connect(ctx.mainOut);
    g.connect(ctx.reverbBus);
    g.connect(ctx.delayBus);
  } else {
    g.connect(dest);
  }

  if (!pitchFixed) {
    var src = ctx.createBufferSource();
    src.buffer = buf;
    src.detune.value = s.detune;
    src.playbackRate.value = s.rate;
    src.connect(g);
    src.start(at, b.s, b.dur);
    return;
  }

  var rendered = renderFixedPitchBuffer(ctx, si, b.s, b.dur);
  if (rendered) {
    var wsrc = ctx.createBufferSource();
    wsrc.buffer = rendered;
    wsrc.connect(g);
    wsrc.start(at);
    return;
  }

  var ratio = Math.max(0.05, pitchRatio(s));
  var end = b.s + b.dur;
  for (var t = at; ; t += GRAIN_HOP) {
    var sourcePos = b.s + Math.max(0, t - at) * s.rate;
    if (sourcePos >= end) break;
    var sourceDur = Math.min(GRAIN_DUR * ratio, end - sourcePos, buf.duration - sourcePos);
    if (sourceDur <= 0.002) break;
    var outDur = sourceDur / ratio;
    var eg = ctx.createGain();
    var srcG = ctx.createBufferSource();
    srcG.buffer = buf;
    srcG.playbackRate.value = ratio;
    setEnvelope(eg.gain, 1, t, outDur);
    srcG.connect(eg);
    eg.connect(g); // Connect output of granular envelope to slice gain node (proper volume scaling)
    srcG.start(t, sourcePos, sourceDur);
  }
}

async function exportMix() {
  if (!buf || tracks.length === 0) {
    document.getElementById('exstatus').textContent = 'Nothing to export.';
    return;
  }
  var st = document.getElementById('exstatus');
  st.textContent = 'Rendering 4 bars...';
  st.classList.add('working');
  var bars = 4;
  var total = spd() * nSteps * bars;
  
  // Create OfflineContext with matching samplerate
  var off = new OfflineAudioContext(2, Math.ceil(total * buf.sampleRate), buf.sampleRate);
  
  // Setup Reverb & Delay nodes offline to match the active project configuration
  off.mainOut = off.createGain();
  off.mainOut.gain.value = AC && AC.mainOut ? AC.mainOut.gain.value : 1.0;
  off.mainOut.connect(off.destination);
  
  if (AC && AC.reverbBus && AC.reverbBus.buffer) {
    off.reverbBus = off.createConvolver();
    off.reverbBus.buffer = AC.reverbBus.buffer;
    off.reverbGain = off.createGain();
    off.reverbGain.gain.value = AC.reverbGain.gain.value;
    off.reverbBus.connect(off.reverbGain);
    off.reverbGain.connect(off.mainOut);
  }
  
  if (AC && AC.delayBus) {
    off.delayBus = off.createDelay();
    off.delayBus.delayTime.value = 0.33;
    var fb = off.createGain(); fb.gain.value = 0.35;
    off.delayBus.connect(fb); fb.connect(off.delayBus);
    off.delayGain = off.createGain();
    off.delayGain.gain.value = AC.delayGain.gain.value;
    off.delayBus.connect(off.delayGain);
    off.delayGain.connect(off.mainOut);
  }
  
  for (var step = 0; step < nSteps * bars; step++) {
    var t = step * spd() + (step > 0 ? swOff(step) : 0);
    (function(st, ti) {
      tracks.forEach(function(tr) {
        if (!ensureTrackClips(tr).find(function(c) { return c.start === st % nSteps; }) || tr.mute) return;
        var b = bounds(tr.si);
        scheduleExportSlice(off, off.destination, tr.si, ti, b, mixVols[tr.si] !== undefined ? mixVols[tr.si] : 1);
      });
    })(step, t);
  }
  var rendered = await off.startRendering();
  dl(toWav(rendered), 'sampleforge_beat.wav');
  st.classList.remove('working');
  st.textContent = 'Exported sampleforge_beat.wav (with reverb/delay FX)';
}

async function exportPack() {
  if (!buf || numSlices() < 2) {
    document.getElementById('exstatus').textContent = 'Add slice points first.';
    return;
  }
  var stEl = document.getElementById('exstatus');
  stEl.textContent = 'Exporting slices...';
  stEl.classList.add('working');
  for (var i = 0; i < numSlices(); i++) {
    var b = bounds(i);
    var len = Math.ceil(b.dur * buf.sampleRate);
    var off = new OfflineAudioContext(buf.numberOfChannels, len, buf.sampleRate);
    var src = off.createBufferSource();
    src.buffer = buf; src.connect(off.destination); src.start(0, b.s, b.dur);
    var r = await off.startRendering();
    dl(toWav(r), 'S' + (i + 1) + '.wav');
    await new Promise(function(res) { setTimeout(res, 80); });
  }
  stEl.classList.remove('working');
  stEl.textContent = 'Exported ' + numSlices() + ' slices';
}

function dl(ab, name) {
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ab], { type: 'audio/wav' }));
  a.download = name;
  a.click();
}

function toWav(b) {
  var nc = b.numberOfChannels, sr = b.sampleRate, len = b.length;
  var dv = new DataView(new ArrayBuffer(44 + len * nc * 2));
  function s4(o, s) { for (var i = 0; i < 4; i++) dv.setUint8(o + i, s.charCodeAt(i)); }
  s4(0,'RIFF'); dv.setUint32(4, 36 + len*nc*2, true); s4(8,'WAVE');
  s4(12,'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, nc, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr*nc*2, true);
  dv.setUint16(32, nc*2, true); dv.setUint16(34, 16, true);
  s4(36,'data'); dv.setUint32(40, len*nc*2, true);
  var o = 44;
  for (var i = 0; i < len; i++) {
    for (var ch = 0; ch < nc; ch++) {
      var v = Math.max(-1, Math.min(1, b.getChannelData(ch)[i]));
      dv.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7FFF, true);
      o += 2;
    }
  }
  return dv.buffer;
}

window.addEventListener('resize', function() { if (buf) drawWave(); });
drawWave();

// ── DAW Integration: Web MIDI API ─────────────────────────────────────────────
if (navigator.requestMIDIAccess) {
  navigator.requestMIDIAccess().then(function(midi) {
    midi.inputs.forEach(function(input) {
      input.onmidimessage = function(msg) {
        if (!msg || !msg.data || msg.data.length < 3) return;
        var status = msg.data[0];
        var note = msg.data[1];
        var velocity = msg.data[2];
        
        // Note On status is 0x90 to 0x9F (channels 1-16)
        if ((status & 0xf0) === 0x90 && velocity > 0) {
          // Map MIDI note 36 (C2) to slice 0, 37 to slice 1, etc.
          var sIdx = note - 36;
          if (sIdx >= 0 && sIdx < numSlices()) {
            selectSlice(sIdx);
            preview(sIdx);
          }
        }
      };
    });
    console.log("DAW MIDI Controller Support Enabled");
  }).catch(function(err) {
    console.warn("MIDI access request rejected:", err);
  });
}

// ── Attach dynamic handlers for DOM controls ──────────────────────────────────
document.addEventListener('DOMContentLoaded', function() {
  document.getElementById('bpm').addEventListener('input', function() {
    bpm = +this.value;
  });
  document.getElementById('swingr').addEventListener('input', function() {
    swingPct = +this.value;
    document.getElementById('swingv').textContent = this.value + '%';
  });
});

// Expose event listener bridges to global window scope for inline HTML declarations
window.sw = sw;
window.onDrop = onDrop;
window.loadFile = loadFile;
window.addCut = addCut;
window.wavePointerDown = wavePointerDown;
window.wavePointerMove = wavePointerMove;
window.wavePointerUp = wavePointerUp;
window.rmCut = rmCut;
window.clearSlices = clearSlices;
window.autoChop = autoChop;
window.togglePitchMode = togglePitchMode;
window.preview = preview;
window.toSeq = toSeq;
window.setPitch = setPitch;
window.setSpeed = setSpeed;
window.setVol = setVol;
window.togglePlay = togglePlay;
window.stop = stop;
window.toggleChopPlay = toggleChopPlay;
window.seekChop = seekChop;
window.setSteps = setSteps;
window.exportMix = exportMix;
window.exportPack = exportPack;
window.sel = function() { return sel; };
