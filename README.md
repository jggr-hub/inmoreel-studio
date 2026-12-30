# InmoReel Studio

Convierte fotos inmobiliarias en recorridos de video **3D reales** con paralaje de cámara, filtros editoriales, música estéreo libre de derechos, título de apertura, logo de agencia y pantalla final de contacto — **100% local, sin suscripciones y sin APIs de video de pago**.

Incluye además un **Director IA opcional** que funciona localmente sin claves, o conectando **OpenRouter Free** / **DeepSeek** para clasificar fotos, ordenar el recorrido y redactar textos comerciales para Instagram/TikTok y portales.

## Versión web 100% navegador (sin instalar nada)

La carpeta [`docs/`](docs/) contiene una versión **100% HTML/CSS/JS estática** que funciona directamente en el navegador sin Python ni backend:

- **Vista previa WebGL2 3D** + mapa de profundidad instantáneo + botón **"Mejorar 3D con IA"** (descarga Depth Anything V2 Small una sola vez en tu navegador vía Transformers.js).
- **5 pistas de música estéreo** sintetizadas en el navegador con **Web Audio API** (o sube tu propio MP3/WAV).
- **Exportación directa en el navegador** (`.MP4` en Chrome/Edge/Safari modernos o `.WebM` como respaldo) con transiciones, título editorial, logo, tarjeta final de contacto y música.
- **Proyectos y Kit de marca** guardados en `localStorage` + Director IA opcional (OpenRouter Free / DeepSeek).

### Publicar en Netlify (funciona con repositorio privado)
1. Entra a [app.netlify.com](https://app.netlify.com/) → **Add new site → Import an existing project → GitHub**.
2. Selecciona **`jggr-hub/inmoreel-studio`**.
3. Netlify leerá automáticamente [`netlify.toml`](netlify.toml) (`publish = "docs"`). Pulsa **Deploy**.

### Publicar en GitHub Pages (requiere repositorio público en plan gratuito)
1. Ve a **Settings → Pages** en tu repo de GitHub.
2. En **Build and deployment**, selecciona **Branch: `main`** y **Folder: `/docs`**.
3. Guarda y abre la URL `https://jggr-hub.github.io/inmoreel-studio/`.

## Cómo funciona (y en qué supera a Imoframe)

| Aspecto | Imoframe | InmoReel Studio |
| --- | --- | --- |
| Costo por video | ~CLP 9.990 / US\$9,99 | **\$0** (corre en tu máquina) |
| Fidelidad de la propiedad | Riesgo de alucinaciones (puertas/paredes inventadas) | **0 alucinaciones** (usa solo tu foto real + profundidad 3D) |
| Vista previa antes de exportar | Solo vista fija antes de pagar | **Vista previa WebGL2 3D en vivo** + inspector de mapa de profundidad |
| Fotos horizontales en 9:16 | Recorte central (pierde ~66% de la foto) | **3 modos**: Recorte inteligente, **Paneo panorámico**, Ajuste con fondo |
| Idioma e interfaz | Textos mezclados ES/EN y controles superpuestos | **100% Español**, responsive móvil y escritorio |
| Música | Biblioteca cerrada | **5 pistas estéreo incluidas** + subida de MP3/WAV propio |
| Automatización por lotes | Manual | **CLI `cli_render.py`** para producir 10–30+ videos al mes |

## Requisitos e inicio rápido

```bash
cd inmoreel
pip install -r requirements.txt
chmod +x start.sh
./start.sh
```

`start.sh` verifica que exista `models/depth_anything_v2_small.onnx` (si falta, lo descarga una sola vez desde Hugging Face), genera las 5 pistas estéreo WAV si no existen y levanta la interfaz web en `http://127.0.0.1:8000`.

> No necesitas instalar `ffmpeg` por separado: `PyAV` ya incluye `libx264` y `aac`.

## Automatización por lotes (CLI)

Ideal para corredoras o agencias que producen 10–30+ recorridos al mes:

```bash
python3 cli_render.py ./fotos_propiedad \
  --title "Casa Mediterránea Vista al Mar" \
  --location "Zapallar, V Región" \
  --price "UF 28.500" \
  --specs "4 dorm · 4 baños · 380 m²" \
  --aspect both \
  --quality hd \
  --framing pan_across \
  --music auto \
  --filter nitido \
  --room-labels \
  --logo ./mi_logo.png \
  --agent "Corredora Costa Norte" \
  --phone "+56 9 8765 4321" \
  --email "hola@costanorte.cl" \
  --clips \
  --ai-director \
  --out ./salida/villa.mp4
```

Con `--aspect both` genera tanto `villa_16x9.mp4` (portales/YouTube) como `villa_9x16.mp4` (Reels/TikTok), y con `--ai-director` guarda además `villa.copy.json` con el caption de Instagram y descripción de portal.

## OpenRouter Free / DeepSeek (100% opcional)

Importante: **OpenRouter Free y DeepSeek son modelos de lenguaje/visión (no generan video)**. El video 3D siempre se genera localmente con **Depth Anything V2 Small (ONNX)** + **warping LDI-lite con inpainting de oclusiones**.

Si quieres conectar OpenRouter Free o DeepSeek para el **Director IA**, abre el botón **Motor local** en la barra superior de la app:
- **Sin API**: usa análisis local de nombre de archivo, brillo, calidez, cielo y profundidad.
- **OpenRouter Free**: `https://openrouter.ai/api/v1` · modelo `openrouter/free` (o modelos con visión gratuitos como `nvidia/nemotron-3.5-super-vl:free` o `google/gemma-4-31b-it:free`).
- **DeepSeek**: `https://api.deepseek.com/v1` · modelo `deepseek-chat`.

Tu clave se guarda únicamente en `data/settings.json` en tu equipo y nunca se exige para crear videos.

## Estructura del proyecto

- `backend/depth_engine.py`: Depth Anything V2 Small (ONNX CPU) + filtro guiado de bordes arquitectónicos + caché + centro de foco inteligente.
- `backend/render_engine.py`: Motor de doble capa LDI-lite + inpainting Telea + 8 movimientos cinematográficos + 7 filtros + rayo de luz solar + encuadres 9:16 + overlays `DM Serif Display` / `Plus Jakarta Sans` + export H.264/AAC con PyAV.
- `backend/music_engine.py`: Sintetizador estéreo de 5 pistas chill/luxury/lo-fi/costera/cine y mezclador con fades.
- `backend/ai_director.py`: Director IA opcional (OpenRouter/DeepSeek) con respaldo local heurístico.
- `backend/storage.py`: Persistencia JSON de proyectos, Kit de marca (logo/contacto) y ajustes.
- `backend/main.py`: Servidor FastAPI con render en segundo plano, progreso en vivo y descarga MP4/ZIP.
- `frontend/preview3d.js`: Vista previa WebGL2 en tiempo real (sin CDNs externos).
- `frontend/index.html`, `frontend/styles.css`, `frontend/app.js`: Interfaz completa en español.
- `cli_render.py`: Script CLI para automatizar lotes.
