"""High-quality procedural royalty-free music synthesizer & mixer for real estate reels.

Generates 5 distinct warm, stereo, pleasant background tracks (no copyright issues,
no external downloads required) plus smooth audio mixing, looping, and fade-in/out.
"""
from __future__ import annotations

import wave
from pathlib import Path
from typing import Dict, List

import av
import numpy as np
from scipy.signal import butter, sosfilt

from .config import MUSIC_DIR

SAMPLE_RATE = 44100


def _midi_to_hz(note: float) -> float:
    return 440.0 * (2.0 ** ((note - 69.0) / 12.0))


def _lowpass(signal: np.ndarray, cutoff_hz: float, order: int = 2) -> np.ndarray:
    cutoff = max(40.0, min(cutoff_hz, SAMPLE_RATE * 0.45))
    sos = butter(order, cutoff, btype="lowpass", fs=SAMPLE_RATE, output="sos")
    return sosfilt(sos, signal, axis=0)


def _highpass(signal: np.ndarray, cutoff_hz: float, order: int = 2) -> np.ndarray:
    cutoff = max(25.0, min(cutoff_hz, SAMPLE_RATE * 0.45))
    sos = butter(order, cutoff, btype="highpass", fs=SAMPLE_RATE, output="sos")
    return sosfilt(sos, signal, axis=0)


def _add_stereo_delay(sig: np.ndarray, delay_ms: float = 280.0, feedback: float = 0.28, mix: float = 0.22) -> np.ndarray:
    out = sig.copy()
    d = int(SAMPLE_RATE * delay_ms / 1000.0)
    if d <= 0 or d >= len(sig):
        return out
    d_r = int(d * 1.18)
    wet = np.zeros_like(sig)
    # Two-tap ping-pong stereo echo for lush architectural ambience
    for k in range(1, 4):
        gain = (feedback ** k)
        s_l = d * k
        s_r = d_r * k
        if s_l < len(sig):
            wet[s_l:, 0] += sig[:-s_l, 1] * gain
        if s_r < len(sig):
            wet[s_r:, 1] += sig[:-s_r, 0] * gain
    return out + wet * mix


def _soft_pad_chord(freqs: List[float], dur_s: float, warmth: float = 1100.0, detune: float = 0.0035) -> np.ndarray:
    n = int(SAMPLE_RATE * dur_s)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    # Smooth swell envelope
    atk = min(0.65, dur_s * 0.28)
    rel = min(0.9, dur_s * 0.35)
    env = np.ones(n, dtype=np.float32)
    na = max(1, int(atk * SAMPLE_RATE))
    nr = max(1, int(rel * SAMPLE_RATE))
    env[:na] = 0.5 * (1.0 - np.cos(np.linspace(0, np.pi, na, dtype=np.float32)))
    env[-nr:] = 0.5 * (1.0 + np.cos(np.linspace(0, np.pi, nr, dtype=np.float32)))

    left = np.zeros(n, dtype=np.float32)
    right = np.zeros(n, dtype=np.float32)
    for idx, f in enumerate(freqs):
        pan = (idx / max(len(freqs) - 1, 1)) * 0.6 + 0.2
        w1 = np.sin(2.0 * np.pi * f * t)
        w2 = np.sin(2.0 * np.pi * f * (1.0 + detune) * t + 0.4) * 0.55
        w3 = np.sin(2.0 * np.pi * f * (1.0 - detune) * t + 1.1) * 0.55
        h2 = np.sin(2.0 * np.pi * f * 2.0 * t) * 0.16
        voice = (w1 + w2 + w3 + h2) / 2.26
        left += voice * (1.0 - pan * 0.45)
        right += voice * (0.55 + pan * 0.45)

    stereo = np.stack([left, right], axis=1) / max(len(freqs), 1)
    stereo = _lowpass(stereo, warmth, order=2)
    return stereo * env[:, None]


def _rhodes_note(freq: float, dur_s: float, vel: float = 0.7) -> np.ndarray:
    n = int(SAMPLE_RATE * dur_s)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    env = np.exp(-t * 2.15) * (1.0 - np.exp(-t * 140.0))
    tine = np.sin(2.0 * np.pi * freq * 3.0 * t) * np.exp(-t * 16.0) * 0.18
    body = np.sin(2.0 * np.pi * freq * t) + 0.28 * np.sin(2.0 * np.pi * freq * 2.0 * t) * np.exp(-t * 4.5)
    trem = 1.0 + 0.08 * np.sin(2.0 * np.pi * 4.2 * t)
    mono = (body + tine) * env * trem * vel
    return mono


def _kick(dur_s: float = 0.26, start_hz: float = 135.0, end_hz: float = 46.0) -> np.ndarray:
    n = int(SAMPLE_RATE * dur_s)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    freq = end_hz + (start_hz - end_hz) * np.exp(-t * 28.0)
    phase = 2.0 * np.pi * np.cumsum(freq) / SAMPLE_RATE
    env = np.exp(-t * 14.0) * (1.0 - np.exp(-t * 600.0))
    return (np.sin(phase) * env).astype(np.float32)


def _soft_hat(rng: np.random.Generator, dur_s: float = 0.055) -> np.ndarray:
    n = int(SAMPLE_RATE * dur_s)
    noise = rng.standard_normal(n).astype(np.float32)
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    env = np.exp(-t * 68.0)
    sig = _highpass(noise[:, None], 6200.0)[:, 0] * env
    return sig


def _build_track(track_id: str, duration_s: float = 36.0) -> np.ndarray:
    rng = np.random.default_rng({"luxury": 101, "sunset": 202, "minimal": 303, "coastal": 404, "cinematic": 505}[track_id])
    total_n = int(SAMPLE_RATE * duration_s)
    mix = np.zeros((total_n, 2), dtype=np.float32)

    presets: Dict[str, dict] = {
        "luxury": {
            "bpm": 104,
            "chords": [[53, 57, 60, 64, 67], [52, 55, 59, 62, 67], [50, 53, 57, 60, 64], [48, 52, 55, 59, 64]],
            "bass": [41, 40, 38, 36],
            "warmth": 1250.0,
            "kick": True,
            "hat": True,
            "arp": False,
            "rhodes": True,
            "kick_gain": 0.34,
        },
        "sunset": {
            "bpm": 92,
            "chords": [[55, 59, 62, 66, 69], [52, 55, 59, 62, 66], [48, 52, 55, 59, 62], [50, 54, 57, 62, 66]],
            "bass": [43, 40, 36, 38],
            "warmth": 1450.0,
            "kick": True,
            "hat": False,
            "arp": True,
            "rhodes": False,
            "kick_gain": 0.22,
        },
        "minimal": {
            "bpm": 86,
            "chords": [[57, 60, 64, 67, 71], [53, 57, 60, 64, 69], [55, 59, 62, 65, 69], [52, 55, 59, 62, 67]],
            "bass": [45, 41, 43, 40],
            "warmth": 980.0,
            "kick": True,
            "hat": True,
            "arp": False,
            "rhodes": True,
            "kick_gain": 0.24,
        },
        "coastal": {
            "bpm": 110,
            "chords": [[48, 55, 60, 64, 67], [55, 59, 62, 67, 71], [57, 60, 64, 67, 72], [53, 57, 60, 65, 69]],
            "bass": [36, 43, 45, 41],
            "warmth": 1850.0,
            "kick": True,
            "hat": True,
            "arp": True,
            "rhodes": True,
            "kick_gain": 0.26,
        },
        "cinematic": {
            "bpm": 78,
            "chords": [[50, 57, 62, 65, 69], [46, 53, 58, 62, 65], [48, 55, 60, 64, 67], [45, 52, 57, 60, 64]],
            "bass": [38, 34, 36, 33],
            "warmth": 1600.0,
            "kick": False,
            "hat": False,
            "arp": False,
            "rhodes": False,
            "kick_gain": 0.0,
        },
    }

    p = presets[track_id]
    beat_s = 60.0 / p["bpm"]
    bar_s = beat_s * 4.0
    chords = p["chords"]
    bass_notes = p["bass"]

    # Pad chords across entire duration (overlapping smoothly)
    bar_idx = 0
    pos_s = 0.0
    while pos_s < duration_s:
        c = chords[bar_idx % len(chords)]
        pad = _soft_pad_chord([_midi_to_hz(m) for m in c], bar_s + 0.55, warmth=p["warmth"])
        start = int(pos_s * SAMPLE_RATE)
        end = min(total_n, start + len(pad))
        mix[start:end] += pad[: end - start] * (0.48 if track_id == "cinematic" else 0.30)

        # Warm sub bass sustaining gently per bar
        bf = _midi_to_hz(bass_notes[bar_idx % len(bass_notes)])
        bn = min(total_n - start, int(bar_s * SAMPLE_RATE))
        bt = np.arange(bn, dtype=np.float32) / SAMPLE_RATE
        benv = np.minimum(1.0, bt / 0.08) * np.exp(-bt * 0.55)
        bass_wave = (np.sin(2.0 * np.pi * bf * bt) + 0.25 * np.sin(4.0 * np.pi * bf * bt)) * benv * 0.22
        mix[start : start + bn, 0] += bass_wave
        mix[start : start + bn, 1] += bass_wave

        # Electric piano / Rhodes syncopated stabs
        if p["rhodes"]:
            hits = [0.0, 1.5, 2.75] if track_id in ("luxury", "coastal") else [0.0, 2.5]
            for h_beat in hits:
                hs = start + int(h_beat * beat_s * SAMPLE_RATE)
                if hs >= total_n:
                    continue
                for ni, m in enumerate(c[1:]):
                    ns = hs + ni * int(0.018 * SAMPLE_RATE)
                    if ns >= total_n:
                        continue
                    note = _rhodes_note(_midi_to_hz(m + 12 if track_id == "minimal" and ni == 2 else m), beat_s * 1.4, vel=0.14)
                    ne = min(total_n, ns + len(note))
                    pan = 0.35 + (ni / 3.0) * 0.30
                    mix[ns:ne, 0] += note[: ne - ns] * (1.0 - pan * 0.4)
                    mix[ns:ne, 1] += note[: ne - ns] * (0.6 + pan * 0.4)

        # Gentle melodic arpeggio
        if p["arp"]:
            step_s = beat_s * 0.5
            for s_i in range(8):
                ns = start + int(s_i * step_s * SAMPLE_RATE)
                if ns >= total_n:
                    continue
                m = c[(s_i * 2) % len(c)] + 12
                plk = _rhodes_note(_midi_to_hz(m), step_s * 1.9, vel=0.075)
                ne = min(total_n, ns + len(plk))
                pan = 0.25 if s_i % 2 == 0 else 0.75
                mix[ns:ne, 0] += plk[: ne - ns] * (1.0 - pan * 0.5)
                mix[ns:ne, 1] += plk[: ne - ns] * (0.5 + pan * 0.5)

        pos_s += bar_s
        bar_idx += 1

    # Soft four-on-the-floor deep-house pulse / lo-fi kick + delicate shaker hats
    if p["kick"]:
        kick_wav = _kick(0.28, 128.0 if track_id == "luxury" else 110.0, 46.0)
        beat_step = beat_s if track_id in ("luxury", "coastal") else beat_s * 2.0
        pos_s = 0.0
        while pos_s < duration_s:
            ks = int(pos_s * SAMPLE_RATE)
            ke = min(total_n, ks + len(kick_wav))
            if ke > ks:
                mix[ks:ke, 0] += kick_wav[: ke - ks] * p["kick_gain"]
                mix[ks:ke, 1] += kick_wav[: ke - ks] * p["kick_gain"]
            pos_s += beat_step

    if p["hat"]:
        hat_step = beat_s * 0.5
        idx = 0
        pos_s = hat_step
        while pos_s < duration_s:
            if idx % 2 == 0 or track_id == "coastal":
                hs = int(pos_s * SAMPLE_RATE)
                hat = _soft_hat(rng, 0.05)
                he = min(total_n, hs + len(hat))
                g = 0.032 if idx % 2 == 0 else 0.018
                mix[hs:he, 0] += hat[: he - hs] * g * (0.85 if idx % 4 == 0 else 1.0)
                mix[hs:he, 1] += hat[: he - hs] * g * (1.0 if idx % 4 == 0 else 0.85)
            pos_s += hat_step
            idx += 1

    # Lush stereo delay ambience + gentle warm mastering filter + soft limiter
    mix = _add_stereo_delay(mix, delay_ms=beat_s * 750.0, feedback=0.25, mix=0.20)
    mix = _lowpass(mix, 7800.0 if track_id != "minimal" else 5200.0, order=2)
    mix = _highpass(mix, 30.0, order=1)

    # Normalize gently with tanh soft-clip
    peak = float(np.max(np.abs(mix))) + 1e-6
    mix = np.tanh((mix / peak) * 1.15) * 0.82
    return mix.astype(np.float32)


def ensure_music_library() -> Dict[str, Path]:
    """Ensure all 5 built-in stereo tracks exist as WAV files on disk."""
    out: Dict[str, Path] = {}
    for tid in ("luxury", "sunset", "minimal", "coastal", "cinematic"):
        path = MUSIC_DIR / f"{tid}.wav"
        if not path.exists():
            audio = _build_track(tid, duration_s=42.0)
            pcm = np.clip(audio * 32767.0, -32768, 32767).astype(np.int16)
            with wave.open(str(path), "wb") as wf:
                wf.setnchannels(2)
                wf.setsampwidth(2)
                wf.setframerate(SAMPLE_RATE)
                wf.writeframes(pcm.tobytes())
        out[tid] = path
    return out


def pick_music_for_filter(filter_id: str) -> str:
    mapping = {
        "original": "luxury",
        "luminoso": "coastal",
        "calido": "sunset",
        "nitido": "luxury",
        "moderno_frio": "minimal",
        "atardecer": "sunset",
        "lujo_oscuro": "cinematic",
    }
    return mapping.get(filter_id, "luxury")


def load_audio_stereo(path: str | Path, target_duration_s: float, volume: float = 0.78) -> np.ndarray:
    """Decode any audio file (WAV/MP3/M4A/AAC/OGG) to stereo float32 shaped to target duration."""
    path = Path(path)
    container = av.open(str(path))
    resampler = av.AudioResampler(format="flt", layout="stereo", rate=SAMPLE_RATE)
    chunks: List[np.ndarray] = []
    for frame in container.decode(audio=0):
        for rf in resampler.resample(frame):
            arr = rf.to_ndarray()
            # PyAV planar flt -> (channels, samples), packed -> (1, channels*samples)
            if arr.ndim == 2 and arr.shape[0] == 2:
                chunks.append(arr.T)
            else:
                flat = arr.reshape(-1, 2)
                chunks.append(flat)
    container.close()

    if not chunks:
        return np.zeros((int(target_duration_s * SAMPLE_RATE), 2), dtype=np.float32)

    raw = np.concatenate(chunks, axis=0).astype(np.float32)
    target_n = int(round(target_duration_s * SAMPLE_RATE))
    if len(raw) < target_n:
        reps = int(np.ceil(target_n / max(len(raw), 1)))
        raw = np.tile(raw, (reps, 1))
    seg = raw[:target_n].copy()

    # Smooth fade-in (0.45s) and fade-out (1.4s)
    fi = min(int(0.45 * SAMPLE_RATE), target_n // 4)
    fo = min(int(1.4 * SAMPLE_RATE), target_n // 2)
    if fi > 0:
        seg[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)[:, None]
    if fo > 0:
        seg[-fo:] *= (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fo, dtype=np.float32))))[:, None]
    return np.clip(seg * volume, -0.95, 0.95)
