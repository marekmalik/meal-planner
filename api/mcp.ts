import { createDeps } from '../src/deps.js';
import type { Deps } from '../src/ops/types.js';
import { createMcpEndpoint } from '../src/mcp/server.js';

let deps: Deps | null = null;
function memoizedDeps(): Deps {
  deps ??= createDeps();
  return deps;
}

const endpoint = createMcpEndpoint(memoizedDeps);

export { endpoint as GET, endpoint as POST, endpoint as DELETE };
