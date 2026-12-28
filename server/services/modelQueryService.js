const { get, all } = require('../database');
const { DEFAULT_PAGE_LIMIT } = require('../config');
const { getFileUrl, getThumbUrl } = require('../utils/modelHelpers');

/**
 * Queries and hydrates paginated models with tags, projects, file stats, and preview URLs.
 */
function listModels(queryParams, user) {
  const {
    search, category, tag, format, user: filterUser, printed,
    sort = 'updated', order, project_id, page = 1, limit = DEFAULT_PAGE_LIMIT
  } = queryParams;

  const needsFileCountSort = sort === 'files';
  const needsPrintCountSort = sort === 'prints';

  let query = `SELECT m.*, c.name as category_name, c.color as category_color, u.username as uploader_name,
    (SELECT id FROM models WHERE parent_id=m.id ORDER BY created_at DESC, id DESC LIMIT 1) as latest_version_id,
    (SELECT COUNT(*) FROM models WHERE parent_id=m.id) as version_count
    ${needsFileCountSort ? ',(SELECT COUNT(*) FROM files WHERE model_id=m.id) as file_count' : ''}
    ${needsPrintCountSort ? ',(SELECT COUNT(*) FROM print_history WHERE model_id=m.id) as print_count' : ''}
    FROM models m
    LEFT JOIN categories c ON m.category_id=c.id
    LEFT JOIN users u ON m.user_id=u.id`;

  const conds = [];
  const params = [];

  if (!project_id) {
    conds.push('m.parent_id IS NULL');
  }

  if (search) {
    const tokenRegex = /(?:^|\s)([-+]?[a-zA-Z_]+):(?:"([^"]+)"|'([^']+)'|(\S+))/g;
    let match;
    const includeTags = [];
    const excludeTags = [];
    const searchCats = [];
    const searchFormats = [];
    const searchUsers = [];

    while ((match = tokenRegex.exec(search)) !== null) {
      const key = match[1].toLowerCase();
      const val = (match[2] !== undefined ? match[2] : match[3] !== undefined ? match[3] : match[4] || '').trim();
      if (!val) continue;

      if (key === 'tag') includeTags.push(val);
      else if (key === '-tag' || key === '!tag') excludeTags.push(val);
      else if (key === 'cat' || key === 'category') searchCats.push(val);
      else if (key === 'format' || key === 'ext') searchFormats.push(val.toLowerCase().replace(/^\./, ''));
      else if (['user', 'creator', 'author', 'uploader'].includes(key)) searchUsers.push(val);
    }

    includeTags.forEach(t => {
      conds.push('m.id IN (SELECT mt.model_id FROM model_tags mt JOIN tags t ON mt.tag_id = t.id WHERE t.name LIKE ?)');
      params.push(`%${t}%`);
    });
    excludeTags.forEach(t => {
      conds.push('m.id NOT IN (SELECT mt.model_id FROM model_tags mt JOIN tags t ON mt.tag_id = t.id WHERE t.name LIKE ?)');
      params.push(`%${t}%`);
    });
    searchCats.forEach(c => {
      conds.push('m.category_id IN (SELECT id FROM categories WHERE name LIKE ?)');
      params.push(`%${c}%`);
    });
    searchFormats.forEach(f => {
      conds.push('m.id IN (SELECT DISTINCT model_id FROM files WHERE file_type = ?)');
      params.push(f);
    });
    searchUsers.forEach(u => {
      conds.push('m.user_id IN (SELECT id FROM users WHERE username LIKE ?)');
      params.push(`%${u}%`);
    });

    const freeText = search.replace(/(?:^|\s)([-+]?[a-zA-Z_]+):(?:"([^"]+)"|'([^']+)'|(\S+))/g, ' ').replace(/\s+/g, ' ').trim();
    if (freeText) {
      const s = `%${freeText}%`;
      conds.push(`(
        m.name LIKE ?
        OR m.description LIKE ?
        OR m.category_id IN (SELECT id FROM categories WHERE name LIKE ?)
        OR m.id IN (SELECT mt.model_id FROM model_tags mt JOIN tags t ON mt.tag_id = t.id WHERE t.name LIKE ?)
        OR m.id IN (SELECT pm.model_id FROM project_models pm JOIN projects p ON pm.project_id = p.id WHERE p.name LIKE ?)
      )`);
      params.push(s, s, s, s, s);
    }
  }

  if (category) {
    if (category === 'uncategorized' || category === 'none') {
      conds.push('m.category_id IS NULL');
    } else {
      conds.push('m.category_id=?');
      params.push(Number(category));
    }
  }
  if (tag) {
    if (tag === 'untagged' || tag === 'none') {
      conds.push('m.id NOT IN (SELECT model_id FROM model_tags)');
    } else {
      conds.push('m.id IN (SELECT model_id FROM model_tags WHERE tag_id=?)');
      params.push(Number(tag));
    }
  }
  if (format && format !== 'all') {
    conds.push('m.id IN (SELECT DISTINCT model_id FROM files WHERE file_type=?)');
    params.push(format.toLowerCase());
  }
  if (filterUser) {
    conds.push('m.user_id=?');
    params.push(Number(filterUser));
  }
  if (printed === 'true') conds.push('m.id IN (SELECT DISTINCT model_id FROM print_history)');
  else if (printed === 'false') conds.push('m.id NOT IN (SELECT DISTINCT model_id FROM print_history)');
  if (project_id) {
    conds.push('m.id IN (SELECT model_id FROM project_models WHERE project_id=?)');
    params.push(Number(project_id));
  }

  if (!user || user.role !== 'admin') {
    if (user) {
      conds.push(`(
        m.user_id = ?
        OR EXISTS (SELECT 1 FROM project_models pm JOIN projects p ON p.id=pm.project_id WHERE pm.model_id=m.id AND p.visibility='public')
        OR NOT EXISTS (SELECT 1 FROM project_models pm JOIN projects p ON p.id=pm.project_id WHERE pm.model_id=m.id AND p.visibility='private')
        OR EXISTS (SELECT 1 FROM project_models pm JOIN projects p ON p.id=pm.project_id WHERE pm.model_id=m.id AND p.visibility='private' AND p.user_id=?)
      )`);
      params.push(user.id, user.id);
    } else {
      conds.push(`(
        EXISTS (SELECT 1 FROM project_models pm JOIN projects p ON p.id=pm.project_id WHERE pm.model_id=m.id AND p.visibility='public')
        OR NOT EXISTS (SELECT 1 FROM project_models pm JOIN projects p ON p.id=pm.project_id WHERE pm.model_id=m.id AND p.visibility='private')
      )`);
    }
  }

  let countQuery = 'SELECT COUNT(m.id) as total FROM models m';
  if (conds.length) {
    const whereClause = ' WHERE ' + conds.join(' AND ');
    query += whereClause;
    countQuery += whereClause;
  }

  const totalItems = get(countQuery, params).total;
  const parsedLimit = Number(limit) || DEFAULT_PAGE_LIMIT;
  const parsedPage = Math.max(1, Number(page) || 1);
  const totalPages = Math.ceil(totalItems / parsedLimit);
  const offset = (parsedPage - 1) * parsedLimit;

  const sortMap = { name: 'm.name', created: 'm.created_at', updated: 'm.updated_at', prints: 'print_count', files: 'file_count' };
  const sqlOrder = order ? (order === 'asc' ? 'ASC' : 'DESC') : (sort === 'name' ? 'ASC' : 'DESC');
  query += ` ORDER BY ${sortMap[sort] || 'm.updated_at'} ${sqlOrder} LIMIT ? OFFSET ?`;
  params.push(parsedLimit, offset);

  const rawModels = all(query, params);
  const modelIds = rawModels.map(m => m.id);

  const tagsByModel = {};
  const projectsByModel = {};
  const fileStatsByModel = {};
  const printCountByModel = {};
  const stlByModel = {};
  const mfByModel = {};
  const previewFileById = {};

  if (modelIds.length) {
    const placeholders = modelIds.map(() => '?').join(',');
    all(`SELECT mt.model_id, t.id, t.name FROM tags t JOIN model_tags mt ON mt.tag_id=t.id WHERE mt.model_id IN (${placeholders})`, modelIds)
      .forEach(t => {
        if (!tagsByModel[t.model_id]) tagsByModel[t.model_id] = [];
        tagsByModel[t.model_id].push({ id: t.id, name: t.name });
      });

    all(`SELECT pm.model_id, p.id, p.name, p.visibility FROM projects p JOIN project_models pm ON pm.project_id=p.id WHERE pm.model_id IN (${placeholders})`, modelIds)
      .forEach(p => {
        if (!projectsByModel[p.model_id]) projectsByModel[p.model_id] = [];
        projectsByModel[p.model_id].push({ id: p.id, name: p.name, visibility: p.visibility });
      });

    all(`SELECT model_id, COUNT(*) as file_count, GROUP_CONCAT(DISTINCT file_type) as file_types,
      SUM(CASE WHEN file_type IN ('stl','3mf','step','gcode','obj') THEN 1 ELSE 0 END) as total_parts,
      SUM(CASE WHEN file_type IN ('stl','3mf','step','gcode','obj') AND print_status = 'printed' THEN 1 ELSE 0 END) as printed_parts
      FROM files WHERE model_id IN (${placeholders}) GROUP BY model_id`, modelIds)
      .forEach(r => { fileStatsByModel[r.model_id] = r; });

    all(`SELECT model_id, COUNT(*) as print_count FROM print_history WHERE model_id IN (${placeholders}) GROUP BY model_id`, modelIds)
      .forEach(r => { printCountByModel[r.model_id] = r.print_count; });

    all(`SELECT id, model_id, filename, library_path, file_type, uploaded_at FROM files WHERE model_id IN (${placeholders}) AND file_type IN ('stl','3mf') ORDER BY uploaded_at DESC`, modelIds)
      .forEach(f => {
        if (f.file_type === 'stl' && !stlByModel[f.model_id]) stlByModel[f.model_id] = f;
        if (f.file_type === '3mf' && !mfByModel[f.model_id]) mfByModel[f.model_id] = f;
        previewFileById[f.id] = f;
      });

    const previewIds = [...new Set(rawModels.map(m => m.preview_file_id).filter(id => id != null && !previewFileById[id]))];
    if (previewIds.length) {
      const pPlaceholders = previewIds.map(() => '?').join(',');
      all(`SELECT id, filename, library_path, file_type FROM files WHERE id IN (${pPlaceholders}) AND file_type IN ('stl','3mf')`, previewIds)
        .forEach(f => { previewFileById[f.id] = f; });
    }
  }

  const models = rawModels.map(m => {
    const preview = m.preview_file_id != null ? previewFileById[m.preview_file_id] : null;
    const stlFallback = stlByModel[m.id];
    const stl_file_name = preview ? preview.filename : (stlFallback ? stlFallback.filename : null);
    const stl_file_libpath = preview ? preview.library_path : (stlFallback ? stlFallback.library_path : null);
    const mfEntry = mfByModel[m.id];

    let stl_url = null;
    if (stl_file_name) stl_url = getFileUrl({ filename: stl_file_name, library_path: stl_file_libpath });
    else if (mfEntry) stl_url = getFileUrl({ filename: mfEntry.filename, library_path: mfEntry.library_path });

    const fstats = fileStatsByModel[m.id];
    const print_count = printCountByModel[m.id] || 0;

    return {
      ...m,
      thumbnail: getThumbUrl(m.thumbnail, m.library_path),
      stl_file: stl_url,
      file_count: fstats ? fstats.file_count : 0,
      total_parts: fstats ? (fstats.total_parts || 0) : 0,
      printed_parts: fstats ? (fstats.printed_parts || 0) : 0,
      file_types: fstats && fstats.file_types ? [...new Set(fstats.file_types.split(','))] : [],
      print_count,
      tags: tagsByModel[m.id] || [],
      projects: projectsByModel[m.id] || [],
      has_printed: print_count > 0
    };
  });

  const totalSizeObj = get('SELECT SUM(file_size) as total_bytes FROM files');
  return {
    models,
    totalItems,
    totalPages,
    currentPage: parsedPage,
    limit: parsedLimit,
    totalStorageBytes: totalSizeObj?.total_bytes || 0
  };
}

module.exports = { listModels };
