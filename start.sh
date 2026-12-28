#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ ! -f "models/depth_anything_v2_small.onnx" ]; then
  echo "Descargando modelo local Depth Anything V2 Small (ONNX, ~95 MB, solo una vez)..."
  mkdir -p models
  curl -sSL -o models/depth_anything_v2_small.onnx \
    "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/onnx/model.onnx"
fi

PORT="${PORT:-8000}"
echo "Iniciando InmoReel Studio en http://127.0.0.1:${PORT}"
export PYTHONUNBUFFERED=1
exec python3 -m uvicorn backend.main:app --host 0.0.0.0 --port "$PORT"
