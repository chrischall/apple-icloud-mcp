import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// Coverage-enforced: `npm run test:coverage` (wired into CI) fails the build
// on any regression below 100% of src/** (minus src/index.ts, the stdio entry
// point). Genuinely-unreachable defensive branches are excluded inline with
// `/* v8 ignore next */`. The bare `npm test` stays coverage-free.
//
// The fleet preset already excludes `**/.claude/**` (agent worktrees);
// `**/worktrees/**` also skips a manual `git worktree add` into the tree, whose
// copies would run against ITS src/ and fail whenever the branches differ.
export default defineFleetConfig({
  // Blank Apple env, a temp MCP_DATA_DIR and a fetch that throws — see tests/_setup.ts.
  setupFiles: ['./tests/_setup.ts'],
  exclude: ['**/worktrees/**'],
  coverage100: true,
});
