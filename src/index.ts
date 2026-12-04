#!/usr/bin/env node
import { loadDotenvSafely, runMcp } from '@chrischall/mcp-utils';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './version.js';

// A local checkout's .env (real env vars win). Silently skipped when dotenv is
// absent, e.g. inside the .mcpb bundle, which ships no node_modules.
try {
  await loadDotenvSafely({ path: join(dirname(fileURLToPath(import.meta.url)), '..', '.env') });
} catch {
  // no .env — nothing to load
}

// `npx apple-icloud-mcp music-auth` — the one-time browser sign-in that
// mints an Apple Music user token. A CLI, not the MCP server: it prints the
// token on stdout and exits.
if (process.argv[2] === 'music-auth') {
  const { runMusicAuthCli } = await import('./music/auth-cli.js');
  process.exit(await runMusicAuthCli(process.argv.slice(3)));
}

// `npx apple-icloud-mcp doctor` — the apple_healthcheck report in a
// terminal: which services are configured and whether Apple accepts them.
if (process.argv[2] === 'doctor') {
  const [{ runDoctor }, { HEALTH_PROBES }] = await Promise.all([import('./doctor.js'), import('./registry.js')]);
  process.exit(await runDoctor(process.argv.slice(3), HEALTH_PROBES));
}

const [{ REGISTRARS }, { SERVER_INSTRUCTIONS }] = await Promise.all([import('./registry.js'), import('./instructions.js')]);

await runMcp({
  name: 'apple-icloud-mcp',
  version: VERSION,
  tools: [...REGISTRARS],
  instructions: SERVER_INSTRUCTIONS,
  banner: '[apple-icloud-mcp] This project was developed and is maintained by AI (Claude Code). Use at your own discretion.',
});
