/**
 * 100% client-side Video Exporter for InmoReel Studio (WebGL2 + Canvas2D + MediaRecorder).
 *
 * Renders smooth 3D depth-parallax shots, transitions (cut / crossfade / dip_warm),
 * editorial opening title card, room labels, persistent agency logo, closing
 * contact end-card, and Web Audio stereo music directly in the browser into MP4 or WebM.
 */
(function () {
  "use strict";

  const ASPECT_DIMS = {
    "16:9": { fast: [1280, 720], hd: [1920, 1080] },
    "9:16": { fast: [720, 1280], hd: [1080, 1920] },
    "1:1": { fast: [720, 720], hd: [1080, 1080] },
  };

  function pickRecorderMime() {
    const candidates = [
      { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
      { mime: "video/mp4;codecs=avc1,mp4a.40.2", ext: "mp4" },
      { mime: "video/mp4", ext: "mp4" },
      { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
      { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
      { mime: "video/webm", ext: "webm" },
    ];
    for (const c of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(c.mime)) return c;
    }
    return { mime: "", ext: "webm" };
  }

  function loadImg(url) {
    return new Promise((res, rej) => {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.onload = () => res(im);
      im.onerror = rej;
      im.src = url;
    });
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
    ctx.closePath();
  }

  function drawTitleOverlay(ctx, w, h, ov, alpha) {
    if (alpha <= 0.01 || !ov.show_title) return;
    if (!ov.title && !ov.location && !ov.price && !ov.specs) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    const isVert = h > w;
    const ref = Math.min(w, h);
    const padX = Math.round(w * (isVert ? 0.068 : 0.052));
    const padB = Math.round(h * (isVert ? 0.085 : 0.072));

    const scrimH = Math.round(h * 0.46);
    const grad = ctx.createLinearGradient(0, h - scrimH, 0, h);
    grad.addColorStop(0, "rgba(14, 13, 11, 0)");
    grad.addColorStop(1, "rgba(14, 13, 11, 0.78)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, h - scrimH, w, scrimH);

    let y = h - padB;
    const gap = Math.round(ref * 0.014);
    ctx.textBaseline = "bottom";

    if (ov.specs) {
      ctx.font = `500 ${Math.max(14, Math.round(ref * 0.025))}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "rgba(242, 236, 224, 0.90)";
      ctx.fillText(ov.specs, padX, y);
      y -= Math.round(ref * 0.032) + gap * 0.5;
    }
    if (ov.price) {
      ctx.font = `800 ${Math.max(20, Math.round(ref * 0.043))}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "#ffffff";
      ctx.fillText(ov.price, padX, y);
      y -= Math.round(ref * 0.048) + gap * 0.6;
    }
    if (ov.location) {
      ctx.font = `500 ${Math.max(15, Math.round(ref * 0.029))}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = "rgba(235, 228, 214, 0.95)";
      ctx.fillText(ov.location, padX, y);
      y -= Math.round(ref * 0.034) + gap * 0.9;
    }
    if (ov.title) {
      const fSize = Math.max(26, Math.round(ref * (isVert ? 0.062 : 0.070)));
      ctx.font = `400 ${fSize}px "DM Serif Display", Georgia, serif`;
      ctx.fillStyle = "#ffffff";
      const maxW = w * (isVert ? 0.86 : 0.68);
      const words = ov.title.split(/\s+/);
      const lines = [];
      let cur = "";
      for (const wd of words) {
        const cand = (cur + " " + wd).trim();
        if (ctx.measureText(cand).width <= maxW || !cur) cur = cand;
        else { lines.push(cur); cur = wd; }
      }
      if (cur) lines.push(cur);
      const finalLines = lines.slice(0, 2);
      const lh = Math.round(fSize * 1.12);
      for (let i = finalLines.length - 1; i >= 0; i--) {
        ctx.fillText(finalLines[i], padX, y);
        y -= lh;
      }
      y -= gap;
    }
    if (ov.badge) {
      const txt = ov.badge.toUpperCase().trim();
      const bf = Math.max(12, Math.round(ref * 0.021));
      ctx.font = `700 ${bf}px "Plus Jakarta Sans", sans-serif`;
      const tw = ctx.measureText(txt).width;
      const bw = tw + ref * 0.034;
      const bh = bf + ref * 0.018;
      y -= bh;
      ctx.fillStyle = "#b5653f";
      roundRect(ctx, padX, y, bw, bh, bh / 2);
      ctx.fill();
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fff";
      ctx.fillText(txt, padX + (bw - tw) / 2, y + bh / 2 + 1);
    }
    ctx.restore();
  }

  function drawRoomLabel(ctx, w, h, label, alpha) {
    if (!label || !label.trim() || alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    const ref = Math.min(w, h);
    const fs = Math.max(13, Math.round(ref * 0.024));
    ctx.font = `600 ${fs}px "Plus Jakarta Sans", sans-serif`;
    const tw = ctx.measureText(label).width;
    const bw = tw + ref * 0.05;
    const bh = fs + ref * 0.026;
    const x0 = Math.round(ref * 0.042);
    const y0 = Math.round(ref * 0.042);
    ctx.fillStyle = "rgba(18, 17, 15, 0.68)";
    ctx.strokeStyle = "rgba(255, 255, 255, 0.28)";
    ctx.lineWidth = 1.5;
    roundRect(ctx, x0, y0, bw, bh, bh / 2);
    ctx.fill();
    ctx.stroke();
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#fcfaf6";
    ctx.fillText(label, x0 + (bw - tw) / 2, y0 + bh / 2 + 1);
    ctx.restore();
  }

  function drawLogo(ctx, w, h, logoImg, pos = "top-right") {
    if (!logoImg) return;
    const ref = Math.min(w, h);
    const maxW = ref * 0.19;
    const maxH = ref * 0.105;
    const ratio = Math.min(maxW / logoImg.naturalWidth, maxH / logoImg.naturalHeight, 1);
    const lw = logoImg.naturalWidth * ratio;
    const lh = logoImg.naturalHeight * ratio;
    const margin = ref * 0.042;
    const pad = ref * 0.014;
    let x0 = w - lw - pad * 2 - margin;
    let y0 = margin;
    if (pos === "top-left") { x0 = margin; y0 = margin; }
    if (pos === "bottom-right") { x0 = w - lw - pad * 2 - margin; y0 = h - lh - pad * 2 - margin; }

    ctx.save();
    ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
    roundRect(ctx, x0, y0, lw + pad * 2, lh + pad * 2, Math.max(10, ref * 0.018));
    ctx.fill();
    ctx.drawImage(logoImg, x0 + pad, y0 + pad, lw, lh);
    ctx.restore();
  }

  function drawEndCard(ctx, bgCanvas, w, h, ov, logoImg, alpha) {
    if (alpha <= 0.01) return;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.filter = `blur(${Math.max(12, Math.round(Math.min(w, h) * 0.024))}px)`;
    ctx.drawImage(bgCanvas, -20, -20, w + 40, h + 40);
    ctx.filter = "none";
    ctx.fillStyle = "rgba(18, 16, 14, 0.72)";
    ctx.fillRect(0, 0, w, h);

    const ref = Math.min(w, h);
    const cx = w / 2;
    const lines = [];
    if (ov.agent_name) lines.push({ text: ov.agent_name, font: `400 ${Math.round(ref * 0.068)}px "DM Serif Display", Georgia, serif`, color: "#fffdf9", gap: ref * 0.032 });
    if (ov.phone) lines.push({ text: ov.phone, font: `500 ${Math.round(ref * 0.032)}px "Plus Jakarta Sans", sans-serif`, color: "#eee8de", gap: ref * 0.02 });
    if (ov.email) lines.push({ text: ov.email, font: `500 ${Math.round(ref * 0.032)}px "Plus Jakarta Sans", sans-serif`, color: "#e2dcd2", gap: ref * 0.02 });
    if (ov.website) lines.push({ text: ov.website, font: `500 ${Math.round(ref * 0.032)}px "Plus Jakarta Sans", sans-serif`, color: "#e2dcd2", gap: ref * 0.026 });

    let totalH = 0;
    let lSize = null;
    if (logoImg) {
      const r = Math.min((ref * 0.28) / logoImg.naturalWidth, (ref * 0.14) / logoImg.naturalHeight, 1);
      lSize = [logoImg.naturalWidth * r, logoImg.naturalHeight * r];
      totalH += lSize[1] + ref * 0.065;
    }
    lines.forEach((l) => { totalH += ref * 0.042 + l.gap * 0.5; });
    if (ov.cta_text) totalH += ref * 0.085;

    let y = (h - totalH) / 2;
    if (logoImg && lSize) {
      const pw = lSize[0] + ref * 0.05;
      const ph = lSize[1] + ref * 0.03;
      ctx.fillStyle = "rgba(255,255,255,0.92)";
      roundRect(ctx, cx - pw / 2, y, pw, ph, Math.max(12, ref * 0.02));
      ctx.fill();
      ctx.drawImage(logoImg, cx - lSize[0] / 2, y + (ph - lSize[1]) / 2, lSize[0], lSize[1]);
      y += ph + ref * 0.045;
    }

    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    for (const l of lines) {
      ctx.font = l.font;
      ctx.fillStyle = l.color;
      ctx.fillText(l.text, cx, y);
      y += parseInt(l.font.match(/(\d+)px/)[1], 10) * 1.15 + l.gap * 0.45;
    }

    if (ov.cta_text) {
      y += ref * 0.014;
      const cta = ov.cta_text.toUpperCase().trim();
      const cf = Math.max(14, Math.round(ref * 0.026));
      ctx.font = `700 ${cf}px "Plus Jakarta Sans", sans-serif`;
      const tw = ctx.measureText(cta).width;
      const cw = tw + ref * 0.068;
      const ch = cf + ref * 0.032;
      ctx.fillStyle = "#b5653f";
      roundRect(ctx, cx - cw / 2, y, cw, ch, ch / 2);
      ctx.fill();
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#fff";
      ctx.fillText(cta, cx, y + ch / 2 + 1);
    }
    ctx.restore();
  }

  /**
   * Export full project walkthrough directly in the browser.
   */
  async function exportVideo(project, aspect, quality, logoDataUrl, customMusicBuffer, onProgress) {
    if (!window.MediaRecorder) {
      throw new Error("Tu navegador no soporta MediaRecorder. Usa Chrome, Edge o Safari reciente.");
    }
    const [w, h] = (ASPECT_DIMS[aspect] || ASPECT_DIMS["16:9"])[quality === "hd" ? "hd" : "fast"];
    const fps = 24;
    const shots = project.shots || [];
    if (!shots.length) throw new Error("Sube al menos 1 foto.");

    const report = (pct, msg) => { if (onProgress) onProgress(Math.round(pct), msg); };
    report(4, "Cargando texturas 3D...");

    // Ensure web fonts are ready before drawing overlays
    try { await document.fonts.ready; } catch (_) {}

    const logoImg = (project.overlays.use_brand_logo && logoDataUrl) ? await loadImg(logoDataUrl).catch(() => null) : null;

    // Offscreen WebGL2 renderer strictly for export
    const glCanvas = document.createElement("canvas");
    glCanvas.width = w;
    glCanvas.height = h;
    const glRenderer = new window.Preview3D(glCanvas, null);

    // Output 2D compositing canvas
    const outCanvas = document.createElement("canvas");
    outCanvas.width = w;
    outCanvas.height = h;
    const ctx = outCanvas.getContext("2d");

    // Cache last shot clean frame for contact end-card blur
    const lastClean = document.createElement("canvas");
    lastClean.width = w;
    lastClean.height = h;
    const lastCleanCtx = lastClean.getContext("2d");

    // Compute timeline segments
    const transS = project.settings.transition !== "cut" ? 0.32 : 0;
    const segments = [];
    let cursorS = 0;
    shots.forEach((sh, i) => {
      const dur = Number(sh.duration_s || 2.8);
      segments.push({ sh, idx: i, start: cursorS, end: cursorS + dur, dur });
      cursorS += dur;
    });
    const ov = project.overlays || {};
    const hasEnd = ov.show_contact_endcard && (ov.agent_name || ov.phone || ov.email || ov.website);
    const endStartS = cursorS;
    const endDurS = hasEnd ? 2.6 : 0;
    const totalS = cursorS + endDurS;

    // Pre-load shot textures
    const loaded = [];
    for (let i = 0; i < shots.length; i++) {
      const sh = shots[i];
      report(6 + (i / shots.length) * 12, `Preparando toma ${i + 1} de ${shots.length}...`);
      if (glRenderer.ready) {
        await glRenderer.loadShot(sh.id, sh.imageUrl, sh.depthUrl, sh.depth_meta || {});
      }
      const cImg = await loadImg(sh.imageUrl);
      loaded.push({ id: sh.id, img: cImg });
    }

    // Prepare audio stream if music enabled
    const st = project.settings || {};
    const musicChoice = st.music_id || "auto";
    let audioCtx = null;
    let audioTrack = null;
    let audioSrc = null;

    if (musicChoice !== "none") {
      try {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === "suspended") await audioCtx.resume();
        let buf = null;
        if (musicChoice === "custom" && customMusicBuffer) {
          buf = customMusicBuffer;
        } else {
          report(20, "Sintetizando música estéreo...");
          const chosen = musicChoice === "auto"
            ? window.BrowserMusic.pickMusicForFilter(st.filter_id || "original")
            : musicChoice;
          buf = await window.BrowserMusic.renderTrackBuffer(chosen, totalS + 0.5);
        }
        const dest = audioCtx.createMediaStreamDestination();
        audioSrc = audioCtx.createBufferSource();
        audioSrc.buffer = buf;
        audioSrc.loop = musicChoice === "custom";
        const gain = audioCtx.createGain();
        gain.gain.value = Number(st.music_volume ?? 0.78);
        audioSrc.connect(gain);
        gain.connect(dest);
        audioTrack = dest.stream.getAudioTracks()[0];
      } catch (audioErr) {
        console.warn("Audio mix skipped:", audioErr);
      }
    }

    const vStream = outCanvas.captureStream(fps);
    const tracks = [...vStream.getVideoTracks()];
    if (audioTrack) tracks.push(audioTrack);
    const combined = new MediaStream(tracks);

    const fmt = pickRecorderMime();
    const recOpts = { videoBitsPerSecond: quality === "hd" ? 6_000_000 : 3_200_000 };
    if (fmt.mime) recOpts.mimeType = fmt.mime;
    const recorder = new MediaRecorder(combined, recOpts);
    const chunks = [];
    recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };

    const donePromise = new Promise((resolve) => {
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: fmt.mime || "video/webm" });
        resolve(blob);
      };
    });

    function drawShotFrame(seg, u) {
      if (glRenderer.ready) {
        const sh = seg.sh;
        glRenderer.setState({
          playing: false,
          showDepth: false,
          anim: sh.animation || "auto",
          roomType: sh.room_type || "general",
          shotIndex: seg.idx,
          durationS: seg.dur,
          parallax: Number(sh.parallax ?? 1.0) * Number(st.parallax_global ?? 1.0),
          filterId: st.filter_id || "original",
          framing: st.framing || "smart_fill",
          elapsed: Math.max(0, Math.min(1, u)) * seg.dur,
          currentKey: sh.id,
        });
        const entry = glRenderer.texCache.get(sh.id);
        if (entry) {
          glRenderer.colorTex = entry.color;
          glRenderer.depthTex = entry.depth;
          glRenderer.imgSize = entry.size;
          glRenderer.focus = [sh.depth_meta?.focus_x ?? 0.5, sh.depth_meta?.focus_y ?? 0.5];
          glRenderer.hasTexture = true;
          glRenderer._renderToSize(w, h);
          ctx.drawImage(glCanvas, 0, 0, w, h);
          return;
        }
      }
      // 2D fallback (cover draw + gentle zoom)
      const im = loaded[seg.idx].img;
      const sc = Math.max(w / im.naturalWidth, h / im.naturalHeight) * (1 + 0.08 * u);
      const dw = im.naturalWidth * sc;
      const dh = im.naturalHeight * sc;
      ctx.drawImage(im, (w - dw) / 2, (h - dh) / 2, dw, dh);
    }

    report(24, `Grabando video ${aspect} (${totalS.toFixed(1)} s)...`);
    recorder.start(200);
    if (audioSrc) audioSrc.start(0);

    const startWall = performance.now();
    await new Promise((resolve) => {
      function tick() {
        const t = (performance.now() - startWall) / 1000;
        if (t >= totalS) {
          resolve();
          return;
        }
        report(24 + (t / totalS) * 72, `Grabando video ${aspect}... ${Math.round((t / totalS) * 100)}%`);

        ctx.clearRect(0, 0, w, h);
        if (t < endStartS) {
          const seg = segments.find((s) => t >= s.start && t < s.end) || segments[segments.length - 1];
          const u = (t - seg.start) / Math.max(seg.dur, 0.1);
          drawShotFrame(seg, u);

          // Crossfade / warm flash near transition seam
          if (transS > 0 && seg.idx > 0 && t - seg.start < transS) {
            const p = (t - seg.start) / transS;
            if (st.transition === "crossfade") {
              ctx.save();
              ctx.globalAlpha = 1 - p;
              const prevSeg = segments[seg.idx - 1];
              drawShotFrame(prevSeg, 1.0);
              ctx.restore();
            } else if (st.transition === "dip_warm") {
              ctx.fillStyle = `rgba(250, 232, 205, ${(1 - p) * 0.65})`;
              ctx.fillRect(0, 0, w, h);
            }
          }

          if (seg.idx === segments.length - 1) {
            lastCleanCtx.drawImage(outCanvas, 0, 0);
          }

          if (ov.show_room_labels && seg.sh.label) {
            const localT = t - seg.start;
            const a = Math.min(1, localT / 0.35) * Math.min(1, (seg.dur - localT) / 0.35);
            drawRoomLabel(ctx, w, h, seg.sh.label, a);
          }
          if (seg.idx === 0 && ov.show_title) {
            const cap = Math.min(seg.dur, 3.0);
            if (t < cap) {
              const a = Math.min(1, t / 0.38) * Math.min(1, (cap - t) / 0.48);
              drawTitleOverlay(ctx, w, h, ov, a);
            }
          }
          if (logoImg) drawLogo(ctx, w, h, logoImg, ov.logo_position || "top-right");
        } else {
          // Luxury closing contact end-card
          const localE = t - endStartS;
          const a = Math.min(1, localE / 0.42);
          ctx.drawImage(lastClean, 0, 0);
          drawEndCard(ctx, lastClean, w, h, ov, logoImg, a);
        }

        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    });

    if (audioSrc) {
      try { audioSrc.stop(); } catch (_) {}
    }
    recorder.stop();
    const blob = await donePromise;
    if (audioCtx) {
      try { await audioCtx.close(); } catch (_) {}
    }
    glRenderer.clearCache();

    report(100, "Video listo para descargar.");
    const safeAsp = aspect.replace(":", "x");
    const ext = fmt.ext || "webm";
    return {
      url: URL.createObjectURL(blob),
      filename: `inmoreel_${safeAsp}_${Date.now()}.${ext}`,
      aspect,
      width: w,
      height: h,
      duration_s: Number(totalS.toFixed(1)),
      size_mb: Number((blob.size / (1024 * 1024)).toFixed(2)),
      ext,
    };
  }

  window.BrowserExporter = { exportVideo, pickRecorderMime };
})();
