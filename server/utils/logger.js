const pino = require('pino');

const currentLevel = (process.env.LOG_LEVEL || 'info').toLowerCase();
const useJson = process.env.LOG_FORMAT === 'json' || process.env.NODE_ENV === 'production';

const pinoInstance = pino({
  level: ['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'].includes(currentLevel) ? currentLevel : 'info',
  base: { service: 'gyroidvault' },
  timestamp: pino.stdTimeFunctions.isoTime
});

function formatLegacy(level, tag, message, args) {
  const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
  const prefix = `[${now}] [${level.toUpperCase()}] [${tag}]`;
  return args && args.length > 0 ? [prefix, message, ...args] : [prefix, message];
}

function logWithLevel(level, tag, message, args) {
  if (useJson) {
    const meta = { tag };
    if (args && args.length > 0) {
      const err = args.find(a => a instanceof Error);
      if (err) meta.err = err;
      else meta.extra = args.length === 1 ? args[0] : args;
    }
    pinoInstance[level](meta, String(message ?? ''));
    return;
  }
  const fn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  fn(...formatLegacy(level, tag, message, args));
}

const logger = {
  debug(tag, message, ...args) {
    if (pinoInstance.isLevelEnabled('debug')) logWithLevel('debug', tag, message, args);
  },

  info(tag, message, ...args) {
    if (pinoInstance.isLevelEnabled('info')) logWithLevel('info', tag, message, args);
  },

  warn(tag, message, ...args) {
    if (pinoInstance.isLevelEnabled('warn')) logWithLevel('warn', tag, message, args);
  },

  error(tag, message, ...args) {
    if (pinoInstance.isLevelEnabled('error')) logWithLevel('error', tag, message, args);
  },

  requestLogger(req, res, next) {
    if (!req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
      return next();
    }

    const start = Date.now();
    const { method, originalUrl } = req;

    res.on('finish', () => {
      const duration = Date.now() - start;
      const status = res.statusCode;
      const msg = `${method} ${originalUrl} ${status} (${duration}ms)`;

      if (status >= 500) {
        logger.error('HTTP', msg);
      } else if (status >= 400) {
        logger.warn('HTTP', msg);
      } else {
        logger.info('HTTP', msg);
      }
    });

    next();
  }
};

module.exports = logger;
