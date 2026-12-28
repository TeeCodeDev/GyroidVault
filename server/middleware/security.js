const path = require('path');

/**
 * Validates that resolving `relativePath` against `baseDir` stays strictly within `baseDir`.
 * Prevents Directory Traversal attacks (CWE-22 / CWE-23).
 * Returns the canonical absolute path if valid, or null if traversal is detected.
 */
function validatePathConfinement(baseDir, relativePath) {
  if (!baseDir) return null;
  const resolvedBase = path.resolve(baseDir);
  if (!relativePath) return resolvedBase;

  // Resolve target path
  const resolvedTarget = path.resolve(resolvedBase, relativePath);

  // Ensure target path is within base directory (or equal to it)
  if (resolvedTarget === resolvedBase || resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return resolvedTarget;
  }
  return null;
}

/**
 * Safely parses and clamps an integer. Prevents SQL injection and integer overflow.
 */
function safeInt(val, defaultValue = 0, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER) {
  const parsed = parseInt(val, 10);
  if (isNaN(parsed)) return defaultValue;
  return Math.min(Math.max(parsed, min), max);
}

/**
 * Validates and sanitizes URLs to prevent XSS via javascript: or data: pseudo-protocols.
 * Only allows http:, https:, and mailto:.
 */
function safeUrl(urlString) {
  if (!urlString || typeof urlString !== 'string') return '';
  const trimmed = urlString.trim();
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
      return trimmed;
    }
  } catch (e) {
    // Relative URLs or malformed
    if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('\\')) {
      return trimmed;
    }
  }
  return '';
}

/**
 * Escapes characters for HTML context.
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Validates an external URL against SSRF risks.
 * Blocks non-HTTP(S) schemes, credentials in URLs, and cloud metadata / link-local hosts.
 * When `allowPrivateNetwork` is false, also blocks loopback and RFC1918 private IPs.
 */
function validateExternalUrl(urlString, { allowPrivateNetwork = false } = {}) {
  if (!urlString || typeof urlString !== 'string') return null;
  let parsed;
  try {
    parsed = new URL(urlString.trim());
  } catch {
    return null;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return null;
  if (parsed.username || parsed.password) return null;

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return null;

  // Always block cloud metadata & link-local (169.254.0.0/16, fe80::/10)
  if (
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host.startsWith('169.254.') ||
    host.startsWith('fe80:') ||
    host === '0.0.0.0'
  ) {
    return null;
  }

  if (!allowPrivateNetwork) {
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '::1' ||
      host.startsWith('127.') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host.startsWith('fc') ||
      host.startsWith('fd')
    ) {
      return null;
    }
  }

  return parsed.toString().replace(/\/+$/, '');
}

module.exports = {
  validatePathConfinement,
  safeInt,
  safeUrl,
  escapeHtml,
  validateExternalUrl
};
