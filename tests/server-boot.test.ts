import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOOT_PROTOCOL_VERSION, defineServerBootSuite } from '@chrischall/mcp-utils/test';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';

// End-to-end boot guard: spawn the REAL built artifacts (the npm bin, and the
// .mcpb bundle from a directory with no node_modules) and confirm they answer
// initialize + tools/list with no Apple credentials — what an MCP host (and
// fleet CI, with `env -i`) does at install time. Catches an eager-import crash
// in the bundle, a config read at import, and a wrong `bin`. tests/_setup.ts
// has already blanked every APPLE_/ICLOUD_ variable and pinned MCP_DATA_DIR.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

defineServerBootSuite({
  root: ROOT,
  minTools: 50,
  mustInclude: ['apple_healthcheck', 'apple_music_create_playlist'],
  instructions: SERVER_INSTRUCTIONS,
});

describe('stdout is JSON-RPC only', () => {
  it('the bundle writes nothing but JSON-RPC to stdout while it boots and lists its tools', async () => {
    const child = spawn(process.execPath, [join(ROOT, 'dist', 'bundle.js')], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const listed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no tools/list answer; stdout:\n${out}`)), 20_000);
      child.stdout.on('data', (d: Buffer) => {
        out += d.toString();
        if (/"id":1[,}]/.test(out) && out.endsWith('\n')) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    for (const m of [
      { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: BOOT_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'boot-test', version: '1' } } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    ]) {
      child.stdin.write(`${JSON.stringify(m)}\n`);
    }
    try {
      await listed;
    } finally {
      child.kill('SIGKILL');
    }
    for (const line of out.split('\n').filter((l) => l.trim())) {
      expect(() => JSON.parse(line), `non-JSON on stdout: ${line.slice(0, 200)}`).not.toThrow();
    }
  }, 30_000);
});
