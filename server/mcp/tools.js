const TOOLS = [
  {
    name: 'search_models',
    description: 'Search and filter 3D models in the GyroidVault library by query, tag, category, or format.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search term for model name or description' },
        category: { type: 'string', description: 'Filter by category name' },
        tag: { type: 'string', description: 'Filter by tag name' },
        format: { type: 'string', description: 'Filter by 3D file format (stl, 3mf, step, gcode, obj)' },
        limit: { type: 'number', description: 'Maximum number of models to return (default 10, max 50)' }
      }
    }
  },
  {
    name: 'get_model_details',
    description: 'Retrieve full details of a specific 3D model including all parts, dimensions, print tips, print history, and tags.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: { type: 'number', description: 'The numeric ID of the model' }
      },
      required: ['model_id']
    }
  },
  {
    name: 'list_collections',
    description: 'List all curated collections and multi-part project folders with model counts.',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_collection',
    description: 'Get all 3D models contained within a specific collection.',
    inputSchema: {
      type: 'object',
      properties: {
        collection_id: { type: 'number', description: 'The numeric ID of the collection' }
      },
      required: ['collection_id']
    }
  },
  {
    name: 'get_slicer_link',
    description: 'Generate a direct protocol deep-link to open a 3D model file directly in a slicer (OrcaSlicer, Bambu Studio, Creality Print, Cura).',
    inputSchema: {
      type: 'object',
      properties: {
        file_id: { type: 'number', description: 'The numeric ID of the 3D file' },
        slicer: {
          type: 'string',
          enum: ['orcaslicer', 'bambustudio', 'crealityprint', 'cura'],
          description: 'Target slicer software (default: orcaslicer)'
        }
      },
      required: ['file_id']
    }
  },
  {
    name: 'update_model',
    description: 'Update a model title, recommended print tips/settings, or tags.',
    inputSchema: {
      type: 'object',
      properties: {
        model_id: { type: 'number', description: 'The numeric ID of the model' },
        name: { type: 'string', description: 'New model title' },
        print_tips: { type: 'string', description: 'Recommended slicer/print settings, supports needed, etc.' },
        tags: { type: 'array', items: { type: 'string' }, description: 'List of tag names to assign to the model' }
      },
      required: ['model_id']
    }
  }
];

module.exports = { TOOLS };
