const { z } = require('zod');

/**
 * Validates `req.body` against a Zod schema at the HTTP boundary.
 * Returns 400 with the first validation issue message on failure.
 */
function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const first = result.error.issues[0];
      const pathStr = first?.path?.length ? `${first.path.join('.')}: ` : '';
      return res.status(400).json({ error: `${pathStr}${first?.message || 'Invalid request body'}` });
    }
    req.body = result.data;
    next();
  };
}

const schemas = {
  login: z.object({
    username: z.string().trim().min(1, 'Missing credentials'),
    password: z.string().min(1, 'Missing credentials')
  }),
  register: z.object({
    username: z.string().trim().min(1, 'Missing fields').max(64),
    email: z.string().trim().email('Invalid email address'),
    password: z.string().min(8, 'Password must be at least 8 characters long and contain both letters and numbers'),
    invite_token: z.string().nullable().optional()
  }),
  createProject: z.object({
    name: z.string().trim().min(1, 'Name is required').max(200),
    description: z.string().optional().default(''),
    visibility: z.enum(['public', 'private']).optional().default('public'),
    is_smart: z.boolean().optional(),
    smart_query: z.string().optional().nullable()
  }),
  createShare: z.object({
    model_id: z.union([z.number(), z.string()]),
    expires_days: z.union([z.number(), z.string(), z.null()]).optional()
  })
};

module.exports = {
  z,
  validateBody,
  schemas
};
