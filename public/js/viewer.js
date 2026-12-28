/* ─── 3D STL Viewer ───────────────────────────────────────────────────── */
const Viewer = {
  meshPreviewUrl(url) {
    if (!/(\.(stl|gcode)|\/stream)(\?|$)/i.test(url) || /[?&]preview=1\b/.test(url)) return url;
    return url + (url.includes('?') ? '&' : '?') + 'preview=1';
  },

  activeViewers: [],

  cleanup(root) {
    const closing = this.activeViewers.filter(v => !root || root.contains(v.container));
    this.activeViewers = this.activeViewers.filter(v => !closing.includes(v));
    for (const v of closing) {
      if (v.animId) cancelAnimationFrame(v.animId);
      if (v.renderer) { v.renderer.dispose(); }
      if (v.controls) v.controls.dispose();
      if (v.resizeObserver) v.resizeObserver.disconnect();
      if (v.onKeyDown) window.removeEventListener('keydown', v.onKeyDown);
    }
    document.body.style.overflow = '';
  },

  // STEP/STP is B-rep, not a mesh, so it has to be tessellated before three.js
  // can draw it. occt-import-js (OpenCascade compiled to wasm) does that in a
  // worker: the ~7.6 MB wasm is fetched here and nowhere else, so it only costs
  // anything when someone actually opens a STEP file, and a heavy part tying up
  // OpenCascade for a while does not lock up the tab.
  loadStepGeometry(url, colorHex = 0x00ccee, onProgress = null) {
    return new Promise((resolve, reject) => {
      let worker;
      try {
        worker = new Worker('/js/vendor/occt/occt-import-js-worker.js');
      } catch (e) {
        reject(new Error('STEP importer failed to start'));
        return;
      }
      let settled = false;
      let timer = null;
      const finish = (fn, arg) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        worker.terminate();
        fn(arg);
      };
      timer = setTimeout(
        () => finish(reject, new Error('STEP import timed out — the file may be too complex to display')),
        120000
      );

      worker.onerror = () => finish(reject, new Error('Could not load the STEP importer'));
      worker.onmessage = (ev) => {
        try {
          const result = ev.data;
          if (!result || !result.success) throw new Error('This file could not be read as STEP');
          if (!result.meshes || result.meshes.length === 0) throw new Error('No displayable geometry in this STEP file');

          const inner = new THREE.Group();
          for (const m of result.meshes) {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
            if (m.attributes.normal && m.attributes.normal.array) {
              geometry.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
            }
            if (m.index && m.index.array) {
              geometry.setIndex(new THREE.Uint32BufferAttribute(m.index.array, 1));
            }
            if (!geometry.attributes.normal) geometry.computeVertexNormals();
            const color = (m.color && m.color.length === 3)
              ? new THREE.Color(m.color[0], m.color[1], m.color[2])
              : new THREE.Color(colorHex);
            inner.add(new THREE.Mesh(geometry, new THREE.MeshPhongMaterial({
              color, specular: 0x333355, shininess: 35, flatShading: false, side: THREE.DoubleSide
            })));
          }

          // Real-world millimetres, measured before the Z-up → Y-up rotation.
          const rawSize = new THREE.Vector3();
          const modelBox = new THREE.Box3().setFromObject(inner);
          modelBox.getSize(rawSize);
          inner.position.sub(modelBox.getCenter(new THREE.Vector3()));

          // CAD is Z-up, the viewer world is Y-up.
          const object = new THREE.Group();
          object.add(inner);
          object.rotation.x = -Math.PI / 2;

          finish(resolve, { object, rawSize });
        } catch (err) {
          finish(reject, err);
        }
      };

      if (onProgress) onProgress('Downloading STEP file…');
      fetch(url, { credentials: 'same-origin' })
        .then(r => {
          if (!r.ok) throw new Error('Could not download the file (HTTP ' + r.status + ')');
          return r.arrayBuffer();
        })
        .then(buffer => {
          if (settled) return;
          if (onProgress) onProgress('Tessellating STEP geometry…');
          worker.postMessage({ format: 'step', buffer: new Uint8Array(buffer), params: null });
        })
        .catch(err => finish(reject, err));
    });
  },

  gcodeRoles: [
    [/support.*interface/i, 'contact', '#008000'],
    [/support transition/i, 'support', '#004000'],
    [/support/i, 'support', '#00ff00'],
    [/tower/i, 'tower', '#b3e3ab'],
    [/skirt|brim/i, 'brim', '#00876e'],
    [/overhang/i, 'part', '#1f1fff'],
    [/external|outer/i, 'part', '#ff7d38'],
    [/ironing/i, 'part', '#ff8c69'],
    [/top/i, 'part', '#f04040'],
    [/bottom/i, 'part', '#665cc7'],
    [/bridge/i, 'part', '#4d80ba'],
    [/gap/i, 'part', '#ffffff'],
    [/vertical shell/i, 'part', '#e6b3b3'],
    [/perimeter|wall/i, 'part', '#ffe64d'],
    [/solid|skin/i, 'part', '#9654cc'],
    [/infill|fill/i, 'part', '#b03029'],
    [/^/, 'part', '#5ed194']
  ],

  gcodeGroups: {
    part: 'Parts',
    support: 'Supports',
    contact: 'Support contact layers',
    tower: 'Prime tower',
    brim: 'Brim and skirt'
  },

  decodeToolpath(buffer) {
    const headLength = new DataView(buffer).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, headLength)));
    const n = head.count;
    const start = 4 + headLength;
    const deltas = [0, 1, 2].map(i => new Int16Array(buffer, start + 2 * n * i, n));
    const [kind, width, height] = [6, 7, 8].map(i => new Uint8Array(buffer, start + n * i, n));
    const points = new Uint16Array(Math.ceil(n / 2048) * 16384);
    const at = [0, 0, 0];
    const max = [0, 0, 0];
    for (let i = 0, o = 0; i < n; i++, o += 8) {
      for (let k = 0; k < 3; k++) {
        at[k] = (at[k] + deltas[k][i]) & 65535;
        if (at[k] > max[k]) max[k] = at[k];
        points[o + k] = at[k];
      }
      points[o + 3] = kind[i];
      points[o + 4] = width[i];
      points[o + 5] = height[i];
    }
    const min = new THREE.Vector3(...head.origin);
    return { ...head, points, box: new THREE.Box3(min, new THREE.Vector3(...max).multiplyScalar(head.unit).add(min)) };
  },

  createGcode(container, fileUrl) {
    container.style.position = 'relative';
    container.innerHTML = `
      <canvas style="width:100%;height:100%;display:block"></canvas>
      <div class="viewer-overlay-top" style="align-items:flex-start">
        <details class="viewer-pill gcode-legend" style="display:none;border-radius:8px;padding:8px 12px;overflow-y:auto"></details>
        <div class="viewer-pill" style="margin-left:auto">
          <button class="viewer-tool-btn gcode-fullscreen" title="Fullscreen">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      </div>
      <div class="gcode-controls-bar" style="position:absolute;bottom:12px;left:12px;right:12px;background:rgba(18,18,30,0.85);backdrop-filter:blur(8px);border:1px solid var(--border);border-radius:8px;padding:8px 14px;display:flex;align-items:center;gap:12px;color:#f1f5f9;z-index:10;font-size:0.85rem;box-shadow:0 4px 12px rgba(0,0,0,0.3);">
        <span class="gcode-layer-label" style="font-weight:600;white-space:nowrap;min-width:110px;">Loading G-Code...</span>
        <input type="range" class="gcode-layer-slider" min="1" max="1" value="1" disabled style="flex:1;min-width:0;cursor:pointer;accent-color:var(--accent-cyan);">
        <span class="gcode-z-label" style="font-size:0.75rem;color:#cbd5e1;white-space:nowrap;"></span>
      </div>
    `;
    const abort = new AbortController();
    const viewer = { animId: null, container, renderer: { dispose: () => abort.abort() } };
    this.activeViewers.push(viewer);

    container.querySelector('.gcode-fullscreen').onclick = () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else container.requestFullscreen();
    };

    viewer.ready = fetch(Viewer.meshPreviewUrl(fileUrl), { signal: abort.signal })
      .then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (res.headers.get('Content-Type') !== 'application/x-toolpath') {
          res.body.cancel();
          throw new Error('no toolpath for this file');
        }
        return res.arrayBuffer();
      })
      .then(buffer => {
        if (!abort.signal.aborted) this.showToolpath(container, viewer, this.decodeToolpath(buffer));
      })
      .catch(err => {
        if (abort.signal.aborted) return;
        console.error('GCode load error:', err);
        container.innerHTML = `<div style="display:flex;align-items:center;justify-content:center;height:100%;color:var(--text-muted);font-size:.85rem;flex-direction:column;gap:8px">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="color:var(--accent-yellow)"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <span>Could not load 3D G-Code preview</span>
        </div>`;
      });
    return viewer;
  },

  showToolpath(container, viewer, path) {
    const renderer = new THREE.WebGLRenderer({ canvas: container.querySelector('canvas'), antialias: true });
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x4a4f5c);
    const camera = new THREE.PerspectiveCamera(35, 1, 1, 5000);
    camera.up.set(0, 0, 1);

    const lines = path.kinds.map((k, i) => {
      const [, group, color] = Viewer.gcodeRoles.find(([match]) => match.test(k.feature));
      return { id: i + 1, group, color, name: k.feature || 'Extrusion', filament: path.filaments.find(f => f.tool === k.tool) };
    });
    const palette = [...Array(lines.length + 1)].map(() => new THREE.Vector4(0, 0, 0, 0));

    const BLOCK = 1024;
    const corners = [0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5];
    const block = new THREE.BufferGeometry();
    block.setIndex(Array.from({ length: BLOCK * 12 }, (_, i) => Math.floor(i / 12) * 6 + corners[i % 12]));
    const points = new THREE.DataTexture(path.points, 4096, path.points.length / 16384, THREE.RGBAIntegerFormat, THREE.UnsignedShortType);
    points.internalFormat = 'RGBA16UI';
    points.needsUpdate = true;
    const count = { value: 0 };
    const material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      defines: { KINDS: palette.length, BLOCK },
      uniforms: { points: { value: points }, count, origin: { value: path.box.min }, unit: { value: path.unit }, palette: { value: palette } },
      vertexShader: `
        uniform highp usampler2D points;
        uniform int count;
        uniform vec3 origin;
        uniform float unit;
        uniform vec4 palette[KINDS];
        varying vec3 vColor;
        varying vec3 vNormal;
        uvec4 texel(int i) { return texelFetch(points, ivec2(i & 4095, i >> 12), 0); }
        void main() {
          int i = gl_InstanceID * BLOCK + gl_VertexID / 6;
          vec2 corner = vec2(gl_VertexID % 6 & 1, (gl_VertexID % 6 >> 1) - 1);
          uvec4 to = texel(2 * i + 2);
          vec4 color = i < count ? palette[to.w] : vec4(0.0);
          if (color.a == 0.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
          vec3 a = origin + vec3(texel(2 * i).xyz) * unit;
          vec3 b = origin + vec3(to.xyz) * unit;
          vec2 bead = vec2(texel(2 * i + 3).xy) * 0.01;
          vec3 toCamera = cameraPosition - (a + b) * 0.5;
          vec2 along = b.xy - a.xy;
          along = along == vec2(0.0) ? vec2(1.0, 0.0) : normalize(along);
          vec3 side = vec3(-along.y, along.x, 0.0) * (dot(vec2(-along.y, along.x), toCamera.xy) < 0.0 ? -1.0 : 1.0);
          float up = toCamera.z < 0.0 ? -1.0 : 1.0;
          float across = corner.y < -0.5 ? -1.0 : 1.0;
          float level = corner.y > 0.5 ? -up : up;
          vec3 p = mix(a, b, corner.x);
          p.xy += along * (corner.x - 0.5) * bead.x * 0.7;
          p.z -= bead.y * 0.5;
          p += side * across * bead.x * 0.5 + vec3(0.0, 0.0, level * bead.y * 0.5);
          vColor = color.rgb;
          vNormal = (viewMatrix * vec4(side * across * 0.7 + vec3(0.0, 0.0, level), 0.0)).xyz;
          gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
        }`,
      fragmentShader: `
        varying vec3 vColor;
        varying vec3 vNormal;
        void main() {
          vec3 n = normalize(vNormal);
          float diffuse = max(dot(n, normalize(vec3(-0.45, 0.75, 0.6))), 0.0);
          float shine = pow(max(dot(n, normalize(vec3(-0.25, 0.4, 0.9))), 0.0), 24.0);
          gl_FragColor = vec4(vColor * (0.25 + 0.55 * diffuse + 0.4 * max(n.z, 0.0)) + 0.12 * shine, 1.0);
        }`
    });
    const mesh = new THREE.InstancedMesh(block, material, Math.ceil(path.count / BLOCK));
    mesh.frustumCulled = false;
    scene.add(mesh);

    const [x0, y0, x1, y1] = path.bed || [0, 0, 256, 256];
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, y1 - y0), new THREE.MeshBasicMaterial({ color: 0x5b6170 }));
    plate.position.set((x0 + x1) / 2, (y0 + y1) / 2, -0.1);
    scene.add(plate);
    const grid = [];
    for (let x = x0; x <= x1; x += 10) grid.push(x, y0, 0, x, y1, 0);
    for (let y = y0; y <= y1; y += 10) grid.push(x0, y, 0, x1, y, 0);
    const gridGeometry = new THREE.BufferGeometry();
    gridGeometry.setAttribute('position', new THREE.Float32BufferAttribute(grid, 3));
    scene.add(new THREE.LineSegments(gridGeometry, new THREE.LineBasicMaterial({ color: 0x747b8c })));

    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    const ball = path.box.getBoundingSphere(new THREE.Sphere());
    controls.target.copy(ball.center);
    const distance = 1.05 * ball.radius / Math.sin(camera.fov * Math.PI / 360) / Math.min(1, container.clientWidth / container.clientHeight);
    camera.position.set(-0.45, -1, 0.75).setLength(distance).add(ball.center);
    controls.update();

    let sized = false;
    const render = () => {
      if (viewer.animId) return;
      viewer.animId = requestAnimationFrame(() => {
        viewer.animId = null;
        if (sized) renderer.render(scene, camera);
      });
    };
    controls.addEventListener('change', render);
    const legend = container.querySelector('.gcode-legend');
    const resizeObserver = new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = container;
      if (!w || !h) return;
      legend.style.maxHeight = `${h - 90}px`;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.max(1, Math.min(2, Math.sqrt(8e6 / (w * h)))));
      renderer.setSize(w, h, false);
      renderer.render(scene, camera);
      sized = true;
    });
    resizeObserver.observe(container);

    const label = container.querySelector('.gcode-layer-label');
    const slider = container.querySelector('.gcode-layer-slider');
    const zLabel = container.querySelector('.gcode-z-label');
    slider.max = path.layers.length;
    slider.value = slider.max;
    slider.disabled = false;
    slider.oninput = () => {
      const [z, end] = path.layers[slider.value - 1];
      count.value = end - 1;
      mesh.count = Math.ceil(count.value / BLOCK);
      label.textContent = `Layer ${slider.value} / ${path.layers.length}`;
      zLabel.textContent = `Z: ${z.toFixed(2)} mm`;
      render();
    };
    slider.oninput();

    this.gcodeLegend(legend, path, lines, palette, render);
    Object.assign(viewer, { controls, resizeObserver, scene, camera });
    viewer.renderer = {
      dispose: () => {
        block.dispose();
        points.dispose();
        renderer.dispose();
        renderer.forceContextLoss();
      }
    };
  },

  gcodeLegend(legend, path, lines, palette, render) {
    const hidden = new Set();
    let mode = 'filament';
    const shade = (line) => {
      const color = new THREE.Color(line.filament.color || '#00ccee');
      const dark = color.getHSL({}).l < 0.5;
      if (dark) color.lerp(new THREE.Color(0xffffff), 0.2);
      const printsParts = lines.some(l => l.filament === line.filament && l.group === 'part');
      const mix = printsParts ? { support: 0.5, contact: 0.3, brim: 0.5 }[line.group] || 0 : 0;
      return '#' + color.lerp(new THREE.Color(dark ? 0xffffff : 0x000000), mix).getHexString();
    };
    const colorOf = line => mode === 'filament' ? shade(line) : line.color;
    const rowsOf = (list, nameOf) => {
      const rows = new Map();
      for (const line of list) {
        const name = nameOf(line);
        if (!rows.has(name)) rows.set(name, { name, color: colorOf(line), ids: [] });
        rows.get(name).ids.push(line.id);
      }
      return [...rows.values()].map(r => `
        <label style="display:flex;align-items:center;gap:7px;padding:3px 0;cursor:pointer;font-weight:500;white-space:nowrap">
          <input type="checkbox" data-ids="${r.ids}" ${r.ids.some(id => !hidden.has(id)) ? 'checked' : ''} style="accent-color:var(--accent-cyan);margin:0">
          <span style="width:14px;height:14px;border-radius:3px;border:1px solid rgba(255,255,255,0.45);background:${r.color}"></span>
          ${UI.escapeHtml(r.name)}
        </label>`).join('');
    };
    const order = Object.keys(Viewer.gcodeGroups);
    const sorted = [...lines].sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));

    const paint = () => {
      for (const line of lines) {
        const c = new THREE.Color(colorOf(line));
        palette[line.id].set(c.r, c.g, c.b, hidden.has(line.id) ? 0 : 1);
      }
      render();
    };
    const draw = () => {
      const total = path.filaments.reduce((sum, f) => sum + (f.grams || 0), 0);
      const rows = mode === 'filament'
        ? path.filaments.map(f => `
            <div style="display:flex;justify-content:space-between;gap:16px;margin-top:8px;font-weight:700;white-space:nowrap">
              <span>${UI.escapeHtml(f.name)}</span><span style="color:#cbd5e1">${f.grams ? Math.round(f.grams) + ' g' : ''}</span>
            </div>
            ${rowsOf(sorted.filter(l => l.filament === f), l => Viewer.gcodeGroups[l.group])}`).join('')
        : `<div style="margin-top:8px">${rowsOf(sorted, l => l.name)}</div>`;
      legend.innerHTML = `
        <summary style="cursor:pointer;font-weight:600">${UI.escapeHtml([path.time, total ? Math.round(total) + ' g' : ''].filter(Boolean).join(' · ') || 'Legend')}</summary>
        <div style="display:flex;gap:4px;margin-top:8px">
          <button class="viewer-tool-btn ${mode === 'filament' ? 'active' : ''}" data-mode="filament">Filament</button>
          <button class="viewer-tool-btn ${mode === 'type' ? 'active' : ''}" data-mode="type">Line type</button>
        </div>
        ${rows}`;
      paint();
    };
    legend.onclick = (e) => {
      const button = e.target.closest('[data-mode]');
      if (!button) return;
      mode = button.dataset.mode;
      draw();
    };
    legend.onchange = (e) => {
      for (const id of e.target.dataset.ids.split(',').map(Number)) {
        if (e.target.checked) hidden.delete(id); else hidden.add(id);
      }
      paint();
    };
    legend.style.display = 'block';
    legend.open = legend.parentElement.clientWidth > 600;
    draw();
  },

  create(containerId, fileUrl, fileType = null, meta = {}) {
    const container = document.getElementById(containerId);
    if (!container || typeof THREE === 'undefined') return;
    const is3MF = fileType === '3mf' || (!fileType && fileUrl.toLowerCase().includes('.3mf'));
    const isGcode = fileType === 'gcode' || fileType === 'bgcode' || (!fileType && (fileUrl.toLowerCase().includes('.gcode') || fileUrl.toLowerCase().includes('.bgcode')));
    console.log('[Viewer] Create:', { fileUrl, fileType, is3MF, isGcode });

    if (isGcode) return this.createGcode(container, fileUrl);

    if (typeof fflate !== 'undefined') { 
      window.fflate = fflate; 
      THREE.fflate = fflate; 
    }
    const loaderClass = is3MF ? (THREE.ThreeMFLoader || THREE['3MFLoader'] || THREE.MFLoader) : (THREE.STLLoader);
    console.log('[Viewer] Using loader:', loaderClass?.name || 'Unknown');
    if (!loaderClass) return;
    const loader = new loaderClass();

    const width = container.clientWidth;
    const height = container.clientHeight;
    if (!width || !height) return;

    // Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x161625);

    // Camera
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 5000);

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    container.innerHTML = '';
    container.style.position = 'relative';
    container.appendChild(renderer.domElement);

    // Extract model ID if in model detail container id format (stl-viewer-123)
    const modelIdMatch = containerId.match(/stl-viewer-(\d+)/);
    const modelId = modelIdMatch ? parseInt(modelIdMatch[1], 10) : (meta?.modelId || null);

    // Controls
    const controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.8;
    controls.autoRotate = true;
    controls.autoRotateSpeed = 1.0;

    // Lighting
    scene.add(new THREE.AmbientLight(0x606080, 0.6));

    const light1 = new THREE.DirectionalLight(0x00d4ff, 0.7);
    light1.position.set(1, 2, 1);
    scene.add(light1);

    const light2 = new THREE.DirectionalLight(0x8b5cf6, 0.5);
    light2.position.set(-2, -1, -1);
    scene.add(light2);

    const light3 = new THREE.DirectionalLight(0xffffff, 0.4);
    light3.position.set(0, -1, 2);
    scene.add(light3);

    // Grid
    const grid = new THREE.GridHelper(200, 30, 0x252545, 0x1a1a35);
    scene.add(grid);

    // Multi-part assembly setup
    const modelFiles = (meta?.modelFiles || []).filter(f => f.file_type === 'stl' || f.file_type === '3mf' || f.file_type === 'step');
    let activePartVal = meta?.activeFileId ? String(meta.activeFileId) : (modelFiles.length > 1 ? 'all' : (modelFiles[0] ? String(modelFiles[0].id) : null));
    const partPalette = [0x00ccee, 0xf97316, 0x10b981, 0x8b5cf6, 0xeab308, 0xec4899, 0x38bdf8, 0xa855f7];

    // Interactive Overlay DOM Structure
    const overlayHtml = `
      <div class="viewer-overlay-top">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <div class="viewer-pill" id="${containerId}-dims" style="display:none;font-weight:600">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle;opacity:0.8"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/></svg> <span class="dims-text">-- × -- × -- mm</span>
          </div>
          ${modelFiles.length > 1 ? `
            <div class="viewer-pill" style="display:inline-flex;align-items:center;gap:5px">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle;opacity:0.8"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
              <select id="${containerId}-part-select" style="background:transparent;border:none;color:#ffffff;font-size:0.75rem;font-weight:600;cursor:pointer;outline:none;padding-right:2px">
                <option value="all" ${activePartVal === 'all' ? 'selected' : ''} style="background:#181829;color:#fff">✦ All Parts on Build Plate (${modelFiles.length})</option>
                ${modelFiles.map(f => `<option value="${f.id}" ${String(f.id) === activePartVal ? 'selected' : ''} style="background:#181829;color:#fff">${f.original_name || f.filename}</option>`).join('')}
              </select>
            </div>
          ` : ''}
        </div>
        <div class="viewer-pill" style="display:flex;gap:4px">
          <button class="viewer-tool-btn active" id="${containerId}-btn-rotate" title="Toggle Auto-Rotate">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
            <span>Spin</span>
          </button>
          <button class="viewer-tool-btn" id="${containerId}-btn-tree" style="display:none" title="3MF Object Tree / Parts">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><polyline points="3.27 6.96 12 12.01 20.73 6.96"/><line x1="12" y1="22.08" x2="12" y2="12"/></svg>
            <span>Parts</span>
          </button>
          ${modelId ? `
            <button class="viewer-tool-btn" id="${containerId}-btn-thumb" title="Capture current 3D view as model thumbnail">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
              <span>Cover</span>
            </button>
          ` : ''}
          <button class="viewer-tool-btn" id="${containerId}-btn-fullscreen" title="Fullscreen 3D Studio">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      </div>

      <!-- 3MF Object Tree / Parts Drawer -->
      <div id="${containerId}-parts-drawer" style="display:none;position:absolute;top:48px;left:10px;width:240px;max-height:280px;background:rgba(18,18,30,0.94);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);border:1px solid rgba(255,255,255,0.18);border-radius:8px;padding:12px;z-index:25;box-shadow:0 8px 24px rgba(0,0,0,0.5);overflow-y:auto;font-size:0.75rem;color:#f1f5f9">
        <div style="font-weight:700;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center;padding-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.08)">
          <span>3MF Objects & Parts</span>
          <span id="${containerId}-parts-count" style="color:var(--text-muted);font-weight:normal;font-size:0.7rem"></span>
        </div>
        <div id="${containerId}-parts-list" style="display:flex;flex-direction:column;gap:6px"></div>
      </div>

      <!-- Bottom Interactive Studio Dock -->
      <div class="viewer-bottom-dock">
        <!-- Camera Angle Presets -->
        <button class="viewer-tool-btn active" data-view="iso" title="Isometric View">Iso</button>
        <button class="viewer-tool-btn" data-view="top" title="Top View">Top</button>
        <button class="viewer-tool-btn" data-view="front" title="Front View">Front</button>
        <button class="viewer-tool-btn" data-view="side" title="Side View">Side</button>

        <div class="viewer-dock-sep"></div>

        <!-- Shading Modes -->
        <button class="viewer-tool-btn active" data-shading="solid" title="Solid Shading">Solid</button>
        <button class="viewer-tool-btn" data-shading="wireframe" title="Wireframe Mesh">Wire</button>
        <button class="viewer-tool-btn" data-shading="xray" title="X-Ray Inspection">X-Ray</button>

        <div class="viewer-dock-sep"></div>

        <!-- Color Palette -->
        <div style="display:flex;align-items:center;gap:4px">
          <div class="viewer-swatch" id="${containerId}-swatch-orig" data-color="original" style="background:conic-gradient(from 0deg, #ff0055, #ffaa00, #22cc88, #00d4ff, #8800ff, #ff0055);display:none;box-shadow:0 0 6px rgba(0,212,255,0.4)" title="Original 3MF Colors"></div>
          <div class="viewer-swatch active" data-color="#00ccee" style="background:#00ccee" title="Cyan"></div>
          <div class="viewer-swatch" data-color="#f97316" style="background:#f97316" title="Orange"></div>
          <div class="viewer-swatch" data-color="#10b981" style="background:#10b981" title="Green"></div>
          <div class="viewer-swatch" data-color="#8b5cf6" style="background:#8b5cf6" title="Purple"></div>
          <div class="viewer-swatch" data-color="#eab308" style="background:#eab308" title="Gold"></div>
          <div class="viewer-swatch" data-color="#f1f5f9" style="background:#f1f5f9" title="White"></div>
          <div class="viewer-swatch" data-color="#475569" style="background:#475569" title="Slate Black"></div>
        </div>

        <div class="viewer-dock-sep"></div>

        <!-- Grid Toggle -->
        <button class="viewer-tool-btn active" id="${containerId}-btn-grid" title="Toggle Grid Floor">
          <span>Grid</span>
        </button>
      </div>
    `;

    const overlayEl = document.createElement('div');
    overlayEl.innerHTML = overlayHtml;
    container.appendChild(overlayEl);

    let targetObject = null;
    let initialCameraDist = 100;
    let modelCenter = new THREE.Vector3();
    let currentShadingMode = 'solid';
    let currentColorHex = '#00ccee';

    // Wire up Auto-Rotate Toggle
    const rotateBtn = container.querySelector(`#${containerId}-btn-rotate`);
    if (rotateBtn) {
      rotateBtn.onclick = () => {
        controls.autoRotate = !controls.autoRotate;
        rotateBtn.classList.toggle('active', controls.autoRotate);
      };
    }
    controls.addEventListener('start', () => {
      controls.autoRotate = false;
      if (rotateBtn) rotateBtn.classList.remove('active');
    });

    // Wire up Grid Toggle
    const gridBtn = container.querySelector(`#${containerId}-btn-grid`);
    if (gridBtn) {
      gridBtn.onclick = () => {
        grid.visible = !grid.visible;
        gridBtn.classList.toggle('active', grid.visible);
      };
    }

    // Wire up Fullscreen Toggle
    const fsBtn = container.querySelector(`#${containerId}-btn-fullscreen`);
    const parentStage = container.closest('.detail-stage-box') || container;
    const toggleFullscreen = () => {
      const isFs = parentStage.classList.toggle('viewer-fullscreen-active');
      document.body.style.overflow = isFs ? 'hidden' : '';
      if (fsBtn) {
        fsBtn.innerHTML = isFs
          ? `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`
          : `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
      }
      setTimeout(() => {
        const w = container.clientWidth;
        const h = container.clientHeight;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }, 50);
    };
    if (fsBtn) fsBtn.onclick = toggleFullscreen;

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && parentStage.classList.contains('viewer-fullscreen-active')) {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    // Wire up Snapshot Button
    const thumbBtn = container.querySelector(`#${containerId}-btn-thumb`);
    if (thumbBtn && modelId) {
      thumbBtn.onclick = async () => {
        thumbBtn.disabled = true;
        thumbBtn.innerHTML = `<span>Saving...</span>`;
        const res = await Viewer.takeSnapshot(modelId, renderer, scene, camera);
        thumbBtn.disabled = false;
        thumbBtn.innerHTML = `
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          <span>Cover ✓</span>
        `;
        if (typeof App !== 'undefined' && App.toast) {
          App.toast('3D view saved as model thumbnail!');
        }
      };
    }

    // Camera Angle Presets
    const viewButtons = container.querySelectorAll('.viewer-bottom-dock [data-view]');
    const setCameraView = (viewName) => {
      viewButtons.forEach(b => b.classList.toggle('active', b.dataset.view === viewName));
      controls.autoRotate = false;
      if (rotateBtn) rotateBtn.classList.remove('active');

      const dist = initialCameraDist;
      controls.target.copy(modelCenter);

      if (viewName === 'iso') {
        camera.position.set(modelCenter.x + dist * 0.65, modelCenter.y + dist * 0.55, modelCenter.z + dist * 0.95);
      } else if (viewName === 'top') {
        camera.position.set(modelCenter.x, modelCenter.y + dist * 1.35, modelCenter.z + 0.001);
      } else if (viewName === 'front') {
        camera.position.set(modelCenter.x, modelCenter.y + dist * 0.15, modelCenter.z + dist * 1.25);
      } else if (viewName === 'side') {
        camera.position.set(modelCenter.x + dist * 1.25, modelCenter.y + dist * 0.15, modelCenter.z);
      }
      controls.update();
    };

    viewButtons.forEach(btn => {
      btn.onclick = () => setCameraView(btn.dataset.view);
    });

    // Shading Mode Switcher
    const shadingButtons = container.querySelectorAll('.viewer-bottom-dock [data-shading]');
    const setShadingMode = (mode) => {
      currentShadingMode = mode;
      shadingButtons.forEach(b => b.classList.toggle('active', b.dataset.shading === mode));
      if (!targetObject) return;

      targetObject.traverse((child) => {
        if (child.isMesh && child.material) {
          if (mode === 'solid') {
            child.material.wireframe = false;
            child.material.transparent = false;
            child.material.opacity = 1.0;
            child.material.depthWrite = true;
          } else if (mode === 'wireframe') {
            child.material.wireframe = true;
            child.material.transparent = false;
            child.material.opacity = 1.0;
            child.material.depthWrite = true;
          } else if (mode === 'xray') {
            child.material.wireframe = false;
            child.material.transparent = true;
            child.material.opacity = 0.35;
            child.material.depthWrite = false;
          }
          child.material.needsUpdate = true;
        }
      });
    };

    shadingButtons.forEach(btn => {
      btn.onclick = () => setShadingMode(btn.dataset.shading);
    });

    // Color Swatches
    const swatches = container.querySelectorAll('.viewer-bottom-dock .viewer-swatch');
    const setModelColor = (hex) => {
      currentColorHex = hex;
      swatches.forEach(s => s.classList.toggle('active', s.dataset.color === hex));
      if (!targetObject) return;
      if (hex === 'original') {
        targetObject.traverse((child) => {
          if (child.isMesh && child.userData.origMaterial) {
            try { child.material = child.userData.origMaterial.clone(); } catch(e){}
            child.material.needsUpdate = true;
          }
        });
        return;
      }
      targetObject.traverse((child) => {
        if (child.isMesh && child.material) {
          child.material.color.set(hex);
          child.material.needsUpdate = true;
        }
      });
    };

    swatches.forEach(swatch => {
      swatch.onclick = () => setModelColor(swatch.dataset.color);
    });

    // Smooth Surface Normal Computation for curved CAD geometry (eliminates faceted triangle artifacts)
    const smoothGeometryNormals = (geometry, maxAngleDeg = 45) => {
      try {
        // If geometry is indexed (e.g. 3MF files), use native area-weighted vertex normals
        if (geometry.index) {
          geometry.computeVertexNormals();
          return;
        }
        const pos = geometry.attributes.position;
        if (!pos || pos.count < 3) return;
        const count = pos.count;
        if (count > 250000) {
          geometry.computeVertexNormals();
          return;
        }

        const maxCos = Math.cos(maxAngleDeg * Math.PI / 180);
        const pA = new THREE.Vector3(), pB = new THREE.Vector3(), pC = new THREE.Vector3();
        const cb = new THREE.Vector3(), ab = new THREE.Vector3();
        const faceNormals = new Float32Array(count * 3);
        const vertexMap = new Map();
        const precision = 20; // 0.05mm spatial hashing tolerance

        for (let i = 0; i < count; i += 3) {
          pA.fromBufferAttribute(pos, i);
          pB.fromBufferAttribute(pos, i + 1);
          pC.fromBufferAttribute(pos, i + 2);

          cb.subVectors(pC, pB);
          ab.subVectors(pA, pB);
          cb.cross(ab).normalize();

          for (let j = 0; j < 3; j++) {
            const idx = i + j;
            faceNormals[idx * 3] = cb.x;
            faceNormals[idx * 3 + 1] = cb.y;
            faceNormals[idx * 3 + 2] = cb.z;

            const p = (j === 0) ? pA : (j === 1 ? pB : pC);
            const key = `${Math.round(p.x * precision)},${Math.round(p.y * precision)},${Math.round(p.z * precision)}`;
            let list = vertexMap.get(key);
            if (!list) {
              list = [];
              vertexMap.set(key, list);
            }
            list.push(idx);
          }
        }

        const normals = new Float32Array(count * 3);
        const vNorm = new THREE.Vector3();
        const fNorm = new THREE.Vector3();
        const nOther = new THREE.Vector3();

        for (let i = 0; i < count; i++) {
          fNorm.set(faceNormals[i * 3], faceNormals[i * 3 + 1], faceNormals[i * 3 + 2]);
          vNorm.copy(fNorm);

          pA.fromBufferAttribute(pos, i);
          const key = `${Math.round(pA.x * precision)},${Math.round(pA.y * precision)},${Math.round(pA.z * precision)}`;
          const neighbors = vertexMap.get(key);

          if (neighbors && neighbors.length > 1) {
            for (let k = 0; k < neighbors.length; k++) {
              const nIdx = neighbors[k];
              if (nIdx !== i) {
                nOther.set(faceNormals[nIdx * 3], faceNormals[nIdx * 3 + 1], faceNormals[nIdx * 3 + 2]);
                if (fNorm.dot(nOther) >= maxCos) {
                  vNorm.add(nOther);
                }
              }
            }
            vNorm.normalize();
          }

          normals[i * 3] = vNorm.x;
          normals[i * 3 + 1] = vNorm.y;
          normals[i * 3 + 2] = vNorm.z;
        }

        geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geometry.attributes.normal.needsUpdate = true;
      } catch (e) {
        console.warn('Smooth normals fallback:', e);
        geometry.computeVertexNormals();
      }
    };

    // Viewer status overlay — a load that fails has to say so instead of
    // leaving an empty canvas behind.
    const setStatus = (text, isError = false) => {
      let el = container.querySelector('.viewer-status');
      if (!text) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('div');
        el.className = 'viewer-status';
        el.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;text-align:center;padding:16px;pointer-events:none;font-size:.8rem;background:rgba(22,22,37,0.72)';
        container.appendChild(el);
      }
      el.style.color = isError ? 'var(--accent-yellow, #fbbf24)' : 'var(--text-muted, #8b8ba7)';
      el.textContent = text;
    };

    // Geometry Loader Helper
    const loadGeometryPromise = (url, type, colorHex = 0x00ccee) => {
      if (type === 'step' || /\.(step|stp)(\?|$)/i.test(url)) {
        return Viewer.loadStepGeometry(url, colorHex, setStatus)
          .then(({ object, rawSize }) => ({ object, rawSize, is3MF: false }));
      }
      return new Promise((resolve, reject) => {
        const is3D3MF = type === '3mf' || url.toLowerCase().includes('.3mf');
        const lClass = is3D3MF ? (THREE.ThreeMFLoader || THREE['3MFLoader'] || THREE.MFLoader) : THREE.STLLoader;
        if (!lClass) return reject(new Error('Loader not found'));
        const l = new lClass();

        l.load(
          is3D3MF ? url : Viewer.meshPreviewUrl(url),
          (object) => {
            const rawSize = new THREE.Vector3();
            if (is3D3MF) {
              const meshes = [];
              let hasNativeColors = false;
              object.traverse(child => {
                if (child.isMesh && child.geometry) {
                  smoothGeometryNormals(child.geometry);
                  meshes.push(child);
                  if (child.material) {
                    child.material.flatShading = false;
                    child.material.needsUpdate = true;
                    try { child.userData.origMaterial = child.material.clone(); } catch(e){}
                    if (child.material.vertexColors || (child.material.color && child.material.color.getHexString().toLowerCase() !== 'ffffff')) {
                      hasNativeColors = true;
                    }
                  }
                }
              });
              object.rotation.x = -Math.PI / 2; // Convert 3MF Z-up coordinates to Three.js Y-up (Issue #96)
              const box = new THREE.Box3().setFromObject(object);
              box.getSize(rawSize);
              resolve({ object, rawSize, is3MF: true, hasNativeColors, meshes });
            } else {
              const geometry = object;
              smoothGeometryNormals(geometry);
              geometry.computeBoundingBox();
              if (geometry.boundingBox) geometry.boundingBox.getSize(rawSize);
              geometry.center();

              const material = new THREE.MeshPhongMaterial({
                color: colorHex,
                specular: 0x333355,
                shininess: 35,
                flatShading: false,
              });
              const mesh = new THREE.Mesh(geometry, material);
              mesh.rotation.x = -Math.PI / 2;
              resolve({ object: mesh, rawSize, is3MF: false });
            }
          },
          undefined,
          reject
        );
      });
    };

    // Render Part(s) Function
    let viewer = null;
    const renderPartSelection = async (selection) => {
      // Clean previous object
      if (targetObject) {
        scene.remove(targetObject);
        targetObject.traverse(child => {
          if (child.isMesh) {
            if (child.geometry) child.geometry.dispose();
            if (child.material) child.material.dispose();
          }
        });
        targetObject = null;
      }

      const dimsEl = container.querySelector(`#${containerId}-dims`);
      const footerEl = container.parentElement.querySelector('.detail-stage-footer');
      setStatus(null);

      try {
        if (selection === 'all' && modelFiles.length > 1) {
          // Combined Multi-part Assembly
          const group = new THREE.Group();
          let combinedRawSize = new THREE.Vector3();

          const loadedParts = await Promise.all(
            modelFiles.map((f, idx) => {
              const u = f.url || '/uploads/'+f.filename;
              const col = partPalette[idx % partPalette.length];
              return loadGeometryPromise(u, f.file_type, col).catch(err => {
                console.warn('Failed to load part:', f.filename, err);
                return null;
              });
            })
          );

          const validParts = loadedParts.filter(Boolean);
          const count = validParts.length;
          if (count === 0) throw new Error('None of the parts in this model could be displayed');

          if (count > 1) {
            // Wrap each part in an identity container to ensure standard world axis positioning
            const partWrappers = validParts.map(p => {
              const wrapper = new THREE.Group();
              wrapper.add(p.object);
              const b = new THREE.Box3().setFromObject(wrapper);
              const s = new THREE.Vector3();
              b.getSize(s);
              const c = new THREE.Vector3();
              b.getCenter(c);
              return { wrapper, box: b, size: s, center: c };
            });

            // Grid distribution: arrange into 2D layout (e.g. 2x2 for 4 parts)
            const cols = Math.ceil(Math.sqrt(count));
            const gap = 14; // 14mm spacing between parts on the print bed

            const colWidths = [];
            const rowDepths = [];
            partWrappers.forEach((item, idx) => {
              const col = idx % cols;
              const row = Math.floor(idx / cols);
              colWidths[col] = Math.max(colWidths[col] || 0, Math.max(item.size.x, 15));
              rowDepths[row] = Math.max(rowDepths[row] || 0, Math.max(item.size.z, 15));
            });

            const totalWidth = colWidths.reduce((a, b) => a + b, 0) + (colWidths.length - 1) * gap;
            const totalDepth = rowDepths.reduce((a, b) => a + b, 0) + (rowDepths.length - 1) * gap;

            const startX = -totalWidth / 2;
            const startZ = -totalDepth / 2;

            partWrappers.forEach((item, idx) => {
              const col = idx % cols;
              const row = Math.floor(idx / cols);

              let cellCenterX = startX;
              for (let c = 0; c < col; c++) cellCenterX += colWidths[c] + gap;
              cellCenterX += colWidths[col] / 2;

              let cellCenterZ = startZ;
              for (let r = 0; r < row; r++) cellCenterZ += rowDepths[r] + gap;
              cellCenterZ += rowDepths[row] / 2;

              // Position wrapper so it sits centered in the cell and rests flat on the bed (Y=0)
              item.wrapper.position.x = cellCenterX - item.center.x;
              item.wrapper.position.z = cellCenterZ - item.center.z;
              item.wrapper.position.y = -item.box.min.y;

              group.add(item.wrapper);
            });
          } else if (count === 1) {
            group.add(validParts[0].object);
          }

          const groupBoundingBox = new THREE.Box3().setFromObject(group);
          groupBoundingBox.getSize(combinedRawSize);
          const center = new THREE.Vector3();
          groupBoundingBox.getCenter(center);

          const maxDim = Math.max(combinedRawSize.x, combinedRawSize.y, combinedRawSize.z, 1);
          const scale = 70 / maxDim;
          group.scale.set(scale, scale, scale);

          group.position.x = -center.x * scale;
          group.position.y = 0; // Bottom rests flat on build plate grid!
          group.position.z = -center.z * scale;

          targetObject = group;
          scene.add(group);

          // Update Dimensions
          if (dimsEl && (combinedRawSize.x > 0 || combinedRawSize.y > 0 || combinedRawSize.z > 0)) {
            const dimsText = dimsEl.querySelector('.dims-text');
            if (dimsText) {
              const dx = (Math.round(combinedRawSize.x * 10) / 10).toFixed(1);
              const dy = (Math.round(combinedRawSize.y * 10) / 10).toFixed(1);
              const dz = (Math.round(combinedRawSize.z * 10) / 10).toFixed(1);
              dimsText.innerText = `${dx} × ${dy} × ${dz} mm (Plate footprint)`;
            }
            dimsEl.style.display = 'inline-flex';
          }

          if (footerEl) {
            footerEl.innerHTML = `
              <span style="display:flex;align-items:center;gap:6px">
                <span class="badge badge-category" style="background:rgba(0,212,255,0.15);color:var(--accent-cyan)">BUILD PLATE</span>
                <span style="color:var(--text-secondary);font-weight:500">Plate View (${validParts.length} parts arranged)</span>
              </span>
              <span style="opacity:0.6;font-size:0.7rem;display:inline-flex;align-items:center;gap:4px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="3" width="12" height="18" rx="6"/><line x1="12" y1="7" x2="12" y2="11"/></svg>Drag to rotate · Scroll to zoom · Right-click to pan</span>
            `;
          }
        } else {
          // Single Part
          const singleFile = modelFiles.find(f => String(f.id) === String(selection)) || modelFiles[0];
          const singleUrl = singleFile ? (singleFile.url || '/uploads/'+singleFile.filename) : fileUrl;
          const singleType = singleFile ? singleFile.file_type : fileType;

          const loaded = await loadGeometryPromise(singleUrl, singleType, new THREE.Color(currentColorHex).getHex());
          
          if (loaded.is3MF) {
            const box = new THREE.Box3().setFromObject(loaded.object);
            const size = new THREE.Vector3();
            box.getSize(size);
            const center = new THREE.Vector3();
            box.getCenter(center);

            const maxDim = Math.max(size.x, size.y, size.z, 1);
            const scale = 60 / maxDim;
            loaded.object.scale.set(scale, scale, scale);

            loaded.object.position.x = -center.x * scale;
            loaded.object.position.y = (-center.y * scale) + (size.y * scale) / 2;
            loaded.object.position.z = -center.z * scale;
            targetObject = loaded.object;
          } else {
            const box = new THREE.Box3().setFromObject(loaded.object);
            const size = new THREE.Vector3();
            box.getSize(size);
            const maxDim = Math.max(size.x, size.y, size.z, 1);
            const scale = 60 / maxDim;
            loaded.object.scale.set(scale, scale, scale);
            loaded.object.position.y = (size.y * scale) / 2;
            targetObject = loaded.object;
          }

          scene.add(targetObject);

          // 3MF Multi-Color and Object Tree handling (Issue #6)
          const origSwatch = container.querySelector(`#${containerId}-swatch-orig`);
          const treeBtn = container.querySelector(`#${containerId}-btn-tree`);
          const drawer = container.querySelector(`#${containerId}-parts-drawer`);
          const drawerCount = container.querySelector(`#${containerId}-parts-count`);
          const drawerList = container.querySelector(`#${containerId}-parts-list`);

          if (loaded.is3MF && loaded.hasNativeColors && origSwatch) {
            origSwatch.style.display = 'inline-block';
            setModelColor('original');
          } else if (origSwatch) {
            origSwatch.style.display = 'none';
          }

          if (loaded.is3MF && loaded.meshes && loaded.meshes.length > 1 && treeBtn && drawerList) {
            treeBtn.style.display = 'inline-flex';
            if (drawerCount) drawerCount.innerText = `${loaded.meshes.length} parts`;
            drawerList.innerHTML = loaded.meshes.map((mesh, idx) => {
              const partName = mesh.name || `Object #${idx + 1}`;
              const hexColor = mesh.material?.color ? '#' + mesh.material.color.getHexString() : '#00d4ff';
              return `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:4px 6px;border-radius:4px;background:rgba(255,255,255,0.04)">
                  <div style="display:flex;align-items:center;gap:6px;min-width:0;flex:1">
                    <span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${hexColor};flex-shrink:0"></span>
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${partName}">${partName}</span>
                  </div>
                  <button type="button" class="part-eye-btn" data-part-idx="${idx}" style="background:none;border:none;color:var(--accent-cyan);cursor:pointer;padding:2px;display:flex;align-items:center">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
                  </button>
                </div>
              `;
            }).join('');

            drawerList.querySelectorAll('.part-eye-btn').forEach(btn => {
              btn.onclick = (e) => {
                e.stopPropagation();
                const idx = Number(btn.dataset.partIdx);
                const m = loaded.meshes[idx];
                if (m) {
                  m.visible = !m.visible;
                  btn.style.color = m.visible ? 'var(--accent-cyan)' : 'var(--text-muted)';
                  btn.style.opacity = m.visible ? '1' : '0.4';
                }
              };
            });

            treeBtn.onclick = () => {
              const isShown = drawer.style.display !== 'none';
              drawer.style.display = isShown ? 'none' : 'block';
              treeBtn.classList.toggle('active', !isShown);
            };
          } else {
            if (treeBtn) treeBtn.style.display = 'none';
            if (drawer) drawer.style.display = 'none';
          }

          // Update Dimensions
          if (dimsEl && (loaded.rawSize.x > 0 || loaded.rawSize.y > 0 || loaded.rawSize.z > 0)) {
            const dimsText = dimsEl.querySelector('.dims-text');
            if (dimsText) {
              const dx = (Math.round(loaded.rawSize.x * 10) / 10).toFixed(1);
              const dy = (Math.round(loaded.rawSize.y * 10) / 10).toFixed(1);
              const dz = (Math.round(loaded.rawSize.z * 10) / 10).toFixed(1);
              dimsText.innerText = `${dx} × ${dy} × ${dz} mm`;
            }
            dimsEl.style.display = 'inline-flex';
          }

          if (footerEl && singleFile) {
            footerEl.innerHTML = `
              <span style="display:flex;align-items:center;gap:6px">
                <span class="badge badge-${singleFile.file_type}">${singleFile.file_type.toUpperCase()}</span>
                <span style="color:var(--text-secondary);font-weight:500">${singleFile.original_name || singleFile.filename}</span>
              </span>
              <span style="opacity:0.6;font-size:0.7rem;display:inline-flex;align-items:center;gap:4px"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="6" y="3" width="12" height="18" rx="6"/><line x1="12" y1="7" x2="12" y2="11"/></svg>Drag to rotate · Scroll to zoom · Right-click to pan</span>
            `;
          }
        }

        // Apply active shading mode
        setShadingMode(currentShadingMode);

        // Auto-frame camera
        if (targetObject) {
          const finalBox = new THREE.Box3().setFromObject(targetObject);
          finalBox.getCenter(modelCenter);
          const finalSize = new THREE.Vector3();
          finalBox.getSize(finalSize);

          const maxDim = Math.max(finalSize.x, finalSize.y, finalSize.z, 1);
          const fov = camera.fov * (Math.PI / 180);
          let cameraZ = Math.abs(maxDim / 2 / Math.tan(fov / 2));
          cameraZ *= 2.2;
          initialCameraDist = cameraZ;

          camera.position.set(modelCenter.x + cameraZ * 0.65, modelCenter.y + cameraZ * 0.55, modelCenter.z + cameraZ * 0.95);
          controls.target.copy(modelCenter);
          controls.update();

          if (viewer) viewer.targetObject = targetObject;
          if (modelId && viewer && !viewer.autoThumbTaken) {
            const hasExistingThumb = container.getAttribute('data-fallback-thumbnail');
            if (!hasExistingThumb && (typeof App === 'undefined' || App.isFeatureEnabled('auto_generate_thumbnail') !== false)) {
              viewer.autoThumbTaken = true;
              setTimeout(async () => {
                try {
                  await Viewer.takeSnapshot(modelId, renderer, scene, camera);
                } catch(e){}
              }, 1200);
            }
          }
        }
        setStatus(null);
      } catch (err) {
        console.error('Part loading error:', err);
        setStatus((err && err.message) ? err.message : 'This file could not be displayed', true);
      }
    };

    // Wire up Part Selector Dropdown
    const partSelectEl = container.querySelector(`#${containerId}-part-select`);
    if (partSelectEl) {
      partSelectEl.onchange = (e) => {
        renderPartSelection(e.target.value);
      };
    }

    // Initial Load
    const initialLoad = renderPartSelection(activePartVal || 'all');

    // Animation loop
    viewer = { renderer, controls, container, animId: null, resizeObserver: null, onKeyDown, ready: initialLoad };
    window.addEventListener('error', (e) => {
      const msg = e.message || (e.error && e.error.message);
      if (msg && (msg.includes('signalUnknownCredential') || msg.includes('webauthnInterceptor'))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        return true;
      }
    }, true);

    const animate = () => {
      viewer.animId = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    // Resize handler
    const resizeObserver = new ResizeObserver(() => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w > 0 && h > 0) {
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);
    viewer.resizeObserver = resizeObserver;

    this.activeViewers.push(viewer);
    return { ...viewer, scene, camera, targetObject };
  },

  async takeSnapshot(modelId, renderer, scene, camera) {
    if (!renderer || !scene || !camera) return;
    
    // Render one frame with specific settings for thumbnail
    renderer.render(scene, camera);
    
    return new Promise((resolve) => {
      renderer.domElement.toBlob(async (blob) => {
        if (!blob) return resolve(null);
        const file = new File([blob], `thumb_${modelId}.png`, { type: 'image/png' });
        try {
          const res = await API.uploadThumbnail(modelId, file);
          resolve(res);
        } catch(e) {
          console.error('Snapshot upload failed:', e);
          resolve(null);
        }
      }, 'image/png');
    });
  },

  async generateThumbnails() {
    if (typeof THREE === 'undefined' || !THREE.STLLoader) return;
    const targets = document.querySelectorAll('.stl-thumb-target');
    if (targets.length === 0) return;

    // Create a single off-screen renderer
    const width = 300;
    const height = 200;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x161625);
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 5000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setSize(width, height);
    
    // Lighting
    scene.add(new THREE.AmbientLight(0x606080, 0.6));
    const light1 = new THREE.DirectionalLight(0x00d4ff, 0.7); light1.position.set(1, 2, 1); scene.add(light1);
    const light2 = new THREE.DirectionalLight(0x8b5cf6, 0.5); light2.position.set(-2, -1, -1); scene.add(light2);
    const light3 = new THREE.DirectionalLight(0xffffff, 0.4); light3.position.set(0, -1, 2); scene.add(light3);
    const grid = new THREE.GridHelper(200, 30, 0x252545, 0x1a1a35);
    scene.add(grid);

    if (typeof fflate !== 'undefined') { window.fflate = fflate; THREE.fflate = fflate; }

    for (const target of targets) {
      target.classList.remove('stl-thumb-target'); 
      const url = target.dataset.stlUrl;
      if (!url) continue;

      try {
        if (typeof fflate !== 'undefined') { window.fflate = fflate; THREE.fflate = fflate; }
        const is3MF = url.toLowerCase().includes('.3mf');
        const loaderClass = is3MF ? (THREE.ThreeMFLoader || THREE['3MFLoader'] || THREE.MFLoader) : THREE.STLLoader;
        if (!loaderClass) continue;
        const loader = new loaderClass();
        const object = await new Promise((resolve, reject) => loader.load(is3MF ? url : Viewer.meshPreviewUrl(url), resolve, undefined, reject));
        
        // Remove previous objects
        while(scene.children.length > 0){ 
          const child = scene.children[0];
          if (child.type === 'Mesh' || child.type === 'Group') {
            scene.remove(child);
          } else {
            break; // Keep lights/grid
          }
        }
        // Re-add lights and grid if they were at the end, but better to just filter
        scene.children.filter(c => c.type === 'Mesh' || c.type === 'Group').forEach(c => scene.remove(c));

        let maxDim = 0;
        let modelCenterY = 0;

        if (is3MF) {
          object.rotation.x = -Math.PI / 2; // Convert 3MF Z-up coordinates to Three.js Y-up (Issue #96)
          const box = new THREE.Box3().setFromObject(object);
          const size = new THREE.Vector3();
          box.getSize(size);
          const center = new THREE.Vector3();
          box.getCenter(center);
          
          const maxDim = Math.max(size.x, size.y, size.z);
          const scale = 60 / maxDim;
          object.scale.set(scale, scale, scale);
          
          object.position.x = -center.x * scale;
          object.position.y = (-center.y * scale) + (size.y * scale) / 2;
          object.position.z = -center.z * scale;
          
          modelCenterY = (size.y * scale) / 2;
          scene.add(object);
        } else {
          const geometry = object;
          if (!geometry.attributes.normal || geometry.attributes.normal.count === 0) geometry.computeVertexNormals();
          geometry.center();
          
          const material = new THREE.MeshPhongMaterial({ color: 0x00ccee, specular: 0x333355, shininess: 35 });
          const mesh = new THREE.Mesh(geometry, material);
          
          geometry.computeBoundingBox();
          const box = geometry.boundingBox;
          const size = new THREE.Vector3();
          box.getSize(size);
          
          const maxDim = Math.max(size.x, size.y, size.z);
          const scale = 60 / maxDim;
          mesh.scale.set(scale, scale, scale);
          
          mesh.rotation.x = -Math.PI / 2;
          modelCenterY = (size.z * scale) / 2;
          mesh.position.y = modelCenterY;
          scene.add(mesh);
        }
        
        // Position camera consistently for normalized object size (60)
        camera.position.set(50, 45 + modelCenterY, 65);
        camera.lookAt(0, modelCenterY, 0);
        
        renderer.render(scene, camera);
        const dataUrl = renderer.domElement.toDataURL('image/png');
        
        target.innerHTML = `<img src="${dataUrl}" style="width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity 0.3s" onload="this.style.opacity=1">`;
        target.style.background = 'transparent';

        const modelId = target.closest('[data-model-id]')?.dataset.modelId;
        if (modelId) {
          fetch(dataUrl).then(res => res.blob()).then(blob => {
            const file = new File([blob], `thumb_${modelId}.png`, { type: 'image/png' });
            API.uploadThumbnail(modelId, file).catch(() => {});
          });
        }
      } catch (e) {
        console.error('Failed to generate thumb for', url, e);
      }
    }
    
    renderer.dispose();
    renderer.forceContextLoss();
  }
};

