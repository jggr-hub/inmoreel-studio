/** InmoReel Studio frontend controller (100% vanilla JS, zero frameworks). */

(function () {
  "use strict";

  const state = {
    config: null,
    project: null,
    selectedShotId: null,
    brandKit: null,
    aiSettings: null,
    preview3d: null,
    playing: true,
    showDepth: false,
    showTitleOverlay: true,
    previewAudio: null,
    playingTrackId: null,
    saveTimer: null,
    pollTimer: null,
  };

  const $ = (id) => document.getElementById(id);

  function toast(msg, ms = 3200) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), ms);
  }

  function rel(path) {
    return String(path || "").replace(/^\/+/, "");
  }

  function setUploadBanner(msg, kind = "info") {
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

  async function api(url, opts = {}) {
    const res = await fetch(rel(url), opts);
    if (!res.ok) {
      let detail = `Error ${res.status}`;
      try {
        const d = await res.json();
        detail = d.detail || d.message || detail;
      } catch (_) {}
      throw new Error(detail);
    }
    return res.json();
  }

  function scheduleSave(patchFn) {
    if (!state.project) return;
    if (patchFn) patchFn();
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      try {
        const p = state.project;
        await api(`/api/projects/${p.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: p.name,
            shots: p.shots.map((s) => ({
              id: s.id,
              animation: s.animation,
              duration_s: s.duration_s,
              parallax: s.parallax,
              label: s.label,
              room_type: s.room_type,
            })),
            settings: p.settings,
            overlays: p.overlays,
          }),
        });
      } catch (e) {
        console.warn("Save failed:", e);
      }
    }, 320);
  }

  function currentShot() {
    if (!state.project || !state.project.shots.length) return null;
    return state.project.shots.find((s) => s.id === state.selectedShotId) || state.project.shots[0];
  }

  function animLabel(id) {
    const found = (state.config?.animations || []).find((a) => a.id === id);
    return found ? found.name : id;
  }

  // ---------------------------------------------------------------------------
  // Rendering helpers
  // ---------------------------------------------------------------------------

  function renderTabs() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tab}`));
      });
    });
  }

  function renderStaticOptions() {
    const trSel = $("transitionSelect");
    trSel.innerHTML = state.config.transitions
      .map((t) => `<option value="${t.id}">${t.name}</option>`)
      .join("");

    const provSel = $("aiProviderSelect");
    provSel.innerHTML = state.config.ai_provider_presets
      .map((p) => `<option value="${p.id}">${p.name}</option>`)
      .join("");
  }

  function syncAiBadge() {
    const s = state.aiSettings;
    const dot = $("aiStatusDot");
    const lbl = $("aiStatusLabel");
    if (s && s.provider !== "none" && s.has_api_key) {
      dot.classList.add("api");
      lbl.textContent = s.provider === "openrouter" ? "OpenRouter" : s.provider === "deepseek" ? "DeepSeek" : "IA Custom";
    } else {
      dot.classList.remove("api");
      lbl.textContent = "Motor local";
    }
  }

  function syncBrandLogoUI() {
    const bk = state.brandKit;
    const thumb = $("logoThumb");
    const st = $("logoStatus");
    const rm = $("btnRemoveLogo");
    const ovLogo = $("ovLogo");
    const useLogo = state.project?.overlays?.use_brand_logo ?? true;
    const pos = state.project?.overlays?.logo_position || "top-right";

    if (bk && bk.logo_exists) {
      const url = rel(`/api/brand-kit/logo?v=${Date.now()}`);
      thumb.src = url;
      thumb.classList.remove("hidden");
      st.textContent = "Logo guardado y listo para tus videos";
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

    if (!p || !hasShots) {
      $("ovTitle").classList.add("hidden");
      $("ovRoomLabel").classList.add("hidden");
      $("ovLogo").classList.add("hidden");
      $("previewDurationSummary").textContent = "0 tomas · 0.0 s";
      return;
    }

    const totalShotS = p.shots.reduce((acc, s) => acc + Number(s.duration_s || 2.8), 0);
    const hasEnd = p.overlays.show_contact_endcard && (p.overlays.agent_name || p.overlays.phone || p.overlays.email || p.overlays.website);
    const estS = totalShotS + (hasEnd ? 2.6 : 0);
    $("previewDurationSummary").textContent = `${p.shots.length} ${p.shots.length === 1 ? "toma" : "tomas"} · ~${estS.toFixed(1)} s`;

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
    $("ovLogo").classList.toggle("hidden", !(state.brandKit?.logo_exists && ov.use_brand_logo));
  }

  function pushShotToWebGL() {
    const p = state.project;
    const sh = currentShot();
    if (!p || !sh || !state.preview3d) return;
    const idx = p.shots.findIndex((s) => s.id === sh.id);
    const key = `${p.id}:${sh.id}`;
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
    state.preview3d.loadShot(
      key,
      rel(`/api/projects/${p.id}/photos/${sh.id}/image`),
      rel(`/api/projects/${p.id}/photos/${sh.id}/depth`),
      sh.depth_meta || {}
    ).catch((e) => console.warn("WebGL load error:", e));
  }

  function renderFilmstrip() {
    const p = state.project;
    const strip = $("filmstrip");
    $("shotCountBadge").textContent = p ? p.shots.length : 0;
    if (!p) {
      strip.innerHTML = "";
      return;
    }

    const html = p.shots.map((sh, i) => {
      const active = sh.id === currentShot()?.id;
      const name = sh.label || sh.original_name || `Toma ${i + 1}`;
      return `
        <div class="shot-thumb ${active ? "active" : ""}" data-shot-id="${sh.id}">
          <img src="${rel(`/api/projects/${p.id}/photos/${sh.id}/image`)}" alt="${escapeHtml(name)}" loading="lazy" />
          <span class="shot-index">${i + 1}</span>
          <button class="shot-remove" data-remove-id="${sh.id}" title="Eliminar foto" type="button">×</button>
          <div class="shot-meta">
            <span class="shot-meta-name">${escapeHtml(name)}</span>
            <span class="shot-meta-sub">
              <span>${escapeHtml(animLabel(sh.animation))}</span>
              <span>${Number(sh.duration_s || 2.8).toFixed(1)}s</span>
            </span>
            <div class="shot-reorder">
              <button type="button" data-move="${sh.id}:-1" ${i === 0 ? "disabled" : ""} title="Mover antes">←</button>
              <button type="button" data-move="${sh.id}:1" ${i === p.shots.length - 1 ? "disabled" : ""} title="Mover después">→</button>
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

    strip.innerHTML = html;

    strip.querySelectorAll(".shot-thumb").forEach((el) => {
      el.addEventListener("click", (e) => {
        if (e.target.closest("[data-remove-id]") || e.target.closest("[data-move]")) return;
        state.selectedShotId = el.dataset.shotId;
        renderAllDynamic();
        state.preview3d.restart();
      });
    });
    strip.querySelectorAll("[data-remove-id]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const sid = btn.dataset.removeId;
          const res = await api(`/api/projects/${p.id}/photos/${sid}`, { method: "DELETE" });
          state.project = res.project;
          if (state.selectedShotId === sid) {
            state.selectedShotId = state.project.shots[0]?.id || null;
          }
          renderAllDynamic();
        } catch (e) {
          toast(e.message || "No se pudo eliminar la foto.");
        }
      });
    });
    strip.querySelectorAll("[data-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [sid, deltaStr] = btn.dataset.move.split(":");
        const delta = Number(deltaStr);
        const arr = p.shots;
        const i = arr.findIndex((s) => s.id === sid);
        const j = i + delta;
        if (i < 0 || j < 0 || j >= arr.length) return;
        [arr[i], arr[j]] = [arr[j], arr[i]];
        scheduleSave();
        renderAllDynamic();
      });
    });
  }

  function renderInspector() {
    const p = state.project;
    if (!p) return;
    const sh = currentShot();

    // Tab 1: Animations & Framing
    $("selectedShotInfo").textContent = sh
      ? `Editando toma ${p.shots.findIndex((s) => s.id === sh.id) + 1}: ${sh.label || sh.original_name}`
      : "Sube una foto para ajustar su movimiento 3D.";

    const animGrid = $("animGrid");
    animGrid.innerHTML = state.config.animations.map((a) => `
      <button type="button" class="anim-card ${sh?.animation === a.id ? "active" : ""}" data-anim="${a.id}" ${!sh ? "disabled" : ""}>
        <strong>${a.name}</strong>
        <span>${a.desc}</span>
      </button>
    `).join("");
    animGrid.querySelectorAll("[data-anim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!sh) return;
        scheduleSave(() => { sh.animation = btn.dataset.anim; });
        renderAllDynamic();
        state.preview3d.restart();
      });
    });

    $("shotDurationRange").value = sh?.duration_s ?? 2.8;
    $("shotDurationVal").textContent = `${Number(sh?.duration_s ?? 2.8).toFixed(1)} s`;
    $("shotParallaxRange").value = sh?.parallax ?? 1.0;
    $("shotParallaxVal").textContent = `${Math.round(Number(sh?.parallax ?? 1.0) * 100)}%`;
    $("shotLabelInput").value = sh?.label ?? "";
    $("transitionSelect").value = p.settings.transition || "cut";

    const framingList = $("framingList");
    framingList.innerHTML = state.config.framing_modes.map((f) => `
      <button type="button" class="framing-opt ${p.settings.framing === f.id ? "active" : ""}" data-framing="${f.id}">
        <strong>${f.name}</strong>
        <span>${f.desc}</span>
      </button>
    `).join("");
    framingList.querySelectorAll("[data-framing]").forEach((btn) => {
      btn.addEventListener("click", () => {
        scheduleSave(() => { p.settings.framing = btn.dataset.framing; });
        renderInspector();
        pushShotToWebGL();
      });
    });

    // Tab 2: Filters
    const swatchSrc = sh ? rel(`/api/projects/${p.id}/photos/${sh.id}/image`) : "";
    const filterGrid = $("filterGrid");
    filterGrid.innerHTML = state.config.filters.map((f) => `
      <button type="button" class="filter-card ${p.settings.filter_id === f.id ? "active" : ""}" data-filter="${f.id}">
        ${swatchSrc ? `<img class="filter-swatch sw-${f.id}" src="${swatchSrc}" alt="${f.name}" />` : `<div class="filter-swatch"></div>`}
        <div class="filter-label">
          <span>${f.name}</span>
          ${p.settings.filter_id === f.id ? `<span style="color: var(--accent);">✓</span>` : ""}
        </div>
      </button>
    `).join("");
    filterGrid.querySelectorAll("[data-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        scheduleSave(() => { p.settings.filter_id = btn.dataset.filter; });
        renderInspector();
        pushShotToWebGL();
      });
    });

    // Tab 3: Title
    $("chkShowTitle").checked = Boolean(p.overlays.show_title);
    $("chkRoomLabels").checked = Boolean(p.overlays.show_room_labels);
    $("ovBadgeInput").value = p.overlays.badge || "";
    $("ovTitleInput").value = p.overlays.title || "";
    $("ovLocationInput").value = p.overlays.location || "";
    $("ovPriceInput").value = p.overlays.price || "";
    $("ovSpecsInput").value = p.overlays.specs || "";

    // Tab 4: Brand
    $("chkUseLogo").checked = Boolean(p.overlays.use_brand_logo);
    $("logoPosSelect").value = p.overlays.logo_position || "top-right";
    $("chkShowEndcard").checked = Boolean(p.overlays.show_contact_endcard);
    $("ovAgentInput").value = p.overlays.agent_name || "";
    $("ovPhoneInput").value = p.overlays.phone || "";
    $("ovEmailInput").value = p.overlays.email || "";
    $("ovWebInput").value = p.overlays.website || "";
    $("ovCtaInput").value = p.overlays.cta_text || "Agenda tu visita";

    // Tab 5: Music & Export
    const tracks = [...state.config.music_tracks];
    if (p.settings.custom_music_filename) {
      tracks.push({ id: "custom", name: "Tu música subida", mood: p.settings.custom_music_filename, bpm: 0 });
    }
    const musicList = $("musicList");
    musicList.innerHTML = tracks.map((t) => {
      const canPlay = !["auto", "none", "custom"].includes(t.id);
      const isPlaying = state.playingTrackId === t.id;
      return `
        <div class="music-row ${p.settings.music_id === t.id ? "active" : ""}" data-track="${t.id}">
          ${canPlay ? `<button type="button" class="music-play-btn ${isPlaying ? "playing" : ""}" data-play-track="${t.id}" aria-label="Escuchar ${t.name}">${isPlaying ? "■" : "▶"}</button>` : `<div class="music-play-btn" style="opacity:0.55;pointer-events:none;">${t.id === "none" ? "×" : "✦"}</div>`}
          <div class="music-info">
            <strong>${t.name}</strong>
            <span>${escapeHtml(t.mood)}</span>
          </div>
        </div>
      `;
    }).join("");
    musicList.querySelectorAll("[data-track]").forEach((row) => {
      row.addEventListener("click", (e) => {
        if (e.target.closest("[data-play-track]")) return;
        scheduleSave(() => { p.settings.music_id = row.dataset.track; });
        renderInspector();
      });
    });
    musicList.querySelectorAll("[data-play-track]").forEach((btn) => {
      btn.addEventListener("click", () => toggleAudioPreview(btn.dataset.playTrack));
    });

    $("musicVolumeRange").value = p.settings.music_volume ?? 0.78;
    $("musicVolumeVal").textContent = `${Math.round((p.settings.music_volume ?? 0.78) * 100)}%`;
    $("exportQualitySelect").value = p.settings.quality || "fast";
    $("chkBothAspects").checked = Boolean(p.settings.export_both_aspects);
    $("chkExportClips").checked = Boolean(p.settings.export_individual_clips);
  }

  function renderResultsAndCopy() {
    const p = state.project;
    if (!p) return;
    const renders = p.renders || [];
    const resCard = $("resultCard");
    if (renders.length > 0) {
      resCard.classList.remove("hidden");
      const zipBtn = $("btnDownloadZip");
      if (p.latest_zip?.url) {
        zipBtn.href = rel(p.latest_zip.url);
        zipBtn.classList.remove("hidden");
      } else {
        zipBtn.classList.add("hidden");
      }
      const posterUrl = p.shots.length ? rel(`/api/projects/${p.id}/photos/${p.shots[0].id}/image`) : "";
      $("resultVideos").innerHTML = renders.slice(0, 4).map((r) => `
        <div class="result-video-item">
          <video controls preload="metadata" ${posterUrl ? `poster="${posterUrl}"` : ""} src="${rel(r.url)}"></video>
          <div class="result-video-bar">
            <span style="font-size: 12px; font-weight: 700;">${r.aspect} · ${r.width}×${r.height} · ${r.duration_s}s (${r.size_mb} MB)</span>
            <a class="btn btn-sm btn-primary" href="${rel(r.url)}" download="${r.filename}">Descargar MP4</a>
          </div>
          ${(r.clip_files || []).length ? `
            <div class="clip-chips">
              ${r.clip_files.map((c, idx) => `<a class="clip-chip" href="${rel(c.url)}" download="${c.name}">Clip ${idx + 1}</a>`).join("")}
            </div>
          ` : ""}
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

  function renderAllDynamic() {
    if (!state.project) return;
    $("projectNameInput").value = state.project.name || "Nuevo recorrido";
    syncViewportOverlays();
    syncBrandLogoUI();
    renderFilmstrip();
    renderInspector();
    renderResultsAndCopy();
    pushShotToWebGL();
  }

  function toggleAudioPreview(trackId) {
    if (state.playingTrackId === trackId && state.previewAudio) {
      state.previewAudio.pause();
      state.playingTrackId = null;
      renderInspector();
      return;
    }
    if (state.previewAudio) {
      state.previewAudio.pause();
      state.previewAudio = null;
    }
    const audio = new Audio(rel(`/api/music/${trackId}`));
    audio.volume = Number(state.project?.settings?.music_volume ?? 0.78);
    audio.onended = () => {
      state.playingTrackId = null;
      renderInspector();
    };
    audio.play().catch(() => toast("No se pudo reproducir el audio."));
    state.previewAudio = audio;
    state.playingTrackId = trackId;
    renderInspector();
  }

  function escapeHtml(str) {
    return String(str || "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  function setUploadBusy(busy) {
    ["btnEmptyUpload", "btnAddPhotos", "btnEmptyUrl", "btnAddUrl", "tileAddPhotos"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.classList.toggle("is-busy", busy);
      if (el.tagName === "BUTTON") el.disabled = busy;
    });
  }

  async function uploadPhotos(fileList) {
    if (!fileList || !fileList.length) return;
    if (!state.project) {
      setUploadBanner("Espera un segundo mientras carga tu proyecto e inténtalo de nuevo.", "error");
      return;
    }
    const files = Array.from(fileList);
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f, f.name || "foto.jpg"));
    setUploadBusy(true);
    setUploadBanner(`Subiendo y calculando mapa 3D de ${files.length} foto(s)...`, "info");
    toast(`Calculando profundidad 3D de ${files.length} foto(s)...`, 5000);
    try {
      const res = await api(`/api/projects/${state.project.id}/photos`, { method: "POST", body: fd });
      state.project = res.project;
      if (!state.selectedShotId && res.added.length) state.selectedShotId = res.added[0].id;
      else if (res.added.length) state.selectedShotId = res.added[res.added.length - 1].id;
      renderAllDynamic();
      const extra = res.skipped?.length ? ` (omitidas: ${res.skipped.join(", ")})` : "";
      setUploadBanner(`Listo: se agregaron ${res.added.length} foto(s) con profundidad 3D.${extra}`, "success");
      setTimeout(() => setUploadBanner(""), 4500);
      toast(`Listo: ${res.added.length} foto(s) con mapa 3D generado.`);
    } catch (e) {
      const msg = e.message || "Error al subir fotos.";
      setUploadBanner(msg, "error");
      toast(msg, 5000);
    } finally {
      setUploadBusy(false);
      $("photoInput").value = "";
    }
  }

  async function importUrls() {
    if (!state.project) return;
    const raw = $("urlPhotosTextarea").value || "";
    const urls = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (!urls.length) {
      toast("Pega al menos un enlace directo de imagen.");
      return;
    }
    const btn = $("btnSubmitUrlPhotos");
    btn.disabled = true;
    btn.textContent = "Importando...";
    setUploadBanner(`Descargando y calculando mapa 3D de ${urls.length} enlace(s)...`, "info");
    try {
      const res = await api(`/api/projects/${state.project.id}/photos-url`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ urls }),
      });
      state.project = res.project;
      if (res.added.length) state.selectedShotId = res.added[res.added.length - 1].id;
      $("urlPhotosTextarea").value = "";
      $("modalUrlPhotos").classList.remove("open");
      renderAllDynamic();
      const warn = res.errors?.length ? ` (fallaron ${res.errors.length})` : "";
      setUploadBanner(`Listo: ${res.added.length} foto(s) importada(s) desde enlace.${warn}`, "success");
      setTimeout(() => setUploadBanner(""), 4500);
      toast(`${res.added.length} foto(s) importada(s) correctamente.`);
    } catch (e) {
      setUploadBanner(e.message || "No se pudieron importar los enlaces.", "error");
      toast(e.message || "No se pudieron importar los enlaces.", 5000);
    } finally {
      btn.disabled = false;
      btn.textContent = "Importar fotos";
    }
  }

  async function loadDemo() {
    if (!state.project) return;
    $("btnLoadDemo").disabled = true;
    setUploadBanner("Cargando Villa Demo y preparando mapas 3D...", "info");
    toast("Cargando Villa Demo y calculando mapas de profundidad 3D...", 6000);
    try {
      const res = await api(`/api/projects/${state.project.id}/demo`, { method: "POST" });
      state.project = res.project;
      state.selectedShotId = state.project.shots[0]?.id || null;
      renderAllDynamic();
      setUploadBanner("");
      toast("Villa Demo cargada. Mueve o cambia animaciones en vivo.");
    } catch (e) {
      setUploadBanner(e.message || "No se pudo cargar la demo.", "error");
      toast(e.message || "No se pudo cargar la demo.");
    } finally {
      $("btnLoadDemo").disabled = false;
    }
  }

  async function runAiDirector() {
    if (!state.project?.shots?.length) return;
    const btn = $("btnAiDirector");
    btn.disabled = true;
    btn.textContent = "Analizando...";
    try {
      const res = await api(`/api/projects/${state.project.id}/ai-director`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apply: true }),
      });
      state.project = res.project;
      state.selectedShotId = state.project.shots[0]?.id || null;
      renderAllDynamic();
      toast(res.plan?.note || "Tomas ordenadas y textos creados.", 4500);
    } catch (e) {
      toast(e.message || "Error en Director IA.");
    } finally {
      btn.disabled = false;
      btn.textContent = "Ordenar y sugerir con IA";
    }
  }

  async function startRender() {
    if (!state.project?.shots?.length) return;
    $("btnRender").disabled = true;
    $("progressBox").classList.remove("hidden");
    $("progressFill").style.width = "2%";
    $("progressMsg").textContent = "Guardando cambios e iniciando renderizado...";
    $("progressPct").textContent = "2%";

    try {
      clearTimeout(state.saveTimer);
      await api(`/api/projects/${state.project.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: state.project.name,
          shots: state.project.shots.map((s) => ({
            id: s.id,
            animation: s.animation,
            duration_s: s.duration_s,
            parallax: s.parallax,
            label: s.label,
            room_type: s.room_type,
          })),
          settings: state.project.settings,
          overlays: state.project.overlays,
        }),
      });

      const { job_id } = await api(`/api/projects/${state.project.id}/render`, { method: "POST" });
      clearInterval(state.pollTimer);
      state.pollTimer = setInterval(async () => {
        try {
          const job = await api(`/api/jobs/${job_id}`);
          $("progressFill").style.width = `${job.progress || 0}%`;
          $("progressMsg").textContent = job.message || "Procesando...";
          $("progressPct").textContent = `${Math.round(job.progress || 0)}%`;
          if (job.status === "done") {
            clearInterval(state.pollTimer);
            $("btnRender").disabled = false;
            state.project = await api(`/api/projects/${state.project.id}`);
            renderResultsAndCopy();
            toast("Video MP4 listo para descargar y publicar.", 5000);
            $("resultCard").scrollIntoView({ behavior: "smooth", block: "nearest" });
          } else if (job.status === "error") {
            clearInterval(state.pollTimer);
            $("btnRender").disabled = false;
            toast(`Error de renderizado: ${job.message}`, 6000);
          }
        } catch (_) {}
      }, 900);
    } catch (e) {
      $("btnRender").disabled = false;
      toast(e.message || "No se pudo iniciar el renderizado.");
    }
  }

  // ---------------------------------------------------------------------------
  // Modals (AI Settings & Projects)
  // ---------------------------------------------------------------------------

  function openAiModal() {
    const s = state.aiSettings;
    $("aiProviderSelect").value = s.provider || "none";
    $("aiApiKeyInput").value = "";
    $("aiModelInput").value = s.model || "";
    $("aiBaseUrlInput").value = s.base_url || "";
    $("aiKeySavedHint").textContent = s.has_api_key ? `(guardada: ${s.api_key_masked})` : "";
    $("btnClearAiKey").classList.toggle("hidden", !s.has_api_key);
    syncAiModalFields();
    $("modalAi").classList.add("open");
  }

  function syncAiModalFields() {
    const prov = $("aiProviderSelect").value;
    const preset = state.config.ai_provider_presets.find((x) => x.id === prov);
    $("aiProviderNote").textContent = preset?.note || "";
    $("aiKeyGroup").classList.toggle("hidden", prov === "none");
    if (preset && preset.base_url && !$("aiBaseUrlInput").value) $("aiBaseUrlInput").value = preset.base_url;
    if (preset && preset.model && !$("aiModelInput").value) $("aiModelInput").value = preset.model;
  }

  async function openProjectsModal() {
    const list = await api("/api/projects");
    $("projectsList").innerHTML = list.map((it) => `
      <div class="project-list-item ${it.id === state.project?.id ? "active" : ""}">
        <div style="min-width: 0; flex: 1;">
          <strong style="display: block; font-size: 13px;">${escapeHtml(it.name)}</strong>
          <span style="font-size: 11px; color: var(--ink-muted);">${it.photo_count} fotos${it.has_render ? " · Con video" : ""}</span>
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn btn-sm" data-open-pid="${it.id}" type="button">Abrir</button>
          ${list.length > 1 ? `<button class="btn btn-sm btn-ghost" data-del-pid="${it.id}" type="button">Borrar</button>` : ""}
        </div>
      </div>
    `).join("");

    $("projectsList").querySelectorAll("[data-open-pid]").forEach((b) => {
      b.addEventListener("click", async () => {
        state.project = await api(`/api/projects/${b.dataset.openPid}`);
        state.selectedShotId = state.project.shots[0]?.id || null;
        localStorage.setItem("inmoreel_active_pid", state.project.id);
        state.preview3d.clearCache();
        $("modalProjects").classList.remove("open");
        renderAllDynamic();
      });
    });
    $("projectsList").querySelectorAll("[data-del-pid]").forEach((b) => {
      b.addEventListener("click", async () => {
        const pid = b.dataset.delPid;
        await api(`/api/projects/${pid}`, { method: "DELETE" });
        if (state.project?.id === pid) {
          const created = await api("/api/projects", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Nuevo recorrido" }) });
          state.project = created;
          state.selectedShotId = null;
          localStorage.setItem("inmoreel_active_pid", created.id);
          renderAllDynamic();
        }
        openProjectsModal();
      });
    });
    $("modalProjects").classList.add("open");
  }

  // ---------------------------------------------------------------------------
  // Event Binding
  // ---------------------------------------------------------------------------

  function bindEvents() {
    renderTabs();

    $("projectNameInput").addEventListener("input", (e) => {
      scheduleSave(() => { state.project.name = e.target.value; });
    });

    document.querySelectorAll("[data-aspect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        scheduleSave(() => { state.project.settings.aspect = btn.dataset.aspect; });
        syncViewportOverlays();
        pushShotToWebGL();
      });
    });
    $("exportAspectSelect").addEventListener("change", (e) => {
      scheduleSave(() => { state.project.settings.aspect = e.target.value; });
      syncViewportOverlays();
      pushShotToWebGL();
    });
    $("exportQualitySelect").addEventListener("change", (e) => {
      scheduleSave(() => { state.project.settings.quality = e.target.value; });
    });
    $("chkBothAspects").addEventListener("change", (e) => {
      scheduleSave(() => { state.project.settings.export_both_aspects = e.target.checked; });
    });
    $("chkExportClips").addEventListener("change", (e) => {
      scheduleSave(() => { state.project.settings.export_individual_clips = e.target.checked; });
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

    $("photoInput").addEventListener("change", (e) => uploadPhotos(e.target.files));
    $("btnLoadDemo").addEventListener("click", loadDemo);
    $("btnAiDirector").addEventListener("click", runAiDirector);
    $("btnRender").addEventListener("click", startRender);

    // Open URL photo import modal
    const openUrlModal = () => $("modalUrlPhotos").classList.add("open");
    $("btnEmptyUrl")?.addEventListener("click", openUrlModal);
    $("btnAddUrl")?.addEventListener("click", openUrlModal);
    $("btnSubmitUrlPhotos")?.addEventListener("click", importUrls);

    // Drag and drop on dropzone AND anywhere on the window
    const dz = $("dropzone");
    ["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag-over"); }));
    ["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag-over"); }));
    dz.addEventListener("drop", (e) => {
      e.stopPropagation();
      $("globalDropOverlay").classList.add("hidden");
      uploadPhotos(e.dataTransfer?.files);
    });

    let dragDepth = 0;
    const overlay = $("globalDropOverlay");
    window.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
      dragDepth += 1;
      overlay.classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault();
    });
    window.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) overlay.classList.add("hidden");
    });
    window.addEventListener("drop", (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      dragDepth = 0;
      overlay.classList.add("hidden");
      uploadPhotos(e.dataTransfer.files);
    });

    // Clipboard paste (Ctrl+V / Cmd+V) supports pasting images directly
    window.addEventListener("paste", (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      const imgFiles = items
        .filter((it) => it.kind === "file" && it.type.startsWith("image/"))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (imgFiles.length > 0) {
        e.preventDefault();
        uploadPhotos(imgFiles);
      }
    });

    // Shot controls
    $("shotDurationRange").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      const v = Number(e.target.value);
      $("shotDurationVal").textContent = `${v.toFixed(1)} s`;
      scheduleSave(() => { sh.duration_s = v; });
      syncViewportOverlays();
      renderFilmstrip();
      pushShotToWebGL();
    });
    $("shotParallaxRange").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      const v = Number(e.target.value);
      $("shotParallaxVal").textContent = `${Math.round(v * 100)}%`;
      scheduleSave(() => { sh.parallax = v; });
      pushShotToWebGL();
    });
    $("shotLabelInput").addEventListener("input", (e) => {
      const sh = currentShot();
      if (!sh) return;
      scheduleSave(() => { sh.label = e.target.value; });
      syncViewportOverlays();
      renderFilmstrip();
    });
    $("transitionSelect").addEventListener("change", (e) => {
      scheduleSave(() => { state.project.settings.transition = e.target.value; });
    });

    // Title & Overlay fields
    const bindOv = (id, key, isCheck = false) => {
      $(id).addEventListener(isCheck ? "change" : "input", (e) => {
        scheduleSave(() => { state.project.overlays[key] = isCheck ? e.target.checked : e.target.value; });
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

    // Brand Kit logo upload & save (native <label for="logoInput"> handles activation)
    $("logoInput").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      try {
        const fd = new FormData();
        fd.append("file", f, f.name || "logo.png");
        state.brandKit = await api("/api/brand-kit/logo", { method: "POST", body: fd });
        syncBrandLogoUI();
        toast("Logo guardado en tu Kit de marca.");
      } catch (err) {
        toast(err.message || "No se pudo subir el logo.");
      } finally {
        e.target.value = "";
      }
    });
    $("btnRemoveLogo").addEventListener("click", async () => {
      try {
        state.brandKit = await api("/api/brand-kit/logo", { method: "DELETE" });
        syncBrandLogoUI();
        toast("Logo eliminado.");
      } catch (err) {
        toast(err.message || "No se pudo quitar el logo.");
      }
    });
    $("btnSaveBrandKit").addEventListener("click", async () => {
      try {
        const ov = state.project.overlays;
        state.brandKit = await api("/api/brand-kit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            agent_name: ov.agent_name,
            phone: ov.phone,
            email: ov.email,
            website: ov.website,
            cta_text: ov.cta_text,
            logo_position: ov.logo_position,
            default_badge: ov.badge || "EN VENTA",
          }),
        });
        toast("Kit de marca guardado para tus próximos proyectos.");
      } catch (err) {
        toast(err.message || "No se pudo guardar el Kit de marca.");
      }
    });

    // Music (native <label for="musicInput"> handles activation)
    $("musicVolumeRange").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      $("musicVolumeVal").textContent = `${Math.round(v * 100)}%`;
      if (state.previewAudio) state.previewAudio.volume = v;
      scheduleSave(() => { state.project.settings.music_volume = v; });
    });
    $("musicInput").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      if (!f || !state.project) return;
      try {
        const fd = new FormData();
        fd.append("file", f, f.name || "audio.mp3");
        toast(`Cargando música: ${f.name}...`);
        const res = await api(`/api/projects/${state.project.id}/music`, { method: "POST", body: fd });
        state.project = res.project;
        renderInspector();
        toast(`Música personalizada cargada: ${f.name}`);
      } catch (err) {
        toast(err.message || "No se pudo subir la pista de audio.");
      } finally {
        e.target.value = "";
      }
    });

    // Copy buttons
    document.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const val = $(btn.dataset.copy).value;
        try {
          await navigator.clipboard.writeText(val);
          toast("Texto copiado al portapapeles.");
        } catch (_) {
          $(btn.dataset.copy).select();
          document.execCommand("copy");
          toast("Texto copiado.");
        }
      });
    });

    // Modals
    $("btnAiSettings").addEventListener("click", openAiModal);
    $("btnProjects").addEventListener("click", () => {
      openProjectsModal().catch((err) => toast(err.message || "No se pudieron cargar los proyectos."));
    });
    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.close).classList.remove("open"));
    });
    document.querySelectorAll(".modal-backdrop").forEach((m) => {
      m.addEventListener("click", (e) => { if (e.target === m) m.classList.remove("open"); });
    });

    $("aiProviderSelect").addEventListener("change", () => {
      const prov = $("aiProviderSelect").value;
      const preset = state.config.ai_provider_presets.find((x) => x.id === prov);
      $("aiBaseUrlInput").value = preset?.base_url || "";
      $("aiModelInput").value = preset?.model || "";
      syncAiModalFields();
    });
    $("btnSaveAiSettings").addEventListener("click", async () => {
      try {
        const prov = $("aiProviderSelect").value;
        const payload = {
          provider: prov,
          base_url: $("aiBaseUrlInput").value.trim(),
          model: $("aiModelInput").value.trim(),
        };
        const key = $("aiApiKeyInput").value.trim();
        if (key) payload.api_key = key;
        state.aiSettings = await api("/api/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        syncAiBadge();
        $("modalAi").classList.remove("open");
        toast(prov === "none" ? "Modo 100% local activo." : "Ajustes de IA guardados localmente.");
      } catch (err) {
        toast(err.message || "No se pudieron guardar los ajustes IA.");
      }
    });
    $("btnClearAiKey").addEventListener("click", async () => {
      try {
        state.aiSettings = await api("/api/settings", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "none", api_key: "", clear_api_key: true }),
        });
        syncAiBadge();
        $("modalAi").classList.remove("open");
        toast("Clave API eliminada. Modo local activo.");
      } catch (err) {
        toast(err.message || "No se pudo borrar la clave.");
      }
    });

    $("btnNewProject").addEventListener("click", async () => {
      try {
        const created = await api("/api/projects", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Nuevo recorrido" }),
        });
        state.project = created;
        state.selectedShotId = null;
        localStorage.setItem("inmoreel_active_pid", created.id);
        state.preview3d.clearCache();
        $("modalProjects").classList.remove("open");
        renderAllDynamic();
        toast("Nuevo proyecto creado.");
      } catch (err) {
        toast(err.message || "No se pudo crear el proyecto.");
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  async function init() {
    state.preview3d = new window.Preview3D($("previewCanvas"), $("previewFallbackImg"));
    const [config, brandKit, aiSettings, projects] = await Promise.all([
      api("/api/config"),
      api("/api/brand-kit"),
      api("/api/settings"),
      api("/api/projects"),
    ]);
    state.config = config;
    state.brandKit = brandKit;
    state.aiSettings = aiSettings;

    renderStaticOptions();
    syncAiBadge();
    bindEvents();

    const savedPid = localStorage.getItem("inmoreel_active_pid");
    let activeProj = null;
    if (savedPid && projects.some((p) => p.id === savedPid)) {
      activeProj = await api(`/api/projects/${savedPid}`);
    } else if (projects.length > 0) {
      activeProj = await api(`/api/projects/${projects[0].id}`);
    } else {
      activeProj = await api("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Mi primer recorrido" }),
      });
    }
    state.project = activeProj;
    state.selectedShotId = activeProj.shots[0]?.id || null;
    localStorage.setItem("inmoreel_active_pid", activeProj.id);
    renderAllDynamic();
  }

  init().catch((err) => {
    console.error(err);
    setUploadBanner("No se pudo conectar con el servidor InmoReel. Recarga la página o verifica que start.sh esté corriendo.", "error");
    toast("No se pudo conectar con el servidor InmoReel.");
  });
})();
