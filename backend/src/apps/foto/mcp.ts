import type { McpTool } from '../../mcp/server.js';
import { FotoError, type FotoService } from './service.js';

/** Read-only MCP tools for Libeks Foto (status + CLIP search). Nothing here changes photos or albums. */
export const FOTO_INSTRUCTIONS =
  'Libeks Foto (photos backed up to the home PC, Immich): read-only. foto_status = PC on/off, photo count, last ' +
  'phone backup. foto_search = natural-language photo search (CLIP; English queries work best), only while the PC ' +
  'is on. You cannot delete, move or edit photos.';

export function fotoTools(foto: FotoService): McpTool[] {
  return [
    {
      name: 'foto_status',
      title: 'Photo backup status',
      description: 'Is the home PC (photo server) on, since when is it off, how many photos/videos, last phone backup, phones.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      run: async () => {
        const s = await foto.status();
        return { pc: s.pc, known: s.known, devices: s.devices, configured: s.configured };
      },
    },
    {
      name: 'foto_search',
      title: 'Search photos',
      description: 'Smart (CLIP) search over the photo library, e.g. "BMW engine bay", "receipt", "beach sunset". Returns file names, dates and places (no images).',
      inputSchema: {
        type: 'object',
        required: ['query'],
        additionalProperties: false,
        properties: {
          query: { type: 'string', description: 'What to look for (English works best).' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Default 20.' },
        },
      },
      run: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim().slice(0, 200) : '';
        if (!query) return { error: 'bad_query', message: 'query is required' };
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(50, Math.floor(args.limit))) : 20;
        try {
          return { results: await foto.search(query, limit) };
        } catch (err) {
          if (err instanceof FotoError) return { error: err.message, message: err.message === 'pc_offline' ? 'The PC is off; search works only while it is on.' : 'Libeks Foto is not set up.' };
          return { error: 'immich_failed', message: 'Immich did not answer.' };
        }
      },
    },
  ];
}
