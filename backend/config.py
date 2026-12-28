from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = BASE_DIR / "models"
ASSETS_DIR = BASE_DIR / "assets"
FONTS_DIR = ASSETS_DIR / "fonts"
MUSIC_DIR = ASSETS_DIR / "music"
SAMPLES_DIR = ASSETS_DIR / "samples"
DATA_DIR = BASE_DIR / "data"
PROJECTS_DIR = DATA_DIR / "projects"
BRAND_KIT_PATH = DATA_DIR / "brand_kit.json"
SETTINGS_PATH = DATA_DIR / "settings.json"
FRONTEND_DIR = BASE_DIR / "frontend"

DEPTH_MODEL_PATH = MODELS_DIR / "depth_anything_v2_small.onnx"

for d in (MODELS_DIR, FONTS_DIR, MUSIC_DIR, SAMPLES_DIR, DATA_DIR, PROJECTS_DIR):
    d.mkdir(parents=True, exist_ok=True)

ASPECT_PRESETS = {
    "16:9": {"label": "Horizontal (16:9)", "desc": "Portales, YouTube y web", "fast": (1280, 720), "hd": (1920, 1080)},
    "9:16": {"label": "Vertical (9:16)", "desc": "Reels, TikTok y Stories", "fast": (720, 1280), "hd": (1080, 1920)},
    "1:1": {"label": "Cuadrado (1:1)", "desc": "Feed Instagram y Facebook", "fast": (720, 720), "hd": (1080, 1080)},
}

ANIMATIONS = [
    {"id": "auto", "name": "Auto", "desc": "Elegimos el mejor movimiento para cada foto."},
    {"id": "amplio", "name": "Amplio", "desc": "Avanza recto hacia el centro del espacio con paralaje 3D."},
    {"id": "retroceso", "name": "Retroceso", "desc": "Retrocede suavemente para revelar toda la amplitud."},
    {"id": "detalle", "name": "Detalle", "desc": "Acercamiento editorial suave hacia el foco arquitectónico."},
    {"id": "arco", "name": "Arco", "desc": "Recorrido curvo cinematográfico combinando avance y giro."},
    {"id": "orbita_der", "name": "Órbita derecha", "desc": "Desplazamiento lateral elegante girando a la derecha."},
    {"id": "orbita_izq", "name": "Órbita izquierda", "desc": "Desplazamiento lateral elegante girando a la izquierda."},
    {"id": "luz_sol", "name": "Luz del sol", "desc": "Avance suave acompañado de un destello cálido solar."},
    {"id": "paneo_suave", "name": "Travelling lateral", "desc": "Glide horizontal fluido, ideal para 9:16 desde fotos anchas."},
]

FILTERS = [
    {"id": "original", "name": "Original"},
    {"id": "luminoso", "name": "Luminoso"},
    {"id": "calido", "name": "Cálido"},
    {"id": "nitido", "name": "Nítido"},
    {"id": "moderno_frio", "name": "Moderno frío"},
    {"id": "atardecer", "name": "Hora dorada"},
    {"id": "lujo_oscuro", "name": "Editorial lujo"},
]

TRANSITIONS = [
    {"id": "cut", "name": "Corte limpio"},
    {"id": "crossfade", "name": "Disolvencia suave"},
    {"id": "dip_warm", "name": "Destello cálido"},
]

FRAMING_MODES = [
    {"id": "smart_fill", "name": "Llenar inteligente", "desc": "Recorte centrado en el sujeto principal."},
    {"id": "pan_across", "name": "Paneo panorámico", "desc": "Recorre la foto completa en formato vertical."},
    {"id": "blur_fit", "name": "Ajustar con fondo", "desc": "Muestra toda la foto sobre fondo difuminado."},
]

MUSIC_TRACKS = [
    {"id": "auto", "name": "Elige por mí", "mood": "Automático según tu filtro y estilo", "bpm": 100},
    {"id": "none", "name": "Sin música", "mood": "Video silencioso para agregar audio en IG/TikTok", "bpm": 0},
    {"id": "luxury", "name": "Luxury Estate", "mood": "Deep house elegante y cálido", "bpm": 104},
    {"id": "sunset", "name": "Atardecer Chill", "mood": "Pads atmosféricos con arpegio suave", "bpm": 92},
    {"id": "minimal", "name": "Minimal Lo-Fi", "mood": "Piano eléctrico limpio y moderno", "bpm": 86},
    {"id": "coastal", "name": "Brisa Costera", "mood": "Acordes luminosos y optimistas", "bpm": 110},
    {"id": "cinematic", "name": "Revelación Cine", "mood": "Cuerdas cálidas en crescendo sutil", "bpm": 78},
]

ROOM_MOTION_MAP = {
    "fachada": "amplio",
    "exterior": "amplio",
    "entrada": "amplio",
    "piscina": "amplio",
    "terraza": "arco",
    "jardin": "orbita_der",
    "living": "arco",
    "comedor": "detalle",
    "cocina": "detalle",
    "dormitorio": "retroceso",
    "bano": "amplio",
    "oficina": "orbita_izq",
    "vista": "luz_sol",
    "general": "amplio",
}

DEFAULT_AI_SEQUENCE = [
    "amplio",
    "arco",
    "retroceso",
    "luz_sol",
    "orbita_der",
    "detalle",
    "orbita_izq",
]
