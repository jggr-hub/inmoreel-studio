"""FastAPI server for InmoReel Studio — 100% local 3D real estate video creator."""
from __future__ import annotations

import ipaddress
import mimetypes
import secrets
import shutil
import socket
import threading
import time
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlparse

import anyio
import cv2
import httpx
from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

try:
    import pillow_heif
    pillow_heif.register_heif_opener()
except Exception:
    pass

from .ai_director import run_ai_director
from .config import (
    ANIMATIONS,
    ASPECT_PRESETS,
    BRAND_KIT_PATH,
    FILTERS,
    FRAMING_MODES,
    FRONTEND_DIR,
    MUSIC_TRACKS,
    SAMPLES_DIR,
    TRANSITIONS,
)
from .depth_engine import estimate_depth, get_session
from .music_engine import ensure_music_library
from .render_engine import (
    OverlayConfig,
    RenderConfig,
    ShotConfig,
    render_project_video,
)
from .storage import (
    create_project,
    delete_project,
    get_brand_kit,
    get_settings,
    list_projects,
    load_project,
    project_dir,
    save_brand_kit,
    save_project,
    save_settings,
)

app = FastAPI(title="InmoReel Studio API", version="1.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def _no_stale_static_cache(request: Request, call_next):
    response = await call_next(request)
    p = request.url.path
    if p == "/" or p.startswith("/static/"):
        response.headers["Cache-Control"] = "no-store, max-age=0"
    return response


# In-memory background job registry
_jobs_lock = threading.Lock()
_jobs: Dict[str, Dict[str, Any]] = {}


def _set_job(job_id: str, **fields: Any) -> None:
    with _jobs_lock:
        if job_id not in _jobs:
            _jobs[job_id] = {"id": job_id, "created_at": time.time()}
        _jobs[job_id].update(fields)


def _optimize_uploaded_image(src: Path, dst: Path, max_side: int = 2200) -> None:
    """Decode & normalize orientation/size (supports JPG/PNG/WEBP/HEIC/AVIF/BMP/TIFF)."""
    from PIL import Image, ImageOps

    with Image.open(src) as im:
        im = ImageOps.exif_transpose(im).convert("RGB")
        w, h = im.size
        if max(w, h) > max_side:
            scale = max_side / float(max(w, h))
            im = im.resize((int(round(w * scale)), int(round(h * scale))), Image.Resampling.LANCZOS)
        im.save(dst, format="JPEG", quality=93, optimize=True)


def _validate_public_http_url(raw_url: str) -> str:
    url = raw_url.strip()
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("URL inválida (usa un enlace https:// o http://).")
    host = parsed.hostname
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as exc:
        raise ValueError(f"No se pudo resolver el dominio: {host}") from exc
    for info in infos:
        ip_str = info[4][0]
        ip = ipaddress.ip_address(ip_str)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("Por seguridad no se permiten direcciones internas o locales.")
    return url


@app.on_event("startup")
def _startup() -> None:
    # Pre-generate royalty-free stereo music library once on boot (fast, ~1s total if missing)
    ensure_music_library()


# ---------------------------------------------------------------------------
# Metadata & Music preview
# ---------------------------------------------------------------------------

@app.get("/api/config")
def api_config() -> Dict[str, Any]:
    return {
        "aspects": [{"id": k, **v} for k, v in ASPECT_PRESETS.items()],
        "animations": ANIMATIONS,
        "filters": FILTERS,
        "transitions": TRANSITIONS,
        "framing_modes": FRAMING_MODES,
        "music_tracks": MUSIC_TRACKS,
        "depth_model_ready": True,
        "ai_provider_presets": [
            {
                "id": "none",
                "name": "Sin API (100% local gratis)",
                "base_url": "",
                "model": "",
                "note": "El motor 3D y el planificador local funcionan sin claves ni costos.",
            },
            {
                "id": "openrouter",
                "name": "OpenRouter Free (con visión opcional)",
                "base_url": "https://openrouter.ai/api/v1",
                "model": "openrouter/free",
                "note": "Modelos gratuitos (ej: openrouter/free, nvidia/nemotron-3.5-super-vl:free, google/gemma-4-31b-it:free).",
            },
            {
                "id": "deepseek",
                "name": "DeepSeek API",
                "base_url": "https://api.deepseek.com/v1",
                "model": "deepseek-chat",
                "note": "Excelente redacción comercial inmobiliaria en español a bajo costo.",
            },
            {
                "id": "custom",
                "name": "Compatible OpenAI (custom)",
                "base_url": "https://openrouter.ai/api/v1",
                "model": "",
                "note": "Cualquier endpoint /chat/completions compatible (Ollama, Groq, LM Studio, etc.).",
            },
        ],
    }


@app.get("/api/health")
def api_health() -> Dict[str, Any]:
    return {"ok": True, "service": "InmoReel Studio"}


@app.get("/api/music/{track_id}")
def api_music_preview(track_id: str) -> FileResponse:
    lib = ensure_music_library()
    if track_id not in lib:
        raise HTTPException(404, "Pista no encontrada")
    return FileResponse(lib[track_id], media_type="audio/wav")


# ---------------------------------------------------------------------------
# Brand Kit
# ---------------------------------------------------------------------------

@app.get("/api/brand-kit")
def api_get_brand_kit() -> Dict[str, Any]:
    return get_brand_kit()


class BrandKitPayload(BaseModel):
    agent_name: Optional[str] = None
    phone: Optional[str] = None
    email: Optional[str] = None
    website: Optional[str] = None
    cta_text: Optional[str] = None
    logo_position: Optional[str] = None
    default_badge: Optional[str] = None


@app.post("/api/brand-kit")
def api_save_brand_kit(payload: BrandKitPayload) -> Dict[str, Any]:
    return save_brand_kit(payload.model_dump(exclude_none=True))


@app.post("/api/brand-kit/logo")
async def api_upload_brand_logo(file: UploadFile = File(...)) -> Dict[str, Any]:
    from PIL import Image, ImageOps
    import io

    content = await file.read()
    if len(content) > 15 * 1024 * 1024:
        raise HTTPException(400, "El logo supera el máximo de 15 MB.")
    try:
        with Image.open(io.BytesIO(content)) as im:
            im = ImageOps.exif_transpose(im).convert("RGBA")
            im.thumbnail((1200, 1200), Image.Resampling.LANCZOS)
            fname = "brand_logo.png"
            dst = BRAND_KIT_PATH.parent / fname
            im.save(dst, format="PNG")
    except Exception:
        raise HTTPException(400, "No se pudo leer el logo. Usa PNG, JPG, WEBP o HEIC.")
    return save_brand_kit({"logo_filename": fname})


@app.delete("/api/brand-kit/logo")
def api_delete_brand_logo() -> Dict[str, Any]:
    kit = get_brand_kit()
    if kit.get("logo_path"):
        Path(kit["logo_path"]).unlink(missing_ok=True)
    return save_brand_kit({"logo_filename": ""})


@app.get("/api/brand-kit/logo")
def api_get_brand_logo() -> FileResponse:
    kit = get_brand_kit()
    lp = kit.get("logo_path", "")
    if not lp or not Path(lp).exists():
        raise HTTPException(404, "Sin logo guardado")
    mt, _ = mimetypes.guess_type(lp)
    return FileResponse(lp, media_type=mt or "image/png")


# ---------------------------------------------------------------------------
# Optional AI Provider Settings (OpenRouter Free / DeepSeek)
# ---------------------------------------------------------------------------

@app.get("/api/settings")
def api_get_settings() -> Dict[str, Any]:
    return get_settings(mask_key=True)


class SettingsPayload(BaseModel):
    provider: Optional[str] = None
    api_key: Optional[str] = None
    clear_api_key: Optional[bool] = False
    base_url: Optional[str] = None
    model: Optional[str] = None


@app.post("/api/settings")
def api_save_settings(payload: SettingsPayload) -> Dict[str, Any]:
    return save_settings(payload.model_dump())


# ---------------------------------------------------------------------------
# Projects CRUD
# ---------------------------------------------------------------------------

@app.get("/api/projects")
def api_list_projects() -> List[Dict[str, Any]]:
    return list_projects()


class CreateProjectPayload(BaseModel):
    name: str = "Nuevo recorrido"


@app.post("/api/projects")
def api_create_project(payload: CreateProjectPayload) -> Dict[str, Any]:
    return create_project(payload.name.strip() or "Nuevo recorrido")


@app.get("/api/projects/{pid}")
def api_get_project(pid: str) -> Dict[str, Any]:
    try:
        return load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    except ValueError as e:
        raise HTTPException(400, str(e))


class PatchProjectPayload(BaseModel):
    name: Optional[str] = None
    shots: Optional[List[Dict[str, Any]]] = None
    settings: Optional[Dict[str, Any]] = None
    overlays: Optional[Dict[str, Any]] = None
    ai_copy: Optional[Dict[str, Any]] = None


@app.patch("/api/projects/{pid}")
def api_patch_project(pid: str, payload: PatchProjectPayload) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    if payload.name is not None:
        proj["name"] = payload.name.strip() or proj["name"]
    if payload.shots is not None:
        # Preserve trusted server-side paths by matching existing IDs
        by_id = {s["id"]: s for s in proj["shots"]}
        new_shots = []
        for incoming in payload.shots:
            sid = incoming.get("id")
            if sid in by_id:
                merged = dict(by_id[sid])
                for field in ("animation", "duration_s", "parallax", "label", "room_type"):
                    if field in incoming and incoming[field] is not None:
                        merged[field] = incoming[field]
                new_shots.append(merged)
        proj["shots"] = new_shots
    if payload.settings is not None:
        proj["settings"].update(payload.settings)
    if payload.overlays is not None:
        proj["overlays"].update(payload.overlays)
    if payload.ai_copy is not None:
        proj["ai_copy"].update(payload.ai_copy)
    return save_project(proj)


@app.delete("/api/projects/{pid}")
def api_delete_project(pid: str) -> Dict[str, Any]:
    delete_project(pid)
    return {"deleted": pid}


# ---------------------------------------------------------------------------
# Photos & Instant 3D Depth Extraction
# ---------------------------------------------------------------------------

def _register_photo(pid: str, proj: Dict[str, Any], src_path: Path, original_name: str, default_label: str = "", default_room: str = "general") -> Dict[str, Any]:
    pdir = project_dir(pid)
    shot_id = secrets.token_hex(4)
    dst = pdir / "photos" / f"{shot_id}.jpg"
    _optimize_uploaded_image(src_path, dst)

    _, depth_meta = estimate_depth(dst, cache_dir=pdir / "depth")

    shot = {
        "id": shot_id,
        "original_name": original_name,
        "image_path": str(dst),
        "animation": "auto",
        "duration_s": float(proj["settings"].get("duration_per_shot", 2.8)),
        "parallax": 1.0,
        "label": default_label,
        "room_type": default_room,
        "depth_meta": depth_meta,
    }
    proj["shots"].append(shot)
    return shot


@app.post("/api/projects/{pid}/photos")
async def api_upload_photos(pid: str, files: List[UploadFile] = File(...)) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")

    pdir = project_dir(pid)
    tmp_dir = pdir / "tmp"
    tmp_dir.mkdir(exist_ok=True)
    added = []
    skipped: List[str] = []
    for uf in files:
        raw_name = uf.filename or "foto.jpg"
        ext = Path(raw_name).suffix.lower() or ".img"
        if len(ext) > 8:
            ext = ".img"
        tmp_path = tmp_dir / f"{secrets.token_hex(4)}{ext}"
        data = await uf.read()
        if not data:
            skipped.append(f"{raw_name} (archivo vacío)")
            continue
        if len(data) > 40 * 1024 * 1024:
            skipped.append(f"{raw_name} (supera 40 MB)")
            continue
        tmp_path.write_bytes(data)
        try:
            sh = await anyio.to_thread.run_sync(_register_photo, pid, proj, tmp_path, raw_name)
            added.append(sh)
        except Exception:
            skipped.append(raw_name)
        finally:
            tmp_path.unlink(missing_ok=True)

    if not added:
        detail = "No se pudieron procesar las imágenes (usa JPG, PNG, WEBP, HEIC o AVIF)."
        if skipped:
            detail += f" Revisar: {', '.join(skipped[:3])}"
        raise HTTPException(400, detail)
    save_project(proj)
    return {"added": added, "skipped": skipped, "project": proj}


class PhotosUrlPayload(BaseModel):
    urls: List[str]


@app.post("/api/projects/{pid}/photos-url")
async def api_upload_photos_url(pid: str, payload: PhotosUrlPayload) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")

    urls = [u.strip() for u in payload.urls if u and u.strip()]
    if not urls:
        raise HTTPException(400, "Pega al menos un enlace de imagen.")

    pdir = project_dir(pid)
    tmp_dir = pdir / "tmp"
    tmp_dir.mkdir(exist_ok=True)
    added = []
    errors: List[str] = []

    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True, headers={"User-Agent": "InmoReelStudio/1.1"}) as client:
        for raw_url in urls[:15]:
            tmp_path = tmp_dir / f"{secrets.token_hex(4)}.img"
            try:
                safe_url = _validate_public_http_url(raw_url)
                resp = await client.get(safe_url)
                resp.raise_for_status()
                content = resp.content
                if len(content) > 25 * 1024 * 1024:
                    errors.append(f"{raw_url[:48]} (supera 25 MB)")
                    continue
                tmp_path.write_bytes(content)
                fname = Path(urlparse(safe_url).path).name or "foto_url.jpg"
                sh = await anyio.to_thread.run_sync(_register_photo, pid, proj, tmp_path, fname)
                added.append(sh)
            except Exception as exc:
                errors.append(f"{raw_url[:48]} ({exc})")
            finally:
                tmp_path.unlink(missing_ok=True)

    if not added:
        raise HTTPException(400, f"No se pudo descargar ninguna imagen válida. {errors[0] if errors else ''}".strip())
    save_project(proj)
    return {"added": added, "errors": errors, "project": proj}


@app.post("/api/projects/{pid}/demo")
def api_load_demo_photos(pid: str) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")

    sample_defs = [
        ("01_exterior_piscina.jpg", "Exterior y piscina", "exterior"),
        ("02_living_doble_altura.jpg", "Living doble altura", "living"),
        ("03_dormitorio_jacuzzi.jpg", "Suite con jacuzzi", "dormitorio"),
        ("04_piscina_atardecer.jpg", "Atardecer frente al mar", "vista"),
    ]
    added = []
    for fname, label, rtype in sample_defs:
        sp = SAMPLES_DIR / fname
        if sp.exists():
            added.append(_register_photo(pid, proj, sp, fname, default_label=label, default_room=rtype))

    if not proj["overlays"].get("title"):
        proj["overlays"]["title"] = "Villa Horizonte Azul"
        proj["overlays"]["location"] = "Zapallar · V Región"
        proj["overlays"]["price"] = "UF 28.500"
        proj["overlays"]["specs"] = "4 dorm · 4 baños · 380 m²"
        proj["overlays"]["show_room_labels"] = True
    proj["name"] = "Demo Villa Horizonte"
    save_project(proj)
    return {"added": added, "project": proj}


@app.delete("/api/projects/{pid}/photos/{shot_id}")
def api_delete_photo(pid: str, shot_id: str) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    pdir = project_dir(pid)
    proj["shots"] = [s for s in proj["shots"] if s["id"] != shot_id]
    (pdir / "photos" / f"{shot_id}.jpg").unlink(missing_ok=True)
    for suf in ("_depth.npy", "_depth.png", "_depth_color.jpg", "_depth_meta.json"):
        (pdir / "depth" / f"{shot_id}{suf}").unlink(missing_ok=True)
    save_project(proj)
    return {"project": proj}


@app.get("/api/projects/{pid}/photos/{shot_id}/image")
def api_get_photo_image(pid: str, shot_id: str) -> FileResponse:
    p = project_dir(pid) / "photos" / f"{shot_id}.jpg"
    if not p.exists():
        raise HTTPException(404, "Foto no encontrada")
    return FileResponse(p, media_type="image/jpeg")


@app.get("/api/projects/{pid}/photos/{shot_id}/depth")
def api_get_photo_depth(pid: str, shot_id: str) -> FileResponse:
    p = project_dir(pid) / "depth" / f"{shot_id}_depth.png"
    if not p.exists():
        raise HTTPException(404, "Mapa de profundidad no encontrado")
    return FileResponse(p, media_type="image/png")


@app.get("/api/projects/{pid}/photos/{shot_id}/depth-color")
def api_get_photo_depth_color(pid: str, shot_id: str) -> FileResponse:
    p = project_dir(pid) / "depth" / f"{shot_id}_depth_color.jpg"
    if not p.exists():
        raise HTTPException(404, "Vista previa de profundidad no encontrada")
    return FileResponse(p, media_type="image/jpeg")


@app.post("/api/projects/{pid}/music")
async def api_upload_custom_music(pid: str, file: UploadFile = File(...)) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    ext = Path(file.filename or "audio.mp3").suffix.lower()
    if ext not in (".mp3", ".wav", ".m4a", ".aac", ".ogg"):
        raise HTTPException(400, "Sube un archivo MP3, WAV, M4A, AAC u OGG.")
    pdir = project_dir(pid)
    dst = pdir / f"custom_music{ext}"
    dst.write_bytes(await file.read())
    proj["settings"]["custom_music_filename"] = dst.name
    proj["settings"]["music_id"] = "custom"
    save_project(proj)
    return {"filename": dst.name, "project": proj}


# ---------------------------------------------------------------------------
# Optional AI Director (OpenRouter Free / DeepSeek / Local zero-API)
# ---------------------------------------------------------------------------

class AIDirectorPayload(BaseModel):
    apply: bool = True


@app.post("/api/projects/{pid}/ai-director")
def api_ai_director(pid: str, payload: AIDirectorPayload) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    if not proj["shots"]:
        raise HTTPException(400, "Primero sube al menos una foto.")

    settings = get_settings(mask_key=False)
    plan = run_ai_director(proj["shots"], proj["overlays"], settings)

    if payload.apply:
        by_id = {s["id"]: s for s in proj["shots"]}
        reordered = []
        for item in plan["shots"]:
            if item["id"] in by_id:
                sh = by_id[item["id"]]
                sh["animation"] = item["animation"]
                sh["room_type"] = item["room_type"]
                if item.get("label"):
                    sh["label"] = item["label"]
                reordered.append(sh)
        proj["shots"] = reordered
        proj["settings"]["filter_id"] = plan["recommended_filter"]
        if proj["settings"].get("music_id") != "custom":
            proj["settings"]["music_id"] = plan["recommended_music"]
        if not proj["overlays"].get("title") and plan.get("suggested_title"):
            proj["overlays"]["title"] = plan["suggested_title"]
        if plan.get("suggested_badge"):
            proj["overlays"]["badge"] = plan["suggested_badge"]
        proj["ai_copy"] = {
            "instagram_caption": plan.get("instagram_caption", ""),
            "portal_description": plan.get("portal_description", ""),
            "provider_used": plan.get("provider_used", "local"),
            "model_used": plan.get("model_used", ""),
        }
        save_project(proj)

    return {"plan": plan, "project": proj}


# ---------------------------------------------------------------------------
# Video Render Pipeline (background thread + live progress)
# ---------------------------------------------------------------------------

def _build_render_config(proj: Dict[str, Any], aspect: str) -> RenderConfig:
    pdir = project_dir(proj["id"])
    st = proj["settings"]
    ov = proj["overlays"]
    bk = get_brand_kit()

    logo_path = bk.get("logo_path", "") if ov.get("use_brand_logo", True) else ""
    custom_music = ""
    if st.get("music_id") == "custom" and st.get("custom_music_filename"):
        cm = pdir / st["custom_music_filename"]
        if cm.exists():
            custom_music = str(cm)

    shots = [
        ShotConfig(
            id=s["id"],
            image_path=s["image_path"],
            animation=s.get("animation", "auto"),
            duration_s=float(s.get("duration_s", st.get("duration_per_shot", 2.8))),
            parallax=float(s.get("parallax", 1.0)),
            label=s.get("label", ""),
            room_type=s.get("room_type", "general"),
        )
        for s in proj["shots"]
    ]

    return RenderConfig(
        shots=shots,
        aspect=aspect,
        quality=st.get("quality", "fast"),
        fps=24,
        filter_id=st.get("filter_id", "original"),
        transition=st.get("transition", "cut"),
        framing=st.get("framing", "smart_fill"),
        music_id="custom" if custom_music else st.get("music_id", "auto"),
        custom_music_path=custom_music,
        music_volume=float(st.get("music_volume", 0.78)),
        parallax_global=float(st.get("parallax_global", 1.0)),
        overlays=OverlayConfig(
            show_title=bool(ov.get("show_title", True)),
            badge=ov.get("badge", ""),
            title=ov.get("title", ""),
            location=ov.get("location", ""),
            price=ov.get("price", ""),
            specs=ov.get("specs", ""),
            show_room_labels=bool(ov.get("show_room_labels", False)),
            logo_path=logo_path,
            logo_position=ov.get("logo_position", "top-right"),
            show_contact_endcard=bool(ov.get("show_contact_endcard", True)),
            agent_name=ov.get("agent_name", ""),
            phone=ov.get("phone", ""),
            email=ov.get("email", ""),
            website=ov.get("website", ""),
            cta_text=ov.get("cta_text", "Agenda tu visita"),
        ),
        export_individual_clips=bool(st.get("export_individual_clips", True)),
    )


def _render_worker(job_id: str, pid: str) -> None:
    try:
        proj = load_project(pid)
        pdir = project_dir(pid)
        st = proj["settings"]
        primary_aspect = st.get("aspect", "16:9")
        aspects = [primary_aspect]
        if st.get("export_both_aspects"):
            alt = "9:16" if primary_aspect == "16:9" else "16:9"
            aspects.append(alt)

        results: List[Dict[str, Any]] = []
        ts = int(time.time())
        for a_idx, aspect in enumerate(aspects):
            safe_aspect = aspect.replace(":", "x")
            out_name = f"inmoreel_{safe_aspect}_{ts}.mp4"
            out_path = pdir / "outputs" / out_name
            clips_sub = pdir / "clips" / f"{safe_aspect}_{ts}"
            if st.get("export_individual_clips", True):
                clips_sub.mkdir(parents=True, exist_ok=True)

            cfg = _build_render_config(proj, aspect)

            def _cb(pct: float, msg: str, base_i: int = a_idx, total_a: int = len(aspects), asp: str = aspect) -> None:
                scaled = (base_i / total_a) * 100.0 + (pct / total_a)
                prefix = f"[{asp}] " if total_a > 1 else ""
                _set_job(job_id, status="running", progress=round(scaled, 1), message=f"{prefix}{msg}")

            info = render_project_video(
                cfg,
                out_path,
                cache_dir=pdir / "depth",
                clips_dir=clips_sub if cfg.export_individual_clips else None,
                progress_cb=_cb,
            )
            info["aspect"] = aspect
            info["filename"] = out_name
            info["url"] = f"/api/projects/{pid}/download/{out_name}"
            info["created_at"] = ts
            info["clip_files"] = [
                {
                    "name": Path(cp).name,
                    "url": f"/api/projects/{pid}/clip/{clips_sub.name}/{Path(cp).name}",
                }
                for cp in info.get("clips", [])
            ]
            results.append(info)

        # Build convenience ZIP containing latest video(s) + individual clips
        zip_name = f"inmoreel_pack_{ts}.zip"
        zip_path = pdir / "outputs" / zip_name
        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_STORED) as zf:
            for r in results:
                zf.write(r["output_path"], arcname=r["filename"])
                for cf in r.get("clips", []):
                    cp = Path(cf)
                    if cp.exists():
                        zf.write(cp, arcname=f"clips_{r['aspect'].replace(':', 'x')}/{cp.name}")

        proj = load_project(pid)
        proj["renders"] = results + proj.get("renders", [])
        proj["latest_zip"] = {
            "filename": zip_name,
            "url": f"/api/projects/{pid}/download/{zip_name}",
        }
        save_project(proj)

        _set_job(
            job_id,
            status="done",
            progress=100.0,
            message="Video listo para ver y descargar.",
            results=results,
            zip_url=f"/api/projects/{pid}/download/{zip_name}",
        )
    except Exception as exc:
        _set_job(job_id, status="error", progress=0.0, message=str(exc))


@app.post("/api/projects/{pid}/render")
def api_start_render(pid: str) -> Dict[str, Any]:
    try:
        proj = load_project(pid)
    except FileNotFoundError:
        raise HTTPException(404, "Proyecto no encontrado")
    if not proj["shots"]:
        raise HTTPException(400, "Sube al menos una foto antes de exportar.")

    job_id = secrets.token_hex(6)
    _set_job(job_id, status="queued", progress=0.0, message="Preparando renderizado 3D...", project_id=pid)
    t = threading.Thread(target=_render_worker, args=(job_id, pid), daemon=True)
    t.start()
    return {"job_id": job_id}


@app.get("/api/jobs/{job_id}")
def api_get_job(job_id: str) -> Dict[str, Any]:
    with _jobs_lock:
        job = _jobs.get(job_id)
    if not job:
        raise HTTPException(404, "Trabajo no encontrado")
    return job


@app.api_route("/api/projects/{pid}/download/{filename}", methods=["GET", "HEAD"])
def api_download_output(pid: str, filename: str) -> FileResponse:
    safe_name = Path(filename).name
    p = project_dir(pid) / "outputs" / safe_name
    if not p.exists():
        raise HTTPException(404, "Archivo no encontrado")
    mt = "application/zip" if safe_name.endswith(".zip") else "video/mp4"
    return FileResponse(p, media_type=mt, filename=safe_name)


@app.api_route("/api/projects/{pid}/clip/{batch}/{filename}", methods=["GET", "HEAD"])
def api_download_clip(pid: str, batch: str, filename: str) -> FileResponse:
    safe_batch = Path(batch).name
    safe_name = Path(filename).name
    p = project_dir(pid) / "clips" / safe_batch / safe_name
    if not p.exists():
        raise HTTPException(404, "Clip no encontrado")
    return FileResponse(p, media_type="video/mp4", filename=safe_name)


# ---------------------------------------------------------------------------
# Static Frontend
# ---------------------------------------------------------------------------

app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html")
