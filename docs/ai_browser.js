/**
 * Client-side AI Director for InmoReel Studio (100% static).
 *
 * Uses zero-API local heuristics by default, or calls OpenRouter Free / DeepSeek
 * directly from the browser using the user's own API key (saved in localStorage only).
 */
(function () {
  "use strict";

  const VALID_ANIMS = new Set(["amplio", "retroceso", "detalle", "arco", "orbita_der", "orbita_izq", "luz_sol", "paneo_suave"]);
  const VALID_FILTERS = new Set(["original", "luminoso", "calido", "nitido", "moderno_frio", "atardecer", "lujo_oscuro"]);
  const VALID_MUSIC = new Set(["luxury", "sunset", "minimal", "coastal", "cinematic"]);
  const DEFAULT_SEQ = ["amplio", "arco", "retroceso", "luz_sol", "orbita_der", "detalle", "orbita_izq"];
  const ROOM_MOTION_MAP = {
    fachada: "amplio", exterior: "amplio", entrada: "amplio", piscina: "amplio",
    terraza: "arco", jardin: "orbita_der", living: "arco", comedor: "detalle",
    cocina: "detalle", dormitorio: "retroceso", bano: "amplio", oficina: "orbita_izq",
    vista: "luz_sol", general: "amplio",
  };

  const KEYWORD_ROOMS = [
    ["fachada", "fachada", "Fachada principal", 1],
    ["exterior", "exterior", "Vista exterior", 1],
    ["front", "fachada", "Fachada principal", 1],
    ["drone", "fachada", "Vista aérea", 1],
    ["aerea", "fachada", "Vista aérea", 1],
    ["entrada", "entrada", "Acceso principal", 2],
    ["hall", "entrada", "Hall de acceso", 2],
    ["living", "living", "Living principal", 3],
    ["sala", "living", "Sala de estar", 3],
    ["comedor", "comedor", "Comedor", 4],
    ["dining", "comedor", "Comedor", 4],
    ["cocina", "cocina", "Cocina", 5],
    ["kitchen", "cocina", "Cocina", 5],
    ["oficina", "oficina", "Escritorio", 6],
    ["dorm", "dormitorio", "Dormitorio", 7],
    ["suite", "dormitorio", "Suite principal", 7],
    ["jacuzzi", "dormitorio", "Suite con jacuzzi", 7],
    ["bed", "dormitorio", "Dormitorio", 7],
    ["bano", "bano", "Baño", 8],
    ["baño", "bano", "Baño", 8],
    ["bath", "bano", "Baño", 8],
    ["terraza", "terraza", "Terraza", 9],
    ["quincho", "terraza", "Quincho y terraza", 9],
    ["jardin", "jardin", "Jardín", 9],
    ["patio", "jardin", "Patio", 9],
    ["piscina", "piscina", "Piscina", 10],
    ["pool", "piscina", "Piscina", 10],
    ["atardecer", "vista", "Vista al atardecer", 11],
    ["sunset", "vista", "Atardecer", 11],
    ["vista", "vista", "Vista panorámica", 11],
    ["mar", "vista", "Vista al mar", 11],
  ];

  function extractJson(text) {
    let t = String(text || "").trim();
    const m = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    if (m) t = m[1];
    else {
      const s = t.indexOf("{");
      const e = t.lastIndexOf("}");
      if (s !== -1 && e > s) t = t.slice(s, e + 1);
    }
    try {
      const p = JSON.parse(t);
      return p && typeof p === "object" ? p : null;
    } catch (_) {
      return null;
    }
  }

  function localPlan(shots, overlays) {
    let sumB = 0;
    let sumW = 0;
    let sumSky = 0;
    const analyzed = shots.map((sh, idx) => {
      const nameLow = `${sh.original_name || ""} ${sh.label || ""}`.toLowerCase();
      const dm = sh.depth_meta || {};
      const b = dm.brightness ?? 0.5;
      const w = dm.warmth ?? 0.0;
      const sky = dm.sky_ratio ?? 0.0;
      sumB += b;
      sumW += w;
      sumSky += sky;

      let room_type = "general";
      let label = sh.label || "";
      let prio = 5 + idx * 0.01;
      for (const [kw, rt, rl, pr] of KEYWORD_ROOMS) {
        if (nameLow.includes(kw)) {
          room_type = rt;
          if (!label) label = rl;
          prio = pr + idx * 0.01;
          break;
        }
      }
      if (room_type === "general") {
        if (sky > 0.34) {
          room_type = idx === 0 ? "exterior" : "vista";
          prio = idx === 0 ? 1 : 10 + idx * 0.01;
          if (!label) label = idx === 0 ? "Exterior" : "Vista exterior";
        } else if (!label) {
          label = `Ambiente ${idx + 1}`;
        }
      }
      return { id: sh.id, room_type, label, prio };
    });

    analyzed.sort((a, b) => a.prio - b.prio);
    let prevAnim = "";
    const planShots = analyzed.map((it, i) => {
      let anim = ROOM_MOTION_MAP[it.room_type] || DEFAULT_SEQ[i % DEFAULT_SEQ.length];
      if (anim === prevAnim) {
        const alt = DEFAULT_SEQ.filter((a) => a !== prevAnim);
        anim = alt[i % alt.length];
      }
      prevAnim = anim;
      return { id: it.id, order: i, room_type: it.room_type, label: it.label, animation: anim };
    });

    const n = Math.max(shots.length, 1);
    const avgB = sumB / n;
    const avgW = sumW / n;
    const avgSky = sumSky / n;
    let recFilter = "nitido";
    let recMusic = "luxury";
    if (avgB < 0.44) {
      recFilter = "luminoso";
      recMusic = "coastal";
    } else if (avgW > 0.065 || avgSky > 0.32) {
      recFilter = "atardecer";
      recMusic = "sunset";
    }

    const badge = (overlays.badge || "EN VENTA").trim();
    const loc = (overlays.location || "").trim();
    const price = (overlays.price || "").trim();
    const specs = (overlays.specs || "").trim();
    let title = (overlays.title || "").trim();
    if (!title) {
      title = loc ? `Propiedad destacada en ${loc.split(",")[0].split("·")[0].trim()}` : "Espacios pensados para disfrutar";
    }

    const ig = [
      `✨ ${badge}: ${title}`,
      loc ? `📍 ${loc}` : "",
      price ? `💰 ${price}` : "",
      specs ? `🏡 ${specs}` : "",
      "",
      "Recorre cada ambiente en este video. Escríbenos por mensaje directo o WhatsApp para coordinar tu visita.",
      "#Propiedades #Inmobiliaria #BienesRaices #HogarIdeal",
    ].filter((x, i, arr) => x !== "" || (i > 0 && arr[i - 1] !== "")).join("\n");

    const portal = [
      `${title}${loc ? ` en ${loc}` : ""}.`,
      specs ? `Configuración destacada: ${specs}.` : "Distribución cómoda, luminosa y bien aprovechada.",
      price ? `Valor: ${price}.` : "",
      "Coordina tu visita para conocer todos sus detalles.",
    ].filter(Boolean).join(" ");

    return {
      provider_used: "local",
      model_used: "heurístico-local",
      shots: planShots,
      recommended_filter: recFilter,
      recommended_music: recMusic,
      suggested_title: title,
      suggested_badge: badge || "EN VENTA",
      instagram_caption: ig,
      portal_description: portal,
      note: "Plan creado localmente en tu navegador (sin API ni costo).",
    };
  }

  async function runAIDirector(shots, overlays, settings) {
    const provider = (settings?.provider || "none").toLowerCase();
    const apiKey = (settings?.api_key || "").trim();
    if (provider === "none" || !apiKey) {
      return localPlan(shots, overlays);
    }

    let baseUrl = (settings.base_url || "").trim().replace(/\/+$/, "");
    let model = (settings.model || "").trim();
    if (provider === "openrouter") {
      baseUrl = baseUrl || "https://openrouter.ai/api/v1";
      model = model || "openrouter/free";
    } else if (provider === "deepseek") {
      baseUrl = baseUrl || "https://api.deepseek.com/v1";
      model = model || "deepseek-chat";
    } else {
      baseUrl = baseUrl || "https://openrouter.ai/api/v1";
      model = model || "openrouter/free";
    }

    const systemPrompt = [
      "Eres un director audiovisual inmobiliario experto en Chile y Latinoamérica.",
      "Responde SIEMPRE en español elegante sin inventar datos falsos.",
      "Devuelve EXCLUSIVAMENTE un objeto JSON válido con esta estructura:",
      '{',
      '  "shots": [{"id": "...", "order": 0, "room_type": "fachada|exterior|entrada|living|comedor|cocina|dormitorio|bano|oficina|terraza|jardin|piscina|vista|general", "label": "2-4 palabras", "animation": "amplio|retroceso|detalle|arco|orbita_der|orbita_izq|luz_sol|paneo_suave"}],',
      '  "recommended_filter": "original|luminoso|calido|nitido|moderno_frio|atardecer|lujo_oscuro",',
      '  "recommended_music": "luxury|sunset|minimal|coastal|cinematic",',
      '  "suggested_title": "título editorial corto",',
      '  "suggested_badge": "EN VENTA|ARRIENDO|EXCLUSIVA|RECIÉN PUBLICADA",',
      '  "instagram_caption": "copy listo para IG/TikTok con hashtags",',
      '  "portal_description": "descripción inmobiliaria de 70-110 palabras"',
      '}',
      "Empieza en fachada/exterior, sigue por áreas sociales, luego dormitorios/baños, y cierra con terraza/piscina/vista.",
    ].join("\n");

    const shotSummaries = shots.map((sh, idx) => ({
      id: sh.id,
      index: idx,
      filename: sh.original_name || "",
      current_label: sh.label || "",
      brightness: sh.depth_meta?.brightness ?? 0.5,
      warmth: sh.depth_meta?.warmth ?? 0.0,
      sky_ratio: sh.depth_meta?.sky_ratio ?? 0.0,
    }));

    const userText = JSON.stringify({
      property_title: overlays.title || "",
      location: overlays.location || "",
      price: overlays.price || "",
      specs: overlays.specs || "",
      badge: overlays.badge || "EN VENTA",
      shots: shotSummaries,
    }, null, 2);

    const headers = {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    };
    if (provider === "openrouter") {
      headers["HTTP-Referer"] = location.origin || "https://inmoreel.app";
      headers["X-Title"] = "InmoReel Studio Web";
    }

    try {
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: `Organiza este recorrido inmobiliario:\n${userText}` },
          ],
          temperature: 0.35,
          max_tokens: 1000,
        }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      const raw = data?.choices?.[0]?.message?.content || "";
      const parsed = extractJson(raw);
      if (!parsed) throw new Error("JSON inválido");

      const validIds = new Set(shots.map((s) => s.id));
      const seen = new Set();
      const planShots = [];
      for (const it of parsed.shots || []) {
        const sid = String(it.id || "");
        if (validIds.has(sid) && !seen.has(sid)) {
          seen.add(sid);
          planShots.push({
            id: sid,
            order: Number(it.order ?? planShots.length),
            room_type: String(it.room_type || "general"),
            label: String(it.label || "").trim().slice(0, 42),
            animation: VALID_ANIMS.has(it.animation) ? it.animation : "amplio",
          });
        }
      }
      shots.forEach((sh, idx) => {
        if (!seen.has(sh.id)) {
          planShots.push({
            id: sh.id,
            order: planShots.length + idx,
            room_type: sh.room_type || "general",
            label: sh.label || `Ambiente ${idx + 1}`,
            animation: DEFAULT_SEQ[idx % DEFAULT_SEQ.length],
          });
        }
      });
      planShots.sort((a, b) => a.order - b.order);

      return {
        provider_used: provider,
        model_used: data.model || model,
        shots: planShots,
        recommended_filter: VALID_FILTERS.has(parsed.recommended_filter) ? parsed.recommended_filter : "nitido",
        recommended_music: VALID_MUSIC.has(parsed.recommended_music) ? parsed.recommended_music : "luxury",
        suggested_title: String(parsed.suggested_title || "").trim().slice(0, 60),
        suggested_badge: String(parsed.suggested_badge || overlays.badge || "EN VENTA").trim().slice(0, 24),
        instagram_caption: String(parsed.instagram_caption || "").trim(),
        portal_description: String(parsed.portal_description || "").trim(),
        note: `Plan generado con ${provider} (${data.model || model}).`,
      };
    } catch (err) {
      const fb = localPlan(shots, overlays);
      fb.note = `Se usó el planificador local (${provider} falló: ${err.message || "error de red/CORS"}).`;
      return fb;
    }
  }

  window.BrowserAI = { runAIDirector, localPlan };
})();
