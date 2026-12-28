const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const zlib = require('zlib');
const { pipeline } = require('stream');
const { Worker } = require('worker_threads');
const { DATA_DIR, UPLOADS_DIR } = require('../config');
const logger = require('../utils/logger');
const { isBinaryStl } = require('../utils/stlFormat');

const CACHE_DIR = path.join(DATA_DIR, 'cache', 'mesh-preview');
const MIN_SIZE = 1024 * 1024;
const FORMATS = {
  '.stl': { type: 'model/stl', minSize: MIN_SIZE },
  '.gcode': { type: 'application/x-toolpath', minSize: 0 }
};
const pending = new Map();
const failed = new Set();

const formatOf = file => FORMATS[path.extname(file).toLowerCase()];
const cacheName = (absPath, stat) => `${cacheKey(absPath, stat)}${path.extname(absPath).toLowerCase()}.gz`;

function cacheKey(absPath, stat) {
  return crypto.createHash('sha1')
    .update(`${absPath}|${stat.size}|${stat.mtimeMs}`)
    .digest('hex');
}

function buildPreview(src, dest) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'meshPreviewWorker.js'), {
      workerData: { src, dest }
    });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => {
      if (code !== 0) reject(new Error(`mesh preview worker exited with code ${code}`));
    });
  });
}

async function getPreview(absPath, stat) {
  const key = cacheKey(absPath, stat);
  const dest = path.join(CACHE_DIR, cacheName(absPath, stat));
  if (fs.existsSync(dest)) return { file: dest, key };

  if (!pending.has(key)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const started = Date.now();
    const job = buildPreview(absPath, dest)
      .then(info => {
        logger.info('MeshPreview', `${path.basename(absPath)}: ${info.inputBytes} -> ${info.outputBytes} bytes (${info.details}) in ${Date.now() - started} ms`);
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
  }
  await pending.get(key);
  return { file: dest, key };
}

function resolveInside(root, reqPath) {
  let rel;
  try { rel = decodeURIComponent(reqPath); } catch { return null; }
  const abs = path.resolve(root, '.' + path.posix.normalize('/' + rel));
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) return null;
  return abs;
}

async function sendPreview(req, res, src, stat) {
  try {
    const { file, key } = await getPreview(src, stat);
    const { size } = fs.statSync(file);
    const etag = `"mesh-${key}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Vary', 'Accept-Encoding');
    res.setHeader('Content-Type', formatOf(src).type);
    if (req.headers['if-none-match'] === etag) return res.status(304).end();

    const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (acceptsGzip) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', size);
      if (req.method === 'HEAD') return res.end();
      return pipeline(fs.createReadStream(file), res, () => {});
    }
    if (req.method === 'HEAD') return res.end();
    return pipeline(fs.createReadStream(file), zlib.createGunzip(), res, () => {});
  } catch (err) {
    logger.warn('MeshPreview', `${path.basename(src)}: ${err.message}, serving original`);
    return null;
  }
}

// Serves a gzipped binary STL, or the toolpath of a gcode file, in place of the
// original when the viewer asks for ?preview=1. Files are converted once and
// cached by path, size and mtime, so the viewer downloads a fraction of the
// bytes and skips text parsing.
function meshPreviewMiddleware(root) {
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const format = formatOf(req.path);
    if (req.query.preview !== '1' || !format) return next();

    const abs = resolveInside(root, req.path);
    if (!abs) return next();

    let stat;
    try { stat = fs.statSync(abs); } catch { return next(); }
    if (!stat.isFile() || stat.size < format.minSize) return next();

    if (!await sendPreview(req, res, abs, stat)) next();
  };
}

// Builds previews for gcode and ASCII STLs ahead of the first view (binary ones are
// cheap enough to build on demand) and drops cache entries whose source file
// changed or disappeared.
let warming = false;
async function warmMeshPreviews() {
  if (warming) return;
  warming = true;
  try {
    const { all } = require('../database');
    const rows = all("SELECT filename, library_path, is_archive_entry FROM files WHERE file_type = 'gcode' OR (file_type = 'stl' AND file_size >= ? AND COALESCE(is_archive_entry, 0) = 0)", [MIN_SIZE]);
    const live = new Set();
    let built = 0;
    for (const row of rows) {
      const abs = row.library_path || path.join(UPLOADS_DIR, row.filename);
      let stat;
      try { stat = fs.statSync(row.is_archive_entry ? abs.split('::')[0] : abs); } catch { continue; }
      if (!stat.isFile() || !formatOf(abs)) continue;
      const name = cacheName(abs, stat);
      live.add(name);
      if (row.is_archive_entry || failed.has(name) || fs.existsSync(path.join(CACHE_DIR, name))) continue;
      try {
        if (/\.stl$/i.test(abs) && isBinaryStl(abs, stat.size)) continue;
        await getPreview(abs, stat);
        built++;
      } catch (err) {
        failed.add(name);
        logger.warn('MeshPreview', `${path.basename(abs)}: ${err.message}`);
      }
    }
    let removed = 0;
    if (fs.existsSync(CACHE_DIR)) {
      for (const name of fs.readdirSync(CACHE_DIR)) {
        if (name.endsWith('.gz') && !live.has(name)) {
          fs.rmSync(path.join(CACHE_DIR, name), { force: true });
          removed++;
        }
      }
    }
    if (built || removed) logger.info('MeshPreview', `Warm-up built ${built}, removed ${removed} stale`);
  } catch (err) {
    logger.error('MeshPreview', `Warm-up failed: ${err.message}`);
  } finally {
    warming = false;
  }
}

module.exports = { meshPreviewMiddleware, sendPreview, warmMeshPreviews };
