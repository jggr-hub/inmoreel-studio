"""Local monocular depth estimation using Depth Anything V2 Small (ONNX CPU).

Zero external APIs required. Includes architectural edge-preserving smoothing,
discontinuity detection, and depth-weighted saliency focus estimation.
"""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Tuple

import cv2
import numpy as np
import onnxruntime as ort

from .config import DEPTH_MODEL_PATH

_IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)

_lock = threading.Lock()
_session: ort.InferenceSession | None = None
_input_name: str | None = None


def get_session() -> Tuple[ort.InferenceSession, str]:
    global _session, _input_name
    if _session is not None and _input_name is not None:
        return _session, _input_name
    with _lock:
        if _session is not None and _input_name is not None:
            return _session, _input_name
        if not DEPTH_MODEL_PATH.exists():
            raise FileNotFoundError(
                f"Modelo de profundidad no encontrado en {DEPTH_MODEL_PATH}. "
                "Ejecuta el script de descarga o revisa README.md."
            )
        opts = ort.SessionOptions()
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        opts.intra_op_num_threads = 4
        _session = ort.InferenceSession(
            str(DEPTH_MODEL_PATH),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        _input_name = _session.get_inputs()[0].name
        return _session, _input_name


def _compute_infer_size(w: int, h: int, target_max: int = 518) -> Tuple[int, int]:
    """Preserve aspect ratio while ensuring dimensions are multiples of 14."""
    scale = target_max / max(w, h)
    nw = max(280, int(round((w * scale) / 14) * 14))
    nh = max(280, int(round((h * scale) / 14) * 14))
    # Cap total pixels for fast CPU inference
    while nw * nh > 518 * 518:
        nw = max(280, nw - 14)
        nh = max(280, nh - 14)
    return nw, nh


def _guided_filter_gray(guide: np.ndarray, src: np.ndarray, radius: int = 12, eps: float = 1e-3) -> np.ndarray:
    """Fast edge-preserving guided filter using boxFilter (no opencv-contrib needed)."""
    ksize = (2 * radius + 1, 2 * radius + 1)
    mean_i = cv2.boxFilter(guide, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(src, cv2.CV_32F, ksize)
    corr_i = cv2.boxFilter(guide * guide, cv2.CV_32F, ksize)
    corr_ip = cv2.boxFilter(guide * src, cv2.CV_32F, ksize)

    var_i = corr_i - mean_i * mean_i
    cov_ip = corr_ip - mean_i * mean_p

    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i

    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    return mean_a * guide + mean_b


def estimate_depth(
    image_path: str | Path,
    cache_dir: str | Path | None = None,
    force: bool = False,
    target_max: int = 518,
) -> Tuple[np.ndarray, dict]:
    """Return normalized disparity map float32 [0=far, 1=near] matching source size.

    Also saves a cached grayscale PNG (16-bit precision via .npy + 8-bit preview)
    and a colorized heatmap preview when cache_dir is provided.
    """
    image_path = Path(image_path)
    cache_npy = None
    cache_gray = None
    cache_color = None
    cache_meta = None
    if cache_dir is not None:
        cache_dir = Path(cache_dir)
        cache_dir.mkdir(parents=True, exist_ok=True)
        stem = image_path.stem
        cache_npy = cache_dir / f"{stem}_depth.npy"
        cache_gray = cache_dir / f"{stem}_depth.png"
        cache_color = cache_dir / f"{stem}_depth_color.jpg"
        cache_meta = cache_dir / f"{stem}_depth_meta.json"
        if not force and cache_npy.exists() and cache_gray.exists() and cache_color.exists() and cache_meta.exists():
            import json
            return np.load(cache_npy).astype(np.float32), json.loads(cache_meta.read_text(encoding="utf-8"))

    bgr = cv2.imread(str(image_path), cv2.IMREAD_COLOR)
    if bgr is None:
        raise ValueError(f"No se pudo leer la imagen: {image_path}")
    orig_h, orig_w = bgr.shape[:2]
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)

    nw, nh = _compute_infer_size(orig_w, orig_h, target_max=target_max)
    resized = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA).astype(np.float32) / 255.0
    norm = (resized - _IMAGENET_MEAN) / _IMAGENET_STD
    tensor = np.transpose(norm, (2, 0, 1))[None, ...].astype(np.float32)

    sess, inp_name = get_session()
    raw = sess.run(None, {inp_name: tensor})[0]
    raw = np.squeeze(raw).astype(np.float32)

    # Depth Anything V2 outputs relative inverse depth (higher = closer to camera).
    # Robust percentile normalization avoids outlier skew from specular reflections.
    p_lo = float(np.percentile(raw, 2.0))
    p_hi = float(np.percentile(raw, 98.5))
    denom = max(p_hi - p_lo, 1e-5)
    disp = np.clip((raw - p_lo) / denom, 0.0, 1.0)

    # Resize to a working max dim (1920) or original size for guided refinement
    disp_full = cv2.resize(disp, (orig_w, orig_h), interpolation=cv2.INTER_CUBIC)
    disp_full = np.clip(disp_full, 0.0, 1.0).astype(np.float32)

    # Architectural edge-preserving refinement: keeps straight walls/floors crisp
    # while snapping silhouettes (columns, lamps, furniture) to image edges.
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    radius = max(4, min(14, int(min(orig_w, orig_h) * 0.012)))
    refined = _guided_filter_gray(gray, disp_full, radius=radius, eps=2.5e-3)
    disp_clean = np.clip(0.65 * refined + 0.35 * disp_full, 0.0, 1.0).astype(np.float32)

    # Light bilateral smoothing suppresses micro-ripple on textured tiles/rugs
    disp_smooth = cv2.bilateralFilter(disp_clean, d=7, sigmaColor=0.06, sigmaSpace=9.0)
    disp_smooth = np.clip(disp_smooth, 0.0, 1.0).astype(np.float32)

    # Compute focus center (depth-balanced architectural sweet spot: midground + central bias)
    yy, xx = np.mgrid[0:orig_h, 0:orig_w].astype(np.float32)
    nx = (xx / max(orig_w - 1, 1)) - 0.5
    ny = (yy / max(orig_h - 1, 1)) - 0.5
    center_prior = np.exp(-((nx * nx) / 0.18 + (ny * ny) / 0.18))
    mid_depth_prior = np.exp(-(((disp_smooth - 0.45) ** 2) / 0.12))
    weights = center_prior * (0.4 + 0.6 * mid_depth_prior)
    w_sum = float(weights.sum()) + 1e-6
    focus_x = float((xx * weights).sum() / w_sum) / max(orig_w - 1, 1)
    focus_y = float((yy * weights).sum() / w_sum) / max(orig_h - 1, 1)

    # Estimate edge/depth complexity to pick optimal camera strength automatically
    gx = cv2.Sobel(disp_smooth, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(disp_smooth, cv2.CV_32F, 0, 1, ksize=3)
    grad_mag = np.sqrt(gx * gx + gy * gy)
    edge_ratio = float((grad_mag > 0.18).mean())
    sky_ratio = float((disp_smooth[: int(orig_h * 0.38)] < 0.14).mean())
    depth_std = float(disp_smooth.std())

    meta = {
        "width": orig_w,
        "height": orig_h,
        "aspect": round(orig_w / max(orig_h, 1), 4),
        "focus_x": round(focus_x, 4),
        "focus_y": round(focus_y, 4),
        "edge_ratio": round(edge_ratio, 4),
        "sky_ratio": round(sky_ratio, 4),
        "depth_std": round(depth_std, 4),
        "depth_min_raw": round(p_lo, 4),
        "depth_max_raw": round(p_hi, 4),
    }

    if cache_npy is not None and cache_gray is not None and cache_color is not None and cache_meta is not None:
        import json
        # Save float16 numpy for fast exact backend rendering (small disk footprint)
        np.save(cache_npy, disp_smooth.astype(np.float16))
        u8 = np.clip(disp_smooth * 255.0, 0, 255).astype(np.uint8)
        cv2.imwrite(str(cache_gray), u8)
        color_map = cv2.applyColorMap(u8, cv2.COLORMAP_INFERNO)
        # Smaller preview JPEG for UI depth inspector
        prev_scale = min(1.0, 720.0 / max(orig_w, orig_h))
        if prev_scale < 1.0:
            color_map = cv2.resize(color_map, (int(orig_w * prev_scale), int(orig_h * prev_scale)))
        cv2.imwrite(str(cache_color), color_map, [cv2.IMWRITE_JPEG_QUALITY, 86])
        cache_meta.write_text(json.dumps(meta, indent=2), encoding="utf-8")

    return disp_smooth, meta
