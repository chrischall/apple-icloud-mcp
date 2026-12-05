import { NO_DATE, UNTRUSTED_CONTENT_RULE, briefLine as fleetBriefLine, briefNote, briefNotes, briefResult } from '@chrischall/mcp-utils';
import type { CallToolResult } from '@modelcontextprotocol/server';

/**
 * `view: "brief"` for apple_calendar_list_events — the context-groups
 * canonical "what's on" read (mcp-host's brief-view contract, built with
 * mcp-utils' `briefLine` / `briefNotes` / `briefResult`): one line per
 * occurrence, `title — <ISO date | no date> — <status>`, at most 120
 * characters, and a line starting `-- ` is a NOTE, never an item: `-- none`,
 * `-- N of M shown`, `-- error: …`, or any other way the answer is incomplete.
 * The brief view never drops a page or a failure another rung would report.
 *
 * The lines carry event titles, which anyone who sends an invitation writes,
 * so they answer inside the fleet's untrusted-data envelope as `data`.
 */

const WHO_WROTE = 'Event titles come from whoever created the event or sent the invitation.';

export const BRIEF_NOTE = `${WHO_WROTE} ${UNTRUSTED_CONTENT_RULE}`;

/** The fields of a compact event row a brief line is read from. */
export interface BriefRow {
  title?: unknown;
  isAllDay?: unknown;
  startDate?: unknown;
  start?: unknown;
  status?: unknown;
  myStatus?: unknown;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}

/**
 * One occurrence as one line. The date is the all-day start date or the timed
 * start's ISO instant in the call's zone; the status is the account's own
 * reply when it is known, else the event's STATUS, else "scheduled". The
 * title (third-party text) is flattened, escaped and cut by mcp-utils'
 * `briefLine`: the line is cut as a WHOLE, title first, then the status.
 */
export function briefLine(row: BriefRow): string {
  return fleetBriefLine({
    title: str(row.title),
    date: (row.isAllDay === true ? str(row.startDate) : str(row.start)) ?? NO_DATE,
    status: str(row.myStatus) ?? str(row.status) ?? 'scheduled',
  });
}

/**
 * The brief answer: item lines, then `-- none` / `-- N of M shown`, one
 * `-- error:` note per calendar that could not be searched, then any other
 * note — in the untrusted-data envelope, minified.
 */
export function briefResponse(o: {
  rows: BriefRow[];
  offset: number;
  total: number;
  /** One sentence per calendar that could not be searched — each becomes an `-- error:` note. */
  errors: string[];
  /** Any other way the answer is incomplete (a series capped, results cut short) — each a `-- ` note. */
  notes: string[];
}): CallToolResult {
  const lines = briefNotes(o.rows.map(briefLine), { total: o.total, errors: o.errors });
  return briefResult([...lines, ...o.notes.map((n) => briefNote(n))], { whoWrote: WHO_WROTE });
}
