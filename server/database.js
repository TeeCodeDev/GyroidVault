const initSqlJs = require('sql.js');
const path = require('path');
const fs = require('fs');

const { DATA_DIR, DB_PATH, UPLOADS_DIR, DB_DEBOUNCE_MS, DB_AUTOSAVE_INTERVAL_MS } = require('./config');
const logger = require('./utils/logger');

// Ensure directories exist
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

let db = null;

// Save database to disk periodically and on changes
let saveTimeout = null;
let isSaving = false;

function saveDb(sync = false) {
  if (!db) return;
  const tmpPath = `${DB_PATH}.tmp`;

  if (sync) {
    try {
      const data = db.export();
      db.run('PRAGMA foreign_keys = ON');
      fs.writeFileSync(tmpPath, Buffer.from(data));
      fs.renameSync(tmpPath, DB_PATH);
      logger.info('Database', 'Database written atomically (sync/shutdown).');
    } catch (err) {
      logger.error('Database', 'CRITICAL: Failed to write database synchronously:', err);
    }
    return;
  }

  // Debounce regular saves
  if (saveTimeout) clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    if (isSaving) {
      saveDb(); // Retry later if already saving
      return;
    }
    isSaving = true;
    try {
      const data = db.export();
      db.run('PRAGMA foreign_keys = ON');
      fs.promises.writeFile(tmpPath, Buffer.from(data))
        .then(() => fs.promises.rename(tmpPath, DB_PATH))
        .catch((err) => {
          logger.error('Database', 'CRITICAL: Failed to write database atomically:', err);
        })
        .finally(() => {
          isSaving = false;
        });
    } catch (err) {
      isSaving = false;
      logger.error('Database', 'CRITICAL: Failed to export database:', err);
    }
  }, DB_DEBOUNCE_MS);
}

async function initDatabase() {
  const SQL = await initSqlJs();

  // Load existing database or create new one
  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  // Enable foreign keys
  db.run('PRAGMA foreign_keys = ON');

  // ─── Schema ──────────────────────────────────────────────────────────
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      role TEXT DEFAULT 'user',
      preferred_slicer TEXT,
      password_reset_token TEXT,
      password_reset_expires DATETIME,
      oidc_sub TEXT,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS user_invites (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      thumbnail TEXT,
      user_id INTEGER,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS project_models (
      project_id INTEGER NOT NULL,
      model_id INTEGER NOT NULL,
      PRIMARY KEY (project_id, model_id),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS shares (
      id TEXT PRIMARY KEY, -- Unique slug/token
      model_id INTEGER NOT NULL,
      expires_at DATETIME,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      color TEXT DEFAULT '#8b5cf6',
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      is_preset INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS models (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      print_tips TEXT DEFAULT '',
      source_url TEXT DEFAULT '',
      category_id INTEGER,
      thumbnail TEXT,
      library_path TEXT UNIQUE, -- Path to the model directory
      custom_meta TEXT DEFAULT '{}',
      user_id INTEGER,
      created_at DATETIME DEFAULT (datetime('now')),
      updated_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS model_tags (
      model_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (model_id, tag_id),
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_id INTEGER NOT NULL,
      filename TEXT NOT NULL,
      original_name TEXT NOT NULL,
      file_type TEXT NOT NULL,
      file_size INTEGER DEFAULT 0,
      metadata TEXT,
      library_path TEXT UNIQUE, -- Path to the original file
      user_id INTEGER,
      thumbnail TEXT,
      uploaded_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS print_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      model_id INTEGER NOT NULL,
      printed_at DATETIME DEFAULT (datetime('now')),
      material_id INTEGER,
      user_id INTEGER,
      successful INTEGER DEFAULT 1,
      notes TEXT DEFAULT '',
      FOREIGN KEY (model_id) REFERENCES models(id) ON DELETE CASCADE,
      FOREIGN KEY (material_id) REFERENCES materials(id) ON DELETE SET NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
    )
  `);
  
  db.run(`
    CREATE TABLE IF NOT EXISTS system_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      level TEXT DEFAULT 'info',
      message TEXT NOT NULL,
      created_at DATETIME DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT 'API Key',
      jti TEXT NOT NULL UNIQUE,
      expires_at DATETIME,
      revoked_at DATETIME,
      created_at DATETIME DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
  `);
  db.run('CREATE INDEX IF NOT EXISTS idx_api_keys_jti ON api_keys(jti)');

  // Migration: Ensure user_id columns exist
  try {
    const mCols = all("PRAGMA table_info(models)");
    if (!mCols.some(c => c.name === 'user_id')) {
      db.run('ALTER TABLE models ADD COLUMN user_id INTEGER');
    }
    const fCols = all("PRAGMA table_info(files)");
    if (!fCols.some(c => c.name === 'user_id')) {
      db.run('ALTER TABLE files ADD COLUMN user_id INTEGER');
    }
    if (!fCols.some(c => c.name === 'thumbnail')) {
      db.run('ALTER TABLE files ADD COLUMN thumbnail TEXT');
    }
    const pCols = all("PRAGMA table_info(print_history)");
    const prjCols = all("PRAGMA table_info(projects)");
    if (!prjCols.some(c => c.name === 'visibility')) {
      db.run("ALTER TABLE projects ADD COLUMN visibility TEXT DEFAULT 'public'");
    }
    if (!pCols.some(c => c.name === 'user_id')) {
      db.run('ALTER TABLE print_history ADD COLUMN user_id INTEGER');
    }
    const uCols = all("PRAGMA table_info(users)");
    if (!uCols.some(c => c.name === 'email')) db.run('ALTER TABLE users ADD COLUMN email TEXT');
    if (!uCols.some(c => c.name === 'password_reset_token')) db.run('ALTER TABLE users ADD COLUMN password_reset_token TEXT');
    if (!uCols.some(c => c.name === 'password_reset_expires')) db.run('ALTER TABLE users ADD COLUMN password_reset_expires DATETIME');
    if (!uCols.some(c => c.name === 'preferred_slicer')) db.run('ALTER TABLE users ADD COLUMN preferred_slicer TEXT');
    if (!uCols.some(c => c.name === 'oidc_sub')) db.run('ALTER TABLE users ADD COLUMN oidc_sub TEXT');
    db.run('CREATE INDEX IF NOT EXISTS idx_users_oidc_sub ON users(oidc_sub)');
    
    // Auto-migrate the very first user (id 1) to admin to prevent lockout when roles are enforced
    db.run("UPDATE users SET role = 'admin' WHERE id = 1 AND role != 'admin'");
    
    if (!mCols.some(c => c.name === 'parent_id')) db.run('ALTER TABLE models ADD COLUMN parent_id INTEGER');
    if (!mCols.some(c => c.name === 'source_url')) db.run('ALTER TABLE models ADD COLUMN source_url TEXT');
    if (!mCols.some(c => c.name === 'preview_file_id')) db.run('ALTER TABLE models ADD COLUMN preview_file_id INTEGER');
  } catch (e) { console.error('User migration failed:', e); }

  // Ensure metadata and library_path columns exist for existing databases
  try {
    const fCols2 = all("PRAGMA table_info(files)");
    if (!fCols2.some(c => c.name === 'metadata')) {
      db.run('ALTER TABLE files ADD COLUMN metadata TEXT');
    }
    if (!fCols2.some(c => c.name === 'library_path')) {
      db.run('ALTER TABLE files ADD COLUMN library_path TEXT');
      db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_files_library_path ON files(library_path)');
    }
    if (!fCols2.some(c => c.name === 'is_archive_entry')) {
      db.run('ALTER TABLE files ADD COLUMN is_archive_entry INTEGER DEFAULT 0');
    }
    if (!fCols2.some(c => c.name === 'archive_entry_path')) {
      db.run('ALTER TABLE files ADD COLUMN archive_entry_path TEXT');
    }
    if (!fCols2.some(c => c.name === 'print_status')) {
      db.run("ALTER TABLE files ADD COLUMN print_status TEXT DEFAULT 'pending'");
    }

    const prjCols2 = all("PRAGMA table_info(projects)");
    if (!prjCols2.some(c => c.name === 'is_smart')) {
      db.run('ALTER TABLE projects ADD COLUMN is_smart INTEGER DEFAULT 0');
    }
    if (!prjCols2.some(c => c.name === 'smart_query')) {
      db.run('ALTER TABLE projects ADD COLUMN smart_query TEXT');
    }

    const mCols2 = all("PRAGMA table_info(models)");
    if (!mCols2.some(c => c.name === 'library_path')) {
      db.run('ALTER TABLE models ADD COLUMN library_path TEXT');
      db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_models_library_path ON models(library_path)');
    }
    if (!mCols2.some(c => c.name === 'custom_meta')) {
      db.run('ALTER TABLE models ADD COLUMN custom_meta TEXT DEFAULT "{}"');
    }
    if (!mCols2.some(c => c.name === 'preview_file_id')) {
      db.run('ALTER TABLE models ADD COLUMN preview_file_id INTEGER');
    }

    // High-performance composite and foreign key indexes for scaling to 1M+ files
    db.run('CREATE INDEX IF NOT EXISTS idx_files_model_id ON files(model_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_files_file_type ON files(file_type)');
    db.run('CREATE INDEX IF NOT EXISTS idx_model_tags_model_id ON model_tags(model_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_project_models_model_id ON project_models(model_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_project_models_project_id ON project_models(project_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_print_history_model_id ON print_history(model_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_category_id ON models(category_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_user_id ON models(user_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_parent_id ON models(parent_id)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_updated_at ON models(updated_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_created_at ON models(created_at)');
    db.run('CREATE INDEX IF NOT EXISTS idx_files_library_path ON files(library_path)');
    db.run('CREATE INDEX IF NOT EXISTS idx_files_file_size ON files(file_size)');
    db.run('CREATE INDEX IF NOT EXISTS idx_files_thumbnail ON files(thumbnail)');
    db.run('CREATE INDEX IF NOT EXISTS idx_models_name ON models(name)');

    // Self-heal any orphaned rows created when sql.js db.export() reset PRAGMA foreign_keys (#74)
    db.run('DELETE FROM files WHERE model_id NOT IN (SELECT id FROM models)');
    db.run('DELETE FROM model_tags WHERE model_id NOT IN (SELECT id FROM models) OR tag_id NOT IN (SELECT id FROM tags)');
    db.run('DELETE FROM project_models WHERE model_id NOT IN (SELECT id FROM models) OR project_id NOT IN (SELECT id FROM projects)');
    db.run('DELETE FROM print_history WHERE model_id NOT IN (SELECT id FROM models)');
    db.run('DELETE FROM shares WHERE model_id NOT IN (SELECT id FROM models)');
  } catch (e) { console.error('Migration failed:', e); }

  // ─── Seed Data (One-time only on initial setup) ───────────────────────
  const seeded = get("SELECT value FROM system_settings WHERE key = 'seeded_defaults'");
  if (!seeded) {
    const existingCats = all("SELECT id FROM categories");
    const existingMats = all("SELECT id FROM materials");
    
    if (existingCats.length === 0 && existingMats.length === 0) {
      const seedMaterials = [
        { name: 'PLA', is_preset: 1 },
        { name: 'PETG', is_preset: 1 },
        { name: 'ABS', is_preset: 1 },
        { name: 'ASA', is_preset: 1 },
        { name: 'TPU', is_preset: 1 },
      ];

      const seedCategories = [
        { name: 'Functional', color: '#00d4ff' },
        { name: 'Decorative', color: '#8b5cf6' },
        { name: 'Mechanical', color: '#f59e0b' },
        { name: 'Figurines', color: '#ec4899' },
        { name: 'Tools', color: '#10b981' },
        { name: 'Other', color: '#64748b' },
      ];

      for (const m of seedMaterials) {
        db.run('INSERT OR IGNORE INTO materials (name, is_preset) VALUES (?, ?)', [m.name, m.is_preset]);
      }
      for (const c of seedCategories) {
        db.run('INSERT OR IGNORE INTO categories (name, color) VALUES (?, ?)', [c.name, c.color]);
      }
    }
    db.run("INSERT OR REPLACE INTO system_settings (key, value) VALUES ('seeded_defaults', 'true')");
    db.run("INSERT OR IGNORE INTO system_settings (key, value) VALUES ('scan_grouping_mode', 'folder')");
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at DATETIME DEFAULT (datetime('now'))
    )
  `);
  db.run("INSERT OR IGNORE INTO schema_migrations (id) VALUES ('2026_12_initial_schema')");

  saveDb();
  logger.info('Database', 'Database initialized');

  // Auto-save periodically (unref so it does not keep test/CLI processes alive)
  setInterval(saveDb, DB_AUTOSAVE_INTERVAL_MS).unref();

  return db;
}

// ─── Helper functions to wrap sql.js API ─────────────────────────────────

function getDb() {
  if (!db) throw new Error('Database not initialized');
  return db;
}

function all(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const results = [];
  while (stmt.step()) {
    results.push(stmt.getAsObject());
  }
  stmt.free();
  return results;
}

function get(sql, params = []) {
  const results = all(sql, params);
  return results[0] || null;
}

function run(sql, params = [], skipSave = false) {
  db.run(sql, params);
  const lastIdResult = all('SELECT last_insert_rowid() as id');
  const lastId = lastIdResult[0]?.id || 0;
  const changes = db.getRowsModified();
  if (!skipSave) {
    saveDb();
  }
  return { lastId, changes };
}

module.exports = { initDatabase, getDb, all, get, run, saveDb, UPLOADS_DIR, DATA_DIR };
