const rateLimit = require('express-rate-limit');
const { RATE_LIMIT_WINDOW_MS } = require('../config');

/**
 * In-memory store for IP addresses that have exceeded failed login thresholds
 */
const blockedIPsStore = new Map(); // ip -> { attempts, blockedAt, expiresAt }

// Periodically prune expired IP block entries to prevent unbounded memory growth
setInterval(() => {
  const now = Date.now();
  for (const [ip, info] of blockedIPsStore.entries()) {
    if (info.expiresAt && new Date(info.expiresAt).getTime() <= now) {
      blockedIPsStore.delete(ip);
    }
  }
}, 5 * 60 * 1000).unref();

function trackFailedLogin(ip) {
  if (!ip) return;
  const now = Date.now();
  const entry = blockedIPsStore.get(ip) || { attempts: 0, blockedAt: null, expiresAt: null };
  if (entry.expiresAt && new Date(entry.expiresAt).getTime() <= now) {
    entry.attempts = 0;
    entry.blockedAt = null;
    entry.expiresAt = null;
  }
  entry.attempts += 1;
  if (entry.attempts >= 5) {
    entry.blockedAt = new Date().toISOString();
    entry.expiresAt = new Date(now + 15 * 60 * 1000).toISOString();
  }
  blockedIPsStore.set(ip, entry);
}

function checkBlockedIP(req, res, next) {
  const ip = req.ip || req.connection?.remoteAddress;
  if (!ip) return next();
  const info = blockedIPsStore.get(ip);
  if (info && info.expiresAt) {
    if (new Date(info.expiresAt).getTime() > Date.now()) {
      return res.status(429).json({ error: 'IP temporarily blocked due to repeated failed login attempts' });
    }
    blockedIPsStore.delete(ip);
  }
  next();
}

function getBlockedIPs() {
  const now = Date.now();
  const list = [];
  for (const [ip, info] of blockedIPsStore.entries()) {
    if (info.expiresAt && new Date(info.expiresAt).getTime() > now) {
      list.push({ ip, attempts: info.attempts, blockedAt: info.blockedAt, expiresAt: info.expiresAt });
    }
  }
  return list;
}

function unblockIP(ip) {
  return blockedIPsStore.delete(ip);
}

const apiLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 1000,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later.' },
  validate: { xForwardedForHeader: false }
});

const authLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many authentication attempts, please try again after 15 minutes.' },
  validate: { xForwardedForHeader: false }
});

const heavyLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many resource-intensive requests, please try again later.' },
  validate: { xForwardedForHeader: false }
});

const loginLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 5,
  handler: (req, res) => {
    trackFailedLogin(req.ip || req.connection.remoteAddress);
    res.status(429).json({ error: 'Too many login attempts from this IP, please try again after 15 minutes' });
  },
  validate: { xForwardedForHeader: false }
});

module.exports = {
  apiLimiter,
  authLimiter,
  heavyLimiter,
  loginLimiter,
  trackFailedLogin,
  checkBlockedIP,
  getBlockedIPs,
  unblockIP
};
