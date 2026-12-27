const UNIT = 0.02;
const TOLERANCE = 0.04;
const MAX_MERGE = 64;
const COMMENT = /^; ?([A-Za-z_][\w ]*?)(?: ?\[(\w+)\]| ?\(normal mode\))? ?[:=] ?(.*)$/;
const CONFIG_KEYS = new Set([
  'filament', 'filament_colour', 'extruder_colour', 'filament_type', 'filament_settings_id', 'total filament weight', 'filament used',
  'model printing time', 'estimated printing time', 'printable_area', 'bed_shape'
]);

function gcodeToolpath(buf) {
  const size = buf.length;
  const planes = [Int16Array, Int16Array, Int16Array, Uint8Array, Uint8Array, Uint8Array].map(T => new T(1 << 16));
  const last = [0, 0, 0];
  const min = [Infinity, Infinity, Infinity];
  let count = 0;
  const kinds = [];
  const kindIds = new Map();
  const layers = [];
  const conf = {};

  let p = 0;
  const word = new Float64Array(26);
  const letter = c => word[c.charCodeAt(0) - 65];
  let x = 0, y = 0, z = 0, e = 0;
  let relativeXyz = false, relativeE = false;
  let tool = 0, feature = '', width = 0.45, height = 0;
  let layerMarks = false, layerZ = 0, lastLayerZ = 0;
  let prusa = false;

  const rx = [], ry = [], rz = [], rw = [];
  let points = 0, runKind = 0, runHeight = 0;

  function number() {
    let sign = 1, value = 0, d;
    if (buf[p] === 45) { sign = -1; p++; } else if (buf[p] === 43) p++;
    while ((d = buf[p] - 48) >= 0 && d <= 9) { value = value * 10 + d; p++; }
    if (buf[p] === 46) {
      let scale = 0.1;
      p++;
      while ((d = buf[p] - 48) >= 0 && d <= 9) { value += d * scale; scale /= 10; p++; }
    }
    return sign * value;
  }

  function skipLine() {
    while (p < size && buf[p] !== 10) p++;
  }

  function words() {
    word.fill(NaN);
    while (p < size && buf[p] !== 10) {
      const c = buf[p++];
      if (c === 59) return;
      if (c >= 65 && c <= 90) word[c - 65] = number();
    }
  }

  function kindOf() {
    const key = `${tool}|${feature}`;
    let id = kindIds.get(key);
    if (id === undefined) {
      id = feature === 'Custom' ? 0 : kinds.push({ tool, feature });
      kindIds.set(key, id);
    }
    return id;
  }

  function put(axis, mm) {
    const value = Math.round(mm / UNIT);
    if (value < min[axis]) min[axis] = value;
    planes[axis][count] = value - last[axis];
    last[axis] = value;
  }

  function emit(i, kind) {
    if (count === planes[0].length) {
      planes.forEach((plane, k) => {
        planes[k] = new plane.constructor(count * 2);
        planes[k].set(plane);
      });
    }
    put(0, rx[i]);
    put(1, ry[i]);
    put(2, rz[i]);
    planes[3][count] = kind;
    planes[4][count] = Math.min(255, Math.round(rw[i] * 100));
    planes[5][count] = Math.min(255, Math.round(runHeight * 100));
    count++;
  }

  function mergeable(from, to) {
    if (to - from > MAX_MERGE) return false;
    const dx = rx[to] - rx[from], dy = ry[to] - ry[from];
    const len2 = dx * dx + dy * dy;
    for (let i = from + 1; i < to; i++) {
      if (Math.abs(rw[i] - rw[to]) > 0.03 || Math.abs(rz[i] - rz[to]) > 0.005) return false;
      const px = rx[i] - rx[from], py = ry[i] - ry[from];
      const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
      const ex = px - t * dx, ey = py - t * dy;
      if (ex * ex + ey * ey > TOLERANCE * TOLERANCE) return false;
    }
    return true;
  }

  function flush() {
    if (points > 1 && runKind) {
      emit(0, 0);
      let from = 0;
      for (let i = 2; i < points; i++) {
        if (!mergeable(from, i)) { emit(i - 1, runKind); from = i - 1; }
      }
      emit(points - 1, runKind);
    }
    points = 0;
  }

  function closeLayer() {
    flush();
    if (count > (layers.length ? layers[layers.length - 1][1] : 0)) {
      layers.push([Math.round(layerZ * 1000) / 1000, count]);
      lastLayerZ = layerZ;
    }
  }

  function point(px, py, pz) {
    rx[points] = px; ry[points] = py; rz[points] = pz; rw[points] = width;
    points++;
  }

  function extrude(nx, ny, nz, arc) {
    if (!points) {
      if (!layerMarks && Math.abs(nz - layerZ) > 0.01) closeLayer();
      layerZ = nz;
      runKind = kindOf();
      runHeight = height || Math.min(1, Math.max(0.05, nz - lastLayerZ));
      point(x, y, nz);
    }
    if (arc) {
      const cx = x + (letter('I') || 0), cy = y + (letter('J') || 0);
      const r = Math.hypot(x - cx, y - cy);
      const start = Math.atan2(y - cy, x - cx);
      let sweep = Math.atan2(ny - cy, nx - cx) - start;
      if (arc === 2 && sweep >= -1e-9) sweep -= 2 * Math.PI;
      if (arc === 3 && sweep <= 1e-9) sweep += 2 * Math.PI;
      const step = 2 * Math.acos(Math.max(0, 1 - TOLERANCE / Math.max(r, TOLERANCE)));
      const parts = Math.ceil(Math.abs(sweep) / step);
      for (let i = 1; i < parts; i++) {
        const a = start + sweep * i / parts;
        point(cx + r * Math.cos(a), cy + r * Math.sin(a), z + (nz - z) * i / parts);
      }
    }
    point(nx, ny, nz);
  }

  function move(g) {
    const target = (value, from) => Number.isNaN(value) ? from : relativeXyz ? from + value : value;
    const nx = target(letter('X'), x), ny = target(letter('Y'), y), nz = target(letter('Z'), z);
    const E = letter('E');
    const de = Number.isNaN(E) ? 0 : relativeE ? E : E - e;
    if (!Number.isNaN(E) && !relativeE) e = E;
    const moved = nx !== x || ny !== y || (g > 1 && (letter('I') || letter('J')));
    if (de > 0 && moved) extrude(nx, ny, nz, g > 1 ? g : 0);
    else if (de || moved || nz !== z) flush();
    x = nx; y = ny; z = nz;
  }

  function comment(text) {
    if (text === '; CHANGE_LAYER' || text === ';LAYER_CHANGE' || /^;LAYER:-?\d/.test(text)) {
      closeLayer();
      layerMarks = true;
      return;
    }
    const m = COMMENT.exec(text);
    if (!m) {
      prusa ||= /generated by (Prusa|Super)Slicer/.test(text);
      return;
    }
    const [, key, unit, value] = m;
    if (key === 'FEATURE' || key === 'TYPE') { flush(); feature = value; }
    else if (key === 'LINE_WIDTH' || key === 'WIDTH') width = parseFloat(value) || width;
    else if (key === 'LAYER_HEIGHT' || key === 'HEIGHT') { flush(); height = parseFloat(value) || height; }
    else if (CONFIG_KEYS.has(key) && (!unit || unit === 'g') && conf[key] === undefined) conf[key] = value;
  }

  while (p < size) {
    const c = buf[p];
    const start = p++;
    if (c === 10 || c === 32 || c === 9) continue;
    if (c === 71) {
      const g = number();
      if (g <= 3) { words(); move(g); }
      else if (g === 90) relativeXyz = false;
      else if (g === 91) relativeXyz = true;
      else if (g === 92) { words(); if (!Number.isNaN(letter('E'))) e = letter('E'); }
    } else if (c === 59) {
      skipLine();
      comment(buf.toString('utf8', start, p).trimEnd());
    } else if (c === 84) {
      const t = number();
      if (t < 1000 && buf[start + 1] >= 48 && buf[start + 1] <= 57) { flush(); tool = t; }
    } else if (c === 77) {
      const m = number();
      if (m === 82) relativeE = false;
      else if (m === 83) relativeE = true;
    }
    skipLine();
  }
  closeLayer();

  if (!count) throw new Error('no extrusion moves found');

  const list = (key, sep) => (conf[key] || '').split(sep).map(s => s.trim().replace(/^"|"$/g, ''));
  const hex = value => /^#[0-9a-f]{6}/i.test(value) ? value.slice(0, 7) : null;
  const colors = list('filament_colour', ';');
  const extruderColors = prusa ? list('extruder_colour', ';') : [];
  const types = list('filament_type', ';');
  const names = list('filament_settings_id', ';').map(s => s.replace(/ ?@.*$/, ''));
  const used = conf.filament ? list('filament', ',').map(n => n - 1) : null;
  const grams = list(conf['total filament weight'] ? 'total filament weight' : 'filament used', ',').map(parseFloat);
  const filaments = [...new Set(kinds.map(k => k.tool))].sort((a, b) => a - b).map(t => ({
    tool: t,
    name: names[t] || types[t] || `Filament ${t + 1}`,
    color: hex(extruderColors[t]) || hex(colors[t]),
    grams: grams[used ? used.indexOf(t) : t] || null
  }));
  const corners = list(conf.printable_area ? 'printable_area' : 'bed_shape', ',').map(s => s.split('x').map(Number)).filter(c => c.length === 2);
  const time = /total estimated time: ([^;]+)/.exec(conf['model printing time'] || '');

  min.forEach((value, axis) => { planes[axis][0] -= value; });
  const header = {
    unit: UNIT,
    origin: min.map(value => value * UNIT),
    count,
    layers,
    kinds,
    filaments,
    bed: corners.length ? [Math.min(...corners.map(c => c[0])), Math.min(...corners.map(c => c[1])), Math.max(...corners.map(c => c[0])), Math.max(...corners.map(c => c[1]))] : null,
    time: time ? time[1].trim() : conf['estimated printing time'] || null
  };
  let json = JSON.stringify(header);
  json += ' '.repeat(3 - (Buffer.byteLength(json) + 3) % 4);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(Buffer.byteLength(json));
  const data = Buffer.concat([
    length, Buffer.from(json),
    ...planes.map(plane => Buffer.from(plane.buffer, 0, count * plane.BYTES_PER_ELEMENT))
  ]);
  return { data, header };
}

module.exports = { gcodeToolpath };
