import { describe, expect, it } from 'vitest';
import { expectMintHintContract, listRegisteredTools, mintHintReport, type ListedTool } from '@chrischall/mcp-utils/test';
import { REGISTRARS } from '../src/registry.js';

/**
 * Context-group hints (`_meta.mint`, the mcp-host context-groups contract),
 * read off `tools/list` — what a host sees — in the mode that registers every
 * tool (an empty environment: every service, APPLE_WRITE_MODE default). The
 * contract's shape rules are mcp-utils' (`expectMintHintContract`); the intent
 * table below is this server's decision.
 */

const served = (): Promise<ListedTool[]> => listRegisteredTools(REGISTRARS);
const REPORT_OPTIONS = { prefix: 'apple', domain: 'family' } as const;

/** The intent every tool declares — this table is the assertion, so a new tool cannot skip the decision. */
const EXPECTED_INTENT: Record<string, string> = {
  // Apple Music — reads look things up; every write changes the library.
  apple_music_list_playlists: 'lookup',
  apple_music_get_playlist: 'lookup',
  apple_music_list_folders: 'lookup',
  apple_music_search_library: 'lookup',
  apple_music_list_library: 'lookup',
  apple_music_get_history: 'lookup',
  apple_music_get_recommendations: 'lookup',
  apple_music_get_replay: 'lookup',
  apple_music_get_ratings: 'lookup',
  apple_music_search_catalog: 'lookup',
  apple_music_get_catalog_items: 'lookup',
  apple_music_get_charts: 'lookup',
  apple_music_create_playlist: 'change',
  apple_music_add_playlist_tracks: 'change',
  apple_music_create_folder: 'change',
  apple_music_add_to_library: 'change',
  apple_music_add_favorites: 'change',
  apple_music_set_rating: 'change',
  apple_music_update_playlist: 'change',
  apple_music_remove_playlist_tracks: 'change',
  apple_music_reorder_playlist: 'change',
  apple_music_move_playlist: 'change',
  apple_music_delete_playlist: 'change',
  apple_music_remove_from_library: 'change',
  apple_music_remove_favorites: 'change',
  // iCloud Calendar — the event list is the one "what's on" answer.
  apple_calendar_list_calendars: 'lookup',
  apple_calendar_list_events: 'whats-on',
  apple_calendar_search_events: 'lookup',
  apple_calendar_get_event: 'lookup',
  apple_calendar_find_free_time: 'lookup',
  apple_calendar_create_event: 'change',
  apple_calendar_update_event: 'change',
  apple_calendar_delete_event: 'change',
  // iCloud Contacts
  apple_contacts_search: 'lookup',
  apple_contacts_get: 'lookup',
  apple_contacts_list_groups: 'lookup',
  apple_contacts_create: 'change',
  apple_contacts_update: 'change',
  apple_contacts_delete: 'change',
  // iCloud Mail
  apple_mail_list_mailboxes: 'lookup',
  apple_mail_search: 'lookup',
  apple_mail_get_message: 'lookup',
  apple_mail_download_attachment: 'other',
  apple_mail_send: 'send',
  apple_mail_update_flags: 'change',
  apple_mail_move: 'change',
  // Apple Maps
  apple_maps_geocode: 'lookup',
  apple_maps_reverse_geocode: 'lookup',
  apple_maps_search: 'lookup',
  apple_maps_directions: 'lookup',
  apple_maps_etas: 'lookup',
  apple_maps_lookup_place: 'lookup',
  apple_maps_snapshot_url: 'other',
  // WeatherKit
  apple_weather_get: 'lookup',
  apple_weather_get_alert: 'lookup',
  // iTunes Search
  apple_itunes_search: 'lookup',
  apple_itunes_lookup: 'lookup',
  apple_charts_get: 'lookup',
};

describe('_meta.mint on every served tool', () => {
  it('meets the host contract: every tool but apple_healthcheck hinted, domain family, at most one canonical per intent', async () => {
    const tools = await served();
    expectMintHintContract(tools, REPORT_OPTIONS);
    expect(tools.find((t) => t.name === 'apple_healthcheck')?._meta?.mint).toBeUndefined();
  });

  it('declares each tool\'s intent per the table, which names every served tool, so a new tool cannot skip the decision', async () => {
    const { byIntent } = mintHintReport(await served(), REPORT_OPTIONS);
    const actual = Object.fromEntries(Object.entries(byIntent).flatMap(([intent, names]) => names.map((n) => [n, intent])));
    expect(actual).toEqual(EXPECTED_INTENT);
  });

  it('marks exactly one tool canonical: the calendar event list, for whats-on', async () => {
    expect(mintHintReport(await served(), REPORT_OPTIONS).canonical).toEqual(['apple_calendar_list_events']);
  });

  it('the event list names its range arguments, no subject, and offers view: brief', async () => {
    const t = (await served()).find((x) => x.name === 'apple_calendar_list_events')!;
    expect(t._meta?.mint).toEqual({
      domain: 'family',
      intent: 'whats-on',
      canonical: true,
      when: { start: 'fromDate', end: 'toDate' },
      aliases: ['calendar', 'schedule', 'appointments', 'events', 'plans', 'busy'],
    });
    expect((t.inputSchema?.properties?.view as { enum?: unknown[] } | undefined)?.enum).toEqual(['compact', 'full', 'brief']);
  });

  it('search keeps its own views — brief is the canonical read\'s alone', async () => {
    const t = (await served()).find((x) => x.name === 'apple_calendar_search_events')!;
    expect((t.inputSchema?.properties?.view as { enum?: unknown[] } | undefined)?.enum).toEqual(['compact', 'full']);
  });
});
