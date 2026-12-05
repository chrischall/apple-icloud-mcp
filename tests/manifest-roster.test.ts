import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { annotationProblems, checkManifestRoster, listRegisteredTools, type ListedTool } from '@chrischall/mcp-utils/test';
import { HEALTH_PROBES, REGISTRARS } from '../src/registry.js';
import { SERVICES } from '../src/config.js';

/**
 * `manifest.json`'s tool roster must equal the REGISTERED roster, both ways.
 *
 * It is the file an mcpb host reads to decide what to show: a tool missing
 * from it is callable and invisible, a tool listed but not registered is
 * advertised and then fails. Nothing else reads it, so drift is silent in
 * both directions. The roster is read by REGISTERING (not by grepping
 * source), in the mode that registers everything.
 */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8')) as { tools: { name: string }[] };

/** The tools/list a client sees, with `env` applied for the registration (registration reads the write mode and services). */
async function registered(env: Record<string, string> = {}): Promise<ListedTool[]> {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    return await listRegisteredTools(REGISTRARS);
  } finally {
    process.env = saved;
  }
}

const hints = (t: ListedTool | undefined) => t?.annotations ?? {};

describe('manifest.json tool roster', () => {
  it('lists exactly the registered tools, each with a description, and README names every one', async () => {
    expect(checkManifestRoster({ root: ROOT, registered: await registered(), readme: true })).toEqual([]);
  });

  it('registers every tool with an EMPTY environment (CI boots the bundle with env -i)', async () => {
    expect((await registered()).length).toBeGreaterThan(50);
  });

  it('names every tool apple_<service>_… or apple_healthcheck, with no duplicates', async () => {
    const names = (await registered()).map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^apple_(healthcheck|(music|calendar|contacts|mail|maps|weather|itunes|charts)_[a-z_]+)$/);
  });

  it('annotates every tool explicitly, in every write mode (an unannotated tool is published as destructive)', async () => {
    for (const mode of ['all', 'additive', 'none']) {
      expect(annotationProblems(await registered({ APPLE_WRITE_MODE: mode })), mode).toEqual([]);
    }
  });

  it('marks apple_calendar_create_event destructive when it can email invitations, additive when it cannot', async () => {
    // APPLE_WRITE_MODE=all accepts attendees, and iCloud emails each one an
    // invitation: that reaches another person, and apple_calendar_delete_event
    // cannot un-send it. APPLE_WRITE_MODE=additive refuses attendees (and
    // shared calendars), so there the create is a plain, deletable addition.
    const find = async (env: Record<string, string>) => (await registered(env)).find((t) => t.name === 'apple_calendar_create_event');
    expect(hints(await find({}))).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: false });
    expect(hints(await find({ APPLE_WRITE_MODE: 'additive' }))).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  });

  it('registers only read tools in APPLE_WRITE_MODE=none', async () => {
    const tools = await registered({ APPLE_WRITE_MODE: 'none' });
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.filter((t) => hints(t).readOnlyHint !== true).map((t) => t.name)).toEqual([]);
  });

  it('never registers a send or remove tool in APPLE_WRITE_MODE=additive', async () => {
    const tools = await registered({ APPLE_WRITE_MODE: 'additive' });
    expect(tools.filter((t) => hints(t).destructiveHint === true).map((t) => t.name)).toEqual([]);
  });

  it('APPLE_SERVICES narrows registration to the named services (plus the healthcheck)', async () => {
    const names = (await registered({ APPLE_SERVICES: 'weather' })).map((t) => t.name);
    expect(names.every((n) => n === 'apple_healthcheck' || n.startsWith('apple_weather_'))).toBe(true);
    expect(names).toContain('apple_weather_get');
  });

  it('wires a health probe for every service', () => {
    expect(HEALTH_PROBES.map((p) => p.service).sort()).toEqual([...SERVICES].sort());
  });
});

describe('the docs quote the roster size', () => {
  const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

  it('CLAUDE.md and README.md state the same tool count as manifest.json', () => {
    const count = manifest.tools.length;
    expect(read('CLAUDE.md')).toContain(`${count} tools, all prefixed \`apple_\``);
    expect(read('README.md')).toMatch(new RegExp(`^${count} tools\\. `, 'm'));
  });
});
