import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpServer } from '@modelcontextprotocol/server';
import { createTestHarness } from '@chrischall/mcp-utils/test';
import { SERVER_INSTRUCTIONS } from '../src/instructions.js';
import { REGISTRARS } from '../src/registry.js';

/**
 * The server's MCP `instructions` (sent once, at initialize) carry the setup
 * facts and cross-tool workflows that used to repeat in tool descriptions.
 * These tests keep that text honest: every tool it names is registered,
 * every variable it names is one the code reads, and the per-tool copies it
 * replaced do not creep back.
 */

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

/** Every registered tool (the default write mode, `all`, registers all of them). */
function registered(): { name: string; description: string }[] {
  const out: { name: string; description: string }[] = [];
  const server = {
    registerTool: (name: string, cfg: { description: string }) => void out.push({ name, description: cfg.description }),
  } as unknown as McpServer;
  for (const r of REGISTRARS) r(server);
  return out;
}

/** All of src/ except the instructions themselves. */
function sourceText(dir = SRC): string {
  let text = '';
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) text += sourceText(path);
    else if (entry.endsWith('.ts') && path !== join(SRC, 'instructions.ts')) text += readFileSync(path, 'utf8');
  }
  return text;
}

/** Variables that only configure credentials — setup facts, now stated once in the instructions. */
const CREDENTIAL_VARS = [
  'APPLE_TEAM_ID',
  'APPLE_KEY_ID',
  'APPLE_PRIVATE_KEY',
  'APPLE_MAPS_KEY_ID',
  'APPLE_MAPS_PRIVATE_KEY',
  'APPLE_WEATHERKIT_SERVICE_ID',
  'APPLE_MUSIC_USER_TOKEN',
  'APPLE_MUSIC_WEB_USER_TOKEN',
  'APPLE_MUSIC_DEVELOPER_TOKEN',
  'ICLOUD_USERNAME',
  'ICLOUD_APP_PASSWORD',
  'ICLOUD_MAIL_ADDRESS',
];

describe('SERVER_INSTRUCTIONS', () => {
  it('reaches the client at initialize', async () => {
    const h = await createTestHarness(() => {}, { instructions: SERVER_INSTRUCTIONS });
    try {
      expect(h.client.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    } finally {
      await h.close();
    }
  });

  it('stays short', () => {
    expect(SERVER_INSTRUCTIONS.length).toBeLessThanOrEqual(1800);
  });

  it('names only registered tools, and names some', () => {
    const names = new Set(registered().map((t) => t.name));
    // `apple_music_*` is a family, not a tool name.
    const text = SERVER_INSTRUCTIONS.replace(/\bapple_[a-z]+_\*/g, '');
    const named = [...new Set(text.match(/\bapple_[a-z_]+[a-z]\b/g) ?? [])];
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((n) => !names.has(n))).toEqual([]);
  });

  it('names only environment variables the code reads', () => {
    const src = sourceText();
    const vars = [...new Set(SERVER_INSTRUCTIONS.match(/\b(?:APPLE|ICLOUD)_[A-Z_]+[A-Z]\b/g) ?? [])];
    expect(vars.length).toBeGreaterThan(5);
    expect(vars.filter((v) => !src.includes(`'${v}'`))).toEqual([]);
  });

  it('states what each service needs', () => {
    for (const v of CREDENTIAL_VARS.filter((v) => !['APPLE_MAPS_KEY_ID', 'APPLE_MAPS_PRIVATE_KEY'].includes(v))) {
      expect(SERVER_INSTRUCTIONS, v).toContain(v);
    }
    expect(SERVER_INSTRUCTIONS).toContain('NOT_CONFIGURED');
    expect(SERVER_INSTRUCTIONS).toContain('apple_healthcheck');
    expect(SERVER_INSTRUCTIONS).toContain('apple_maps_geocode');
  });
});

describe('tool descriptions after the move', () => {
  it('carry no credential setup prerequisites (the instructions state them once)', () => {
    const offenders: string[] = [];
    for (const { name, description } of registered()) {
      for (const v of CREDENTIAL_VARS) if (new RegExp(`\\b${v}\\b`).test(description)) offenders.push(`${name}: ${v}`);
      if (/\b(Needs|Requires) (an Apple Developer key|ICLOUD_|APPLE_)|Developer key|MapKit JS|app-specific password/.test(description)) {
        offenders.push(`${name}: prerequisite sentence`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keep a short tag on the tools only the unofficial web-player API can serve', () => {
    const webOnly = registered().filter((t) => t.description.includes('Web-player API only (unofficial).'));
    expect(webOnly.map((t) => t.name).sort()).toEqual([
      'apple_music_delete_playlist',
      'apple_music_move_playlist',
      'apple_music_remove_favorites',
      'apple_music_remove_from_library',
      'apple_music_remove_playlist_tracks',
      'apple_music_reorder_playlist',
      'apple_music_update_playlist',
    ]);
    expect(SERVER_INSTRUCTIONS).toContain('Web-player API only');
  });
});
