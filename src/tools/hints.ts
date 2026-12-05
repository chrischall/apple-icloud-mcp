import { mintMeta } from '@chrischall/mcp-utils/mint';

/**
 * `_meta.mint` hints — the mcp-host context-groups contract (the types and
 * builder live in `@chrischall/mcp-utils/mint`). This server is "family": the
 * household's calendar, contacts, mail, music and weather. It publishes no
 * `subject`: it has no listable set of subjects.
 */
export const familyMeta = mintMeta('family');

export const MUSIC_ALIASES = ['music', 'songs', 'playlist', 'album', 'artist'];
export const CALENDAR_ALIASES = ['calendar', 'event', 'appointment', 'meeting'];
export const CONTACTS_ALIASES = ['contact', 'phone number', 'address book', 'email address'];
export const MAIL_ALIASES = ['email', 'mail', 'inbox'];
export const MAPS_ALIASES = ['directions', 'map', 'how far', 'drive', 'nearby'];
export const WEATHER_ALIASES = ['weather', 'forecast', 'rain', 'temperature'];
export const ITUNES_ALIASES = ['podcast', 'app store', 'itunes', 'charts'];
