#!/usr/bin/env python3
"""Quick automated verification for InmoReel Studio modules."""
from __future__ import annotations

import sys
import wave
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BASE_DIR))

from backend.ai_director import run_ai_director
from backend.depth_engine import estimate_depth
from backend.music_engine import ensure_music_library


def main() -> None:
    lib = ensure_music_library()
    assert len(lib) == 5, f"Expected 5 music tracks, got {len(lib)}"
    for tid, p in lib.items():
        with wave.open(str(p), "rb") as wf:
            assert wf.getnchannels() == 2
            assert wf.getframerate() == 44100
            assert wf.getnframes() > 44100 * 30
        print(f"[OK] Music track: {tid}")

    samples = sorted((BASE_DIR / "assets" / "samples").glob("*.jpg"))
    assert len(samples) >= 4, "Missing sample demo images"

    cache = BASE_DIR / "data" / "smoke_depth_cache"
    disp, meta = estimate_depth(samples[0], cache_dir=cache)
    assert str(disp.dtype) == "float32"
    assert disp.shape == (meta["height"], meta["width"])
    assert 0.0 <= float(disp.min()) <= float(disp.max()) <= 1.0
    print(f"[OK] Depth estimation (first run): {disp.shape} {disp.dtype}")

    disp2, _ = estimate_depth(samples[0], cache_dir=cache)
    assert str(disp2.dtype) == "float32"
    print(f"[OK] Depth estimation (cached float32): {disp2.shape} {disp2.dtype}")

    shots = [
        {"id": str(i), "original_name": p.name, "image_path": str(p), "label": "", "depth_meta": meta}
        for i, p in enumerate(samples)
    ]
    plan = run_ai_director(
        shots,
        {"title": "", "location": "Las Condes, Santiago", "price": "UF 14.900", "specs": "3 dorm · 3 baños"},
        {"provider": "none"},
    )
    assert plan["provider_used"] == "local"
    assert len(plan["shots"]) == len(samples)
    assert plan["instagram_caption"] and plan["portal_description"]
    print(f"[OK] Local AI Director: {plan['suggested_title']} | {plan['recommended_filter']} | {plan['recommended_music']}")


if __name__ == "__main__":
    main()
