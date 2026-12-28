const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { get, all } = require('../database');
const { LIBRARY_PATH, UPLOADS_DIR } = require('../config');
const { validatePathConfinement } = require('../middleware/security');
const { getZipEntryBuffer } = require('../utils/modelHelpers');

/**
 * Verifies either a valid share link or private-collection access for a file record.
 * Returns `{ allowed: true }` or `{ allowed: false, status, error }`.
 */
function checkFileAccess(file, shareSlug, user) {
  if (shareSlug) {
    const share = get("SELECT * FROM shares WHERE id=? AND (expires_at IS NULL OR expires_at > datetime('now'))", [shareSlug]);
    if (!share || file.model_id !== share.model_id) {
      return { allowed: false, status: 403, error: 'Invalid or expired share link' };
    }
    return { allowed: true };
  }

  const privateProjects = all(
    'SELECT p.user_id FROM projects p JOIN project_models pm ON p.id=pm.project_id WHERE pm.model_id=? AND p.visibility="private"',
    [file.model_id]
  );
  if (privateProjects.length > 0) {
    const publicProjects = all(
      'SELECT p.id FROM projects p JOIN project_models pm ON p.id=pm.project_id WHERE pm.model_id=? AND p.visibility="public"',
      [file.model_id]
    );
    if (publicProjects.length === 0) {
      const model = get('SELECT user_id FROM models WHERE id=?', [file.model_id]);
      if (!user || (user.role !== 'admin' && (!model || model.user_id !== user.id) && !privateProjects.some(p => p.user_id === user.id))) {
        return { allowed: false, status: 403, error: 'Access denied to private file' };
      }
    }
  }
  return { allowed: true };
}

/**
 * Resolves the archive of a virtual entry (`zipPath::entryPath`) with strict path confinement.
 */
function resolveArchivePath(file) {
  const zipPath = file.library_path.split('::')[0];
  const confinedZip = validatePathConfinement(LIBRARY_PATH, path.relative(LIBRARY_PATH, zipPath));
  return confinedZip && fs.existsSync(confinedZip) ? confinedZip : null;
}

/**
 * Extracts a virtual archive entry (`zipPath::entryPath`) with strict path confinement.
 */
function readArchiveFileBuffer(file) {
  if (!file.is_archive_entry || !file.library_path || !file.library_path.includes('::')) {
    return null;
  }
  const confinedZip = resolveArchivePath(file);
  if (!confinedZip) {
    return { errorStatus: 404, error: 'Archive file not found' };
  }
  const zip = new AdmZip(confinedZip);
  const entry = zip.getEntry(file.library_path.split('::')[1]);
  if (!entry) {
    return { errorStatus: 404, error: 'File not found in archive' };
  }
  return { buffer: getZipEntryBuffer(entry) };
}

/**
 * Resolves a physical file path on disk with strict path confinement.
 */
function resolvePhysicalFilePath(file) {
  if (file.library_path && fs.existsSync(file.library_path)) {
    const confined = validatePathConfinement(LIBRARY_PATH, path.relative(LIBRARY_PATH, file.library_path));
    if (!confined) return { errorStatus: 403, error: 'Access denied' };
    return { filePath: confined };
  }
  const uploadPath = path.join(UPLOADS_DIR, file.filename);
  if (fs.existsSync(uploadPath)) {
    const confined = validatePathConfinement(UPLOADS_DIR, path.relative(UPLOADS_DIR, uploadPath));
    if (!confined) return { errorStatus: 403, error: 'Access denied' };
    return { filePath: confined };
  }
  return { errorStatus: 404, error: 'File not found on disk' };
}

module.exports = {
  checkFileAccess,
  resolveArchivePath,
  readArchiveFileBuffer,
  resolvePhysicalFilePath
};
