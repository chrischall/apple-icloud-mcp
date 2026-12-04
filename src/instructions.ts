/**
 * The server's MCP `instructions`, sent once in the `initialize` result.
 *
 * They carry what used to repeat in tool descriptions: which variables each
 * service needs (a setup fact the model can only relay to the user — a call
 * to an unconfigured service already answers NOT_CONFIGURED naming exactly
 * what is missing), and the cross-tool workflows. Tool descriptions keep only
 * what matters when picking a tool, e.g. the "Web-player API only" tag.
 *
 * `tests/instructions.test.ts` checks every tool named here is registered and
 * every variable named here is one the code reads.
 */
export const SERVER_INSTRUCTIONS = [
  "Unofficial (not affiliated with Apple). What each service needs in the server's environment:",
  '- Apple Music (apple_music_*): catalog needs an Apple Developer key with MusicKit (APPLE_TEAM_ID + APPLE_KEY_ID + APPLE_PRIVATE_KEY) or APPLE_MUSIC_DEVELOPER_TOKEN; your library also needs APPLE_MUSIC_USER_TOKEN (`npx apple-icloud-mcp music-auth`). Or web-player mode alone: APPLE_MUSIC_WEB_USER_TOKEN, which tools tagged "Web-player API only" require.',
  '- iCloud Calendar, Contacts, Mail: ICLOUD_USERNAME + ICLOUD_APP_PASSWORD (app-specific, not the Apple ID password); Mail also ICLOUD_MAIL_ADDRESS unless the Apple ID is an @icloud.com/@me.com/@mac.com address.',
  '- Apple Maps: the developer key with MapKit JS. WeatherKit: the key with WeatherKit, plus APPLE_WEATHERKIT_SERVICE_ID.',
  '- iTunes Search and charts (apple_itunes_*, apple_charts_get): nothing.',
  'Tools are listed whether or not their service is set up; calling an unconfigured one returns error code NOT_CONFIGURED naming the missing variables (error.missing) for the user to set. apple_healthcheck reports every service\'s setup and whether Apple accepts it: run it first when a tool fails.',
  'Workflows:',
  '- apple_maps_geocode first for the coordinates apple_maps_etas and apple_weather_get take.',
  '- apple_weather_get with countryCode lists alerts; apple_weather_get_alert reads one.',
  '- Song ids: apple_music_search_catalog, or apple_itunes_search (same catalog ids, no key).',
  '- apple_music_get_playlist (allTracks) gives the revision apple_music_remove_playlist_tracks and apple_music_reorder_playlist take as expectedRevision.',
  '- apple_mail_search gives uids; apple_mail_get_message lists attachments for apple_mail_download_attachment.',
  '- apple_contacts_search gives ids; apple_contacts_get gives the entryIds apple_contacts_update targets.',
].join('\n');
