/**
 * In-browser 3D depth estimation engine for InmoReel Studio (100% static).
 *
 * Strategy:
 * 1. Instant smart procedural architectural depth map (<40 ms, zero downloads) so
 *    every uploaded photo animates smoothly right away.
 * 2. Optional real AI depth estimation using Depth Anything V2 Small via
 *    @huggingface/transformers v3 (WebGPU with WASM fallback), downloaded once
 *    and cached by the browser automatically.
 */
(function () {
  "use strict";

  const MODEL_ID = "onnx-community/depth-anything-v2-small";
  const TRANSFORMERS_CDN = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1";

  let _pipe = null;
  let _loadingPromise = null;
  let _status = "idle"; // idle | loading | ready | error
  let _lastError = "";
  let _deviceUsed = "";

  /**
   * Generate a smooth architectural heuristic depth map (data URL PNG + focus metadata).
   * Foreground floors/furniture lower in frame read closer; sky/distant horizon reads farther.
   */
  function generateHeuristicDepth(imgEl, maxDim = 320) {
    const sw = imgEl.naturalWidth || imgEl.width || 1280;
    const sh = imgEl.naturalHeight || imgEl.height || 720;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const w = Math.max(64, Math.round(sw * scale));
    const h = Math.max(64, Math.round(sh * scale));

    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(imgEl, 0, 0, w, h);
    const src = ctx.getImageData(0, 0, w, h).data;

    const out = ctx.createImageData(w, h);
    const dst = out.data;

    let brightSum = 0;
    let warmSum = 0;
    let skyCount = 0;
    const topLimit = Math.floor(h * 0.36);

    for (let y = 0; y < h; y++) {
      const ny = y / Math.max(h - 1, 1); // 0 top (far), 1 bottom (near)
      // Gentle floor/perspective ramp
      const persp = Math.pow(ny, 1.35) * 0.72 + 0.08;
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const r = src[idx] / 255;
        const g = src[idx + 1] / 255;
        const b = src[idx + 2] / 255;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;
        brightSum += luma;
        warmSum += (r - b);

        // Mild side-wall closeness (interior room corner illusion)
        const nx = (x / Math.max(w - 1, 1) - 0.5) * 2; // -1..1
        const sideWall = Math.pow(Math.abs(nx), 2.1) * 0.18 * (1 - ny * 0.35);

        // Smoothly push upper blue/sky pixels back (no hard blocky threshold)
        const vFade = Math.max(0, Math.min(1, 1 - ny / 0.42));
        const blueExcess = Math.max(0, Math.min(1, (b - r - 0.02) / 0.14));
        const skyBright = Math.max(0, Math.min(1, (b - 0.34) / 0.25));
        const skyStrength = vFade * blueExcess * skyBright;
        if (skyStrength > 0.35) skyCount += 1;
        const skyPull = -0.30 * skyStrength;

        const d = Math.max(0.02, Math.min(0.98, persp + sideWall + (luma - 0.5) * 0.05 + skyPull));
        const v = Math.round(d * 255);
        dst[idx] = v;
        dst[idx + 1] = v;
        dst[idx + 2] = v;
        dst[idx + 3] = 255;
      }
    }
    ctx.putImageData(out, 0, 0);

    const n = w * h;
    const skyRatio = skyCount / Math.max(topLimit * w, 1);
    return {
      depthUrl: c.toDataURL("image/png"),
      isAI: false,
      meta: {
        width: sw,
        height: sh,
        aspect: Number((sw / Math.max(sh, 1)).toFixed(4)),
        focus_x: 0.5,
        focus_y: 0.5,
        sky_ratio: Number(skyRatio.toFixed(3)),
        brightness: Number((brightSum / n).toFixed(3)),
        warmth: Number((warmSum / n).toFixed(3)),
      },
    };
  }

  /**
   * Load Depth Anything V2 Small ONNX in browser once (cached in IndexedDB/Cache).
   */
  async function loadAIModel(onProgress) {
    if (_pipe) return _pipe;
    if (_loadingPromise) return _loadingPromise;

    _status = "loading";
    _lastError = "";
    _loadingPromise = (async () => {
      try {
        if (onProgress) onProgress("Cargando motor IA Depth Anything V2...", 8);
        const mod = await import(/* @vite-ignore */ TRANSFORMERS_CDN);
        const { pipeline, env } = mod;
        env.allowLocalModels = false;
        env.useBrowserCache = true;

        const preferWebGPU = Boolean(navigator.gpu);
        const progress_callback = (info) => {
          if (!onProgress) return;
          if (info.status === "progress" && typeof info.progress === "number") {
            const pct = Math.max(10, Math.min(96, Math.round(info.progress)));
            const fn = info.file ? ` (${info.file.split("/").pop()})` : "";
            onProgress(`Descargando modelo 3D${fn}... ${pct}%`, pct);
          } else if (info.status === "ready") {
            onProgress("Modelo 3D listo en tu navegador.", 100);
          }
        };

        if (preferWebGPU) {
          try {
            _pipe = await pipeline("depth-estimation", MODEL_ID, {
              device: "webgpu",
              dtype: "fp32",
              progress_callback,
            });
            _deviceUsed = "WebGPU";
          } catch (gpuErr) {
            console.warn("WebGPU unavailable, falling back to WASM:", gpuErr);
            _pipe = await pipeline("depth-estimation", MODEL_ID, {
              device: "wasm",
              dtype: "q8",
              progress_callback,
            });
            _deviceUsed = "WASM";
          }
        } else {
          _pipe = await pipeline("depth-estimation", MODEL_ID, {
            device: "wasm",
            dtype: "q8",
            progress_callback,
          });
          _deviceUsed = "WASM";
        }

        _status = "ready";
        return _pipe;
      } catch (err) {
        _status = "error";
        _lastError = err?.message || String(err);
        _loadingPromise = null;
        throw err;
      }
    })();

    return _loadingPromise;
  }

  /**
   * Run real Depth Anything V2 Small inference on an image URL or Blob URL.
   * Returns normalized grayscale PNG data URL matching original aspect ratio.
   */
  async function estimateAIDepth(imgUrl, baseMeta = {}, onProgress) {
    const pipe = await loadAIModel(onProgress);
    if (onProgress) onProgress("Calculando mapa de profundidad 3D...", 100);
    const out = await pipe(imgUrl);
    const dImg = out?.depth;
    if (!dImg) throw new Error("El modelo no devolvió un mapa de profundidad.");

    const dw = dImg.width;
    const dh = dImg.height;
    const data = dImg.data; // Uint8Array or Float32Array (single channel or RGBA)
    const ch = Math.max(1, Math.round(data.length / (dw * dh)));

    const c = document.createElement("canvas");
    c.width = dw;
    c.height = dh;
    const ctx = c.getContext("2d");
    const imgData = ctx.createImageData(dw, dh);
    const dst = imgData.data;

    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = 0; i < dw * dh; i++) {
      const v = data[i * ch];
      if (v < minV) minV = v;
      if (v > maxV) maxV = v;
    }
    const denom = Math.max(maxV - minV, 1e-5);

    // Weighted focus center (central + midground preference)
    let wSum = 0;
    let fxSum = 0;
    let fySum = 0;
    for (let y = 0; y < dh; y++) {
      const ny = y / Math.max(dh - 1, 1);
      for (let x = 0; x < dw; x++) {
        const nx = x / Math.max(dw - 1, 1);
        const i = y * dw + x;
        const norm = Math.max(0, Math.min(1, (data[i * ch] - minV) / denom));
        const val = Math.round(norm * 255);
        dst[i * 4] = val;
        dst[i * 4 + 1] = val;
        dst[i * 4 + 2] = val;
        dst[i * 4 + 3] = 255;

        const cx = nx - 0.5;
        const cy = ny - 0.5;
        const cPrior = Math.exp(-((cx * cx) / 0.18 + (cy * cy) / 0.18));
        const mPrior = Math.exp(-(((norm - 0.45) * (norm - 0.45)) / 0.12));
        const wt = cPrior * (0.4 + 0.6 * mPrior);
        wSum += wt;
        fxSum += nx * wt;
        fySum += ny * wt;
      }
    }
    ctx.putImageData(imgData, 0, 0);

    return {
      depthUrl: c.toDataURL("image/png"),
      isAI: true,
      meta: {
        ...baseMeta,
        focus_x: wSum > 0 ? Number((fxSum / wSum).toFixed(4)) : 0.5,
        focus_y: wSum > 0 ? Number((fySum / wSum).toFixed(4)) : 0.5,
      },
    };
  }

  window.BrowserDepth = {
    generateHeuristicDepth,
    loadAIModel,
    estimateAIDepth,
    getStatus: () => ({ status: _status, device: _deviceUsed, error: _lastError }),
  };
})();
