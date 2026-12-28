"""Optional AI Director using OpenRouter (free VLMs / LLMs) or DeepSeek, with zero-API local fallback.

Note on architecture:
- Video generation itself NEVER calls any paid API — it runs 100% locally via Depth Anything V2 + LDI-lite 3D.
- This module optionally uses OpenRouter free (`openrouter/free` / free VLM) or DeepSeek (`deepseek-chat`)
  to classify room photos, plan optimal walkthrough order & camera motion, and write Spanish marketing copy.
"""
from __future__ import annotations

import base64
import json
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import cv2
import httpx
import numpy as np

from .config import ANIMATIONS, DEFAULT_AI_SEQUENCE, FILTERS, MUSIC_TRACKS, ROOM_MOTION_MAP

VALID_ANIMS = {a["id"] for a in ANIMATIONS if a["id"] != "auto"}
VALID_FILTERS = {f["id"] for f in FILTERS}
VALID_MUSIC = {m["id"] for m in MUSIC_TRACKS if m["id"] not in ("auto", "none")}

KEYWORD_ROOMS: List[Tuple[str, str, str, int]] = [
    # (keyword, room_type, display_label, walkthrough_priority)
    ("fachada", "fachada", "Fachada principal", 1),
    ("exterior", "exterior", "Vista exterior", 1),
    ("front", "fachada", "Fachada principal", 1),
    ("entrada", "entrada", "Acceso principal", 2),
    ("entry", "entrada", "Acceso principal", 2),
    ("hall", "entrada", "Hall de acceso", 2),
    ("living", "living", "Living principal", 3),
    ("sala", "living", "Sala de estar", 3),
    ("estar", "living", "Sala de estar", 3),
    ("comedor", "comedor", "Comedor", 4),
    ("dining", "comedor", "Comedor", 4),
    ("cocina", "cocina", "Cocina", 5),
    ("kitchen", "cocina", "Cocina", 5),
    ("oficina", "oficina", "Escritorio", 6),
    ("office", "oficina", "Escritorio", 6),
    ("dorm", "dormitorio", "Dormitorio", 7),
    ("suite", "dormitorio", "Suite principal", 7),
    ("bed", "dormitorio", "Dormitorio", 7),
    ("hab", "dormitorio", "Dormitorio", 7),
    ("bano", "bano", "Baño", 8),
    ("baño", "bano", "Baño", 8),
    ("bath", "bano", "Baño", 8),
    ("jacuzzi", "dormitorio", "Suite con jacuzzi", 7),
    ("terraza", "terraza", "Terraza", 9),
    ("quincho", "terraza", "Quincho y terraza", 9),
    ("jardin", "jardin", "Jardín", 9),
    ("patio", "jardin", "Patio", 9),
    ("piscina", "piscina", "Piscina", 10),
    ("pool", "piscina", "Piscina", 10),
    ("atardecer", "vista", "Vista al atardecer", 11),
    ("sunset", "vista", "Atardecer", 11),
    ("vista", "vista", "Vista panorámica", 11),
    ("view", "vista", "Vista panorámica", 11),
    ("mar", "vista", "Vista al mar", 11),
    ("drone", "fachada", "Vista aérea", 1),
    ("aerea", "fachada", "Vista aérea", 1),
]


def _image_metrics(path: str | Path) -> Dict[str, Any]:
    bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bgr is None:
        return {"brightness": 0.5, "warmth": 0.0, "blue_ratio": 0.0, "saturation": 0.3}
    small = cv2.resize(bgr, (160, 120), interpolation=cv2.INTER_AREA)
    rgb = cv2.cvtColor(small, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).astype(np.float32) / 255.0
    brightness = float(rgb.mean())
    warmth = float((rgb[..., 0] - rgb[..., 2]).mean())
    top = rgb[:42]
    blue_sky = float(((top[..., 2] > top[..., 0] + 0.06) & (top[..., 2] > 0.38)).mean())
    return {
        "brightness": round(brightness, 3),
        "warmth": round(warmth, 3),
        "blue_sky": round(blue_sky, 3),
        "saturation": round(float(hsv[..., 1].mean()), 3),
    }


def _thumb_b64(path: str | Path, max_side: int = 512) -> str:
    bgr = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if bgr is None:
        return ""
    h, w = bgr.shape[:2]
    scale = min(1.0, max_side / max(w, h))
    if scale < 1.0:
        bgr = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", bgr, [cv2.IMWRITE_JPEG_QUALITY, 74])
    if not ok:
        return ""
    return base64.b64encode(buf.tobytes()).decode("ascii")


def _extract_json_block(text: str) -> Optional[Dict[str, Any]]:
    text = text.strip()
    # Strip markdown fences
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", text, flags=re.DOTALL)
    if m:
        text = m.group(1)
    else:
        s = text.find("{")
        e = text.rfind("}")
        if s != -1 and e > s:
            text = text[s : e + 1]
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def local_ai_plan(
    shots: List[Dict[str, Any]],
    overlays: Dict[str, Any],
) -> Dict[str, Any]:
    """Deterministic zero-API walkthrough planner and copy generator."""
    analyzed = []
    avg_bright = 0.0
    avg_warm = 0.0
    avg_sky = 0.0

    for idx, sh in enumerate(shots):
        name_low = (sh.get("original_name") or sh.get("label") or "").lower()
        m = _image_metrics(sh["image_path"])
        avg_bright += m["brightness"]
        avg_warm += m["warmth"]
        avg_sky += m["blue_sky"]

        matched_type = "general"
        matched_label = sh.get("label") or ""
        priority = 5 + idx * 0.01

        for kw, rtype, rlabel, prio in KEYWORD_ROOMS:
            if kw in name_low:
                matched_type = rtype
                if not matched_label:
                    matched_label = rlabel
                priority = prio + idx * 0.01
                break

        if matched_type == "general":
            depth_meta = sh.get("depth_meta") or {}
            if depth_meta.get("sky_ratio", 0) > 0.35 or m["blue_sky"] > 0.28:
                matched_type = "exterior" if idx == 0 else "vista"
                priority = 1 + idx * 0.01 if idx == 0 else 10 + idx * 0.01
                if not matched_label:
                    matched_label = "Exterior" if idx == 0 else "Vista exterior"
            else:
                if not matched_label:
                    matched_label = f"Ambiente {idx + 1}"

        analyzed.append({
            "id": sh["id"],
            "room_type": matched_type,
            "label": matched_label,
            "priority": priority,
            "metrics": m,
        })

    n = max(len(shots), 1)
    avg_bright /= n
    avg_warm /= n
    avg_sky /= n

    analyzed.sort(key=lambda x: x["priority"])

    used_prev = ""
    shot_plans = []
    for order_idx, item in enumerate(analyzed):
        anim = ROOM_MOTION_MAP.get(item["room_type"], DEFAULT_AI_SEQUENCE[order_idx % len(DEFAULT_AI_SEQUENCE)])
        if anim == used_prev:
            # Keep pacing dynamic — never repeat same move consecutively
            alt_pool = [a for a in DEFAULT_AI_SEQUENCE if a != used_prev]
            anim = alt_pool[order_idx % len(alt_pool)]
        used_prev = anim
        shot_plans.append({
            "id": item["id"],
            "order": order_idx,
            "room_type": item["room_type"],
            "label": item["label"],
            "animation": anim,
            "reason": "Orden sugerido según flujo de visita natural (modo local sin API).",
        })

    # Choose complementary filter & music heuristically
    if avg_bright < 0.44:
        rec_filter = "luminoso"
        rec_music = "coastal"
    elif avg_warm > 0.065 or avg_sky > 0.32:
        rec_filter = "atardecer"
        rec_music = "sunset"
    else:
        rec_filter = "nitido"
        rec_music = "luxury"

    title = (overlays.get("title") or "").strip()
    loc = (overlays.get("location") or "").strip()
    price = (overlays.get("price") or "").strip()
    specs = (overlays.get("specs") or "").strip()
    badge = (overlays.get("badge") or "EN VENTA").strip()

    if not title:
        if loc:
            title = f"Propiedad destacada en {loc.split(',')[0].split('·')[0].strip()}"
        else:
            title = "Espacios pensados para disfrutar"

    lines_ig = [f"✨ {badge.title()}: {title}"]
    if loc:
        lines_ig.append(f"📍 {loc}")
    if price:
        lines_ig.append(f"💰 {price}")
    if specs:
        lines_ig.append(f"🏡 {specs}")
    lines_ig.append("")
    lines_ig.append("Recorre cada ambiente en este video. Escríbenos por mensaje directo o WhatsApp para coordinar tu visita privada.")
    lines_ig.append("#Propiedades #Inmobiliaria #BienesRaices #HogarIdeal")

    portal_parts = [
        f"{title}{' en ' + loc if loc else ''}.",
        f"Configuración destacada: {specs}." if specs else "Distribución cómoda, luminosa y bien aprovechada en cada espacio.",
        f"Valor: {price}." if price else "",
        "Coordina tu visita para conocer todos sus detalles.",
    ]

    return {
        "provider_used": "local",
        "model_used": "heurístico-local",
        "shots": shot_plans,
        "recommended_filter": rec_filter,
        "recommended_music": rec_music,
        "suggested_title": title,
        "suggested_badge": badge or "EN VENTA",
        "instagram_caption": "\n".join(lines_ig),
        "portal_description": " ".join(p for p in portal_parts if p),
        "note": "Plan creado localmente sin usar APIs externas ni costo.",
    }


def run_ai_director(
    shots: List[Dict[str, Any]],
    overlays: Dict[str, Any],
    settings: Dict[str, Any],
) -> Dict[str, Any]:
    """Use OpenRouter free / DeepSeek if configured; fall back cleanly to local planner."""
    provider = (settings.get("provider") or "none").lower()
    api_key = (settings.get("api_key") or "").strip()

    if provider == "none" or not api_key:
        return local_ai_plan(shots, overlays)

    if provider == "openrouter":
        base_url = (settings.get("base_url") or "https://openrouter.ai/api/v1").rstrip("/")
        model = (settings.get("model") or "openrouter/free").strip()
    elif provider == "deepseek":
        base_url = (settings.get("base_url") or "https://api.deepseek.com/v1").rstrip("/")
        model = (settings.get("model") or "deepseek-chat").strip()
    else:
        base_url = (settings.get("base_url") or "https://openrouter.ai/api/v1").rstrip("/")
        model = (settings.get("model") or "openrouter/free").strip()

    # Check whether we should try sending inline images (OpenRouter VLMs / free router)
    is_vision_candidate = provider == "openrouter" and any(
        tok in model.lower() for tok in ("vl", "vision", "gemini", "gemma-4", "nemotron", "free", "gpt-4", "claude")
    )

    shot_summaries = []
    for idx, sh in enumerate(shots):
        m = _image_metrics(sh["image_path"])
        dm = sh.get("depth_meta") or {}
        shot_summaries.append({
            "id": sh["id"],
            "index": idx,
            "filename": sh.get("original_name", ""),
            "current_label": sh.get("label", ""),
            "brightness": m["brightness"],
            "warmth": m["warmth"],
            "sky_ratio": dm.get("sky_ratio", m["blue_sky"]),
            "depth_complexity": dm.get("edge_ratio", 0.01),
        })

    system_prompt = (
        "Eres un director audiovisual inmobiliario experto en Chile y Latinoamérica. "
        "Responde SIEMPRE en español neutro/chileno elegante, sin inventar datos falsos "
        "(no inventes metros cuadrados, dormitorios ni precios que no se te hayan dado). "
        "Devuelve EXCLUSIVAMENTE un objeto JSON válido con esta estructura exacta:\n"
        "{\n"
        '  "shots": [{"id": "...", "order": 0, "room_type": "fachada|exterior|entrada|living|comedor|cocina|dormitorio|bano|oficina|terraza|jardin|piscina|vista|general", "label": "etiqueta corta 2-4 palabras", "animation": "amplio|retroceso|detalle|arco|orbita_der|orbita_izq|luz_sol|paneo_suave", "reason": "motivo breve"}],\n'
        '  "recommended_filter": "original|luminoso|calido|nitido|moderno_frio|atardecer|lujo_oscuro",\n'
        '  "recommended_music": "luxury|sunset|minimal|coastal|cinematic",\n'
        '  "suggested_title": "título editorial corto (max 6 palabras)",\n'
        '  "suggested_badge": "EN VENTA|ARRIENDO|EXCLUSIVA|RECIÉN PUBLICADA",\n'
        '  "instagram_caption": "copy listo para IG/TikTok con emojis sobrios y hashtags",\n'
        '  "portal_description": "descripción inmobiliaria de 70-110 palabras"\n'
        "}\n"
        "Regla de oro del recorrido: empieza en fachada/exterior, sigue por áreas sociales (living, comedor, cocina), "
        "luego dormitorios/baños, y cierra con la mejor terraza/piscina/vista. No repitas la misma animación dos veces seguidas."
    )

    meta_text = json.dumps({
        "property_title": overlays.get("title", ""),
        "location": overlays.get("location", ""),
        "price": overlays.get("price", ""),
        "specs": overlays.get("specs", ""),
        "badge": overlays.get("badge", "EN VENTA"),
        "shots": shot_summaries,
    }, ensure_ascii=False, indent=2)

    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
    }
    if provider == "openrouter":
        headers["HTTP-Referer"] = "http://localhost:8000"
        headers["X-Title"] = "InmoReel Studio"

    def _call_llm(with_images: bool) -> Optional[Dict[str, Any]]:
        if with_images:
            content: List[Dict[str, Any]] = [
                {"type": "text", "text": f"Analiza estas {len(shots)} fotos inmobiliarias en orden de llegada y crea el plan JSON:\n{meta_text}"}
            ]
            for sh in shots[:12]:
                b64 = _thumb_b64(sh["image_path"], max_side=480)
                if b64:
                    content.append({
                        "type": "image_url",
                        "image_url": {"url": f"data:image/jpeg;base64,{b64}"},
                    })
            user_msg: Dict[str, Any] = {"role": "user", "content": content}
        else:
            user_msg = {"role": "user", "content": f"Crea el plan JSON para estas fotos inmobiliarias usando sus metadatos:\n{meta_text}"}

        payload: Dict[str, Any] = {
            "model": model,
            "messages": [{"role": "system", "content": system_prompt}, user_msg],
            "temperature": 0.35,
            "max_tokens": 1100,
        }
        with httpx.Client(timeout=35.0) as client:
            resp = client.post(f"{base_url}/chat/completions", headers=headers, json=payload)
            resp.raise_for_status()
            data = resp.json()
        raw_txt = data["choices"][0]["message"]["content"]
        return _extract_json_block(raw_txt), data.get("model", model)

    try:
        parsed = None
        model_used = model
        if is_vision_candidate:
            try:
                parsed, model_used = _call_llm(with_images=True)
            except Exception:
                # Some random models behind openrouter/free may be text-only; retry cleanly with metadata!
                parsed, model_used = _call_llm(with_images=False)
        else:
            parsed, model_used = _call_llm(with_images=False)

        if not parsed:
            raise ValueError("El modelo no devolvió JSON válido.")

        valid_ids = {s["id"] for s in shots}
        plan_shots = []
        seen = set()
        for item in parsed.get("shots", []):
            sid = str(item.get("id", ""))
            if sid in valid_ids and sid not in seen:
                seen.add(sid)
                anim = item.get("animation", "amplio")
                if anim not in VALID_ANIMS:
                    anim = "amplio"
                plan_shots.append({
                    "id": sid,
                    "order": int(item.get("order", len(plan_shots))),
                    "room_type": str(item.get("room_type", "general")),
                    "label": str(item.get("label", "")).strip()[:42],
                    "animation": anim,
                    "reason": str(item.get("reason", "")).strip()[:140],
                })
        # Append any shots the LLM omitted
        for idx, sh in enumerate(shots):
            if sh["id"] not in seen:
                plan_shots.append({
                    "id": sh["id"],
                    "order": len(plan_shots) + idx,
                    "room_type": "general",
                    "label": sh.get("label") or f"Ambiente {idx + 1}",
                    "animation": DEFAULT_AI_SEQUENCE[idx % len(DEFAULT_AI_SEQUENCE)],
                    "reason": "Agregado automáticamente.",
                })
        plan_shots.sort(key=lambda x: x["order"])
        for i, ps in enumerate(plan_shots):
            ps["order"] = i

        rf = parsed.get("recommended_filter", "original")
        rm = parsed.get("recommended_music", "luxury")
        return {
            "provider_used": provider,
            "model_used": model_used,
            "shots": plan_shots,
            "recommended_filter": rf if rf in VALID_FILTERS else "nitido",
            "recommended_music": rm if rm in VALID_MUSIC else "luxury",
            "suggested_title": str(parsed.get("suggested_title", "")).strip()[:60],
            "suggested_badge": str(parsed.get("suggested_badge", overlays.get("badge") or "EN VENTA")).strip()[:24],
            "instagram_caption": str(parsed.get("instagram_caption", "")).strip(),
            "portal_description": str(parsed.get("portal_description", "")).strip(),
            "note": f"Plan generado con {provider} ({model_used}).",
        }
    except Exception as exc:
        fb = local_ai_plan(shots, overlays)
        fb["note"] = f"Se usó el planificador local (el proveedor {provider} respondió con error: {type(exc).__name__})."
        return fb
