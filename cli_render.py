#!/usr/bin/env python3
"""Batch CLI renderer for InmoReel Studio.

Automate 10–30+ real estate walkthrough videos per month straight from a folder
of photos — zero paid video APIs required.

Example:
  python3 cli_render.py ./fotos_depto \
    --title "Penthouse Parque Arauco" \
    --location "Las Condes, Santiago" \
    --price "UF 18.900" \
    --specs "3 dorm · 3 baños · 185 m²" \
    --aspect both \
    --quality hd \
    --music luxury \
    --filter nitido \
    --agent "Tu Corredora" \
    --phone "+56 9 1234 5678" \
    --logo ./logo.png \
    --ai-director \
    --out ./salida/penthouse.mp4
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR))

from backend.ai_director import run_ai_director
from backend.render_engine import OverlayConfig, RenderConfig, ShotConfig, render_project_video
from backend.storage import get_settings


def main() -> None:
    parser = argparse.ArgumentParser(description="Genera recorridos 3D inmobiliarios desde fotos locales (sin APIs de video de pago).")
    parser.add_argument("input_dir", help="Carpeta con fotos (.jpg, .jpeg, .png, .webp)")
    parser.add_argument("--out", default="./inmoreel_output.mp4", help="Ruta del archivo MP4 de salida")
    parser.add_argument("--aspect", choices=["16:9", "9:16", "1:1", "both"], default="16:9", help="Formato de video")
    parser.add_argument("--quality", choices=["fast", "hd"], default="hd", help="fast=720p, hd=1080p")
    parser.add_argument("--duration", type=float, default=2.8, help="Segundos por foto (default: 2.8)")
    parser.add_argument("--parallax", type=float, default=1.0, help="Intensidad de efecto 3D (0.0 a 1.5)")
    parser.add_argument("--filter", default="original", choices=["original", "luminoso", "calido", "nitido", "moderno_frio", "atardecer", "lujo_oscuro"])
    parser.add_argument("--transition", default="cut", choices=["cut", "crossfade", "dip_warm"])
    parser.add_argument("--framing", default="smart_fill", choices=["smart_fill", "pan_across", "blur_fit"])
    parser.add_argument("--music", default="auto", help="auto|none|luxury|sunset|minimal|coastal|cinematic o ruta a MP3/WAV")
    parser.add_argument("--title", default="")
    parser.add_argument("--badge", default="EN VENTA")
    parser.add_argument("--location", default="")
    parser.add_argument("--price", default="")
    parser.add_argument("--specs", default="")
    parser.add_argument("--room-labels", action="store_true", help="Mostrar etiqueta de cada ambiente")
    parser.add_argument("--logo", default="", help="Ruta a logo PNG/JPG")
    parser.add_argument("--agent", default="")
    parser.add_argument("--phone", default="")
    parser.add_argument("--email", default="")
    parser.add_argument("--website", default="")
    parser.add_argument("--cta", default="Agenda tu visita")
    parser.add_argument("--no-endcard", action="store_true")
    parser.add_argument("--clips", action="store_true", help="Exportar también cada toma como MP4 separado")
    parser.add_argument("--ai-director", action="store_true", help="Auto-ordenar fotos y asignar movimientos (OpenRouter/DeepSeek si está configurado, o local)")
    args = parser.parse_args()

    in_dir = Path(args.input_dir)
    if not in_dir.is_dir():
        sys.exit(f"Error: la carpeta no existe: {in_dir}")

    exts = {".jpg", ".jpeg", ".png", ".webp"}
    photos = sorted(p for p in in_dir.iterdir() if p.is_file() and p.suffix.lower() in exts)
    if not photos:
        sys.exit(f"Error: no se encontraron fotos en {in_dir}")

    print(f"Encontradas {len(photos)} fotos en {in_dir}")
    shot_dicts = [
        {"id": str(i + 1), "original_name": p.name, "image_path": str(p), "label": "", "animation": "auto", "room_type": "general"}
        for i, p in enumerate(photos)
    ]

    overlays_dict = {
        "title": args.title,
        "badge": args.badge,
        "location": args.location,
        "price": args.price,
        "specs": args.specs,
    }

    if args.ai_director:
        print("Ejecutando Director IA...")
        plan = run_ai_director(shot_dicts, overlays_dict, get_settings(mask_key=False))
        print(f"  -> {plan['note']}")
        by_id = {s["id"]: s for s in shot_dicts}
        shot_dicts = [
            {**by_id[it["id"]], "animation": it["animation"], "label": it["label"], "room_type": it["room_type"]}
            for it in plan["shots"]
            if it["id"] in by_id
        ]
        if args.filter == "original" and plan.get("recommended_filter"):
            args.filter = plan["recommended_filter"]
        if args.music == "auto" and plan.get("recommended_music"):
            args.music = plan["recommended_music"]
        if not args.title and plan.get("suggested_title"):
            args.title = plan["suggested_title"]
        copy_path = Path(args.out).with_suffix(".copy.json")
        copy_path.parent.mkdir(parents=True, exist_ok=True)
        copy_path.write_text(json.dumps({
            "instagram_caption": plan.get("instagram_caption", ""),
            "portal_description": plan.get("portal_description", ""),
        }, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  -> Copy comercial guardado en {copy_path}")

    custom_music = ""
    music_id = args.music
    if music_id not in ("auto", "none", "luxury", "sunset", "minimal", "coastal", "cinematic") and Path(music_id).exists():
        custom_music = music_id
        music_id = "custom"

    shots = [
        ShotConfig(
            id=s["id"],
            image_path=s["image_path"],
            animation=s["animation"],
            duration_s=args.duration,
            parallax=1.0,
            label=s.get("label", ""),
            room_type=s.get("room_type", "general"),
        )
        for s in shot_dicts
    ]

    aspects = ["16:9", "9:16"] if args.aspect == "both" else [args.aspect]
    out_base = Path(args.out)
    cache_dir = in_dir / ".inmoreel_depth_cache"

    for asp in aspects:
        target = out_base if len(aspects) == 1 else out_base.with_name(f"{out_base.stem}_{asp.replace(':', 'x')}{out_base.suffix}")
        cfg = RenderConfig(
            shots=shots,
            aspect=asp,
            quality=args.quality,
            filter_id=args.filter,
            transition=args.transition,
            framing=args.framing,
            music_id=music_id,
            custom_music_path=custom_music,
            parallax_global=args.parallax,
            overlays=OverlayConfig(
                show_title=bool(args.title or args.location or args.price or args.specs),
                badge=args.badge,
                title=args.title,
                location=args.location,
                price=args.price,
                specs=args.specs,
                show_room_labels=args.room_labels,
                logo_path=args.logo,
                show_contact_endcard=not args.no_endcard and bool(args.agent or args.phone or args.email or args.website),
                agent_name=args.agent,
                phone=args.phone,
                email=args.email,
                website=args.website,
                cta_text=args.cta,
            ),
            export_individual_clips=args.clips,
        )
        clips_dir = target.with_name(f"{target.stem}_clips") if args.clips else None
        print(f"\nRenderizando {asp} ({args.quality}) -> {target}")
        res = render_project_video(
            cfg, target, cache_dir=cache_dir, clips_dir=clips_dir,
            progress_cb=lambda p, m: print(f"  [{p:5.1f}%] {m}"),
        )
        print(f"Listo: {res['output_path']} ({res['duration_s']}s, {res['size_mb']} MB, en {res['elapsed_s']}s)")


if __name__ == "__main__":
    main()
