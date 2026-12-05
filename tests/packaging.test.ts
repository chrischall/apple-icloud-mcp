import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkPackaging, checkReleaseFiles } from '@chrischall/mcp-utils/test';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const text = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const read = (p: string) => JSON.parse(text(p));

describe('packaging', () => {
  it('meets the fleet publish invariants (server.json ≤ 100 chars and schema, files, plugin mcpServers, .mcp.json, manifest schema)', () => {
    // mint.yaml (mcp-host reads it from the published package) is required when present; the notices must ship too.
    expect(checkPackaging({ root: ROOT, requireFiles: ['THIRD_PARTY_NOTICES.md'] })).toEqual([]);
  });

  it('keeps every version-bearing file on one version, each registered with release-please', () => {
    expect(checkReleaseFiles({ root: ROOT, versionFiles: ['src/version.ts'] })).toEqual([]);
  });

  it('publishes unscoped under the repo name, like the rest of the fleet, with the registry name to match', () => {
    const server = read('server.json');
    const pkg = read('package.json');
    expect(pkg.name).toBe('apple-icloud-mcp');
    expect(pkg.mcpName).toBe('io.github.chrischall/apple-icloud-mcp');
    expect(server.name).toBe(pkg.mcpName);
    expect(pkg.publishConfig?.access).toBe('public');
    for (const p of server.packages) expect(p.identifier).toBe(pkg.name);
  });

  it('names the same author in every manifest as the LICENSE holder', () => {
    const holder = /Copyright \(c\) \d{4} (.+)/.exec(text('LICENSE'))?.[1]?.trim();
    expect(holder).toBeTruthy();
    const market = read('.claude-plugin/marketplace.json');
    const names = [
      read('manifest.json').author?.name,
      read('.claude-plugin/plugin.json').author?.name,
      market.owner?.name,
      ...market.plugins.map((p: { author?: { name?: string } }) => p.author?.name),
    ];
    for (const name of names) expect(name).toBe(holder);
  });

  it('names the bin after the package', () => {
    expect(Object.keys(read('package.json').bin)).toEqual(['apple-icloud-mcp']);
  });

  it('never uses the AWS_ environment prefix (that namespace belongs to the Amazon SDK)', () => {
    for (const f of ['server.json', 'manifest.json', 'mint.yaml', '.env.example', '.mcp.json']) {
      expect(text(f)).not.toMatch(/\bAWS_[A-Z]/);
    }
  });

  it('lists only lowercase hosts in the mint.yaml egress allowlist, with the wildcard quoted', () => {
    const yaml = text('mint.yaml');
    const allow = yaml.slice(yaml.indexOf('egress:'));
    expect(allow).toContain('"*.icloud.com"');
    expect(allow).toBe(allow.toLowerCase());
  });
});
