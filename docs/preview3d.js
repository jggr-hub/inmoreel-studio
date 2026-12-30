/**
 * Native WebGL2 real-time 3D depth-parallax preview engine (zero external CDNs).
 *
 * Runs the exact same pinhole depth-displacement physics, camera trajectories,
 * color grading, and sunbeam sweeps as backend/render_engine.py at 60fps directly
 * inside the browser so users can inspect every shot BEFORE exporting MP4.
 */

(function () {
  "use strict";

  const VERT_SRC = `#version 300 es
  in vec2 aPos;
  out vec2 vUv;
  void main() {
    vUv = aPos * 0.5 + 0.5;
    gl_Position = vec4(aPos, 0.0, 1.0);
  }`;

  const FRAG_SRC = `#version 300 es
  precision highp float;
  in vec2 vUv;
  out vec4 fragColor;

  uniform sampler2D uColor;
  uniform sampler2D uDepth;
  uniform vec2 uCanvasSize;
  uniform vec2 uImageSize;
  uniform float uOverscan;
  uniform vec3 uCamT;      // tx, ty, tz
  uniform vec2 uCamR;      // rx, ry
  uniform float uSun;      // sunbeam strength
  uniform float uTime;     // animation progress 0..1
  uniform int uFilter;     // 0..6
  uniform int uFraming;    // 0=smart_fill, 1=pan_across, 2=blur_fit
  uniform float uPanT;     // 0..1 pan position
  uniform vec2 uFocus;     // focus_x, focus_y
  uniform int uShowDepth;  // 0/1

  vec3 applyFilter(vec3 c, int fId) {
    if (fId == 1) { // luminoso
      c = pow(clamp(c, 0.0, 1.0), vec3(0.88));
      c = (c - 0.5) * 1.06 + 0.515;
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 1.08);
      c *= vec3(1.015, 1.0, 1.005);
    } else if (fId == 2) { // calido
      c = pow(clamp(c, 0.0, 1.0), vec3(0.94));
      c = (c - 0.5) * 1.07 + 0.505;
      c *= vec3(1.055, 1.015, 0.945);
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 1.12);
    } else if (fId == 3) { // nitido
      c = (c - 0.5) * 1.12 + 0.505;
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 1.08);
    } else if (fId == 4) { // moderno_frio
      c = pow(clamp(c, 0.0, 1.0), vec3(0.96));
      c = (c - 0.5) * 1.10 + 0.50;
      c *= vec3(0.965, 0.995, 1.045);
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 0.96);
    } else if (fId == 5) { // atardecer
      c = (c - 0.5) * 1.10 + 0.495;
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      float hl = clamp((l - 0.45) / 0.55, 0.0, 1.0);
      float sh = 1.0 - hl;
      c += vec3(hl * 0.065, hl * 0.025, -hl * 0.04 + sh * 0.025);
      c = mix(vec3(l), c, 1.16);
    } else if (fId == 6) { // lujo_oscuro
      c = pow(clamp(c, 0.0, 1.0), vec3(1.06));
      c = (c - 0.5) * 1.18 + 0.485;
      c *= vec3(1.03, 1.005, 0.965);
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(vec3(l), c, 0.94);
    }
    return clamp(c, 0.0, 1.0);
  }

  vec3 inferno(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 c0 = vec3(0.02, 0.01, 0.06);
    vec3 c1 = vec3(0.32, 0.06, 0.42);
    vec3 c2 = vec3(0.73, 0.21, 0.33);
    vec3 c3 = vec3(0.97, 0.58, 0.12);
    vec3 c4 = vec3(0.99, 0.99, 0.64);
    if (t < 0.25) return mix(c0, c1, t / 0.25);
    if (t < 0.50) return mix(c1, c2, (t - 0.25) / 0.25);
    if (t < 0.75) return mix(c2, c3, (t - 0.50) / 0.25);
    return mix(c3, c4, (t - 0.75) / 0.25);
  }

  vec2 coverUv(vec2 uv, float panT, out bool insideFit) {
    float srcAr = uImageSize.x / max(uImageSize.y, 1.0);
    float dstAr = uCanvasSize.x / max(uCanvasSize.y, 1.0);
    insideFit = true;

    if (uFraming == 2 && abs(srcAr - dstAr) > 0.18) {
      // blur_fit frame math
      float margin = 0.93;
      vec2 boxScale = srcAr > dstAr
        ? vec2(margin, margin * dstAr / srcAr)
        : vec2(margin * srcAr / dstAr, margin);
      vec2 centered = (uv - 0.5) / boxScale + 0.5;
      if (centered.x >= 0.0 && centered.x <= 1.0 && centered.y >= 0.0 && centered.y <= 1.0) {
        return centered;
      }
      insideFit = false;
      vec2 cover = srcAr > dstAr ? vec2(dstAr / srcAr, 1.0) : vec2(1.0, srcAr / dstAr);
      return (uv - 0.5) * cover + 0.5;
    }

    vec2 scale = srcAr > dstAr ? vec2(dstAr / srcAr, 1.0) : vec2(1.0, srcAr / dstAr);
    vec2 outUv = uv * scale;
    vec2 extra = 1.0 - scale;
    if (uFraming == 1 && extra.x > 0.04) {
      outUv.x += extra.x * clamp(panT, 0.0, 1.0);
      outUv.y += extra.y * clamp(uFocus.y, 0.0, 1.0);
    } else {
      outUv.x += clamp(uFocus.x * 1.0 - scale.x * 0.5, 0.0, extra.x);
      outUv.y += clamp((1.0 - uFocus.y) * 1.0 - scale.y * 0.5, 0.0, extra.y);
    }
    return outUv;
  }

  void main() {
    vec2 uvFlip = vec2(vUv.x, 1.0 - vUv.y);
    bool insideFit = true;
    vec2 baseUv = coverUv(uvFlip, uPanT, insideFit);

    if (!insideFit) {
      // Soft blurred architectural background for blur_fit framing
      vec3 acc = vec3(0.0);
      vec2 texel = 1.0 / max(uImageSize, vec2(1.0));
      for (int i = -2; i <= 2; i++) {
        for (int j = -2; j <= 2; j++) {
          vec2 off = vec2(float(i), float(j)) * texel * 12.0;
          acc += texture(uColor, clamp(baseUv + off, 0.0, 1.0)).rgb;
        }
      }
      vec3 bg = applyFilter(acc / 25.0, uFilter) * 0.56;
      fragColor = vec4(bg, 1.0);
      return;
    }

    // Isotropic normalized screen coordinates matching backend render_engine.py
    float maxDim = max(uCanvasSize.x, uCanvasSize.y);
    vec2 screenIso = (uvFlip - 0.5) * (uCanvasSize / maxDim) * 2.0;
    vec2 xp = screenIso / uOverscan + uCamR;

    float aD = 0.56;
    float bD = 0.44;
    float dEst = texture(uDepth, clamp(baseUv, 0.0, 1.0)).r;
    vec2 sIso = xp;
    vec2 sampleUv = baseUv;

    for (int i = 0; i < 3; i++) {
      float invZ = aD + bD * dEst;
      float tzF = clamp(1.0 - uCamT.z * invZ, 0.50, 1.35);
      sIso = xp * tzF + uCamT.xy * invZ;
      vec2 dstFlip = sIso * (maxDim / uCanvasSize) * 0.5 + 0.5;
      sampleUv = coverUv(dstFlip, uPanT, insideFit);
      dEst = texture(uDepth, clamp(sampleUv, 0.0, 1.0)).r;
    }

    if (uShowDepth == 1) {
      fragColor = vec4(inferno(dEst), 1.0);
      return;
    }

    vec3 col = texture(uColor, clamp(sampleUv, 0.0, 1.0)).rgb;
    col = applyFilter(col, uFilter);

    if (uSun > 0.01) {
      float cx = 0.12 + 0.78 * uTime;
      float cy = 0.08 + 0.16 * sin(uTime * 3.14159);
      float d2 = pow((uvFlip.x - cx) / 0.48, 2.0) + pow((uvFlip.y - cy) / 0.72, 2.0);
      float glow = exp(-d2 * 1.65);
      float shaft = exp(-pow(((uvFlip.x - cx) * 0.85 + (uvFlip.y - cy) * 0.55) / 0.26, 2.0)) * clamp(1.0 - uvFlip.y * 0.8, 0.0, 1.0);
      float m = clamp(glow * 0.75 + shaft * 0.45, 0.0, 1.0) * (0.72 + 0.28 * sin(uTime * 3.14159)) * uSun;
      vec3 tint = vec3(1.0, 0.878, 0.659);
      col = 1.0 - (1.0 - col) * (1.0 - m * tint);
    }

    // Subtle vignette
    vec2 vn = (uvFlip - 0.5) * 2.0;
    float r2 = dot(vn, vn);
    float vigStr = uFilter == 6 ? 0.22 : 0.12;
    col *= 1.0 - vigStr * pow(clamp((r2 - 0.45) / 1.55, 0.0, 1.0), 1.6);

    fragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }`;

  const FILTER_MAP = {
    original: 0, luminoso: 1, calido: 2, nitido: 3, moderno_frio: 4, atardecer: 5, lujo_oscuro: 6
  };
  const FRAMING_MAP = { smart_fill: 0, pan_across: 1, blur_fit: 2 };
  const AUTO_SEQ = ["amplio", "arco", "retroceso", "luz_sol", "orbita_der", "detalle", "orbita_izq"];
  const ROOM_MAP = {
    fachada: "amplio", exterior: "amplio", entrada: "amplio", piscina: "amplio",
    terraza: "arco", jardin: "orbita_der", living: "arco", comedor: "detalle",
    cocina: "detalle", dormitorio: "retroceso", bano: "amplio", oficina: "orbita_izq",
    vista: "luz_sol", general: "amplio"
  };

  function easeCinematic(t) {
    const clamped = Math.max(0, Math.min(1, t));
    const sm = 0.5 - 0.5 * Math.cos(Math.PI * clamped);
    return 0.65 * sm + 0.35 * clamped;
  }

  function resolveAnim(anim, roomType, index) {
    if (anim && anim !== "auto") return anim;
    if (roomType && ROOM_MAP[roomType] && roomType !== "general") {
      if (index % 2 === 1 && ROOM_MAP[roomType] === "amplio") return "arco";
      return ROOM_MAP[roomType];
    }
    return AUTO_SEQ[index % AUTO_SEQ.length];
  }

  function cameraState(anim, u, s) {
    const e = easeCinematic(u);
    const c = e - 0.5;
    switch (anim) {
      case "amplio": return { tx: 0, ty: -0.008 * c * s, tz: 0.25 * e * s, rx: 0, ry: 0, sun: 0 };
      case "retroceso": return { tx: 0, ty: 0.006 * c * s, tz: 0.25 * (1 - e) * s, rx: 0, ry: 0, sun: 0 };
      case "detalle": return { tx: 0.020 * c * s, ty: -0.012 * c * s, tz: 0.27 * e * s, rx: -0.014 * c * s, ry: 0.008 * c * s, sun: 0 };
      case "arco": {
        const arc = Math.sin(e * Math.PI);
        return { tx: 0.036 * c * s, ty: -0.008 * arc * s, tz: 0.22 * e * s, rx: -0.026 * c * s, ry: 0.004 * arc * s, sun: 0 };
      }
      case "orbita_der": return { tx: -0.044 * c * s, ty: -0.005 * Math.sin(e * Math.PI) * s, tz: 0.14 * e * s, rx: 0.030 * c * s, ry: 0, sun: 0 };
      case "orbita_izq": return { tx: 0.044 * c * s, ty: -0.005 * Math.sin(e * Math.PI) * s, tz: 0.14 * e * s, rx: -0.030 * c * s, ry: 0, sun: 0 };
      case "luz_sol": return { tx: 0.016 * c * s, ty: 0, tz: 0.22 * e * s, rx: -0.010 * c * s, ry: 0, sun: 0.26 };
      case "paneo_suave": return { tx: 0.048 * c * s, ty: 0, tz: 0.10 * e * s, rx: -0.028 * c * s, ry: 0, sun: 0 };
      default: return { tx: 0, ty: 0, tz: 0.22 * e * s, rx: 0, ry: 0, sun: 0 };
    }
  }

  function safeOverscan(anim, s) {
    let mx = 0, my = 0, mp = 0;
    for (const u of [0, 0.25, 0.5, 0.75, 1]) {
      const k = cameraState(anim, u, s);
      mx = Math.max(mx, Math.abs(k.tx) + Math.abs(k.rx));
      my = Math.max(my, Math.abs(k.ty) + Math.abs(k.ry));
      mp = Math.max(mp, Math.abs(k.tz) * 0.15 * 0.5);
    }
    return Math.min(1.24, Math.max(1.03, 1.0 + mx * 1.15 + my * 1.15 + mp + 0.032));
  }

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(sh) || "Shader compile error");
    }
    return sh;
  }

  class Preview3D {
    constructor(canvas, fallbackImg = null) {
      this.canvas = canvas;
      this.fallbackImg = fallbackImg;
      this.gl = null;
      this.ready = false;
      try {
        this.gl = canvas.getContext("webgl2", { antialias: true, preserveDrawingBuffer: false });
        if (this.gl) {
          this._initGL();
          this.ready = true;
        }
      } catch (err) {
        console.warn("WebGL2 preview fallback to 2D:", err);
        this.gl = null;
        this.ready = false;
      }
      this.playing = true;
      this.showDepth = false;
      this.anim = "amplio";
      this.roomType = "general";
      this.shotIndex = 0;
      this.durationS = 2.8;
      this.parallax = 1.0;
      this.filterId = "original";
      this.framing = "smart_fill";
      this.focus = [0.5, 0.5];
      this.imgSize = [1280, 720];
      this.pointer = { active: false, x: 0, y: 0 };
      this.elapsed = 0;
      this.lastTs = performance.now();
      this.hasTexture = false;
      this.currentKey = "";
      this.currentColorUrl = "";
      this.currentDepthUrl = "";
      this.texCache = new Map();

      if (this.fallbackImg) {
        this.canvas.classList.toggle("hidden", !this.ready);
        this.fallbackImg.classList.toggle("hidden", this.ready);
      }
      this._bindPointer();
      this._raf = requestAnimationFrame((ts) => this._loop(ts));
    }

    _initGL() {
      const gl = this.gl;
      const prog = gl.createProgram();
      gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, VERT_SRC));
      gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        throw new Error(gl.getProgramInfoLog(prog) || "Program link error");
      }
      this.prog = prog;
      gl.useProgram(prog);

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(prog, "aPos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      this.u = {
        color: gl.getUniformLocation(prog, "uColor"),
        depth: gl.getUniformLocation(prog, "uDepth"),
        canvasSize: gl.getUniformLocation(prog, "uCanvasSize"),
        imageSize: gl.getUniformLocation(prog, "uImageSize"),
        overscan: gl.getUniformLocation(prog, "uOverscan"),
        camT: gl.getUniformLocation(prog, "uCamT"),
        camR: gl.getUniformLocation(prog, "uCamR"),
        sun: gl.getUniformLocation(prog, "uSun"),
        time: gl.getUniformLocation(prog, "uTime"),
        filter: gl.getUniformLocation(prog, "uFilter"),
        framing: gl.getUniformLocation(prog, "uFraming"),
        panT: gl.getUniformLocation(prog, "uPanT"),
        focus: gl.getUniformLocation(prog, "uFocus"),
        showDepth: gl.getUniformLocation(prog, "uShowDepth"),
      };
      gl.uniform1i(this.u.color, 0);
      gl.uniform1i(this.u.depth, 1);
    }

    _bindPointer() {
      this.canvas.addEventListener("pointermove", (e) => {
        const r = this.canvas.getBoundingClientRect();
        this.pointer.active = true;
        this.pointer.x = ((e.clientX - r.left) / Math.max(r.width, 1) - 0.5) * 2;
        this.pointer.y = ((e.clientY - r.top) / Math.max(r.height, 1) - 0.5) * 2;
      });
      this.canvas.addEventListener("pointerleave", () => {
        this.pointer.active = false;
      });
    }

    _makeTex(img) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      return tex;
    }

    async loadShot(key, colorUrl, depthUrl, meta = {}) {
      this.currentColorUrl = colorUrl;
      this.currentDepthUrl = depthUrl;
      if (!this.ready) {
        this.currentKey = key;
        this.elapsed = 0;
        if (this.fallbackImg) {
          this.fallbackImg.src = this.showDepth ? depthUrl : colorUrl;
          this.hasTexture = true;
        }
        return;
      }
      if (this.currentKey === key && this.hasTexture) return;
      this.currentKey = key;
      this.elapsed = 0;

      if (this.texCache.has(key)) {
        const entry = this.texCache.get(key);
        this.colorTex = entry.color;
        this.depthTex = entry.depth;
        this.imgSize = entry.size;
        this.focus = [meta.focus_x ?? 0.5, meta.focus_y ?? 0.5];
        this.hasTexture = true;
        return;
      }

      const loadImg = (url) => new Promise((res, rej) => {
        const img = new Image();
        img.crossOrigin = "anonymous";
        img.onload = () => res(img);
        img.onerror = rej;
        img.src = url;
      });

      const [cImg, dImg] = await Promise.all([loadImg(colorUrl), loadImg(depthUrl)]);
      if (this.currentKey !== key) return;
      const entry = {
        color: this._makeTex(cImg),
        depth: this._makeTex(dImg),
        size: [cImg.naturalWidth || 1280, cImg.naturalHeight || 720],
      };
      this.texCache.set(key, entry);
      this.colorTex = entry.color;
      this.depthTex = entry.depth;
      this.imgSize = entry.size;
      this.focus = [meta.focus_x ?? 0.5, meta.focus_y ?? 0.5];
      this.hasTexture = true;
    }

    setState(opts = {}) {
      Object.assign(this, opts);
      if (!this.ready && this.fallbackImg && (opts.showDepth !== undefined) && this.currentColorUrl) {
        this.fallbackImg.src = this.showDepth ? this.currentDepthUrl : this.currentColorUrl;
      }
    }

    restart() {
      this.elapsed = 0;
    }

    _loop(ts) {
      const dt = Math.min(0.1, (ts - this.lastTs) / 1000);
      this.lastTs = ts;

      if (this.hasTexture) {
        if (this.playing) {
          this.elapsed += dt;
          if (this.elapsed > this.durationS) this.elapsed = this.elapsed % this.durationS;
        }
        if (this.ready) {
          this._render();
        } else if (this.fallbackImg) {
          const u = this.elapsed / Math.max(this.durationS, 0.5);
          const e = easeCinematic(u);
          const resolved = resolveAnim(this.anim, this.roomType, this.shotIndex);
          const s = this.parallax;
          let sc = 1.0 + 0.08 * e * s;
          let tx = 0;
          if (resolved === "retroceso") sc = 1.0 + 0.08 * (1 - e) * s;
          if (resolved === "orbita_der" || resolved === "paneo_suave") tx = (e - 0.5) * -4 * s;
          if (resolved === "orbita_izq") tx = (e - 0.5) * 4 * s;
          this.fallbackImg.style.transform = `scale(${sc.toFixed(4)}) translateX(${tx.toFixed(2)}%)`;
        }
      }
      this._raf = requestAnimationFrame((t) => this._loop(t));
    }

    _render() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cw = Math.round(this.canvas.clientWidth * dpr);
      const ch = Math.round(this.canvas.clientHeight * dpr);
      if (cw < 2 || ch < 2) return;
      this._renderToSize(cw, ch);
    }

    _renderToSize(cw, ch) {
      const gl = this.gl;
      if (!gl || !this.colorTex || !this.depthTex) return;
      if (this.canvas.width !== cw || this.canvas.height !== ch) {
        this.canvas.width = cw;
        this.canvas.height = ch;
      }

      gl.viewport(0, 0, cw, ch);
      gl.useProgram(this.prog);

      const u = this.elapsed / Math.max(this.durationS, 0.5);
      const resolved = resolveAnim(this.anim, this.roomType, this.shotIndex);
      const k = cameraState(resolved, u, this.parallax);

      if (this.pointer.active && !this.playing) {
        k.tx += this.pointer.x * 0.032 * this.parallax;
        k.ty += this.pointer.y * 0.022 * this.parallax;
        k.rx -= this.pointer.x * 0.016 * this.parallax;
      }

      const ovs = safeOverscan(resolved, this.parallax);
      const isPan = this.framing === "pan_across";
      const panBase = easeCinematic(u);
      const panT = this.shotIndex % 2 === 1 ? 1.0 - panBase : panBase;
      const mult = isPan ? 0.35 : 1.0;

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.colorTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.depthTex);

      gl.uniform2f(this.u.canvasSize, cw, ch);
      gl.uniform2f(this.u.imageSize, this.imgSize[0], this.imgSize[1]);
      gl.uniform1f(this.u.overscan, ovs);
      gl.uniform3f(this.u.camT, k.tx * mult, k.ty, k.tz);
      gl.uniform2f(this.u.camR, k.rx * mult, k.ry);
      gl.uniform1f(this.u.sun, k.sun);
      gl.uniform1f(this.u.time, u);
      gl.uniform1i(this.u.filter, FILTER_MAP[this.filterId] ?? 0);
      gl.uniform1i(this.u.framing, FRAMING_MAP[this.framing] ?? 0);
      gl.uniform1f(this.u.panT, panT);
      gl.uniform2f(this.u.focus, this.focus[0], this.focus[1]);
      gl.uniform1i(this.u.showDepth, this.showDepth ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    clearCache() {
      if (!this.ready) return;
      for (const e of this.texCache.values()) {
        this.gl.deleteTexture(e.color);
        this.gl.deleteTexture(e.depth);
      }
      this.texCache.clear();
      this.hasTexture = false;
      this.currentKey = "";
    }
  }

  window.Preview3D = Preview3D;
})();
