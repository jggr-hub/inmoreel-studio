"""Cinematic 3D depth-parallax video renderer (LDI-lite 2-layer + PyAV H.264/AAC).

Turns still real estate photos + Depth Anything V2 disparity maps into faithful,
hallucination-free 3D walkthrough videos with smooth camera physics, occlusion
inpainting, color grading, smart vertical framing, luxury typography overlays,
logo placement, contact end-card, and stereo music.
"""
from __future__ import annotations

import math
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

import av
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .config import (
    ASPECT_PRESETS,
    DEFAULT_AI_SEQUENCE,
    FONTS_DIR,
    ROOM_MOTION_MAP,
)
from .depth_engine import estimate_depth
from .music_engine import (
    SAMPLE_RATE,
    ensure_music_library,
    load_audio_stereo,
    pick_music_for_filter,
)

# ---------------------------------------------------------------------------
# Data models
# ---------------------------------------------------------------------------

@dataclass
class ShotConfig:
    id: str
    image_path: str
    animation: str = "auto"
    duration_s: float = 2.8
    parallax: float = 1.0  # 0.0 (flat) .. 1.6 (strong)
    label: str = ""
    room_type: str = "general"


@dataclass
class OverlayConfig:
    show_title: bool = True
    badge: str = "EN VENTA"
    title: str = ""
    location: str = ""
    price: str = ""
    specs: str = ""
    show_room_labels: bool = False
    logo_path: str = ""
    logo_position: str = "top-right"  # top-right, top-left, bottom-right
    show_contact_endcard: bool = True
    agent_name: str = ""
    phone: str = ""
    email: str = ""
    website: str = ""
    cta_text: str = "Agenda tu visita"


@dataclass
class RenderConfig:
    shots: List[ShotConfig]
    aspect: str = "16:9"
    quality: str = "fast"  # fast (720p) | hd (1080p)
    fps: int = 24
    filter_id: str = "original"
    transition: str = "cut"  # cut | crossfade | dip_warm
    framing: str = "smart_fill"  # smart_fill | pan_across | blur_fit
    music_id: str = "auto"
    custom_music_path: str = ""
    music_volume: float = 0.78
    parallax_global: float = 1.0
    overlays: OverlayConfig = field(default_factory=OverlayConfig)
    export_individual_clips: bool = False


# ---------------------------------------------------------------------------
# Font helpers
# ---------------------------------------------------------------------------

def _load_font(filename: str, size: int, weight: Optional[int] = None) -> ImageFont.FreeTypeFont:
    p = FONTS_DIR / filename
    if not p.exists():
        # Fallback to system DejaVu
        fallback = Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
        return ImageFont.truetype(str(fallback), size)
    font = ImageFont.truetype(str(p), size)
    if weight is not None:
        try:
            font.set_variation_by_axes([weight])
        except Exception:
            pass
    return font


# ---------------------------------------------------------------------------
# Color grading filters (architectural, natural, never oversaturated)
# ---------------------------------------------------------------------------

def apply_color_filter(rgb: np.ndarray, filter_id: str) -> np.ndarray:
    """Apply subtle real-estate editorial color grading to RGB uint8 image."""
    if filter_id == "original":
        return rgb

    f = rgb.astype(np.float32) / 255.0

    if filter_id == "luminoso":
        # Bright & Airy real estate look: gentle lift + clean warmth
        f = np.power(np.clip(f, 0.0, 1.0), 0.88)
        f = (f - 0.5) * 1.06 + 0.515
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        f = luma + (f - luma) * 1.08
        f[..., 0] *= 1.015
        f[..., 2] *= 1.005

    elif filter_id == "calido":
        # Warm inviting interior tones
        f = np.power(np.clip(f, 0.0, 1.0), 0.94)
        f = (f - 0.5) * 1.07 + 0.505
        f[..., 0] *= 1.055
        f[..., 1] *= 1.015
        f[..., 2] *= 0.945
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        f = luma + (f - luma) * 1.12

    elif filter_id == "nitido":
        # Editorial clarity + micro-contrast
        f = (f - 0.5) * 1.12 + 0.505
        u8 = np.clip(f * 255.0, 0, 255).astype(np.uint8)
        blur = cv2.GaussianBlur(u8, (0, 0), 1.4)
        sharp = cv2.addWeighted(u8, 1.24, blur, -0.24, 0)
        f = sharp.astype(np.float32) / 255.0
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        f = luma + (f - luma) * 1.08

    elif filter_id == "moderno_frio":
        # Crisp cool architectural grade
        f = np.power(np.clip(f, 0.0, 1.0), 0.96)
        f = (f - 0.5) * 1.10 + 0.50
        f[..., 0] *= 0.965
        f[..., 1] *= 0.995
        f[..., 2] *= 1.045
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        f = luma + (f - luma) * 0.96

    elif filter_id == "atardecer":
        # Golden hour enhancement (great for pools & exteriors)
        f = (f - 0.5) * 1.10 + 0.495
        # Split-tone: slightly warm highlights, deep cool-neutral shadows
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        hl = np.clip((luma - 0.45) / 0.55, 0.0, 1.0)
        sh = 1.0 - hl
        f[..., 0] += hl[..., 0] * 0.065
        f[..., 1] += hl[..., 0] * 0.025
        f[..., 2] -= hl[..., 0] * 0.04
        f[..., 2] += sh[..., 0] * 0.025
        f = luma + (f - luma) * 1.16

    elif filter_id == "lujo_oscuro":
        # Moody architectural magazine look
        f = np.power(np.clip(f, 0.0, 1.0), 1.06)
        f = (f - 0.5) * 1.18 + 0.485
        f[..., 0] *= 1.03
        f[..., 1] *= 1.005
        f[..., 2] *= 0.965
        luma = (0.299 * f[..., 0] + 0.587 * f[..., 1] + 0.114 * f[..., 2])[..., None]
        f = luma + (f - luma) * 0.94

    return np.clip(f * 255.0, 0, 255).astype(np.uint8)


def _apply_sunbeam(frame_rgb: np.ndarray, t: float, strength: float = 0.28) -> np.ndarray:
    """Gentle sweeping golden-hour diagonal sunlight flare."""
    h, w = frame_rgb.shape[:2]
    # Compute glow at 1/4 res for speed & smoothness
    sw, sh = max(80, w // 4), max(60, h // 4)
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    xn = xx / max(sw - 1, 1)
    yn = yy / max(sh - 1, 1)

    cx = 0.12 + 0.78 * t
    cy = 0.08 + 0.16 * math.sin(t * math.pi)
    dist2 = ((xn - cx) / 0.48) ** 2 + ((yn - cy) / 0.72) ** 2
    glow = np.exp(-dist2 * 1.65)
    # Soft diagonal light shaft
    shaft = np.exp(-(((xn - cx) * 0.85 + (yn - cy) * 0.55) / 0.26) ** 2) * np.clip(1.0 - yn * 0.8, 0.0, 1.0)
    mask = np.clip(glow * 0.75 + shaft * 0.45, 0.0, 1.0)
    mask *= (0.72 + 0.28 * math.sin(t * math.pi)) * strength
    mask_full = cv2.resize(mask, (w, h), interpolation=cv2.INTER_LINEAR)

    out = frame_rgb.astype(np.float32)
    # Screen-like warm sunlight blend
    tint = np.array([255.0, 224.0, 168.0], dtype=np.float32)
    out = 255.0 - (255.0 - out) * (1.0 - (mask_full[..., None] * (tint / 255.0)))
    return np.clip(out, 0, 255).astype(np.uint8)


def _apply_subtle_vignette(frame_rgb: np.ndarray, vignette_map: np.ndarray) -> np.ndarray:
    return np.clip(frame_rgb.astype(np.float32) * vignette_map, 0, 255).astype(np.uint8)


def _make_vignette(w: int, h: int, strength: float = 0.14) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    nx = (xx / max(w - 1, 1) - 0.5) * 2.0
    ny = (yy / max(h - 1, 1) - 0.5) * 2.0
    r2 = nx * nx + ny * ny
    v = 1.0 - strength * np.clip((r2 - 0.45) / 1.55, 0.0, 1.0) ** 1.6
    return v[..., None].astype(np.float32)


# ---------------------------------------------------------------------------
# LDI-Lite 2-layer scene builder (prevents edge stretching on parallax)
# ---------------------------------------------------------------------------

def _build_scene_layers(
    rgb: np.ndarray,
    disp: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray, Optional[np.ndarray], np.ndarray]:
    """Build background-inpainted layer + soft foreground mask for 3D warping.

    Returns (bg_rgb, bg_disp, fg_rgb, fg_alpha_or_None, fg_disp).
    """
    h, w = rgb.shape[:2]
    # Softly cap extreme steep gradients in warp field so walls/window frames
    # never wobble like rubber while foreground objects still pop cleanly.
    gx = cv2.Sobel(disp, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(disp, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.sqrt(gx * gx + gy * gy)

    # Detect sharp occlusion boundaries (e.g., freestanding objects vs far sky/ocean)
    strong_edges = (grad > 0.16).astype(np.uint8)
    edge_density = float(strong_edges.mean())

    # Build an inpainted background layer only around true high-contrast depth jumps
    # (prevents double-layer bowing on thin vertical window mullions or glass railings).
    if edge_density > 0.004:
        k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        k_ero = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))

        local_min = cv2.erode(disp, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
        near_edge = cv2.dilate(strong_edges, k_dil) > 0

        fg_ribbon = near_edge & ((disp - local_min) > 0.18)
        occ_mask = cv2.dilate(fg_ribbon.astype(np.uint8) * 255, k_ero)

        scale = min(1.0, 640.0 / max(w, h))
        iw, ih = max(64, int(w * scale)), max(64, int(h * scale))
        rgb_small = cv2.resize(rgb, (iw, ih), interpolation=cv2.INTER_AREA)
        mask_small = cv2.resize(occ_mask, (iw, ih), interpolation=cv2.INTER_NEAREST)
        bgr_small = cv2.cvtColor(rgb_small, cv2.COLOR_RGB2BGR)
        inp_small = cv2.inpaint(bgr_small, mask_small, inpaintRadius=5, flags=cv2.INPAINT_TELEA)
        inp_full = cv2.cvtColor(cv2.resize(inp_small, (w, h), interpolation=cv2.INTER_CUBIC), cv2.COLOR_BGR2RGB)

        mask_f = cv2.GaussianBlur(occ_mask.astype(np.float32) / 255.0, (7, 7), 1.6)[..., None]
        bg_rgb = np.clip(rgb.astype(np.float32) * (1.0 - mask_f) + inp_full.astype(np.float32) * mask_f, 0, 255).astype(np.uint8)

        disp_low = cv2.erode(disp, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)))
        disp_low = cv2.GaussianBlur(disp_low, (19, 19), 5.0)
        bg_disp = np.where(mask_f[..., 0] > 0.12, disp_low, disp).astype(np.float32)
        bg_disp = cv2.GaussianBlur(bg_disp, (21, 21), 6.0)

        fg_diff = disp - disp_low
        fg_raw = np.clip((fg_diff - 0.19) / 0.10, 0.0, 1.0)
        near_fg_zone = cv2.dilate(near_edge.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17)))
        fg_alpha = cv2.GaussianBlur(fg_raw * near_fg_zone.astype(np.float32), (3, 3), 0.7).astype(np.float32)
        if float(fg_alpha.max()) < 0.20:
            fg_alpha = None
    else:
        bg_rgb = rgb
        bg_disp = cv2.GaussianBlur(disp, (21, 21), 6.0)
        fg_alpha = None

    fg_disp = cv2.GaussianBlur(disp, (9, 9), 2.5).astype(np.float32)
    return bg_rgb, bg_disp, rgb, fg_alpha, fg_disp


# ---------------------------------------------------------------------------
# Camera trajectories (normalized cinematic moves)
# ---------------------------------------------------------------------------

def _ease_cinematic(t: float) -> float:
    """Gentle ease-in-out blended with linear momentum so clips stay alive."""
    smooth = 0.5 - 0.5 * math.cos(math.pi * max(0.0, min(1.0, t)))
    return 0.65 * smooth + 0.35 * t


def resolve_animation(anim: str, room_type: str, shot_index: int) -> str:
    if anim != "auto":
        return anim
    if room_type in ROOM_MOTION_MAP and room_type != "general":
        base = ROOM_MOTION_MAP[room_type]
        # Avoid repeating identical move twice in a row on auto
        if shot_index % 2 == 1 and base == "amplio":
            return "arco"
        return base
    return DEFAULT_AI_SEQUENCE[shot_index % len(DEFAULT_AI_SEQUENCE)]


def _camera_state(anim: str, u: float, strength: float) -> Tuple[float, float, float, float, float, float]:
    """Return (tx, ty, tz, rx, ry, sunbeam_strength) at progress u in [0, 1].

    Coordinates are in isotropic image-half-scale units (max dim = 2.0).
    tx > 0 moves camera RIGHT (scene shifts LEFT); tz > 0 dollies FORWARD.
    rx / ry apply subtle rotational pivot to anchor midground like a real gimbal.
    """
    e = _ease_cinematic(u)
    s = max(0.0, min(1.6, strength))
    # Centered symmetrical travel (-0.5..+0.5) minimizes required overscan zoom!
    c = e - 0.5

    if anim == "amplio":
        return (0.0, -0.008 * c * s, 0.25 * e * s, 0.0, 0.0, 0.0)
    if anim == "retroceso":
        return (0.0, 0.006 * c * s, 0.25 * (1.0 - e) * s, 0.0, 0.0, 0.0)
    if anim == "detalle":
        return (0.020 * c * s, -0.012 * c * s, 0.27 * e * s, -0.014 * c * s, 0.008 * c * s, 0.0)
    if anim == "arco":
        arc = math.sin(e * math.pi)
        return (0.036 * c * s, -0.008 * arc * s, 0.22 * e * s, -0.026 * c * s, 0.004 * arc * s, 0.0)
    if anim == "orbita_der":
        return (-0.044 * c * s, -0.005 * math.sin(e * math.pi) * s, 0.14 * e * s, 0.030 * c * s, 0.0, 0.0)
    if anim == "orbita_izq":
        return (0.044 * c * s, -0.005 * math.sin(e * math.pi) * s, 0.14 * e * s, -0.030 * c * s, 0.0, 0.0)
    if anim == "luz_sol":
        return (0.016 * c * s, 0.0, 0.22 * e * s, -0.010 * c * s, 0.0, 0.26)
    if anim == "paneo_suave":
        return (0.048 * c * s, 0.0, 0.10 * e * s, -0.028 * c * s, 0.0, 0.0)
    # Fallback
    return (0.0, 0.0, 0.22 * e * s, 0.0, 0.0, 0.0)


def _compute_safe_overscan(anim: str, strength: float, out_w: int, out_h: int, src_w: int, src_h: int) -> float:
    """Guarantee warp coordinates never read outside image boundaries."""
    # Sample extreme points of the trajectory
    max_shift_x = 0.0
    max_shift_y = 0.0
    max_pull = 0.0
    inv_z_max = 1.0
    inv_z_min = 0.34
    for u in (0.0, 0.25, 0.5, 0.75, 1.0):
        tx, ty, tz, rx, ry, _ = _camera_state(anim, u, strength)
        max_shift_x = max(max_shift_x, abs(tx) * inv_z_max + abs(rx))
        max_shift_y = max(max_shift_y, abs(ty) * inv_z_max + abs(ry))
        # When tz is tiny (e.g. start of dolly), required zoom is smallest; still add margin
        max_pull = max(max_pull, abs(tz) * inv_z_min * 0.15)
    # Extra margin accounts for source-crop aspect padding
    overscan = 1.0 + max_shift_x * 1.15 + max_shift_y * 1.15 + max_pull + 0.032
    return min(1.24, max(1.03, overscan))


# ---------------------------------------------------------------------------
# Smart framing crop / pan / blur-fit helper
# ---------------------------------------------------------------------------

def _prepare_framed_source(
    rgb: np.ndarray,
    disp: np.ndarray,
    out_w: int,
    out_h: int,
    framing: str,
    focus_x: float,
    focus_y: float,
    pan_t: Optional[float] = None,
) -> Tuple[np.ndarray, np.ndarray]:
    """Prepare source RGB+depth sized slightly larger than output canvas for clean warp."""
    sh, sw = rgb.shape[:2]
    src_ar = sw / max(sh, 1)
    dst_ar = out_w / max(out_h, 1)

    if framing == "blur_fit" and abs(src_ar - dst_ar) > 0.18:
        # Elegant blurred architectural backdrop + framed sharp photo in center
        bg_scale = max(out_w / sw, out_h / sh)
        bw, bh = int(round(sw * bg_scale)), int(round(sh * bg_scale))
        bg = cv2.resize(rgb, (bw, bh), interpolation=cv2.INTER_AREA)
        bx0, by0 = max(0, (bw - out_w) // 2), max(0, (bh - out_h) // 2)
        bg = bg[by0 : by0 + out_h, bx0 : bx0 + out_w]
        bg = cv2.GaussianBlur(bg, (0, 0), max(18.0, min(out_w, out_h) * 0.038))
        bg = (bg.astype(np.float32) * 0.56).astype(np.uint8)

        # Fit photo cleanly with breathing margin
        margin = 0.94
        fit_scale = min((out_w * margin) / sw, (out_h * margin) / sh)
        fw, fh = int(round(sw * fit_scale)), int(round(sh * fit_scale))
        fg = cv2.resize(rgb, (fw, fh), interpolation=cv2.INTER_AREA if fit_scale < 1 else cv2.INTER_CUBIC)
        fd = cv2.resize(disp, (fw, fh), interpolation=cv2.INTER_CUBIC)

        canvas = bg.copy()
        d_canvas = np.zeros((out_h, out_w), dtype=np.float32)
        px, py = (out_w - fw) // 2, (out_h - fh) // 2
        # Soft rounded frame mask
        mask = Image.new("L", (fw, fh), 0)
        rad = max(12, int(min(fw, fh) * 0.032))
        ImageDraw.Draw(mask).rounded_rectangle([0, 0, fw - 1, fh - 1], radius=rad, fill=255)
        ma = (np.array(mask, dtype=np.float32) / 255.0)[..., None]
        roi = canvas[py : py + fh, px : px + fw].astype(np.float32)
        canvas[py : py + fh, px : px + fw] = np.clip(fg.astype(np.float32) * ma + roi * (1.0 - ma), 0, 255).astype(np.uint8)
        d_canvas[py : py + fh, px : px + fw] = fd * ma[..., 0]
        return canvas, d_canvas

    # Standard cover-scale canvas (smart_fill or pan_across)
    pad_scale = 1.0
    scale = max(out_w / sw, out_h / sh) * pad_scale
    nw, nh = max(out_w, int(round(sw * scale))), max(out_h, int(round(sh * scale)))
    resized_rgb = cv2.resize(rgb, (nw, nh), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
    resized_disp = cv2.resize(disp, (nw, nh), interpolation=cv2.INTER_CUBIC)

    extra_x = nw - out_w
    extra_y = nh - out_h
    if framing == "pan_across" and pan_t is not None and extra_x > 8:
        x0 = int(round(extra_x * max(0.0, min(1.0, pan_t))))
    else:
        cx_px = focus_x * nw
        x0 = int(round(cx_px - out_w / 2.0))
        x0 = max(0, min(extra_x, x0))

    cy_px = focus_y * nh
    y0 = int(round(cy_px - out_h / 2.0))
    y0 = max(0, min(extra_y, y0))

    crop_rgb = resized_rgb[y0 : y0 + out_h, x0 : x0 + out_w]
    crop_disp = resized_disp[y0 : y0 + out_h, x0 : x0 + out_w]
    return crop_rgb, np.clip(crop_disp, 0.0, 1.0).astype(np.float32)


# ---------------------------------------------------------------------------
# Fast vectorized 3D pinhole warp renderer
# ---------------------------------------------------------------------------

def _warp_layer(
    rgb: np.ndarray,
    disp: np.ndarray,
    grid_x: np.ndarray,
    grid_y: np.ndarray,
    scale_x: float,
    scale_y: float,
    half_w: float,
    half_h: float,
    tx: float,
    ty: float,
    tz: float,
    rx: float,
    ry: float,
    overscan: float,
    alpha: Optional[np.ndarray] = None,
    iters: int = 3,
) -> Tuple[np.ndarray, Optional[np.ndarray]]:
    """Backward pinhole reprojection with iterative disparity refinement."""
    h, w = disp.shape[:2]
    a_d = 0.56
    b_d = 0.44

    # Destination normalized isotropic coordinates (scaled by overscan zoom so edges stay inside)
    xp = (grid_x / overscan) + rx
    yp = (grid_y / overscan) + ry

    # Fixed-point iteration snaps sampling coordinates onto exact 3D surface silhouettes
    d_est = disp
    sx = xp
    sy = yp
    for _ in range(max(1, min(iters, 2))):
        inv_z = a_d + b_d * d_est
        tz_factor = np.clip(1.0 - tz * inv_z, 0.50, 1.35)
        sx = xp * tz_factor + tx * inv_z
        sy = yp * tz_factor + ty * inv_z
        map_x = (sx * scale_x + half_w).astype(np.float32)
        map_y = (sy * scale_y + half_h).astype(np.float32)
        d_est = cv2.remap(disp, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

    inv_z = a_d + b_d * d_est
    tz_factor = np.clip(1.0 - tz * inv_z, 0.50, 1.35)
    sx = xp * tz_factor + tx * inv_z
    sy = yp * tz_factor + ty * inv_z
    map_x = (sx * scale_x + half_w).astype(np.float32)
    map_y = (sy * scale_y + half_h).astype(np.float32)

    warped_rgb = cv2.remap(rgb, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT_101)
    warped_a = None
    if alpha is not None:
        warped_a = cv2.remap(alpha, map_x, map_y, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0.0)
    return warped_rgb, warped_a


# ---------------------------------------------------------------------------
# Luxury editorial overlays (Pillow RGBA compositing)
# ---------------------------------------------------------------------------

def _draw_rounded_pill(draw: ImageDraw.ImageDraw, xy: Tuple[int, int, int, int], fill, radius: int, outline=None, width: int = 1):
    draw.rounded_rectangle(xy, radius=radius, fill=fill, outline=outline, width=width)


def _build_title_overlay(w: int, h: int, ov: OverlayConfig) -> Optional[Image.Image]:
    if not ov.show_title or not (ov.title or ov.location or ov.price or ov.specs):
        return None
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    is_vert = h > w
    ref = min(w, h)
    pad_x = int(w * (0.068 if is_vert else 0.052))
    pad_b = int(h * (0.085 if is_vert else 0.072))

    # Subtle bottom-left architectural gradient scrim for guaranteed legibility
    scrim_h = int(h * (0.42 if is_vert else 0.46))
    scrim_arr = np.zeros((h, w, 4), dtype=np.uint8)
    y_grad = np.linspace(0.0, 1.0, scrim_h, dtype=np.float32) ** 1.55
    scrim_arr[h - scrim_h :, :, 0] = 14
    scrim_arr[h - scrim_h :, :, 1] = 13
    scrim_arr[h - scrim_h :, :, 2] = 11
    scrim_arr[h - scrim_h :, :, 3] = np.clip(y_grad * 198.0, 0, 255).astype(np.uint8)[:, None]
    layer = Image.alpha_composite(layer, Image.fromarray(scrim_arr, mode="RGBA"))
    draw = ImageDraw.Draw(layer)

    f_badge = _load_font("PlusJakartaSans.ttf", max(14, int(ref * 0.021)), weight=700)
    f_title = _load_font("DMSerifDisplay-Regular.ttf", max(28, int(ref * (0.064 if is_vert else 0.072))))
    f_loc = _load_font("PlusJakartaSans.ttf", max(16, int(ref * (0.030 if is_vert else 0.029))), weight=500)
    f_price = _load_font("PlusJakartaSans.ttf", max(22, int(ref * (0.045 if is_vert else 0.042))), weight=800)
    f_specs = _load_font("PlusJakartaSans.ttf", max(15, int(ref * (0.027 if is_vert else 0.025))), weight=500)

    # Measure stack bottom-up so nothing ever clips off screen
    y_cursor = h - pad_b
    gap = int(ref * 0.014)

    if ov.specs:
        tb = draw.textbbox((0, 0), ov.specs, font=f_specs)
        th = tb[3] - tb[1]
        y_cursor -= th
        draw.text((pad_x, y_cursor), ov.specs, font=f_specs, fill=(240, 236, 228, 228))
        y_cursor -= int(gap * 1.1)

    if ov.price:
        tb = draw.textbbox((0, 0), ov.price, font=f_price)
        th = tb[3] - tb[1]
        y_cursor -= th
        draw.text((pad_x, y_cursor), ov.price, font=f_price, fill=(255, 255, 255, 252))
        y_cursor -= int(gap * 1.15)

    if ov.location:
        loc_txt = ov.location
        tb = draw.textbbox((0, 0), loc_txt, font=f_loc)
        th = tb[3] - tb[1]
        y_cursor -= th
        draw.text((pad_x, y_cursor), loc_txt, font=f_loc, fill=(235, 228, 214, 238))
        y_cursor -= int(gap * 1.35)

    if ov.title:
        # Word-wrap cleanly to max width
        max_tw = int(w * (0.86 if is_vert else 0.68))
        words = ov.title.split()
        lines: List[str] = []
        cur = ""
        for wd in words:
            cand = (cur + " " + wd).strip()
            if draw.textlength(cand, font=f_title) <= max_tw or not cur:
                cur = cand
            else:
                lines.append(cur)
                cur = wd
        if cur:
            lines.append(cur)
        lines = lines[:2]
        line_h = int(f_title.size * 1.12)
        y_cursor -= line_h * len(lines)
        for li, line in enumerate(lines):
            draw.text((pad_x, y_cursor + li * line_h), line, font=f_title, fill=(255, 255, 255, 255))
        y_cursor -= int(gap * 1.8)

    if ov.badge:
        badge_txt = ov.badge.upper().strip()
        bb = draw.textbbox((0, 0), badge_txt, font=f_badge)
        bw = (bb[2] - bb[0]) + int(ref * 0.032)
        bh = (bb[3] - bb[1]) + int(ref * 0.018)
        y_cursor -= bh
        _draw_rounded_pill(draw, (pad_x, y_cursor, pad_x + bw, y_cursor + bh), fill=(184, 107, 67, 238), radius=bh // 2)
        tx = pad_x + (bw - (bb[2] - bb[0])) // 2
        ty = y_cursor + (bh - (bb[3] - bb[1])) // 2 - bb[1]
        draw.text((tx, ty), badge_txt, font=f_badge, fill=(255, 252, 248, 255))

    return layer


def _build_room_label_overlay(w: int, h: int, text: str) -> Optional[Image.Image]:
    if not text or not text.strip():
        return None
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    ref = min(w, h)
    font = _load_font("PlusJakartaSans.ttf", max(14, int(ref * 0.025)), weight=600)
    pad = int(ref * 0.042)
    bb = draw.textbbox((0, 0), text, font=font)
    tw, th = bb[2] - bb[0], bb[3] - bb[1]
    bw, bh = tw + int(ref * 0.052), th + int(ref * 0.028)
    x0, y0 = pad, pad
    _draw_rounded_pill(draw, (x0, y0, x0 + bw, y0 + bh), fill=(18, 17, 15, 174), radius=bh // 2, outline=(255, 255, 255, 68), width=1)
    draw.text((x0 + (bw - tw) // 2, y0 + (bh - th) // 2 - bb[1]), text, font=font, fill=(252, 250, 246, 248))
    return layer


def _build_logo_overlay(w: int, h: int, logo_path: str, position: str = "top-right") -> Optional[Image.Image]:
    if not logo_path:
        return None
    lp = Path(logo_path)
    if not lp.exists():
        return None
    try:
        logo = Image.open(lp).convert("RGBA")
    except Exception:
        return None
    ref = min(w, h)
    max_w = int(ref * 0.19)
    max_h = int(ref * 0.105)
    logo.thumbnail((max_w, max_h), Image.Resampling.LANCZOS)
    lw, lh = logo.size
    margin = int(ref * 0.042)
    pad_p = int(ref * 0.014)

    if position == "top-left":
        x0, y0 = margin, margin
    elif position == "bottom-right":
        x0, y0 = w - lw - pad_p * 2 - margin, h - lh - pad_p * 2 - margin
    else:
        x0, y0 = w - lw - pad_p * 2 - margin, margin

    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(layer)
    # Frosted subtle pill backdrop so both light and dark logos stay crisp
    _draw_rounded_pill(
        draw,
        (x0, y0, x0 + lw + pad_p * 2, y0 + lh + pad_p * 2),
        fill=(255, 255, 255, 195),
        radius=max(10, int(ref * 0.018)),
    )
    layer.alpha_composite(logo, (x0 + pad_p, y0 + pad_p))
    return layer


def _build_contact_endcard(bg_rgb: np.ndarray, w: int, h: int, ov: OverlayConfig) -> np.ndarray:
    """Luxury editorial closing contact card composited over blurred darkened final frame."""
    bg = Image.fromarray(bg_rgb).filter(ImageFilter.GaussianBlur(radius=max(14, int(min(w, h) * 0.028))))
    dark = Image.new("RGBA", (w, h), (18, 16, 14, 178))
    canvas = Image.alpha_composite(bg.convert("RGBA"), dark)
    draw = ImageDraw.Draw(canvas)
    ref = min(w, h)
    cx = w // 2
    items: List[Tuple[str, ImageFont.FreeTypeFont, Tuple[int, int, int, int], int]] = []

    f_eyebrow = _load_font("PlusJakartaSans.ttf", max(14, int(ref * 0.022)), weight=700)
    f_name = _load_font("DMSerifDisplay-Regular.ttf", max(30, int(ref * 0.068)))
    f_info = _load_font("PlusJakartaSans.ttf", max(17, int(ref * 0.032)), weight=500)
    f_cta = _load_font("PlusJakartaSans.ttf", max(16, int(ref * 0.026)), weight=700)

    logo_img = None
    if ov.logo_path and Path(ov.logo_path).exists():
        try:
            logo_img = Image.open(ov.logo_path).convert("RGBA")
            logo_img.thumbnail((int(ref * 0.28), int(ref * 0.14)), Image.Resampling.LANCZOS)
        except Exception:
            logo_img = None

    if ov.agent_name:
        items.append((ov.agent_name, f_name, (255, 253, 249, 255), int(ref * 0.022)))
    if ov.phone:
        items.append((ov.phone, f_info, (238, 232, 222, 245), int(ref * 0.015)))
    if ov.email:
        items.append((ov.email, f_info, (226, 220, 210, 230), int(ref * 0.015)))
    if ov.website:
        items.append((ov.website, f_info, (226, 220, 210, 225), int(ref * 0.018)))

    total_h = 0
    if logo_img:
        total_h += logo_img.height + int(ref * 0.042)
    if ov.cta_text:
        total_h += int(ref * 0.075)
    for txt, fnt, _, g in items:
        bb = draw.textbbox((0, 0), txt, font=fnt)
        total_h += (bb[3] - bb[1]) + g

    y = (h - total_h) // 2
    if logo_img:
        pw, ph = logo_img.width + int(ref * 0.05), logo_img.height + int(ref * 0.03)
        lx = cx - pw // 2
        _draw_rounded_pill(draw, (lx, y, lx + pw, y + ph), fill=(255, 255, 255, 238), radius=max(12, int(ref * 0.02)))
        canvas.alpha_composite(logo_img, (lx + (pw - logo_img.width) // 2, y + (ph - logo_img.height) // 2))
        y += ph + int(ref * 0.042)

    for txt, fnt, col, g in items:
        bb = draw.textbbox((0, 0), txt, font=fnt)
        tw, th = bb[2] - bb[0], bb[3] - bb[1]
        draw.text((cx - tw // 2, y - bb[1]), txt, font=fnt, fill=col)
        y += th + g

    if ov.cta_text:
        y += int(ref * 0.012)
        cta = ov.cta_text.upper().strip()
        cb = draw.textbbox((0, 0), cta, font=f_cta)
        cw = (cb[2] - cb[0]) + int(ref * 0.068)
        ch = (cb[3] - cb[1]) + int(ref * 0.032)
        _draw_rounded_pill(draw, (cx - cw // 2, y, cx + cw // 2, y + ch), fill=(184, 107, 67, 255), radius=ch // 2)
        draw.text((cx - (cb[2] - cb[0]) // 2, y + (ch - (cb[3] - cb[1])) // 2 - cb[1]), cta, font=f_cta, fill=(255, 252, 248, 255))

    return np.array(canvas.convert("RGB"), dtype=np.uint8)


def _blend_rgba_overlay(frame_rgb: np.ndarray, overlay_rgba: Optional[Image.Image], alpha_mult: float) -> np.ndarray:
    if overlay_rgba is None or alpha_mult <= 0.01:
        return frame_rgb
    ov = np.array(overlay_rgba, dtype=np.float32)
    a = (ov[..., 3:4] / 255.0) * max(0.0, min(1.0, alpha_mult))
    out = frame_rgb.astype(np.float32) * (1.0 - a) + ov[..., :3] * a
    return np.clip(out, 0, 255).astype(np.uint8)


# ---------------------------------------------------------------------------
# MP4 Writer using PyAV (H.264 yuv420p + optional AAC stereo + faststart)
# ---------------------------------------------------------------------------

def _write_mp4(
    output_path: Path,
    frames_iter,
    w: int,
    h: int,
    fps: int,
    audio_stereo: Optional[np.ndarray] = None,
    crf: int = 20,
) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    # Ensure even dimensions for yuv420p H.264 compatibility
    w = w - (w % 2)
    h = h - (h % 2)

    container = av.open(str(output_path), mode="w", options={"movflags": "+faststart"})
    vstream = container.add_stream("libx264", rate=fps)
    vstream.width = w
    vstream.height = h
    vstream.pix_fmt = "yuv420p"
    vstream.options = {"crf": str(crf), "preset": "veryfast", "profile": "high", "level": "4.1"}

    astream = None
    if audio_stereo is not None and len(audio_stereo) > 0:
        astream = container.add_stream("aac", rate=SAMPLE_RATE)
        astream.layout = "stereo"
        astream.bit_rate = 160000

    for rgb in frames_iter:
        if rgb.shape[1] != w or rgb.shape[0] != h:
            rgb = cv2.resize(rgb, (w, h), interpolation=cv2.INTER_AREA)
        vf = av.VideoFrame.from_ndarray(rgb, format="rgb24")
        for pkt in vstream.encode(vf):
            container.mux(pkt)

    for pkt in vstream.encode():
        container.mux(pkt)

    if astream is not None and audio_stereo is not None:
        # Encode audio in 1024-sample planar float chunks (AAC standard)
        audio = np.asarray(audio_stereo, dtype=np.float32)
        chunk = 1024
        pts = 0
        for i in range(0, len(audio), chunk):
            seg = audio[i : i + chunk]
            if len(seg) < chunk:
                pad = np.zeros((chunk, 2), dtype=np.float32)
                pad[: len(seg)] = seg
                seg = pad
            planar = np.ascontiguousarray(seg.T)  # (2, chunk)
            af = av.AudioFrame.from_ndarray(planar, format="fltp", layout="stereo")
            af.sample_rate = SAMPLE_RATE
            af.pts = pts
            pts += chunk
            for pkt in astream.encode(af):
                container.mux(pkt)
        for pkt in astream.encode():
            container.mux(pkt)

    container.close()
    return output_path


# ---------------------------------------------------------------------------
# Main render pipeline
# ---------------------------------------------------------------------------

def render_project_video(
    config: RenderConfig,
    output_path: str | Path,
    cache_dir: str | Path | None = None,
    clips_dir: str | Path | None = None,
    progress_cb: Optional[Callable[[float, str], None]] = None,
) -> dict:
    """Render full 3D real estate walkthrough MP4 (and optional individual shot clips)."""
    t_start = time.time()
    output_path = Path(output_path)
    if not config.shots:
        raise ValueError("Necesitas al menos 1 foto para generar el video.")

    preset = ASPECT_PRESETS.get(config.aspect, ASPECT_PRESETS["16:9"])
    out_w, out_h = preset["hd" if config.quality == "hd" else "fast"]
    fps = int(config.fps)
    crf = 19 if config.quality == "hd" else 21

    # Precompute isotropic normalized coordinate grid once
    half_w = (out_w - 1) / 2.0
    half_h = (out_h - 1) / 2.0
    scale_iso = max(out_w, out_h) / 2.0
    yy, xx = np.mgrid[0:out_h, 0:out_w].astype(np.float32)
    grid_x = (xx - half_w) / scale_iso
    grid_y = (yy - half_h) / scale_iso
    vignette = _make_vignette(out_w, out_h, strength=0.12 if config.filter_id != "lujo_oscuro" else 0.22)

    title_ov = _build_title_overlay(out_w, out_h, config.overlays)
    logo_ov = _build_logo_overlay(out_w, out_h, config.overlays.logo_path, config.overlays.logo_position)

    n_shots = len(config.shots)
    shot_frames_list: List[List[np.ndarray]] = []
    clip_paths: List[str] = []
    used_animations: List[str] = []

    if progress_cb:
        progress_cb(2.0, "Analizando profundidad 3D de las fotos...")

    # Pre-estimate depth maps & render each shot
    for idx, shot in enumerate(config.shots):
        img_p = Path(shot.image_path)
        if not img_p.exists():
            raise FileNotFoundError(f"Imagen no encontrada: {img_p}")

        if progress_cb:
            base_pct = 5.0 + (idx / n_shots) * 70.0
            progress_cb(base_pct, f"Renderizando toma {idx + 1} de {n_shots}...")

        disp_orig, meta = estimate_depth(img_p, cache_dir=cache_dir)
        bgr = cv2.imread(str(img_p), cv2.IMREAD_COLOR)
        if bgr is None:
            raise ValueError(f"No se pudo leer la imagen: {img_p}")
        rgb_orig = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
        rgb_graded = apply_color_filter(rgb_orig, config.filter_id)

        anim = resolve_animation(shot.animation, shot.room_type, idx)
        used_animations.append(anim)
        strength = float(shot.parallax) * float(config.parallax_global)
        n_frames = max(18, int(round(shot.duration_s * fps)))
        overscan = _compute_safe_overscan(anim, strength, out_w, out_h, rgb_orig.shape[1], rgb_orig.shape[0])

        src_ar = rgb_orig.shape[1] / max(rgb_orig.shape[0], 1)
        dst_ar = out_w / max(out_h, 1)
        use_pan_across = (config.framing == "pan_across" and src_ar > dst_ar + 0.25)

        if not use_pan_across:
            src_rgb, src_disp = _prepare_framed_source(
                rgb_graded, disp_orig, out_w, out_h, config.framing,
                meta["focus_x"], meta["focus_y"],
            )
            bg_rgb, bg_disp, fg_rgb, fg_alpha, fg_disp = _build_scene_layers(src_rgb, src_disp)
        else:
            # Resize full wide panorama once; slide crop smoothly per frame
            scale = out_h / rgb_graded.shape[0]
            nw = max(out_w + 4, int(round(rgb_graded.shape[1] * scale)))
            pano_rgb = cv2.resize(rgb_graded, (nw, out_h), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC)
            pano_disp = cv2.resize(disp_orig, (nw, out_h), interpolation=cv2.INTER_CUBIC)
            bg_rgb, bg_disp, fg_rgb, fg_alpha, fg_disp = _build_scene_layers(pano_rgb, pano_disp)

        room_ov = _build_room_label_overlay(out_w, out_h, shot.label) if config.overlays.show_room_labels else None

        frames: List[np.ndarray] = []
        last_raw_frame: Optional[np.ndarray] = None
        for fi in range(n_frames):
            u = fi / max(n_frames - 1, 1)
            tx, ty, tz, rx, ry, sun_s = _camera_state(anim, u, strength)

            if use_pan_across:
                pan_u = _ease_cinematic(u)
                # Alternating pan direction keeps pacing lively
                if idx % 2 == 1:
                    pan_u = 1.0 - pan_u
                extra_x = bg_rgb.shape[1] - out_w
                x0 = int(round(extra_x * pan_u))
                c_bg_rgb = bg_rgb[:, x0 : x0 + out_w]
                c_bg_disp = bg_disp[:, x0 : x0 + out_w]
                c_fg_rgb = fg_rgb[:, x0 : x0 + out_w]
                c_fg_disp = fg_disp[:, x0 : x0 + out_w]
                c_fg_a = fg_alpha[:, x0 : x0 + out_w] if fg_alpha is not None else None
                # Keep parallax gentle during pan_across so horizontal travel feels effortless
                tx_use, rx_use = tx * 0.35, rx * 0.35
            else:
                c_bg_rgb, c_bg_disp = bg_rgb, bg_disp
                c_fg_rgb, c_fg_disp, c_fg_a = fg_rgb, fg_disp, fg_alpha
                tx_use, rx_use = tx, rx

            frame, _ = _warp_layer(
                c_bg_rgb, c_bg_disp, grid_x, grid_y, scale_iso, scale_iso, half_w, half_h,
                tx_use, ty, tz, rx_use, ry, overscan, alpha=None, iters=2,
            )

            if c_fg_a is not None:
                fg_w, fg_aw = _warp_layer(
                    c_fg_rgb, c_fg_disp, grid_x, grid_y, scale_iso, scale_iso, half_w, half_h,
                    tx_use, ty, tz, rx_use, ry, overscan, alpha=c_fg_a, iters=2,
                )
                if fg_aw is not None:
                    af = fg_aw[..., None]
                    frame = np.clip(frame.astype(np.float32) * (1.0 - af) + fg_w.astype(np.float32) * af, 0, 255).astype(np.uint8)

            if sun_s > 0.01:
                frame = _apply_sunbeam(frame, u, strength=sun_s)

            frame = _apply_subtle_vignette(frame, vignette)
            last_raw_frame = frame

            # Room label fade-in/out on each shot
            if room_ov is not None:
                t_sec = fi / fps
                fade_in = min(1.0, t_sec / 0.35)
                fade_out = min(1.0, (shot.duration_s - t_sec) / 0.35)
                frame = _blend_rgba_overlay(frame, room_ov, min(fade_in, fade_out))

            frames.append(frame)

        if config.export_individual_clips and clips_dir is not None:
            cp = Path(clips_dir) / f"clip_{idx + 1:02d}_{anim}.mp4"
            _write_mp4(cp, frames, out_w, out_h, fps, audio_stereo=None, crf=crf)
            clip_paths.append(str(cp))

        shot_frames_list.append(frames)
        if idx == n_shots - 1 and last_raw_frame is not None:
            endcard_source_frame = last_raw_frame

    # Assemble timeline with chosen transitions
    if progress_cb:
        progress_cb(78.0, "Aplicando transiciones, títulos y música...")

    timeline: List[np.ndarray] = []
    trans_len = max(4, int(round(0.32 * fps))) if config.transition != "cut" else 0
    for s_idx, frames in enumerate(shot_frames_list):
        if s_idx == 0 or trans_len == 0 or len(timeline) < trans_len or len(frames) < trans_len:
            timeline.extend(frames)
            continue
        if config.transition == "crossfade":
            for k in range(trans_len):
                alpha = (k + 1) / (trans_len + 1)
                prev_f = timeline[-trans_len + k]
                cur_f = frames[k]
                timeline[-trans_len + k] = np.clip(
                    prev_f.astype(np.float32) * (1.0 - alpha) + cur_f.astype(np.float32) * alpha, 0, 255
                ).astype(np.uint8)
            timeline.extend(frames[trans_len:])
        elif config.transition == "dip_warm":
            warm = np.array([250.0, 232.0, 205.0], dtype=np.float32)
            half_t = max(2, trans_len // 2)
            for k in range(half_t):
                a = ((k + 1) / half_t) * 0.65
                f0 = timeline[-half_t + k].astype(np.float32)
                timeline[-half_t + k] = np.clip(f0 * (1.0 - a) + warm * a, 0, 255).astype(np.uint8)
            for k in range(half_t):
                a = (1.0 - (k / half_t)) * 0.65
                f1 = frames[k].astype(np.float32)
                timeline.append(np.clip(f1 * (1.0 - a) + warm * a, 0, 255).astype(np.uint8))
            timeline.extend(frames[half_t:])

    # Apply Opening Title strictly inside Shot 1 so it never ghosts onto Shot 2
    if title_ov is not None:
        shot0_cap = max(12, len(shot_frames_list[0]) - (trans_len if config.transition != "cut" else 0))
        title_frames = min(len(timeline), shot0_cap, int(round(3.0 * fps)))
        for fi in range(title_frames):
            t_sec = fi / fps
            dur_t = title_frames / float(fps)
            a = min(1.0, t_sec / 0.38) * min(1.0, (dur_t - t_sec) / 0.48)
            timeline[fi] = _blend_rgba_overlay(timeline[fi], title_ov, max(0.0, a))

    if logo_ov is not None:
        for fi in range(len(timeline)):
            timeline[fi] = _blend_rgba_overlay(timeline[fi], logo_ov, 1.0)

    # Optional luxury Contact End-Card (2.35s crossfade over clean blurred final frame)
    ov = config.overlays
    if ov.show_contact_endcard and (ov.agent_name or ov.phone or ov.email or ov.website):
        end_bg = timeline[-1]
        clean_src = endcard_source_frame if "endcard_source_frame" in locals() else end_bg
        endcard = _build_contact_endcard(clean_src, out_w, out_h, ov)
        xfade_n = max(6, int(round(0.42 * fps)))
        hold_n = max(24, int(round(2.35 * fps)))
        for k in range(xfade_n):
            a = (k + 1) / (xfade_n + 1)
            timeline.append(
                np.clip(end_bg.astype(np.float32) * (1.0 - a) + endcard.astype(np.float32) * a, 0, 255).astype(np.uint8)
            )
        for _ in range(hold_n):
            timeline.append(endcard)

    total_duration_s = len(timeline) / float(fps)

    # Prepare stereo music track
    audio_stereo = None
    music_used = "none"
    if config.music_id != "none":
        if config.custom_music_path and Path(config.custom_music_path).exists():
            audio_stereo = load_audio_stereo(config.custom_music_path, total_duration_s, volume=config.music_volume)
            music_used = "custom"
        else:
            lib = ensure_music_library()
            chosen = pick_music_for_filter(config.filter_id) if config.music_id == "auto" else config.music_id
            if chosen in lib:
                audio_stereo = load_audio_stereo(lib[chosen], total_duration_s, volume=config.music_volume)
                music_used = chosen

    if progress_cb:
        progress_cb(88.0, "Codificando video MP4 (H.264 + AAC)...")

    _write_mp4(output_path, timeline, out_w, out_h, fps, audio_stereo=audio_stereo, crf=crf)

    elapsed = round(time.time() - t_start, 2)
    size_mb = round(output_path.stat().st_size / (1024 * 1024), 2)

    if progress_cb:
        progress_cb(100.0, "Video listo para descargar")

    return {
        "output_path": str(output_path),
        "width": out_w,
        "height": out_h,
        "fps": fps,
        "duration_s": round(total_duration_s, 2),
        "frames": len(timeline),
        "size_mb": size_mb,
        "elapsed_s": elapsed,
        "music_used": music_used,
        "animations_used": used_animations,
        "clips": clip_paths,
    }
