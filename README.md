# 🎹 SampleForge

SampleForge is a state-of-the-art, hardware-style audio sampler and step sequencer running entirely in your browser using the HTML5 Web Audio API, Canvas rendering, and WebAssembly-powered pitch-shifting. It offers an FL Studio-style interface for chop manipulation, pattern sequencing, mixing, and audio export.

---

## 🚀 Features

- **Dynamic Slicing (Chop)**: Drag & drop audio loops, add cuts manually on the visual waveform canvas, or use the **Auto-Chop** transient detection.
- **Pitch-Speed Decoupling**: Powered by an embedded WebAssembly DSP pitch-shifter compiled from WebAssembly Text (`pitch_wat.wat`).
- **Precision Arranger (Sequence)**: Step sequencer with support for custom grid lengths (16 or 32 steps) and a natural swing offset.
- **Mix Console**: Control individual track gain, mute/solo states, and send buses for Master Output, Reverb, and Delay.
- **High-Quality Export**: Render your arranged 4-bar loop into a stereo `.wav` file (with active reverb/delay tail routing) or export your slices as a dry WAV sample pack.

---

## 🛠️ Tech Stack & Architecture

- **Core**: Vanilla HTML5, Canvas rendering, and JavaScript modules.
- **Audio Engine**: Web Audio API (AudioContext, ConvolverNode, DelayNode, GainNode, OfflineAudioContext).
- **DSP Engine**: WebAssembly module (`pitch_wasm.wasm`) written in WAT for sub-millisecond pitch shifting performance.
- **Styling**: Modern dark glassmorphic design system using the `Space Grotesk` typography and high-end hardware mixer faders.
- **Build System**: Vite (fast, zero-config production compiler).

---

## 💻 Running Locally

### Prerequisites
Make sure you have [Node.js](https://nodejs.org) installed on your system.

### 1. Install Dependencies
```bash
npm install
```

### 2. Run the Development Server
```bash
npm run dev
```
Open [http://localhost:3000](http://localhost:3000) in your browser to start slicing.

### 3. Build for Production
To generate a highly optimized static bundle for deployment (e.g. to GitHub Pages, Netlify, or Vercel):
```bash
npm run build
```
This produces a `dist/` folder containing standalone, optimized static HTML, CSS, and JS assets.

---

## 🔧 Audio Engine Improvements

We successfully audited and patched several critical bugs in the audio engine:

1. **Oscillating Swing Grid (Anti-Drift)**: Fixed the swing implementation. Instead of adding a cumulative offset that caused the master clock to drift and slow down, we oscillate the interval (+swing on even steps, -swing on odd steps) so the grid keeps a rock-solid tempo lock matching the exports.
2. **Offline Reverb/Delay Routing**: Integrated matching convolver and delay sends inside the `OfflineAudioContext`. The exported mixdown now matches live playback with reverb and delay.
3. **Background Clock Resynchronization**: Prevented audio crashes. When recovering from a sleeping background browser tab, the scheduler now checks if `nextTime` falls behind `currentTime` and immediately resynchronizes instead of dumping all skipped steps simultaneously.
4. **Instant Stop Truncation**: Clicking the STOP button now immediately terminates all running slice voice buffers, clearing out lingering audio tails.
5. **Multi-Channel MIDI Note On**: Expanded the DAW MIDI listener to support Note On triggers on all 16 MIDI channels (`0x90`-`0x9F`) and added access error logging.
