
import type { MiddlewareHandler } from 'hono';
import type { RouteDefinition } from '../../types/route';

//------ MIDDLEWARES --------
import { requireScope } from '../../middleware/scopes';
import { timeoutLimiter } from '../../middleware/timeoutLimiter';
import { perKeyRateLimiter } from '../../middleware/perKeyLimiter';
//------ END MIDDLEWARES -----

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const route: RouteDefinition = {
  routeType: 'protected',
  method: 'get',
  
  middlewares: [
    perKeyRateLimiter(10),
    requireScope('mcp:read:tools'),
    timeoutLimiter(1),
  ] as MiddlewareHandler[],

  processor: async (_route, c) => {
    try {
      const isProduction = process.env.DEPLOY_ENV === 'production';

      const filePath = isProduction
        ? resolve(process.cwd(), 'dist/data/mcp/tools.json')
        : resolve(process.cwd(), 'data/mcp/tools.json');

      const fileContent = await readFile(filePath, 'utf-8');
      const tools = JSON.parse(fileContent);

      return c.json(tools, 200);

    } catch (error) {
      console.error('Failed to load MCP tools configuration:', error);

      return c.json(
        {
          error: 'Unable to load MCP tools configuration.',
        },
        500
      );
    }
  },
};

export default route;
