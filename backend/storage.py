"""Simple JSON-backed persistence for projects, Brand Kit, and optional AI settings."""
from __future__ import annotations

import json
import re
import secrets
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from .config import BRAND_KIT_PATH, PROJECTS_DIR, SETTINGS_PATH

_lock = threading.Lock()

DEFAULT_BRAND_KIT: Dict[str, Any] = {
    "agent_name": "",
    "phone": "",
    "email": "",
    "website": "",
    "cta_text": "Agenda tu visita",
    "logo_filename": "",
    "logo_position": "top-right",
    "default_badge": "EN VENTA",
}

DEFAULT_SETTINGS: Dict[str, Any] = {
    "provider": "none",  # none | openrouter | deepseek | custom
    "api_key": "",
    "base_url": "https://openrouter.ai/api/v1",
    "model": "openrouter/free",
}


def _read_json(path: Path, default: Dict[str, Any]) -> Dict[str, Any]:
    if not path.exists():
        return dict(default)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            merged = dict(default)
            merged.update(data)
            return merged
    except Exception:
        pass
    return dict(default)


def _write_json(path: Path, data: Dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


# ---------------------------------------------------------------------------
# Brand Kit
# ---------------------------------------------------------------------------

def get_brand_kit() -> Dict[str, Any]:
    with _lock:
        kit = _read_json(BRAND_KIT_PATH, DEFAULT_BRAND_KIT)
    if kit.get("logo_filename"):
        lp = BRAND_KIT_PATH.parent / kit["logo_filename"]
        kit["logo_exists"] = lp.exists()
        kit["logo_path"] = str(lp) if lp.exists() else ""
    else:
        kit["logo_exists"] = False
        kit["logo_path"] = ""
    return kit


def save_brand_kit(updates: Dict[str, Any]) -> Dict[str, Any]:
    with _lock:
        cur = _read_json(BRAND_KIT_PATH, DEFAULT_BRAND_KIT)
        for k in DEFAULT_BRAND_KIT:
            if k in updates and updates[k] is not None:
                cur[k] = updates[k]
        _write_json(BRAND_KIT_PATH, cur)
    return get_brand_kit()


# ---------------------------------------------------------------------------
# Optional AI Settings (stored locally only)
# ---------------------------------------------------------------------------

def get_settings(mask_key: bool = True) -> Dict[str, Any]:
    with _lock:
        s = _read_json(SETTINGS_PATH, DEFAULT_SETTINGS)
    if mask_key:
        out = dict(s)
        key = s.get("api_key", "")
        out["has_api_key"] = bool(key)
        out["api_key_masked"] = (key[:6] + "…" + key[-4:]) if len(key) > 12 else ("••••" if key else "")
        out["api_key"] = ""
        return out
    return s


def save_settings(updates: Dict[str, Any]) -> Dict[str, Any]:
    with _lock:
        cur = _read_json(SETTINGS_PATH, DEFAULT_SETTINGS)
        for k in ("provider", "base_url", "model"):
            if k in updates and updates[k] is not None:
                cur[k] = str(updates[k]).strip()
        if "api_key" in updates and updates["api_key"] is not None:
            new_key = str(updates["api_key"]).strip()
            # Empty string only clears if clear_api_key=True
            if new_key or updates.get("clear_api_key"):
                cur["api_key"] = new_key
        _write_json(SETTINGS_PATH, cur)
    return get_settings(mask_key=True)


# ---------------------------------------------------------------------------
# Projects
# ---------------------------------------------------------------------------

_SAFE_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{4,40}$")


def validate_project_id(pid: str) -> str:
    if not _SAFE_ID_RE.match(pid):
        raise ValueError("ID de proyecto inválido")
    return pid


def project_dir(pid: str) -> Path:
    validate_project_id(pid)
    return PROJECTS_DIR / pid


def create_project(name: str = "Nuevo recorrido") -> Dict[str, Any]:
    pid = secrets.token_urlsafe(8).replace("-", "a").replace("_", "b")[:10]
    pdir = project_dir(pid)
    for sub in ("photos", "depth", "outputs", "clips"):
        (pdir / sub).mkdir(parents=True, exist_ok=True)
    bk = get_brand_kit()
    now = int(time.time())
    data: Dict[str, Any] = {
        "id": pid,
        "name": name,
        "created_at": now,
        "updated_at": now,
        "shots": [],
        "settings": {
            "aspect": "16:9",
            "quality": "fast",
            "duration_per_shot": 2.8,
            "filter_id": "original",
            "transition": "cut",
            "framing": "smart_fill",
            "music_id": "auto",
            "music_volume": 0.78,
            "custom_music_filename": "",
            "parallax_global": 1.0,
            "export_individual_clips": True,
            "export_both_aspects": False,
        },
        "overlays": {
            "show_title": True,
            "badge": bk.get("default_badge") or "EN VENTA",
            "title": "",
            "location": "",
            "price": "",
            "specs": "",
            "show_room_labels": False,
            "use_brand_logo": True,
            "logo_position": bk.get("logo_position") or "top-right",
            "show_contact_endcard": True,
            "agent_name": bk.get("agent_name") or "",
            "phone": bk.get("phone") or "",
            "email": bk.get("email") or "",
            "website": bk.get("website") or "",
            "cta_text": bk.get("cta_text") or "Agenda tu visita",
        },
        "ai_copy": {
            "instagram_caption": "",
            "portal_description": "",
            "provider_used": "",
        },
        "renders": [],
    }
    with _lock:
        _write_json(pdir / "project.json", data)
    return data


def load_project(pid: str) -> Dict[str, Any]:
    pdir = project_dir(pid)
    jp = pdir / "project.json"
    if not jp.exists():
        raise FileNotFoundError(f"Proyecto no encontrado: {pid}")
    with _lock:
        return _read_json(jp, {})


def save_project(data: Dict[str, Any]) -> Dict[str, Any]:
    pid = data["id"]
    pdir = project_dir(pid)
    data["updated_at"] = int(time.time())
    with _lock:
        _write_json(pdir / "project.json", data)
    return data


def list_projects() -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    if not PROJECTS_DIR.exists():
        return items
    for pdir in PROJECTS_DIR.iterdir():
        jp = pdir / "project.json"
        if jp.is_file():
            try:
                d = json.loads(jp.read_text(encoding="utf-8"))
                items.append({
                    "id": d.get("id", pdir.name),
                    "name": d.get("name", "Recorrido"),
                    "updated_at": d.get("updated_at", 0),
                    "photo_count": len(d.get("shots", [])),
                    "has_render": bool(d.get("renders")),
                    "title": d.get("overlays", {}).get("title", ""),
                    "cover_shot_id": d["shots"][0]["id"] if d.get("shots") else "",
                })
            except Exception:
                continue
    items.sort(key=lambda x: x["updated_at"], reverse=True)
    return items


def delete_project(pid: str) -> None:
    pdir = project_dir(pid)
    if pdir.exists():
        shutil.rmtree(pdir, ignore_errors=True)
