/**
 * Web Audio API procedural stereo music synthesizer for InmoReel Studio (100% static).
 *
 * Generates the exact same 5 warm royalty-free real estate moods as backend/music_engine.py,
 * directly inside the browser (preview playback + offline buffer rendering for video export).
 */
(function () {
  "use strict";

  const SAMPLE_RATE = 44100;

  const PRESETS = {
    luxury: {
      bpm: 104,
      chords: [[53, 57, 60, 64, 67], [52, 55, 59, 62, 67], [50, 53, 57, 60, 64], [48, 52, 55, 59, 64]],
      bass: [41, 40, 38, 36],
      warmth: 1250,
      kick: true,
      hat: true,
      arp: false,
      rhodes: true,
      kickGain: 0.30,
    },
    sunset: {
      bpm: 92,
      chords: [[55, 59, 62, 66, 69], [52, 55, 59, 62, 66], [48, 52, 55, 59, 62], [50, 54, 57, 62, 66]],
      bass: [43, 40, 36, 38],
      warmth: 1450,
      kick: true,
      hat: false,
      arp: true,
      rhodes: false,
      kickGain: 0.20,
    },
    minimal: {
      bpm: 86,
      chords: [[57, 60, 64, 67, 71], [53, 57, 60, 64, 69], [55, 59, 62, 65, 69], [52, 55, 59, 62, 67]],
      bass: [45, 41, 43, 40],
      warmth: 980,
      kick: true,
      hat: true,
      arp: false,
      rhodes: true,
      kickGain: 0.22,
    },
    coastal: {
      bpm: 110,
      chords: [[48, 55, 60, 64, 67], [55, 59, 62, 67, 71], [57, 60, 64, 67, 72], [53, 57, 60, 65, 69]],
      bass: [36, 43, 45, 41],
      warmth: 1850,
      kick: true,
      hat: true,
      arp: true,
      rhodes: true,
      kickGain: 0.24,
    },
    cinematic: {
      bpm: 78,
      chords: [[50, 57, 62, 65, 69], [46, 53, 58, 62, 65], [48, 55, 60, 64, 67], [45, 52, 57, 60, 64]],
      bass: [38, 34, 36, 33],
      warmth: 1600,
      kick: false,
      hat: false,
      arp: false,
      rhodes: false,
      kickGain: 0.0,
    },
  };

  function midiToHz(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  function pickMusicForFilter(filterId) {
    const map = {
      original: "luxury",
      luminoso: "coastal",
      calido: "sunset",
      nitido: "luxury",
      moderno_frio: "minimal",
      atardecer: "sunset",
      lujo_oscuro: "cinematic",
    };
    return map[filterId] || "luxury";
  }

  /**
   * Render a stereo AudioBuffer of `durationS` seconds using OfflineAudioContext.
   */
  async function renderTrackBuffer(trackId, durationS = 24) {
    const p = PRESETS[trackId] || PRESETS.luxury;
    const totalFrames = Math.ceil(durationS * SAMPLE_RATE);
    const ctx = new OfflineAudioContext(2, totalFrames, SAMPLE_RATE);

    // Master warm lowpass + gentle soft-clip gain
    const masterLP = ctx.createBiquadFilter();
    masterLP.type = "lowpass";
    masterLP.frequency.value = trackId === "minimal" ? 4800 : 6800;
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, 0);
    masterGain.gain.linearRampToValueAtTime(0.75, Math.min(0.45, durationS * 0.2));
    masterGain.gain.setValueAtTime(0.75, Math.max(0.5, durationS - 1.4));
    masterGain.gain.linearRampToValueAtTime(0.0001, durationS);

    masterLP.connect(masterGain);
    masterGain.connect(ctx.destination);

    const beatS = 60 / p.bpm;
    const barS = beatS * 4;

    // Noise buffer for delicate shaker hats
    const hatBuf = ctx.createBuffer(1, Math.floor(SAMPLE_RATE * 0.06), SAMPLE_RATE);
    const hatData = hatBuf.getChannelData(0);
    for (let i = 0; i < hatData.length; i++) {
      hatData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (SAMPLE_RATE * 0.014));
    }

    let barIdx = 0;
    for (let pos = 0; pos < durationS; pos += barS, barIdx++) {
      const chord = p.chords[barIdx % p.chords.length];
      const padFilter = ctx.createBiquadFilter();
      padFilter.type = "lowpass";
      padFilter.frequency.value = p.warmth;
      const padGain = ctx.createGain();
      const peak = trackId === "cinematic" ? 0.14 : 0.095;
      padGain.gain.setValueAtTime(0.0001, pos);
      padGain.gain.linearRampToValueAtTime(peak, pos + Math.min(0.6, barS * 0.28));
      padGain.gain.setValueAtTime(peak, pos + barS * 0.72);
      padGain.gain.linearRampToValueAtTime(0.0001, pos + barS + 0.35);
      padFilter.connect(padGain);
      padGain.connect(masterLP);

      chord.forEach((m, ni) => {
        const osc = ctx.createOscillator();
        osc.type = ni % 2 === 0 ? "triangle" : "sine";
        osc.frequency.value = midiToHz(m);
        osc.detune.value = (ni - 2) * 5;
        osc.connect(padFilter);
        osc.start(pos);
        osc.stop(pos + barS + 0.4);
      });

      // Sub bass
      const bassOsc = ctx.createOscillator();
      bassOsc.type = "sine";
      bassOsc.frequency.value = midiToHz(p.bass[barIdx % p.bass.length]);
      const bassGain = ctx.createGain();
      bassGain.gain.setValueAtTime(0.0001, pos);
      bassGain.gain.linearRampToValueAtTime(0.18, pos + 0.08);
      bassGain.gain.exponentialRampToValueAtTime(0.001, pos + barS);
      bassOsc.connect(bassGain);
      bassGain.connect(masterLP);
      bassOsc.start(pos);
      bassOsc.stop(pos + barS + 0.05);

      // Soft Rhodes stabs
      if (p.rhodes) {
        const hits = trackId === "luxury" || trackId === "coastal" ? [0, 1.5, 2.75] : [0, 2.5];
        hits.forEach((hb) => {
          const hs = pos + hb * beatS;
          if (hs >= durationS) return;
          chord.slice(1).forEach((m, ni) => {
            const ns = hs + ni * 0.016;
            const osc = ctx.createOscillator();
            osc.type = "sine";
            osc.frequency.value = midiToHz(trackId === "minimal" && ni === 2 ? m + 12 : m);
            const g = ctx.createGain();
            g.gain.setValueAtTime(0.0001, ns);
            g.gain.linearRampToValueAtTime(0.048, ns + 0.012);
            g.gain.exponentialRampToValueAtTime(0.0008, ns + beatS * 1.35);
            osc.connect(g);
            g.connect(masterLP);
            osc.start(ns);
            osc.stop(ns + beatS * 1.4);
          });
        });
      }

      // Gentle melodic arpeggio
      if (p.arp) {
        const step = beatS * 0.5;
        for (let si = 0; si < 8; si++) {
          const ns = pos + si * step;
          if (ns >= durationS) break;
          const m = chord[(si * 2) % chord.length] + 12;
          const osc = ctx.createOscillator();
          osc.type = "triangle";
          osc.frequency.value = midiToHz(m);
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, ns);
          g.gain.linearRampToValueAtTime(0.032, ns + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0008, ns + step * 1.8);
          osc.connect(g);
          g.connect(masterLP);
          osc.start(ns);
          osc.stop(ns + step * 1.9);
        }
      }
    }

    // Soft pulse kick
    if (p.kick) {
      const step = trackId === "luxury" || trackId === "coastal" ? beatS : beatS * 2;
      for (let t = 0; t < durationS; t += step) {
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.setValueAtTime(125, t);
        osc.frequency.exponentialRampToValueAtTime(46, t + 0.14);
        const g = ctx.createGain();
        g.gain.setValueAtTime(p.kickGain, t);
        g.gain.exponentialRampToValueAtTime(0.0008, t + 0.26);
        osc.connect(g);
        g.connect(masterLP);
        osc.start(t);
        osc.stop(t + 0.28);
      }
    }

    // Delicate shaker hats
    if (p.hat) {
      const step = beatS * 0.5;
      let idx = 0;
      for (let t = step; t < durationS; t += step, idx++) {
        if (idx % 2 !== 0 && trackId !== "coastal") continue;
        const src = ctx.createBufferSource();
        src.buffer = hatBuf;
        const hp = ctx.createBiquadFilter();
        hp.type = "highpass";
        hp.frequency.value = 6200;
        const g = ctx.createGain();
        g.gain.value = idx % 2 === 0 ? 0.025 : 0.014;
        src.connect(hp);
        hp.connect(g);
        g.connect(masterLP);
        src.start(t);
      }
    }

    return ctx.startRendering();
  }

  let _activeCtx = null;
  let _activeSrc = null;
  let _activeGain = null;
  let _activeId = null;

  function stopPreview() {
    if (_activeSrc) {
      try { _activeSrc.stop(); } catch (_) {}
      _activeSrc = null;
    }
    _activeId = null;
  }

  async function togglePreview(trackId, volume = 0.78, onEnd) {
    if (_activeId === trackId) {
      stopPreview();
      return false;
    }
    stopPreview();
    if (!_activeCtx) {
      _activeCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (_activeCtx.state === "suspended") await _activeCtx.resume();
    const buf = await renderTrackBuffer(trackId, 16);
    const src = _activeCtx.createBufferSource();
    src.buffer = buf;
    const gain = _activeCtx.createGain();
    gain.gain.value = volume;
    src.connect(gain);
    gain.connect(_activeCtx.destination);
    src.onended = () => {
      if (_activeSrc === src) {
        _activeSrc = null;
        _activeId = null;
        if (onEnd) onEnd();
      }
    };
    _activeSrc = src;
    _activeGain = gain;
    _activeId = trackId;
    src.start(0);
    return true;
  }

  function setPreviewVolume(v) {
    if (_activeGain) _activeGain.gain.value = v;
  }

  window.BrowserMusic = {
    renderTrackBuffer,
    pickMusicForFilter,
    togglePreview,
    stopPreview,
    setPreviewVolume,
    isPlaying: (id) => _activeId === id,
  };
})();
