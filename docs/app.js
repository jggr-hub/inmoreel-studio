/** Standalone browser-only InmoReel Studio controller (no Python backend required). */
(function () {
  "use strict";

  const CONFIG = {
    animations: [
      { id: "auto", name: "Auto", desc: "Elegimos el mejor movimiento para cada foto." },
      { id: "amplio", name: "Amplio", desc: "Avanza recto hacia el centro del espacio." },
      { id: "retroceso", name: "Retroceso", desc: "Retrocede suavemente revelando la amplitud." },
      { id: "detalle", name: "Detalle", desc: "Acercamiento editorial hacia el foco." },
      { id: "arco", name: "Arco", desc: "Recorrido curvo combinando avance y giro." },
      { id: "orbita_der", name: "Órbita derecha", desc: "Desplazamiento lateral girando a la derecha." },
      { id: "orbita_izq", name: "Órbita izquierda", desc: "Desplazamiento lateral girando a la izquierda." },
      { id: "luz_sol", name: "Luz del sol", desc: "Avance suave con destello cálido solar." },
      { id: "paneo_suave", name: "Travelling lateral", desc: "Glide horizontal ideal para 9:16." },
    ],
    filters: [
      { id: "original", name: "Original" },
      { id: "luminoso", name: "Luminoso" },
      { id: "calido", name: "Cálido" },
      { id: "nitido", name: "Nítido" },
      { id: "moderno_frio", name: "Moderno frío" },
      { id: "atardecer", name: "Hora dorada" },
      { id: "lujo_oscuro", name: "Editorial lujo" },
    ],
    transitions: [
      { id: "cut", name: "Corte limpio" },
      { id: "crossfade", name: "Disolvencia suave" },
      { id: "dip_warm", name: "Destello cálido" },
    ],
    framing_modes: [
      { id: "smart_fill", name: "Llenar inteligente", desc: "Recorte centrado en el sujeto principal." },
      { id: "pan_across", name: "Paneo panorámico", desc: "Recorre la foto completa en formato vertical." },
      { id: "blur_fit", name: "Ajustar con fondo", desc: "Muestra toda la foto sobre fondo difuminado." },
    ],
    music_tracks: [
      { id: "auto", name: "Elige por mí", mood: "Automático según tu filtro y estilo" },
      { id: "none", name: "Sin música", mood: "Silencioso para agregar audio en IG/TikTok" },
      { id: "luxury", name: "Luxury Estate", mood: "Deep house elegante y cálido" },
      { id: "sunset", name: "Atardecer Chill", mood: "Pads atmosféricos con arpegio suave" },
      { id: "minimal", name: "Minimal Lo-Fi", mood: "Piano eléctrico limpio y moderno" },
      { id: "coastal", name: "Brisa Costera", mood: "Acordes luminosos y optimistas" },
      { id: "cinematic", name: "Revelación Cine", mood: "Cuerdas cálidas en crescendo sutil" },
    ],
  };

  const LS_BRAND = "inmoreel_web_brand_v1";
  const LS_AI = "inmoreel_web_ai_v1";
  const LS_PROJECTS = "inmoreel_web_projects_v1";
  const LS_ACTIVE = "inmoreel_web_active_pid_v1";

  const state = {
    projects: [],
    project: null,
    selectedShotId: null,
    brandKit: loadJson(LS_BRAND, {
      agent_name: "", phone: "", email: "", website: "",
      cta_text: "Agenda tu visita", logo_data_url: "", logo_position: "top-right",
      default_badge: "EN VENTA",
    }),
    aiSettings: loadJson(LS_AI, {
      provider: "none", api_key: "", base_url: "https://openrouter.ai/api/v1", model: "openrouter/free",
    }),
    customMusicBuffer: null,
    customMusicName: "",
    preview3d: null,
    playing: true,
    showDepth: false,
    showTitleOverlay: true,
    playingTrackId: null,
    renders: [],
  };

  const $ = (id) => document.getElementById(id);

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? { ...fallback, ...JSON.parse(raw) } : fallback;
    } catch (_) {
      return fallback;
    }
  }

  function saveProjects() {
    try {
      // Save metadata & smaller previews safely (strip huge in-memory blob URLs if needed)
      const light = state.projects.map((p) => ({
        ...p,
        shots: p.shots.map((s) => ({
          id: s.id,
          original_name: s.original_name,
          imageUrl: s.imageUrl && s.imageUrl.startsWith("blob:") ? "" : s.imageUrl,
          depthUrl: s.depthUrl && s.depthUrl.startsWith("blob:") ? "" : s.depthUrl,
          isAI: Boolean(s.isAI),
          animation: s.animation,
          duration_s: s.duration_s,
          parallax: s.parallax,
          label: s.label,
          room_type: s.room_type,
          depth_meta: s.depth_meta || {},
        })).filter((s) => Boolean(s.imageUrl)),
      }));
      localStorage.setItem(LS_PROJECTS, JSON.stringify(light));
      if (state.project) localStorage.setItem(LS_ACTIVE, state.project.id);
    } catch (e) {
      console.warn("Storage quota reached, keeping session in memory:", e);
    }
  }

  function toast(msg, ms = 3200) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), ms);
  }

  function setBanner(msg, kind = "info") {
    const el = $("uploadBanner");
    if (!el) return;
    if (!msg) {
      el.classList.add("hidden");
      el.textContent = "";
      el.classList.remove("is-error", "is-success");
      return;
    }
    el.textContent = msg;
    el.classList.remove("hidden", "is-error", "is-success");
    if (kind === "error") el.classList.add("is-error");
    if (kind === "success") el.classList.add("is-success");
  }

  function uid() {
    return Math.random().toString(36).slice(2, 10);
  }

  function escapeHtml(s) {
    return String(s || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  function newProjectObj(name = "Nuevo recorrido") {
    const bk = state.brandKit;
    return {
      id: uid(),
      name,
      updated_at: Date.now(),
      shots: [],
      settings: {
        aspect: "16:9",
        quality: "fast",
        filter_id: "original",
        transition: "cut",
        framing: "smart_fill",
        music_id: "auto",
        music_volume: 0.78,
        parallax_global: 1.0,
        export_both_aspects: false,
      },
      overlays: {
        show_title: true,
        badge: bk.default_badge || "EN VENTA",
        title: "",
        location: "",
        price: "",
        specs: "",
        show_room_labels: false,
        use_brand_logo: true,
        logo_position: bk.logo_position || "top-right",
        show_contact_endcard: true,
        agent_name: bk.agent_name || "",
        phone: bk.phone || "",
        email: bk.email || "",
        website: bk.website || "",
        cta_text: bk.cta_text || "Agenda tu visita",
      },
      ai_copy: { instagram_caption: "", portal_description: "", provider_used: "" },
    };
  }

  function currentShot() {
    const shots = state.project?.shots || [];
    if (!shots.length) return null;
    return shots.find((s) => s.id === state.selectedShotId) || shots[0];
  }

  function animLabel(id) {
    return CONFIG.animations.find((a) => a.id === id)?.name || id;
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

  function fileToOptimizedDataUrl(file, maxSide = 1600) {
    return new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file);
      const im = new Image();
      im.onload = () => {
        try {
          const sw = im.naturalWidth;
          const sh = im.naturalHeight;
          const scale = Math.min(1, maxSide / Math.max(sw, sh));
          const w = Math.max(1, Math.round(sw * scale));
          const h = Math.max(1, Math.round(sh * scale));
          const c = document.createElement("canvas");
          c.width = w;
          c.height = h;
          c.getContext("2d").drawImage(im, 0, 0, w, h);
          const dataUrl = c.toDataURL("image/jpeg", 0.88);
          URL.revokeObjectURL(objUrl);
          resolve({ dataUrl, img: im });
        } catch (err) {
          URL.revokeObjectURL(objUrl);
          reject(err);
        }
      };
      im.onerror = () => {
        URL.revokeObjectURL(objUrl);
        reject(new Error(`No se pudo abrir ${file.name}`));
      };
      im.src = objUrl;
    });
  }

  // ---------------------------------------------------------------------------
  // UI Rendering
  // ---------------------------------------------------------------------------

  function syncAiBadge() {
    const s = state.aiSettings;
    const dot = $("aiStatusDot");
    const lbl = $("aiStatusLabel");
    if (s && s.provider !== "none" && s.api_key) {
      dot.classList.add("api");
      lbl.textContent = s.provider === "openrouter" ? "OpenRouter" : s.provider === "deepseek" ? "DeepSeek" : "IA Custom";
    } else {
      dot.classList.remove("api");
      lbl.textContent = "Motor local";
    }
  }

  function syncBrandLogoUI() {
    const url = state.brandKit.logo_data_url || "";
    const thumb = $("logoThumb");
    const st = $("logoStatus");
    const rm = $("btnRemoveLogo");
    const ovLogo = $("ovLogo");
    const useLogo = state.project?.overlays?.use_brand_logo ?? true;
    const pos = state.project?.overlays?.logo_position || "top-right";

    if (url) {
      thumb.src = url;
      thumb.classList.remove("hidden");
      st.textContent = "Logo guardado en tu navegador";
      rm.classList.remove("hidden");
      ovLogo.src = url;
      ovLogo.className = `ov-logo pos-${pos}`;
      ovLogo.classList.toggle("hidden", !useLogo || !currentShot());
    } else {
      thumb.classList.add("hidden");
      st.textContent = "Sin logo cargado (PNG o JPG)";
      rm.classList.add("hidden");
      ovLogo.classList.add("hidden");
    }
  }

  function syncViewportOverlays() {
    const p = state.project;
    const sh = currentShot();
    const frame = $("viewportFrame");
    const asp = p?.settings?.aspect || "16:9";
    frame.classList.remove("ratio-9-16", "ratio-1-1");
    if (asp === "9:16") frame.classList.add("ratio-9-16");
    if (asp === "1:1") frame.classList.add("ratio-1-1");

    document.querySelectorAll("[data-aspect]").forEach((b) => {
      b.classList.toggle("active", b.dataset.aspect === asp);
    });
    $("exportAspectSelect").value = asp;

    const hasShots = Boolean(sh);
    $("dropzone").classList.toggle("hidden", hasShots);
    $("btnRender").disabled = !hasShots;
    $("btnAiDirector").disabled = !hasShots;
    $("btnUpgradeDepthAI").disabled = !hasShots;

    if (!p || !hasShots) {
      $("ovTitle").classList.add("hidden");
      $("ovRoomLabel").classList.add("hidden");
      $("ovLogo").classList.add("hidden");
      $("previewDurationSummary").textContent = "0 tomas · 0.0 s";
      return;
    }

    const totalShotS = p.shots.reduce((acc, s) => acc + Number(s.duration_s || 2.8), 0);
    const hasEnd = p.overlays.show_contact_endcard && (p.overlays.agent_name || p.overlays.phone || p.overlays.email || p.overlays.website);
    $("previewDurationSummary").textContent = `${p.shots.length} ${p.shots.length === 1 ? "toma" : "tomas"} · ~${(totalShotS + (hasEnd ? 2.6 : 0)).toFixed(1)} s`;

    const idx = p.shots.findIndex((s) => s.id === sh.id);
    const ov = p.overlays;
    const showTitleNow = ov.show_title && state.showTitleOverlay && idx === 0 && (ov.title || ov.location || ov.price || ov.specs);
    $("ovTitle").classList.toggle("hidden", !showTitleNow);
    $("ovBadge").textContent = (ov.badge || "").toUpperCase();
    $("ovBadge").classList.toggle("hidden", !ov.badge);
    $("ovTitleText").textContent = ov.title || "";
    $("ovLocation").textContent = ov.location || "";
    $("ovPrice").textContent = ov.price || "";
    $("ovSpecs").textContent = ov.specs || "";

    const showLabel = ov.show_room_labels && sh.label && sh.label.trim().length > 0;
    $("ovRoomLabel").textContent = sh.label || "";
    $("ovRoomLabel").classList.toggle("hidden", !showLabel);

    $("ovLogo").className = `ov-logo pos-${ov.logo_position || "top-right"}`;
    $("ovLogo").classList.toggle("hidden", !(state.brandKit.logo_data_url && ov.use_brand_logo));
  }

  function pushShotToWebGL() {
    const p = state.project;
    const sh = currentShot();
    if (!p || !sh || !state.preview3d) return;
    const idx = p.shots.findIndex((s) => s.id === sh.id);
    const key = `${p.id}:${sh.id}:${sh.isAI ? "ai" : "h"}`;
    state.preview3d.setState({
      playing: state.playing,
      showDepth: state.showDepth,
      anim: sh.animation || "auto",
      roomType: sh.room_type || "general",
      shotIndex: Math.max(0, idx),
      durationS: Number(sh.duration_s || 2.8),
      parallax: Number(sh.parallax ?? 1.0) * Number(p.settings.parallax_global ?? 1.0),
      filterId: p.settings.filter_id || "original",
      framing: p.settings.framing || "smart_fill",
    });
    state.preview3d.loadShot(key, sh.imageUrl, sh.depthUrl, sh.depth_meta || {}).catch((e) => console.warn(e));
  }

  function renderFilmstrip() {
    const p = state.project;
    const strip = $("filmstrip");
    $("shotCountBadge").textContent = p ? p.shots.length : 0;
    if (!p) { strip.innerHTML = ""; return; }

    strip.innerHTML = p.shots.map((sh, i) => {
      const active = sh.id === currentShot()?.id;
      const name = sh.label || sh.original_name || `Toma ${i + 1}`;
      return `
        <div class="shot-thumb ${active ? "active" : ""}" data-shot-id="${sh.id}">
          <img src="${sh.imageUrl}" alt="${escapeHtml(name)}" loading="lazy" />
          <span class="shot-index">${i + 1}</span>
          <button class="shot-remove" data-remove-id="${sh.id}" title="Eliminar foto" type="button">×</button>
          <div class="shot-meta">
            <span class="shot-meta-name">${escapeHtml(name)}</span>
            <span class="shot-meta-sub">
              <span>${escapeHtml(animLabel(sh.animation))}${sh.isAI ? " · IA" : ""}</span>
              <span>${Number(sh.duration_s || 2.8).toFixed(1)}s</span>
            </span>
            <div class="shot-reorder">
              <button type="button" data-move="${sh.id}:-1" ${i === 0 ? "disabled" : ""}>←</button>
              <button type="button" data-move="${sh.id}:1" ${i === p.shots.length - 1 ? "disabled" : ""}>→</button>
            </div>
          </div>
        </div>
      `;
    }).join("") + `
      <label class="shot-add-tile" id="tileAddPhotos" for="photoInput">
        <span style="font-size: 22px; line-height: 1;">+</span>
        <span>Añadir fotos</span>
      </label>
    `;

    strip.querySelectorAll(".shot-thumb").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-remove-id]") || e.target.closest("[data-move]")) return;
        state.selectedShotId = el.dataset.shotId;
        renderAll();
        state.preview3d.restart();
      });
    });
    strip.querySelectorAll("[data-remove-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = btn.dataset.removeId;
        p.shots = p.shots.filter((s) => s.id !== sid);
        if (state.selectedShotId === sid) state.selectedShotId = p.shots[0]?.id || null;
        saveProjects();
        renderAll();
      });
    });
    strip.querySelectorAll("[data-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [sid, dStr] = btn.dataset.move.split(":");
        const d = Number(dStr);
        const i = p.shots.findIndex((s) => s.id === sid);
        const j = i + d;
        if (i < 0 || j < 0 || j >= p.shots.length) return;
        [p.shots[i], p.shots[j]] = [p.shots[j], p.shots[i]];
        saveProjects();
        renderAll();
      });
    });
  }

  function renderInspector() {
    const p = state.project;
    if (!p) return;
    const sh = currentShot();

    $("selectedShotInfo").textContent = sh
      ? `Editando toma ${p.shots.findIndex((s) => s.id === sh.id) + 1}: ${sh.label || sh.original_name}${sh.isAI ? " (profundidad IA)" : " (profundidad rápida)"}`
      : "Sube una foto para ajustar su movimiento 3D.";

    const animGrid = $("animGrid");
    animGrid.innerHTML = CONFIG.animations.map((a) => `
      <button type="button" class="anim-card ${sh?.animation === a.id ? "active" : ""}" data-anim="${a.id}" ${!sh ? "disabled" : ""}>
        <strong>${a.name}</strong>
        <span>${a.desc}</span>
      </button>
    `).join("");
    animGrid.querySelectorAll("[data-anim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!sh) return;
        sh.animation = btn.dataset.anim;
        saveProjects();
        renderAll();
        state.preview3d.restart();
      });
    });

    $("shotDurationRange").value = sh?.duration_s ?? 2.8;
    $("shotDurationVal").textContent = `${Number(sh?.duration_s ?? 2.8).toFixed(1)} s`;
    $("shotParallaxRange").value = sh?.parallax ?? 1.0;
    $("shotParallaxVal").textContent = `${Math.round(Number(sh?.parallax ?? 1.0) * 100)}%`;
    $("shotLabelInput").value = sh?.label ?? "";
    $("transitionSelect").value = p.settings.transition || "cut";

    $("framingList").innerHTML = CONFIG.framing_modes.map((f) => `
      <button type="button" class="framing-opt ${p.settings.framing === f.id ? "active" : ""}" data-framing="${f.id}">
        <strong>${f.name}</strong>
        <span>${f.desc}</span>
      </button>
    `).join("");
    $("framingList").querySelectorAll("[data-framing]").forEach((btn) => {
      btn.addEventListener("click", () => {
        p.settings.framing = btn.dataset.framing;
        saveProjects();
        renderInspector();
        pushShotToWebGL();
      });
    });

    const swatchSrc = sh ? sh.imageUrl : "";
    $("filterGrid").innerHTML = CONFIG.filters.map((f) => `
      <button type="button" class="filter-card ${p.settings.filter_id === f.id ? "active" : ""}" data-filter="${f.id}">
        ${swatchSrc ? `<img class="filter-swatch sw-${f.id}" src="${swatchSrc}" alt="${f.name}" />` : `<div class="filter-swatch"></div>`}
        <div class="filter-label">
          <span>${f.name}</span>
          ${p.settings.filter_id === f.id ? `<span style="color: var(--accent);">✓</span>` : ""}
        </div>
      </button>
    `).join("");
    $("filterGrid").querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        p.settings.filter_id = btn.dataset.filter;
        saveProjects();
        renderInspector();
        pushShotToWebGL();
      });
    });

    // Title
    $("chkShowTitle").checked = Boolean(p.overlays.show_title);
    $("chkRoomLabels").checked = Boolean(p.overlays.show_room_labels);
    $("ovBadgeInput").value = p.overlays.badge || "";
    $("ovTitleInput").value = p.overlays.title || "";
    $("ovLocationInput").value = p.overlays.location || "";
    $("ovPriceInput").value = p.overlays.price || "";
    $("ovSpecsInput").value = p.overlays.specs || "";

    // Brand
    $("chkUseLogo").checked = Boolean(p.overlays.use_brand_logo);
    $("logoPosSelect").value = p.overlays.logo_position || "top-right";
    $("chkShowEndcard").checked = Boolean(p.overlays.show_contact_endcard);
    $("ovAgentInput").value = p.overlays.agent_name || "";
    $("ovPhoneInput").value = p.overlays.phone || "";
    $("ovEmailInput").value = p.overlays.email || "";
    $("ovWebInput").value = p.overlays.website || "";
    $("ovCtaInput").value = p.overlays.cta_text || "Agenda tu visita";

    // Music
    const tracks = [...CONFIG.music_tracks];
    if (state.customMusicBuffer) {
      tracks.push({ id: "custom", name: "Tu música subida", mood: state.customMusicName });
    }
    $("musicList").innerHTML = tracks.map((t) => {
      const canPlay = !["auto", "none", "custom"].includes(t.id);
      const isPlaying = state.playingTrackId === t.id;
      return `
        <div class="music-row ${p.settings.music_id === t.id ? "active" : ""}" data-track="${t.id}">
          ${canPlay ? `<button type="button" class="music-play-btn ${isPlaying ? "playing" : ""}" data-play-track="${t.id}">${isPlaying ? "■" : "▶"}</button>` : `<div class="music-play-btn" style="opacity:0.55;pointer-events:none;">${t.id === "none" ? "×" : "✦"}</div>`}
          <div class="music-info">
            <strong>${t.name}</strong>
            <span>${escapeHtml(t.mood)}</span>
          </div>
        </div>
      `;
    }).join("");
    $("musicList").querySelectorAll("[data-track]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-play-track]")) return;
        p.settings.music_id = row.dataset.track;
        saveProjects();
        renderInspector();
      });
    });
    $("musicList").querySelectorAll("[data-play-track]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const tid = btn.dataset.playTrack;
        try {
          const playing = await window.BrowserMusic.togglePreview(tid, Number(p.settings.music_volume ?? 0.78), () => {
            state.playingTrackId = null;
            renderInspector();
          });
          state.playingTrackId = playing ? tid : null;
          renderInspector();
        } catch (err) {
          toast("No se pudo reproducir la vista previa de audio.");
        }
      });
    });
    $("musicVolumeRange").value = p.settings.music_volume ?? 0.78;
    $("musicVolumeVal").textContent = `${Math.round((p.settings.music_volume ?? 0.78) * 100)}%`;
    $("exportQualitySelect").value = p.settings.quality || "fast";
    $("chkBothAspects").checked = Boolean(p.settings.export_both_aspects);
  }

  function renderResultsAndCopy() {
    const p = state.project;
    if (!p) return;
    const resCard = $("resultCard");
    if (state.renders.length > 0) {
      resCard.classList.remove("hidden");
      const poster = p.shots[0]?.imageUrl || "";
      $("resultVideos").innerHTML = state.renders.slice(0, 4).map((r) => `
        <div class="result-video-item">
          <video controls preload="metadata" ${poster ? `poster="${poster}"` : ""} src="${r.url}"></video>
          <div class="result-video-bar">
            <span style="font-size: 12px; font-weight: 700;">${r.aspect} · ${r.width}×${r.height} · ${r.duration_s}s (${r.size_mb} MB)</span>
            <a class="btn btn-sm btn-primary" href="${r.url}" download="${r.filename}">Descargar ${r.ext.toUpperCase()}</a>
          </div>
        </div>
      `).join("");
    } else {
      resCard.classList.add("hidden");
    }

    const cp = p.ai_copy || {};
    const hasCopy = Boolean(cp.instagram_caption || cp.portal_description);
    $("copyCard").classList.toggle("hidden", !hasCopy);
    if (hasCopy) {
      $("copyIg").value = cp.instagram_caption || "";
      $("copyPortal").value = cp.portal_description || "";
      $("copyProviderTag").textContent = cp.model_used || cp.provider_used || "local";
    }
  }

  function renderAll() {
    if (!state.project) return;
    $("projectNameInput").value = state.project.name || "Nuevo recorrido";
    syncViewportOverlays();
    syncBrandLogoUI();
    renderFilmstrip();
    renderInspector();
    renderResultsAndCopy();
    pushShotToWebGL();
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  async function addFiles(fileList) {
    if (!fileList || !fileList.length || !state.project) return;
    const files = Array.from(fileList);
    setBanner(`Agregando ${files.length} foto(s) en tu navegador...`, "info");
    let added = 0;
    const failed = [];
    for (const f of files) {
      try {
        const { dataUrl, img } = await fileToOptimizedDataUrl(f, 1600);
        const depth = window.BrowserDepth.generateHeuristicDepth(img);
        const sh = {
          id: uid(),
          original_name: f.name || "foto.jpg",
          imageUrl: dataUrl,
          depthUrl: depth.depthUrl,
          isAI: false,
          animation: "auto",
          duration_s: 2.8,
          parallax: 1.0,
          label: "",
          room_type: "general",
          depth_meta: depth.meta,
        };
        state.project.shots.push(sh);
        state.selectedShotId = sh.id;
        added += 1;
      } catch (err) {
        failed.push(f.name || "archivo");
      }
    }
    saveProjects();
    renderAll();
    if (added > 0) {
      const warn = failed.length ? ` (omitidas: ${failed.join(", ")})` : "";
      setBanner(`Listo: ${added} foto(s) agregada(s). Pulsa "Mejorar 3D con IA" si quieres profundidad neuronal.${warn}`, "success");
      setTimeout(() => setBanner(""), 5500);
      toast(`${added} foto(s) lista(s) en la vista previa 3D.`);
    } else {
      setBanner("No se pudieron abrir las imágenes (usa JPG, PNG o WEBP).", "error");
      toast("No se pudieron leer las fotos.", 4500);
    }
    $("photoInput").value = "";
  }

  async function addDemo() {
    if (!state.project) return;
    const btn = $("btnLoadDemo");
    btn.disabled = true;
    setBanner("Cargando Villa Demo...", "info");
    try {
      const defs = [
        ["samples/01_exterior_piscina.jpg", "Exterior y piscina", "exterior"],
        ["samples/02_living_doble_altura.jpg", "Living doble altura", "living"],
        ["samples/03_dormitorio_jacuzzi.jpg", "Suite con jacuzzi", "dormitorio"],
        ["samples/04_piscina_atardecer.jpg", "Atardecer frente al mar", "vista"],
      ];
      for (const [src, label, room_type] of defs) {
        const im = await loadImg(src);
        const depth = window.BrowserDepth.generateHeuristicDepth(im);
        state.project.shots.push({
          id: uid(),
          original_name: src.split("/").pop(),
          imageUrl: src,
          depthUrl: depth.depthUrl,
          isAI: false,
          animation: "auto",
          duration_s: 2.8,
          parallax: 1.0,
          label,
          room_type,
          depth_meta: depth.meta,
        });
      }
      if (!state.project.overlays.title) {
        Object.assign(state.project.overlays, {
          title: "Villa Horizonte Azul",
          location: "Zapallar · V Región",
          price: "UF 28.500",
          specs: "4 dorm · 4 baños · 380 m²",
          show_room_labels: true,
        });
      }
      state.project.name = "Demo Villa Horizonte";
      state.selectedShotId = state.project.shots[0]?.id || null;
      saveProjects();
      renderAll();
      setBanner("");
      toast("Villa Demo cargada. Cambia animaciones o pulsa Exportar video gratis.");
    } catch (e) {
      setBanner("No se pudieron cargar las fotos demo.", "error");
    } finally {
      btn.disabled = false;
    }
  }

  async function importUrls() {
    const urls = ($("urlPhotosTextarea").value || "").split(/\r?\n/).map((u) => u.trim()).filter(Boolean);
    if (!urls.length) { toast("Pega al menos un enlace directo."); return; }
    const btn = $("btnSubmitUrlPhotos");
    btn.disabled = true;
    btn.textContent = "Importando...";
    let added = 0;
    for (const u of urls.slice(0, 12)) {
      try {
        const im = await loadImg(u);
        const depth = window.BrowserDepth.generateHeuristicDepth(im);
        state.project.shots.push({
          id: uid(),
          original_name: u.split("/").pop().split("?")[0] || "foto_url.jpg",
          imageUrl: u,
          depthUrl: depth.depthUrl,
          isAI: false,
          animation: "auto",
          duration_s: 2.8,
          parallax: 1.0,
          label: "",
          room_type: "general",
          depth_meta: depth.meta,
        });
        added += 1;
      } catch (_) {}
    }
    btn.disabled = false;
    btn.textContent = "Importar fotos";
    $("modalUrlPhotos").classList.remove("open");
    $("urlPhotosTextarea").value = "";
    if (added > 0) {
      state.selectedShotId = state.project.shots[state.project.shots.length - 1].id;
      saveProjects();
      renderAll();
      toast(`${added} foto(s) importada(s).`);
    } else {
      setBanner("No se pudieron cargar esos enlaces (puede que el sitio bloquee CORS). Descarga la foto y usa Elegir fotos.", "error");
    }
  }

  async function upgradeDepthWithAI() {
    if (!state.project?.shots?.length) return;
    const btn = $("btnUpgradeDepthAI");
    btn.disabled = true;
    try {
      for (let i = 0; i < state.project.shots.length; i++) {
        const sh = state.project.shots[i];
        if (sh.isAI) continue;
        setBanner(`IA 3D (${i + 1}/${state.project.shots.length}): preparando...`, "info");
        const res = await window.BrowserDepth.estimateAIDepth(sh.imageUrl, sh.depth_meta || {}, (msg) => {
          setBanner(msg, "info");
        });
        sh.depthUrl = res.depthUrl;
        sh.depth_meta = res.meta;
        sh.isAI = true;
      }
      saveProjects();
      renderAll();
      setBanner("Profundidad real Depth Anything V2 aplicada a todas las tomas.", "success");
      setTimeout(() => setBanner(""), 4500);
      toast("¡Mapas 3D mejorados con IA en tu navegador!");
    } catch (err) {
      setBanner(`No se pudo cargar el modelo IA (${err.message || "error de red"}). Seguirá funcionando el modo 3D rápido.`, "error");
      toast("El modo 3D rápido sigue activo.", 4500);
    } finally {
      btn.disabled = false;
    }
  }

  async function runAI() {
    if (!state.project?.shots?.length) return;
    const btn = $("btnAiDirector");
    btn.disabled = true;
    btn.textContent = "Analizando...";
    try {
      const plan = await window.BrowserAI.runAIDirector(state.project.shots, state.project.overlays, state.aiSettings);
      const byId = Object.fromEntries(state.project.shots.map((s) => [s.id, s]));
      state.project.shots = plan.shots.filter((ps) => byId[ps.id]).map((ps) => ({
        ...byId[ps.id],
        animation: ps.animation,
        room_type: ps.room_type,
        label: ps.label || byId[ps.id].label,
      }));
      state.project.settings.filter_id = plan.recommended_filter;
      if (state.project.settings.music_id !== "custom") state.project.settings.music_id = plan.recommended_music;
      if (!state.project.overlays.title && plan.suggested_title) state.project.overlays.title = plan.suggested_title;
      if (plan.suggested_badge) state.project.overlays.badge = plan.suggested_badge;
      state.project.ai_copy = {
        instagram_caption: plan.instagram_caption,
        portal_description: plan.portal_description,
        provider_used: plan.provider_used,
        model_used: plan.model_used,
      };
      state.selectedShotId = state.project.shots[0]?.id || null;
      saveProjects();
      renderAll();
      toast(plan.note, 4500);
    } finally {
      btn.disabled = false;
      btn.textContent = "Ordenar y sugerir con IA";
    }
  }

  async function runExport() {
    if (!state.project?.shots?.length) return;
    window.BrowserMusic.stopPreview();
    state.playingTrackId = null;
    const btn = $("btnRender");
    btn.disabled = true;
    $("progressBox").classList.remove("hidden");
    const asp = state.project.settings.aspect || "16:9";
    const aspects = state.project.settings.export_both_aspects
      ? [asp, asp === "16:9" ? "9:16" : "16:9"]
      : [asp];

    try {
      const results = [];
      for (let i = 0; i < aspects.length; i++) {
        const a = aspects[i];
        const r = await window.BrowserExporter.exportVideo(
          state.project,
          a,
          state.project.settings.quality || "fast",
          state.brandKit.logo_data_url || "",
          state.customMusicBuffer,
          (pct, msg) => {
            const totalPct = Math.round((i / aspects.length) * 100 + pct / aspects.length);
            $("progressFill").style.width = `${totalPct}%`;
            $("progressPct").textContent = `${totalPct}%`;
            $("progressMsg").textContent = aspects.length > 1 ? `[${a}] ${msg}` : msg;
          }
        );
        results.push(r);
      }
      state.renders = [...results, ...state.renders];
      renderResultsAndCopy();
      toast("¡Video listo para descargar y publicar!", 5000);
      $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) {
      toast(err.message || "Error al exportar video.", 5500);
      setBanner(err.message || "Error al exportar video.", "error");
    } finally {
      btn.disabled = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Modals & Events
  // ---------------------------------------------------------------------------

  function openProjectsModal() {
    $("projectsList").innerHTML = state.projects.map((it) => `
      <div class="project-list-item ${it.id === state.project?.id ? "active" : ""}">
        <div style="min-width:0;flex:1;">
          <strong style="display:block;font-size:13px;">${escapeHtml(it.name)}</strong>
          <span style="font-size:11px;color:var(--ink-muted);">${it.shots.length} fotos</span>
        </div>
        <div style="display:flex;gap:6px;">
          <button class="btn btn-sm" data-open-pid="${it.id}" type="button">Abrir</button>
          ${state.projects.length > 1 ? `<button class="btn btn-sm btn-ghost" data-del-pid="${it.id}" type="button">Borrar</button>` : ""}
        </div>
      </div>
    `).join("");
    $("projectsList").querySelectorAll("[data-open-pid]").forEach((b) => {
      b.addEventListener("click", () => {
        const found = state.projects.find((x) => x.id === b.dataset.openPid);
        if (!found) return;
        state.project = found;
        state.selectedShotId = found.shots[0]?.id || null;
        state.preview3d.clearCache();
        saveProjects();
        $("modalProjects").classList.remove("open");
        renderAll();
      });
    });
    $("projectsList").querySelectorAll("[data-del-pid]").forEach((b) => {
      b.addEventListener("click", () => {
        state.projects = state.projects.filter((x) => x.id !== b.dataset.delPid);
        if (state.project?.id === b.dataset.delPid) {
          state.project = state.projects[0] || newProjectObj();
          if (!state.projects.length) state.projects.push(state.project);
          state.selectedShotId = state.project.shots[0]?.id || null;
        }
        saveProjects();
        openProjectsModal();
        renderAll();
      });
    });
    $("modalProjects").classList.add("open");
  }

  function bindEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${btn.dataset.tab}`));
      });
    });

    $("transitionSelect").innerHTML = CONFIG.transitions.map((t) => `<option value="${t.id}">${t.name}</option>`).join("");

    const fmt = window.BrowserExporter.pickRecorderMime();
    $("codecNote").textContent = `Exportación directa en navegador: formato .${fmt.ext.toUpperCase()} (${fmt.ext === "mp4" ? "compatible con Instagram, TikTok y WhatsApp" : "compatible con navegadores; Chrome/Safari exportan MP4"}).`;

    $("projectNameInput").addEventListener("input", (e) => {
      state.project.name = e.target.value;
      saveProjects();
    });

    document.querySelectorAll("[data-aspect]").forEach((b) => {
      b.addEventListener("click", () => {
        state.project.settings.aspect = b.dataset.aspect;
        saveProjects();
        syncViewportOverlays();
        pushShotToWebGL();
      });
    });
    $("exportAspectSelect").addEventListener("change", (e) => {
      state.project.settings.aspect = e.target.value;
      saveProjects();
      syncViewportOverlays();
      pushShotToWebGL();
    });
    $("exportQualitySelect").addEventListener("change", (e) => {
      state.project.settings.quality = e.target.value;
      saveProjects();
    });
    $("chkBothAspects").addEventListener("change", (e) => {
      state.project.settings.export_both_aspects = e.target.checked;
      saveProjects();
    });

    $("btnTogglePlay").addEventListener("click", () => {
      state.playing = !state.playing;
      $("btnTogglePlay").textContent = state.playing ? "Pausar" : "Reproducir";
      state.preview3d.setState({ playing: state.playing });
    });
    $("btnToggleDepth").addEventListener("click", () => {
      state.showDepth = !state.showDepth;
      $("btnToggleDepth").textContent = state.showDepth ? "Ver foto real" : "Ver mapa 3D";
      state.preview3d.setState({ showDepth: state.showDepth });
    });
    $("btnToggleTitlePreview").addEventListener("click", () => {
      state.showTitleOverlay = !state.showTitleOverlay;
      $("btnToggleTitlePreview").textContent = state.showTitleOverlay ? "Título visible" : "Título oculto";
      syncViewportOverlays();
    });

    $("photoInput").addEventListener("change", (e) => addFiles(e.target.files));
    $("btnLoadDemo").addEventListener("click", addDemo);
    $("btnUpgradeDepthAI").addEventListener("click", upgradeDepthWithAI);
    $("btnAiDirector").addEventListener("click", runAI);
    $("btnRender").addEventListener("click", runExport);

    const openUrl = () => $("modalUrlPhotos").classList.add("open");
    $("btnEmptyUrl").addEventListener("click", openUrl);
    $("btnAddUrl").addEventListener("click", openUrl);
    $("btnSubmitUrlPhotos").addEventListener("click", importUrls);

    // Drag & Drop everywhere
    let dragDepth = 0;
    const ov = $("globalDropOverlay");
    window.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dragDepth += 1;
      ov.classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) ov.classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepth = 0;
      ov.classList.add("hidden");
      addFiles(e.dataTransfer.files);
    });
    window.addEventListener("paste", (e) => {
      const files = Array.from(e.clipboardData?.items || [])
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (files.length) { e.preventDefault(); addFiles(files); }
    });

    $("shotDurationRange").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      sh.duration_s = Number(e.target.value);
      $("shotDurationVal").textContent = `${sh.duration_s.toFixed(1)} s`;
      saveProjects();
      syncViewportOverlays();
      renderFilmstrip();
      pushShotToWebGL();
    });
    $("shotParallaxRange").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      sh.parallax = Number(e.target.value);
      $("shotParallaxVal").textContent = `${Math.round(sh.parallax * 100)}%`;
      saveProjects();
      pushShotToWebGL();
    });
    $("shotLabelInput").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      sh.label = e.target.value;
      saveProjects();
      syncViewportOverlays();
      renderFilmstrip();
    });
    $("transitionSelect").addEventListener("change", (e) => {
      state.project.settings.transition = e.target.value;
      saveProjects();
    });

    const bindOv = (id, key, isCheck = false) => {
      $(id).addEventListener(isCheck ? "change" : "input", (e) => {
        state.project.overlays[key] = isCheck ? e.target.checked : e.target.value;
        saveProjects();
        syncViewportOverlays();
      });
    };
    bindOv("chkShowTitle", "show_title", true);
    bindOv("chkRoomLabels", "show_room_labels", true);
    bindOv("ovBadgeInput", "badge");
    bindOv("ovTitleInput", "title");
    bindOv("ovLocationInput", "location");
    bindOv("ovPriceInput", "price");
    bindOv("ovSpecsInput", "specs");
    bindOv("chkUseLogo", "use_brand_logo", true);
    bindOv("logoPosSelect", "logo_position");
    bindOv("chkShowEndcard", "show_contact_endcard", true);
    bindOv("ovAgentInput", "agent_name");
    bindOv("ovPhoneInput", "phone");
    bindOv("ovEmailInput", "email");
    bindOv("ovWebInput", "website");
    bindOv("ovCtaInput", "cta_text");

    $("logoInput").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const reader = new FileReader();
        reader.onload = () => {
          state.brandKit.logo_data_url = reader.result;
          localStorage.setItem(LS_BRAND, JSON.stringify(state.brandKit));
          syncBrandLogoUI();
          toast("Logo guardado en tu navegador.");
        };
        reader.readAsDataURL(f);
      } finally {
        e.target.value = "";
      }
    });
    $("btnRemoveLogo").addEventListener("click", () => {
      state.brandKit.logo_data_url = "";
      localStorage.setItem(LS_BRAND, JSON.stringify(state.brandKit));
      syncBrandLogoUI();
      toast("Logo eliminado.");
    });
    $("btnSaveBrandKit").addEventListener("click", () => {
      const ov = state.project.overlays;
      Object.assign(state.brandKit, {
        agent_name: ov.agent_name, phone: ov.phone, email: ov.email,
        website: ov.website, cta_text: ov.cta_text, logo_position: ov.logo_position,
        default_badge: ov.badge || "EN VENTA",
      });
      localStorage.setItem(LS_BRAND, JSON.stringify(state.brandKit));
      toast("Kit de marca guardado en tu navegador.");
    });

    $("musicVolumeRange").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      $("musicVolumeVal").textContent = `${Math.round(v * 100)}%`;
      window.BrowserMusic.setPreviewVolume(v);
      state.project.settings.music_volume = v;
      saveProjects();
    });
    $("musicInput").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const arr = await f.arrayBuffer();
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        state.customMusicBuffer = await ac.decodeAudioData(arr);
        state.customMusicName = f.name;
        state.project.settings.music_id = "custom";
        await ac.close();
        renderInspector();
        toast(`Música cargada: ${f.name}`);
      } catch (_) {
        toast("No se pudo leer el archivo de audio.");
      } finally {
        e.target.value = "";
      }
    });

    document.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const val = $(btn.dataset.copy).value;
        try { await navigator.clipboard.writeText(val); } catch (_) { $(btn.dataset.copy).select(); document.execCommand("copy"); }
        toast("Texto copiado.");
      });
    });

    $("btnProjects").addEventListener("click", openProjectsModal);
    $("btnNewProject").addEventListener("click", () => {
      const p = newProjectObj("Nuevo recorrido");
      state.projects.unshift(p);
      state.project = p;
      state.selectedShotId = null;
      state.preview3d.clearCache();
      saveProjects();
      $("modalProjects").classList.remove("open");
      renderAll();
      toast("Nuevo proyecto creado.");
    });

    $("btnAiSettings").addEventListener("click", () => {
      const s = state.aiSettings;
      $("aiProviderSelect").value = s.provider || "none";
      $("aiApiKeyInput").value = "";
      $("aiModelInput").value = s.model || "";
      $("aiBaseUrlInput").value = s.base_url || "";
      $("aiKeySavedHint").textContent = s.api_key ? "(guardada)" : "";
      $("btnClearAiKey").classList.toggle("hidden", !s.api_key);
      $("aiKeyGroup").classList.toggle("hidden", (s.provider || "none") === "none");
      $("modalAi").classList.add("open");
    });
    $("aiProviderSelect").addEventListener("change", (e) => {
      const p = e.target.value;
      $("aiKeyGroup").classList.toggle("hidden", p === "none");
      if (p === "openrouter") { $("aiBaseUrlInput").value = "https://openrouter.ai/api/v1"; $("aiModelInput").value = "openrouter/free"; }
      if (p === "deepseek") { $("aiBaseUrlInput").value = "https://api.deepseek.com/v1"; $("aiModelInput").value = "deepseek-chat"; }
    });
    $("btnSaveAiSettings").addEventListener("click", () => {
      const prov = $("aiProviderSelect").value;
      const key = $("aiApiKeyInput").value.trim();
      state.aiSettings.provider = prov;
      state.aiSettings.base_url = $("aiBaseUrlInput").value.trim();
      state.aiSettings.model = $("aiModelInput").value.trim();
      if (key) state.aiSettings.api_key = key;
      if (prov === "none") state.aiSettings.api_key = "";
      localStorage.setItem(LS_AI, JSON.stringify(state.aiSettings));
      syncAiBadge();
      $("modalAi").classList.remove("open");
      toast(prov === "none" ? "Modo 100% local activo." : "Ajustes guardados en tu navegador.");
    });
    $("btnClearAiKey").addEventListener("click", () => {
      state.aiSettings = { provider: "none", api_key: "", base_url: "https://openrouter.ai/api/v1", model: "openrouter/free" };
      localStorage.setItem(LS_AI, JSON.stringify(state.aiSettings));
      syncAiBadge();
      $("modalAi").classList.remove("open");
      toast("Clave eliminada.");
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.close).classList.remove("open"));
    });
    document.querySelectorAll(".modal-backdrop").forEach((m) => {
      m.addEventListener("click", (e) => { if (e.target === m) m.classList.remove("open"); });
    });
  }

  function init() {
    state.preview3d = new window.Preview3D($("previewCanvas"), $("previewFallbackImg"));
    try {
      const saved = JSON.parse(localStorage.getItem(LS_PROJECTS) || "[]");
      if (Array.isArray(saved) && saved.length) state.projects = saved;
    } catch (_) {}
    if (!state.projects.length) state.projects = [newProjectObj("Mi primer recorrido")];
    const activePid = localStorage.getItem(LS_ACTIVE);
    state.project = state.projects.find((p) => p.id === activePid) || state.projects[0];
    state.selectedShotId = state.project.shots[0]?.id || null;
    syncAiBadge();
    bindEvents();
    renderAll();
  }

  init();
})();
