const path = require('path');

const MODEL_TRIGGER_EXTENSIONS = ['.stl', '.gcode', '.bgcode', '.3mf', '.step', '.stp', '.f3d', '.scad', '.obj', '.zip', '.7z', '.rar'];
const DOCUMENT_EXTENSIONS = ['.pdf', '.txt', '.md'];
const VIDEO_EXTENSIONS = ['.mp4', '.webm'];
const SUPPORTED_EXTENSIONS = [...MODEL_TRIGGER_EXTENSIONS, ...DOCUMENT_EXTENSIONS, ...VIDEO_EXTENSIONS];
const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
const ALLOWED_EXTENSIONS = [
  '.stl', '.gcode', '.bgcode', '.3mf', '.obj', '.step', '.stp', '.f3d', '.scad',
  '.png', '.jpg', '.jpeg', '.gif', '.webp',
  ...VIDEO_EXTENSIONS,
  ...DOCUMENT_EXTENSIONS,
  '.zip'
];

const MIME_MAP = {
  '.stl': 'model/stl',
  '.3mf': 'model/3mf',
  '.obj': 'model/obj',
  '.step': 'model/step',
  '.stp': 'model/step',
  '.f3d': 'application/octet-stream',
  '.gcode': 'text/x-gcode',
  '.bgcode': 'application/octet-stream',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.md': 'text/markdown'
};

const TYPE_MAP = {
  '.stl': 'stl',
  '.gcode': 'gcode',
  '.bgcode': 'gcode',
  '.3mf': '3mf',
  '.obj': 'obj',
  '.step': 'step',
  '.stp': 'step',
  '.f3d': 'f3d',
  '.scad': 'scad',
  '.zip': 'zip',
  '.7z': 'zip',
  '.rar': 'zip',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.mp4': 'video',
  '.webm': 'video',
  '.pdf': 'document',
  '.txt': 'document',
  '.md': 'document'
};

function getFileType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return TYPE_MAP[ext] || 'other';
}

function getMimeType(filename) {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}

module.exports = {
  MODEL_TRIGGER_EXTENSIONS,
  DOCUMENT_EXTENSIONS,
  SUPPORTED_EXTENSIONS,
  IMAGE_EXTENSIONS,
  VIDEO_EXTENSIONS,
  ALLOWED_EXTENSIONS,
  MIME_MAP,
  getFileType,
  getMimeType
};
