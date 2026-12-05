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
const pending = new Map();
const failed = new Set();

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
  const dest = path.join(CACHE_DIR, `${key}.stl.gz`);
  if (fs.existsSync(dest)) return { file: dest, key };

  if (!pending.has(key)) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    const started = Date.now();
    const job = buildPreview(absPath, dest)
      .then(info => {
        logger.info('MeshPreview', `${path.basename(absPath)}: ${info.inputBytes} -> ${info.outputBytes} bytes (${info.triangles} triangles, ${info.ascii ? 'ascii' : 'binary'}) in ${Date.now() - started} ms`);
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

// Serves a gzipped binary STL in place of the original when the viewer asks
// for ?preview=1. ASCII STLs are converted once and cached by path, size and
// mtime, so the viewer downloads a fraction of the bytes and skips ASCII parsing.
function meshPreviewMiddleware(root) {
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.query.preview !== '1' || !/\.stl$/i.test(req.path)) return next();

    const abs = resolveInside(root, req.path);
    if (!abs) return next();

    let stat;
    try { stat = fs.statSync(abs); } catch { return next(); }
    if (!stat.isFile() || stat.size < MIN_SIZE) return next();

    try {
      const { file, key } = await getPreview(abs, stat);
      const etag = `"mesh-${key}"`;
      res.setHeader('ETag', etag);
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Type', 'model/stl');
      if (req.headers['if-none-match'] === etag) return res.status(304).end();

      const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      if (acceptsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', fs.statSync(file).size);
        if (req.method === 'HEAD') return res.end();
        return pipeline(fs.createReadStream(file), res, () => {});
      }
      if (req.method === 'HEAD') return res.end();
      pipeline(fs.createReadStream(file), zlib.createGunzip(), res, () => {});
    } catch (err) {
      logger.warn('MeshPreview', `${path.basename(abs)}: ${err.message}, serving original`);
      next();
    }
  };
}

// Builds previews for ASCII STLs ahead of the first view (binary ones are
// cheap enough to build on demand) and drops cache entries whose source file
// changed or disappeared.
let warming = false;
async function warmMeshPreviews() {
  if (warming) return;
  warming = true;
  try {
    const { all } = require('../database');
    const rows = all("SELECT filename, library_path FROM files WHERE file_type = 'stl' AND file_size >= ? AND COALESCE(is_archive_entry, 0) = 0", [MIN_SIZE]);
    const live = new Set();
    let built = 0;
    for (const row of rows) {
      const abs = row.library_path || path.join(UPLOADS_DIR, row.filename);
      let stat;
      try { stat = fs.statSync(abs); } catch { continue; }
      if (!stat.isFile()) continue;
      const key = cacheKey(abs, stat);
      live.add(`${key}.stl.gz`);
      if (failed.has(key) || fs.existsSync(path.join(CACHE_DIR, `${key}.stl.gz`))) continue;
      try {
        if (isBinaryStl(abs, stat.size)) continue;
        await getPreview(abs, stat);
        built++;
      } catch (err) {
        failed.add(key);
        logger.warn('MeshPreview', `${path.basename(abs)}: ${err.message}`);
      }
    }
    let removed = 0;
    if (fs.existsSync(CACHE_DIR)) {
      for (const name of fs.readdirSync(CACHE_DIR)) {
        if (name.endsWith('.stl.gz') && !live.has(name)) {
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

module.exports = { meshPreviewMiddleware, getPreview, warmMeshPreviews };
