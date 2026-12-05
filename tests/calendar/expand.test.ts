import { describe, expect, it, vi } from 'vitest';
import { AppleToolError } from '../../src/errors.js';
import {
  UnexpandableRuleError,
  alsoExcluded,
  expandSeries,
  findOccurrence,
  hasPeriodDates,
  isRecurringResource,
  MAX_GAP_COST,
  MAX_SKIPPED,
  MAX_STEPS_PER_INSTANCE,
  firstInstance,
  overlaps,
  rulePosition,
  ruleProblem,
  seriesWalker,
  singleOccurrence,
  sparseProblem,
  timeProblem,
  type Occurrence,
} from '../../src/calendar/expand.js';
import { ICAL } from '../../src/calendar/ics.js';
import { eventParts, parseCalendar, textProp, type Component, type EventParts } from '../../src/calendar/ics.js';
import { NY_TZ, ics, vevent } from './fake-caldav.js';
import { startOfDay } from '../../src/time.js';

const NY = 'America/New_York';

function parts(...lines: string[]): EventParts {
  return eventParts(parseCalendar(ics(...lines), 'test'));
}

const d = (s: string) => new Date(s);

const STANDUP = [
  ...NY_TZ,
  ...vevent(
    'UID:s',
    'DTSTART;TZID=America/New_York:20261019T090000',
    'DTEND;TZID=America/New_York:20261019T091500',
    'RRULE:FREQ=DAILY;COUNT=10',
    'EXDATE;TZID=America/New_York:20261021T090000',
    'SUMMARY:Standup',
  ),
  ...vevent('UID:s', 'RECURRENCE-ID;TZID=America/New_York:20261022T090000', 'DTSTART;TZID=America/New_York:20261022T140000', 'DTEND;TZID=America/New_York:20261022T141500', 'SUMMARY:Moved'),
  // Its natural slot (Oct 27) is past the window below, but it was moved INTO it.
  ...vevent('UID:s', 'RECURRENCE-ID:20261027T130000Z', 'DTSTART:20261020T200000Z', 'DTEND:20261020T210000Z', 'SUMMARY:Pulled in'),
];

describe('expandSeries', () => {
  it('expands a zoned series across a DST change, honouring EXDATE and overrides matched by instant', () => {
    const p = parts(...STANDUP);
    const r = expandSeries(p, { from: d('2026-10-19T04:00:00Z'), to: d('2026-10-24T04:00:00Z'), zone: NY });
    expect(r.truncated).toBeUndefined();
    expect(r.occurrences.map((o) => [o.occ, o.start.toISOString(), textProp(o.comp, 'summary'), o.isOverride])).toEqual([
      ['2026-10-19T13:00:00Z', '2026-10-19T13:00:00.000Z', 'Standup', false],
      ['2026-10-20T13:00:00Z', '2026-10-20T13:00:00.000Z', 'Standup', false],
      ['2026-10-22T13:00:00Z', '2026-10-22T18:00:00.000Z', 'Moved', true],
      ['2026-10-23T13:00:00Z', '2026-10-23T13:00:00.000Z', 'Standup', false],
      ['2026-10-27T13:00:00Z', '2026-10-20T20:00:00.000Z', 'Pulled in', true],
    ]);
    // After the DST change (Nov 1) the wall clock holds at 9 AM: 14:00Z.
    const later = expandSeries(parts(...NY_TZ, ...vevent('UID:w', 'DTSTART;TZID=America/New_York:20261030T090000', 'RRULE:FREQ=DAILY;COUNT=5')), {
      from: d('2026-10-01T00:00:00Z'),
      to: d('2026-12-01T00:00:00Z'),
      zone: NY,
    });
    expect(later.occurrences.map((o) => o.start.toISOString())).toEqual([
      '2026-10-30T13:00:00.000Z',
      '2026-10-31T13:00:00.000Z',
      '2026-11-01T14:00:00.000Z',
      '2026-11-02T14:00:00.000Z',
      '2026-11-03T14:00:00.000Z',
    ]);
  });

  it('skips overrides that do not overlap and natural occurrences outside the window', () => {
    const p = parts(...STANDUP);
    const r = expandSeries(p, { from: d('2026-10-23T00:00:00Z'), to: d('2026-10-26T04:00:00Z'), zone: NY });
    expect(r.occurrences.map((o) => o.occ)).toEqual(['2026-10-23T13:00:00Z', '2026-10-24T13:00:00Z', '2026-10-25T13:00:00Z']);
  });

  it('expands all-day series in the display zone with their length', () => {
    const p = parts(...vevent('UID:b', 'DTSTART;VALUE=DATE:20241023', 'DTEND;VALUE=DATE:20241025', 'RRULE:FREQ=YEARLY'));
    const r = expandSeries(p, { from: d('2026-10-24T03:00:00Z'), to: d('2026-10-24T05:00:00Z'), zone: NY });
    expect(r.occurrences).toHaveLength(1);
    const o = r.occurrences[0]!;
    expect([o.occ, o.startYmd, o.endYmd, o.start.toISOString(), o.end.toISOString()]).toEqual([
      '2026-10-23',
      '2026-10-23',
      '2026-10-24',
      '2026-10-23T04:00:00.000Z',
      '2026-10-25T04:00:00.000Z',
    ]);
  });

  it('reports the caps instead of silently stopping', () => {
    const hourly = parts(...vevent('UID:h', 'DTSTART:20261020T000000Z', 'RRULE:FREQ=HOURLY'));
    const capped = expandSeries(hourly, { from: d('2026-10-20T00:00:00Z'), to: d('2026-10-21T00:00:00Z'), zone: NY, maxOccurrences: 5 });
    expect(capped.truncated).toBe('occurrences');
    expect(capped.occurrences).toHaveLength(5);
    const old = parts(...vevent('UID:o', 'DTSTART:20000101T000000Z', 'RRULE:FREQ=DAILY'));
    const stepped = expandSeries(old, { from: d('2026-10-20T00:00:00Z'), to: d('2026-10-21T00:00:00Z'), zone: NY, maxSteps: 100 });
    expect(stepped).toEqual({ occurrences: [], truncated: 'steps' });
  });

  it('handles single events, override-only resources and odd spans', () => {
    const single = parts(...vevent('UID:x', 'DTSTART:20261020T130000Z', 'DTEND:20261020T120000Z'));
    const r = expandSeries(single, { from: d('2026-10-20T00:00:00Z'), to: d('2026-10-21T00:00:00Z'), zone: NY });
    expect(r.occurrences[0]).toMatchObject({ recurring: false, isOverride: false });
    expect(r.occurrences[0]!.end).toEqual(r.occurrences[0]!.start); // an end before the start is clamped
    expect(expandSeries(single, { from: d('2026-10-21T00:00:00Z'), to: d('2026-10-22T00:00:00Z'), zone: NY }).occurrences).toEqual([]);

    const invite = parts(...vevent('UID:i', 'RECURRENCE-ID:20261020T130000Z', 'DTSTART:20261020T150000Z', 'DTEND:20261020T160000Z'));
    const inv = expandSeries(invite, { from: d('2026-10-20T00:00:00Z'), to: d('2026-10-21T00:00:00Z'), zone: NY });
    expect(inv.occurrences[0]).toMatchObject({ occ: '2026-10-20T13:00:00Z', isOverride: true, recurring: true });
    expect(inv.occurrences[0]!.master).toBeUndefined();

    const mixed = parts(...vevent('UID:m', 'DTSTART;VALUE=DATE:20261020', 'DTEND:20261020T120000Z'));
    expect(singleOccurrence(mixed.master as Component, NY)).toMatchObject({ allDay: true, startYmd: '2026-10-20', endYmd: '2026-10-20' });
    const backwards = parts(...vevent('UID:m', 'DTSTART;VALUE=DATE:20261020', 'DTEND;VALUE=DATE:20261020'));
    expect(singleOccurrence(backwards.master as Component, NY)).toMatchObject({ startYmd: '2026-10-20', endYmd: '2026-10-20' });
  });

  it('knows which resources are recurring', () => {
    expect(isRecurringResource(parts(...STANDUP))).toBe(true);
    expect(isRecurringResource(parts(...vevent('UID:x', 'DTSTART:20261020T130000Z')))).toBe(false);
    expect(isRecurringResource(parts(...vevent('UID:i', 'RECURRENCE-ID:20261020T130000Z', 'DTSTART:20261020T150000Z')))).toBe(true);
    expect(isRecurringResource({ overrides: [] })).toBe(false);
  });
});

describe('many-day all-day series', () => {
  it('lists an instance that began days before the window and reaches into it, in any zone (#29)', () => {
    // Weekly, four days each (the 10-17 instance runs to 10-20), and three days each (10-18 to 10-20).
    const four = parts(...vevent('UID:m4', 'DTSTART;VALUE=DATE:20261010', 'DTEND;VALUE=DATE:20261014', 'RRULE:FREQ=WEEKLY;COUNT=5'));
    const three = parts(...vevent('UID:m3', 'DTSTART;VALUE=DATE:20261011', 'DTEND;VALUE=DATE:20261014', 'RRULE:FREQ=WEEKLY;COUNT=5'));
    for (const zone of [NY, 'America/Los_Angeles', 'Asia/Tokyo']) {
      const win = { from: startOfDay('2026-10-20', zone), to: startOfDay('2026-10-22', zone), zone };
      expect(expandSeries(four, win).occurrences.map((o) => [o.occ, o.startYmd, o.endYmd]), zone).toEqual([['2026-10-17', '2026-10-17', '2026-10-20']]);
      expect(expandSeries(three, win).occurrences.map((o) => [o.occ, o.startYmd, o.endYmd]), zone).toEqual([['2026-10-18', '2026-10-18', '2026-10-20']]);
    }
  });
});

describe('dense floating rules', () => {
  it('reads each zone hour once, not every instance it walks (#18)', () => {
    // Every second from 09:00 floating: a window six hours in walks 21,600 instances, each read in New York.
    const secondly = parts(...vevent('UID:s', 'DTSTART:20261020T090000', 'RRULE:FREQ=SECONDLY', 'SUMMARY:S'));
    const calls = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    try {
      const got = expandSeries(secondly, { from: d('2026-10-20T19:00:00Z'), to: d('2026-10-20T19:10:00Z'), zone: NY });
      expect(got.occurrences).toHaveLength(600);
      expect(got.occurrences[0]!.start.toISOString()).toBe('2026-10-20T19:00:00.000Z');
      expect(calls.mock.calls.length).toBeLessThan(200);
    } finally {
      calls.mockRestore();
    }
  });
});

describe('RDATE values', () => {
  const window = { from: d('2026-09-01T00:00:00Z'), to: d('2027-01-01T00:00:00Z'), zone: NY };
  const keys = (p: EventParts) => expandSeries(p, window).occurrences.map((o) => o.occ);

  it('lists DTSTART first in a series of RDATEs only (RFC 5545), once, unless an EXDATE removes it', () => {
    const timed = ['DTSTART;TZID=America/New_York:20261005T090000', 'DTEND;TZID=America/New_York:20261005T100000'];
    expect(keys(parts(...NY_TZ, ...vevent('UID:r', ...timed, 'RDATE;TZID=America/New_York:20261007T090000,20261009T090000')))).toEqual([
      '2026-10-05T13:00:00Z',
      '2026-10-07T13:00:00Z',
      '2026-10-09T13:00:00Z',
    ]);
    expect(keys(parts(...vevent('UID:a', 'DTSTART;VALUE=DATE:20261005', 'DTEND;VALUE=DATE:20261006', 'RDATE;VALUE=DATE:20261007,20261009')))).toEqual([
      '2026-10-05',
      '2026-10-07',
      '2026-10-09',
    ]);
    // Already among the RDATEs (as a split's continuation writes it): listed once.
    expect(keys(parts(...vevent('UID:b', 'DTSTART:20261005T130000Z', 'RDATE:20261005T130000Z,20261007T130000Z')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-07T13:00:00Z']);
    // Removed by an EXDATE, as any other instance.
    expect(keys(parts(...vevent('UID:c', 'DTSTART:20261005T130000Z', 'RDATE:20261007T130000Z', 'EXDATE:20261005T130000Z')))).toEqual(['2026-10-07T13:00:00Z']);
    // An RDATE before DTSTART keeps its place in start order.
    expect(keys(parts(...vevent('UID:e', 'DTSTART:20261005T130000Z', 'RDATE:20261003T130000Z,20261007T130000Z')))).toEqual([
      '2026-10-03T13:00:00Z',
      '2026-10-05T13:00:00Z',
      '2026-10-07T13:00:00Z',
    ]);
    const first = findOccurrence(parts(...vevent('UID:f', 'DTSTART:20261005T130000Z', 'DTEND:20261005T140000Z', 'RDATE:20261007T130000Z')), '2026-10-05T13:00:00Z', NY);
    expect(first?.end.toISOString()).toBe('2026-10-05T14:00:00.000Z');
  });

  it('lists DTSTART of a series of RDATEs only when an RDATE written another way sorts level with it', () => {
    // ical.js starts such a list at DTSTART's place by a binary search on its own sort key, which reads floating 09:00
    // as 09:00Z and a DATE as midnight UTC: with those tied, it could start past DTSTART and never list it.
    const floating = parts(...vevent('UID:t', 'DTSTART:20261021T090000Z', 'DTEND:20261021T100000Z', 'RDATE:20261021T090000,20261025T090000,20261028T090000'));
    expect(keys(floating)).toEqual(['2026-10-21T09:00:00Z', '2026-10-21T13:00:00Z', '2026-10-25T13:00:00Z', '2026-10-28T13:00:00Z']);
    const dates = parts(...vevent('UID:u', 'DTSTART:20261021T000000Z', 'DTEND:20261021T010000Z', 'RDATE;VALUE=DATE:20261021,20261025,20261028'));
    expect(keys(dates)).toEqual(['2026-10-21T00:00:00Z', '2026-10-21', '2026-10-25', '2026-10-28']);
    // Such a walk is exact: its first instance is its first value.
    expect(firstInstance(floating.master as Component, NY)?.toString()).toBe('2026-10-21T09:00:00Z');
  });

  it('lists an instant once however many values name it, and an EXDATE removes every copy', () => {
    // An RDATE on a rule instance (ical.js gives both), on DTSTART, and a PERIOD on one (listed with its own end).
    expect(keys(parts(...vevent('UID:a', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'RDATE:20261012T130000Z')))).toEqual([
      '2026-10-05T13:00:00Z',
      '2026-10-12T13:00:00Z',
      '2026-10-19T13:00:00Z',
    ]);
    expect(keys(parts(...vevent('UID:b', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'RDATE:20261005T130000Z')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-12T13:00:00Z']);
    const excluded = parts(...vevent('UID:c', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'RDATE:20261005T130000Z', 'EXDATE:20261005T130000Z'));
    expect(keys(excluded)).toEqual(['2026-10-12T13:00:00Z']);
    const period = parts(...vevent('UID:d', 'DTSTART:20261005T130000Z', 'DTEND:20261005T140000Z', 'RRULE:FREQ=WEEKLY;COUNT=2', 'RDATE;VALUE=PERIOD:20261012T130000Z/PT3H'));
    expect(expandSeries(period, window).occurrences.map((o) => [o.occ, o.end.toISOString()])).toEqual([
      ['2026-10-05T13:00:00Z', '2026-10-05T14:00:00.000Z'],
      ['2026-10-12T13:00:00Z', '2026-10-12T16:00:00.000Z'],
    ]);
    // The same instant written floating and fixed (in the display zone): once, whichever way round.
    expect(keys(parts(...vevent('UID:e', 'DTSTART:20261005T090000', 'RDATE:20261005T130000Z,20261007T130000Z')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-07T13:00:00Z']);
    expect(keys(parts(...NY_TZ, ...vevent('UID:f', 'DTSTART;TZID=America/New_York:20261005T090000', 'RDATE:20261005T090000,20261007T090000')))).toEqual([
      '2026-10-05T13:00:00Z',
      '2026-10-07T13:00:00Z',
    ]);
    // A DATE and a date-time on the same day are different occurrences.
    expect(keys(parts(...vevent('UID:g', 'DTSTART;VALUE=DATE:20261005', 'RDATE:20261005T130000Z')))).toEqual(['2026-10-05', '2026-10-05T13:00:00Z']);
  });

  it('applies every EXDATE, also after one that matches nothing, and across the ways a value can be written', () => {
    // ical.js's EXDATE pointer stepped past 10-06 after the stray 15:00 one; the walk applies them itself.
    expect(keys(parts(...vevent('UID:a', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=DAILY;COUNT=4', 'EXDATE:20261005T150000Z,20261006T130000Z')))).toEqual([
      '2026-10-05T13:00:00Z',
      '2026-10-07T13:00:00Z',
      '2026-10-08T13:00:00Z',
    ]);
    expect(keys(parts(...vevent('UID:b', 'DTSTART:20261005T130000Z', 'RDATE:20261007T130000Z,20261009T130000Z', 'EXDATE:20261005T150000Z,20261007T130000Z')))).toEqual([
      '2026-10-05T13:00:00Z',
      '2026-10-09T13:00:00Z',
    ]);
    // A floating EXDATE on a fixed series and a fixed one on a floating series: the same instant in the display zone.
    expect(keys(parts(...vevent('UID:c', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE:20261006T090000')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-07T13:00:00Z']);
    expect(keys(parts(...vevent('UID:d', 'DTSTART:20261005T090000', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE:20261006T130000Z')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-07T13:00:00Z']);
    // A DATE EXDATE removes the day's instances; a date-time one removes an all-day instance at its midnight (as ical.js).
    expect(keys(parts(...vevent('UID:e', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE;VALUE=DATE:20261006')))).toEqual(['2026-10-05T13:00:00Z', '2026-10-07T13:00:00Z']);
    const allDay = (ex: string) => keys(parts(...vevent('UID:f', 'DTSTART;VALUE=DATE:20261005', 'RRULE:FREQ=DAILY;COUNT=3', ex)));
    expect(allDay('EXDATE:20261006T000000Z')).toEqual(['2026-10-05', '2026-10-07']);
    expect(allDay('EXDATE:20261006T000000')).toEqual(['2026-10-05', '2026-10-07']);
    expect(allDay('EXDATE:20261006T130000Z')).toEqual(['2026-10-05', '2026-10-06', '2026-10-07']);
  });

  it('keeps a series that mixes floating and fixed values in order, once each, over a long walk', () => {
    const p = parts(...vevent('UID:m', 'DTSTART:20260105T090000', 'RRULE:FREQ=DAILY;COUNT=400', 'RDATE:20260106T140000Z,20260110T150000Z'));
    const occs = expandSeries(p, { from: d('2026-01-01T00:00:00Z'), to: d('2027-06-01T00:00:00Z'), zone: NY }).occurrences.map((o) => o.occ);
    expect(occs).toHaveLength(401);
    expect(new Set(occs).size).toBe(401);
    expect(occs.slice(0, 3)).toEqual(['2026-01-05T14:00:00Z', '2026-01-06T14:00:00Z', '2026-01-07T14:00:00Z']);
    expect(occs).toContain('2026-01-10T15:00:00Z');
  });

  it('stays fast on a dense rule with an RDATE written another way, and on a dense rule with blocks of excluded days', () => {
    // Every minute from a floating start plus one DATE RDATE: a two-day window of instances was scanned per instance.
    const mixed = parts(...vevent('UID:m', 'DTSTART:20260801T090000', 'DTEND:20260801T090100', 'RRULE:FREQ=MINUTELY', 'RDATE;VALUE=DATE:20300101'));
    let started = performance.now();
    expect(expandSeries(mixed, { from: d('2026-09-27T00:00:00Z'), to: d('2026-09-28T00:00:00Z'), zone: NY }).truncated).toBe('steps');
    expect(performance.now() - started).toBeLessThan(5000);
    // Every 20 minutes, with 138-day blocks of excluded days each one day apart: under any per-step bound, over the walk's.
    const exdates = Array.from({ length: 10 }, (_, b) =>
      Array.from({ length: 138 }, (_, i) => new Date(Date.UTC(2020, 0, 1 + b * 139 + i)).toISOString().slice(0, 10).replace(/-/g, '')).join(','),
    );
    const holes = parts(...vevent('UID:h', 'DTSTART:20200101T000000Z', 'DTEND:20200101T000100Z', 'RRULE:FREQ=MINUTELY;INTERVAL=20', `EXDATE;VALUE=DATE:${exdates.join(',')}`));
    started = performance.now();
    expect(expandSeries(holes, { from: d('2026-09-27T00:00:00Z'), to: d('2026-10-04T00:00:00Z'), zone: NY })).toMatchObject({ truncated: 'rule', ruleProblem: `more than ${MAX_SKIPPED} excluded occurrences` });
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('finds and lists every occurrence of a series whose walk comes out of order (floating DTSTART, UTC RDATE)', () => {
    // ical.js reads the floating 09:00 as 09:00 UTC, so it gives it before the RDATE at 10:00Z (06:00 in New York).
    const p = parts(...vevent('UID:o', 'DTSTART:20261021T090000', 'DTEND:20261021T093000', 'RRULE:FREQ=DAILY;COUNT=5', 'RDATE:20261023T100000Z'));
    expect(findOccurrence(p, '2026-10-23T10:00:00Z', NY)?.occ).toBe('2026-10-23T10:00:00Z');
    expect(expandSeries(p, { from: d('2026-10-23T04:00:00Z'), to: d('2026-10-23T12:00:00Z'), zone: NY }).occurrences.map((o) => o.occ)).toEqual(['2026-10-23T10:00:00Z']);
  });

  it('reports a malformed RDATE as a rule it cannot expand, listing DTSTART, rather than failing the event', () => {
    for (const bad of ['RDATE;VALUE=PERIOD:20261023T140000Z/', 'RDATE:XYZ']) {
      const p = parts(...vevent('UID:x', 'DTSTART:20261021T140000Z', 'DTEND:20261021T150000Z', bad));
      const r = expandSeries(p, window);
      expect(r).toMatchObject({ truncated: 'rule' });
      expect(r.occurrences.map((o) => o.occ)).toEqual(['2026-10-21T14:00:00Z']);
      expect(() => findOccurrence(p, '2026-10-21T14:00:00Z', NY)).toThrow(UnexpandableRuleError);
      expect(() => hasPeriodDates(p.master as Component)).toThrow(UnexpandableRuleError);
    }
  });

  it('reads an RDATE PERIOD as an instance with its own length, in start order among the others', () => {
    const p = parts(
      ...NY_TZ,
      ...vevent(
        'UID:p',
        'DTSTART;TZID=America/New_York:20261005T090000',
        'DTEND;TZID=America/New_York:20261005T100000',
        'RRULE:FREQ=WEEKLY;COUNT=3',
        'RDATE;VALUE=PERIOD:20261016T130000Z/PT30M,20261014T130000Z/20261014T150000Z',
        'RDATE;VALUE=PERIOD;TZID=America/New_York:20261021T090000/PT2H',
        'RDATE:20261022T130000Z',
      ),
    );
    expect(hasPeriodDates(p.master as Component)).toBe(true);
    expect(expandSeries(p, window).occurrences.map((o) => [o.occ, o.start.toISOString(), o.end.toISOString()])).toEqual([
      ['2026-10-05T13:00:00Z', '2026-10-05T13:00:00.000Z', '2026-10-05T14:00:00.000Z'],
      ['2026-10-12T13:00:00Z', '2026-10-12T13:00:00.000Z', '2026-10-12T14:00:00.000Z'],
      ['2026-10-14T13:00:00Z', '2026-10-14T13:00:00.000Z', '2026-10-14T15:00:00.000Z'],
      ['2026-10-16T13:00:00Z', '2026-10-16T13:00:00.000Z', '2026-10-16T13:30:00.000Z'],
      ['2026-10-19T13:00:00Z', '2026-10-19T13:00:00.000Z', '2026-10-19T14:00:00.000Z'],
      ['2026-10-21T13:00:00Z', '2026-10-21T13:00:00.000Z', '2026-10-21T15:00:00.000Z'],
      ['2026-10-22T13:00:00Z', '2026-10-22T13:00:00.000Z', '2026-10-22T14:00:00.000Z'],
    ]);
    const found = findOccurrence(p, '2026-10-14T13:00:00Z', NY) as Occurrence;
    expect([found.start.toISOString(), found.end.toISOString()]).toEqual(['2026-10-14T13:00:00.000Z', '2026-10-14T15:00:00.000Z']);
    expect(hasPeriodDates(parts(...vevent('UID:n', 'DTSTART:20261005T130000Z', 'RDATE:20261007T130000Z')).master as Component)).toBe(false);
  });

  it('finds a long PERIOD instance that started well before the window, and ignores PERIOD lengths on an all-day series', () => {
    const long = parts(...vevent('UID:l', 'DTSTART:20260901T130000Z', 'DTEND:20260901T140000Z', 'RDATE;VALUE=PERIOD:20261001T000000Z/P20D'));
    const r = expandSeries(long, { from: d('2026-10-15T00:00:00Z'), to: d('2026-10-16T00:00:00Z'), zone: NY });
    expect(r.occurrences.map((o) => [o.occ, o.end.toISOString()])).toEqual([['2026-10-01T00:00:00Z', '2026-10-21T00:00:00.000Z']]);
    const allDay = parts(...vevent('UID:d', 'DTSTART;VALUE=DATE:20261005', 'DTEND;VALUE=DATE:20261006', 'RDATE;VALUE=PERIOD:20261008T130000Z/PT5H'));
    expect(expandSeries(allDay, window).occurrences.map((o) => [o.occ, o.startYmd, o.endYmd])).toEqual([
      ['2026-10-05', '2026-10-05', '2026-10-05'],
      // A date-time value on an all-day series keys by its instant, as a plain DATE-TIME RDATE there does; it lasts the series' one day.
      ['2026-10-08T13:00:00Z', '2026-10-08', '2026-10-08'],
    ]);
  });
});

describe('overlaps', () => {
  it('treats zero-length events as points', () => {
    const at = (s: string) => ({ start: d(s), end: d(s) });
    expect(overlaps(at('2026-10-20T00:00:00Z'), d('2026-10-20T00:00:00Z'), d('2026-10-21T00:00:00Z'))).toBe(true);
    expect(overlaps(at('2026-10-21T00:00:00Z'), d('2026-10-20T00:00:00Z'), d('2026-10-21T00:00:00Z'))).toBe(false);
    expect(overlaps(at('2026-10-19T23:59:59Z'), d('2026-10-20T00:00:00Z'), d('2026-10-21T00:00:00Z'))).toBe(false);
    expect(overlaps({ start: d('2026-10-19T23:00:00Z'), end: d('2026-10-20T00:00:00Z') }, d('2026-10-20T00:00:00Z'), d('2026-10-21T00:00:00Z'))).toBe(false);
  });
});

describe('findOccurrence', () => {
  it('finds overrides and natural occurrences, never another one', () => {
    const p = parts(...STANDUP);
    expect(findOccurrence(p, '2026-10-22T13:00:00Z', NY)).toMatchObject({ isOverride: true, occ: '2026-10-22T13:00:00Z' });
    expect(findOccurrence(p, '2026-10-20T13:00:00Z', NY)).toMatchObject({ isOverride: false, occ: '2026-10-20T13:00:00Z' });
    expect(findOccurrence(p, '2026-10-21T13:00:00Z', NY)).toBeUndefined(); // EXDATE'd
    expect(findOccurrence(p, '2026-10-20T13:30:00Z', NY)).toBeUndefined(); // no such slot
    expect(findOccurrence(p, '2026-12-01T13:00:00Z', NY)).toBeUndefined(); // after COUNT ran out
    expect(findOccurrence(p, '2026-10-20', NY)).toBeUndefined(); // wrong type
  });

  it('finds all-day occurrences by date', () => {
    const p = parts(...vevent('UID:b', 'DTSTART;VALUE=DATE:20241023', 'RRULE:FREQ=YEARLY'));
    expect(findOccurrence(p, '2026-10-23', NY)).toMatchObject({ allDay: true, startYmd: '2026-10-23' });
  });

  it('answers undefined for a non-recurring or master-less resource, and refuses to walk forever', () => {
    expect(findOccurrence(parts(...vevent('UID:x', 'DTSTART:20261020T130000Z')), '2026-10-20T13:00:00Z', NY)).toBeUndefined();
    expect(findOccurrence(parts(...vevent('UID:i', 'RECURRENCE-ID:20261020T130000Z', 'DTSTART:20261020T150000Z')), '2026-10-21T13:00:00Z', NY)).toBeUndefined();
    const old = parts(...vevent('UID:o', 'DTSTART:20000101T000000Z', 'RRULE:FREQ=DAILY'));
    expect(() => findOccurrence(old, '2026-10-20T00:00:00Z', NY, { maxSteps: 10 })).toThrow(AppleToolError);
    expect(() => findOccurrence(old, '2026-10-20T00:00:00Z', NY, { maxSteps: 10 })).toThrow(/more than 10 occurrences/);
  });
});

describe('rulePosition', () => {
  it('counts rule instances (EXDATE included, as COUNT does) and finds the next one', () => {
    const p = parts(...STANDUP);
    const master = p.master as Component;
    expect(rulePosition(master, d('2026-10-23T13:00:00Z'), NY)).toEqual({ before: 4, next: d('2026-10-23T13:00:00Z') });
    expect(rulePosition(master, d('2026-10-23T12:00:00Z'), NY)).toEqual({ before: 4, next: d('2026-10-23T13:00:00Z') });
    expect(rulePosition(master, d('2027-01-01T00:00:00Z'), NY)).toEqual({ before: 10 });
    expect(rulePosition(parts(...vevent('UID:x', 'DTSTART:20261020T130000Z', 'RDATE:20261021T130000Z')).master as Component, d('2030-01-01T00:00:00Z'), NY)).toEqual({ before: 0 });
    // An RDATE is not a rule instance: past a COUNT, the rule has none left.
    const extra = parts(...vevent('UID:r', 'DTSTART:20261005T130000Z', 'RRULE:FREQ=WEEKLY;COUNT=3', 'RDATE:20261104T140000Z')).master as Component;
    expect(rulePosition(extra, d('2026-11-04T14:00:00Z'), NY)).toEqual({ before: 3 });
    const old = parts(...vevent('UID:o', 'DTSTART:20000101T000000Z', 'RRULE:FREQ=DAILY')).master as Component;
    expect(() => rulePosition(old, d('2026-10-20T00:00:00Z'), NY, 10)).toThrow(/the split point could not be located/);
  });
});

describe('rules that cannot be walked', () => {
  const rule = (text: string) => ICAL.Recur.fromString(text);

  it('names what ical.js would hang or throw on, and passes ordinary rules', () => {
    expect(ruleProblem(rule('FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30'))).toBe('FREQ=HOURLY limited to certain days');
    expect(ruleProblem(rule('FREQ=MINUTELY;BYDAY=MO'))).toBe('FREQ=MINUTELY limited to certain days');
    expect(ruleProblem(rule('FREQ=MONTHLY;BYWEEKNO=3'))).toBe('BYWEEKNO with FREQ=MONTHLY');
    expect(ruleProblem(rule('FREQ=DAILY;BYYEARDAY=100'))).toBe('BYYEARDAY with FREQ=DAILY');
    expect(ruleProblem(rule('FREQ=WEEKLY;BYMONTHDAY=1'))).toBe('BYMONTHDAY with FREQ=WEEKLY');
    expect(ruleProblem(rule('FREQ=DAILY;BYDAY=1MO'))).toBe('a numbered BYDAY with FREQ=DAILY');
    expect(ruleProblem(rule('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30'))).toBe('BYMONTH and BYMONTHDAY name a day that never occurs');
    expect(ruleProblem(rule('FREQ=DAILY;BYMONTH=4,6;BYMONTHDAY=-31'))).toBe('BYMONTH and BYMONTHDAY name a day that never occurs');
    // ical.js never matches a DAILY rule's count from the month's end: alone it spins forever, mixed it drops days.
    expect(ruleProblem(rule('FREQ=DAILY;BYMONTHDAY=-1'))).toBe('a negative BYMONTHDAY with FREQ=DAILY');
    expect(ruleProblem(rule('FREQ=DAILY;BYMONTHDAY=1,-1'))).toBe('a negative BYMONTHDAY with FREQ=DAILY');
    expect(ruleProblem(rule('FREQ=MONTHLY;BYMONTHDAY=-1'))).toBeUndefined();
    for (const ok of [
      'FREQ=HOURLY;BYHOUR=9,17',
      'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29',
      'FREQ=DAILY;BYMONTHDAY=31',
      'FREQ=WEEKLY;BYDAY=MO,WE;BYMONTH=6',
      'FREQ=MONTHLY;BYDAY=2TU',
      'FREQ=YEARLY;BYWEEKNO=20;BYDAY=MO',
      'FREQ=YEARLY;BYYEARDAY=100',
    ]) {
      expect(ruleProblem(rule(ok)), ok).toBeUndefined();
    }
  });

  it('refuses a DAILY or WEEKLY rule whose day filters never match again, or match too rarely to walk', () => {
    const at = (ymd: string) => ICAL.Time.fromDateString(ymd);
    const monday = at('2026-10-19');
    // Every 7th day from a Monday is a Monday; every 20871 weeks is the same date again (400 years).
    expect(sparseProblem(rule('FREQ=DAILY;INTERVAL=7;BYDAY=TU'), monday)).toBe('FREQ=DAILY whose day filters never match a day it steps on');
    expect(sparseProblem(rule('FREQ=WEEKLY;INTERVAL=20871;BYMONTH=6'), monday)).toBe('FREQ=WEEKLY whose day filters never match a day it steps on');
    // ical.js never matches a DAILY rule's negative BYMONTHDAY (ruleProblem refuses it first).
    expect(sparseProblem(rule('FREQ=DAILY;BYMONTHDAY=-1'), monday)).toBe('FREQ=DAILY whose day filters never match a day it steps on');
    // Feb 29 on a Monday every 7000 days: tens of thousands of years apart.
    const tooFar = 'FREQ=DAILY with day filters that skip too many of the days it steps on';
    expect(sparseProblem(rule('FREQ=DAILY;INTERVAL=7000;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO'), at('2016-02-29'))).toBe(tooFar);
    expect(sparseProblem(rule(`FREQ=DAILY;INTERVAL=${MAX_GAP_COST + 1};BYMONTH=6`), monday)).toBe(tooFar);
    expect(sparseProblem(rule('FREQ=DAILY;INTERVAL=7;BYDAY=TU'), monday)).toBe('FREQ=DAILY whose day filters never match a day it steps on'); // cached
    for (const [ok, start] of [
      ['FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO', '2028-02-29'], // up to 40 years apart, cheap steps
      ['FREQ=DAILY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=29', '2026-10-19'],
      ['FREQ=DAILY;INTERVAL=14;BYDAY=MO,TU', '2026-10-19'],
      ['FREQ=WEEKLY;BYMONTH=6', '2026-10-19'],
      ['FREQ=WEEKLY;INTERVAL=52;BYMONTH=6;BYDAY=MO,FR;WKST=SU', '2026-10-19'], // June again after ~90 years, in yearly steps
      ['FREQ=DAILY', '2026-10-19'],
      ['FREQ=MONTHLY;INTERVAL=7;BYMONTH=6', '2026-10-19'], // ical.js gives up on MONTHLY/YEARLY by itself
    ] as const) {
      expect(sparseProblem(rule(ok), at(start)), ok).toBeUndefined();
    }
    // The cache is bounded: a thousand distinct starts later it starts over, with the same answers.
    const cheap = rule('FREQ=DAILY;INTERVAL=20871;BYMONTH=6'); // one date a week apart in the cycle, 7 steps round it
    for (let i = 0; i <= 1000; i++) sparseProblem(cheap, ICAL.Time.fromData({ year: 2026, month: 1, day: 1 + i, isDate: true }));
    expect(sparseProblem(rule('FREQ=DAILY;INTERVAL=7;BYDAY=TU'), monday)).toBe('FREQ=DAILY whose day filters never match a day it steps on');
    // Refused before ical.js sees it: a listing gets DTSTART and a note instead of hanging.
    const p = parts(...vevent('UID:h', 'DTSTART:20261019T130000Z', 'DTEND:20261019T140000Z', 'RRULE:FREQ=DAILY;INTERVAL=7;BYDAY=TU'));
    const r = expandSeries(p, { from: d('2026-10-01T00:00:00Z'), to: d('2027-01-01T00:00:00Z'), zone: NY });
    expect(r).toMatchObject({ truncated: 'rule', ruleProblem: 'FREQ=DAILY whose day filters never match a day it steps on' });
    expect(r.occurrences.map((o) => o.occ)).toEqual(['2026-10-19T13:00:00Z']);
  });

  it('counts the times of day a DAILY or WEEKLY rule tries on every day it steps on', () => {
    const at = (text: string) => ICAL.Time.fromDateTimeString(text);
    const all = (n: number) => Array.from({ length: n }, (_, i) => i).join(',');
    const tooFar = (freq: string) => `FREQ=${freq} with day filters that skip too many of the days it steps on`;
    // June only, every second of the day: ical.js tries 86,400 times on each of the other 335 days (half a minute).
    expect(sparseProblem(rule(`FREQ=DAILY;BYMONTH=6;BYHOUR=${all(24)};BYMINUTE=${all(60)};BYSECOND=${all(60)}`), at('2026-07-01T00:00:00'))).toBe(tooFar('DAILY'));
    expect(sparseProblem(rule(`FREQ=DAILY;BYMONTH=6;BYHOUR=${all(24)};BYMINUTE=${all(60)}`), at('2026-07-01T00:00:00'))).toBe(tooFar('DAILY'));
    expect(sparseProblem(rule(`FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO;BYHOUR=${all(24)};BYMINUTE=${all(60)}`), at('2024-03-01T00:00:00'))).toBe(tooFar('DAILY'));
    expect(sparseProblem(rule(`FREQ=WEEKLY;INTERVAL=52;BYMONTH=6;BYDAY=MO,FR;BYHOUR=${all(24)};BYMINUTE=${all(60)}`), at('2026-10-19T00:00:00'))).toBe(tooFar('WEEKLY'));
    // The same days at one time of day are cheap enough (the budget the day filters alone were given).
    expect(sparseProblem(rule('FREQ=DAILY;BYMONTH=2;BYMONTHDAY=29;BYDAY=MO;BYHOUR=9'), at('2024-03-01T00:00:00'))).toBeUndefined();
    expect(sparseProblem(rule('FREQ=DAILY;BYMONTH=6;BYHOUR=9,17;BYMINUTE=0,30'), at('2026-07-01T00:00:00'))).toBeUndefined();
  });

  it('refuses a sub-daily rule whose time filters skip most of the times it steps on, or all of them', () => {
    const at = (text: string) => ICAL.Time.fromDateTimeString(text);
    const midnight = at('2026-01-01T00:00:00');
    const tooMany = (freq: string) => `FREQ=${freq} with time filters that skip too many of the times it steps on`;
    // Daily at 03:00:00, stepping a minute at a time (it runs through BYSECOND, then steps the minute): 1440 steps each.
    expect(timeProblem(rule('FREQ=SECONDLY;BYHOUR=3;BYMINUTE=0;BYSECOND=0'), midnight)).toBe(tooMany('SECONDLY'));
    expect(timeProblem(rule('FREQ=SECONDLY;BYMINUTE=0'), midnight)).toBe(tooMany('SECONDLY'));
    expect(timeProblem(rule('FREQ=MINUTELY;BYHOUR=9;BYMINUTE=0'), midnight)).toBe(tooMany('MINUTELY'));
    expect(timeProblem(rule('FREQ=MINUTELY;BYHOUR=9'), midnight)).toBe(tooMany('MINUTELY'));
    // Its own list (BYSECOND for SECONDLY, BYMINUTE for MINUTELY) is run through at every step, matching or not: it
    // multiplies the steps and the instances alike, so it does not thin the steps out.
    expect(timeProblem(rule(`FREQ=SECONDLY;BYHOUR=3;BYMINUTE=0,1,2;BYSECOND=${Array.from({ length: 60 }, (_, i) => i).join(',')}`), midnight)).toBe(tooMany('SECONDLY'));
    expect(timeProblem(rule(`FREQ=MINUTELY;BYHOUR=3;BYMINUTE=${Array.from({ length: 60 }, (_, i) => i).join(',')}`), midnight)).toBe(tooMany('MINUTELY'));
    // Every 1440 minutes from midnight is midnight again: 3 AM never comes, and ical.js would spin forever.
    expect(timeProblem(rule('FREQ=MINUTELY;INTERVAL=1440;BYHOUR=3'), midnight)).toBe('FREQ=MINUTELY whose time filters never match a time it steps on');
    expect(timeProblem(rule('FREQ=SECONDLY;INTERVAL=86400;BYMINUTE=5'), midnight)).toBe('FREQ=SECONDLY whose time filters never match a time it steps on');
    for (const ok of [
      'FREQ=HOURLY;BYHOUR=9',
      'FREQ=HOURLY;INTERVAL=5;BYHOUR=3',
      'FREQ=HOURLY;BYMINUTE=0,30',
      'FREQ=MINUTELY;BYMINUTE=0',
      'FREQ=MINUTELY;BYSECOND=0,30',
      'FREQ=MINUTELY;INTERVAL=15;BYHOUR=9,10,11,12,13,14,15,16',
      'FREQ=MINUTELY;BYHOUR=9,10,11',
      'FREQ=SECONDLY;BYSECOND=0',
      'FREQ=SECONDLY;INTERVAL=7;BYSECOND=3',
      'FREQ=SECONDLY',
      'FREQ=DAILY;BYHOUR=3',
    ]) {
      expect(timeProblem(rule(ok), midnight), ok).toBeUndefined();
    }
    expect(MAX_STEPS_PER_INSTANCE).toBe(10);
    // COUNT or UNTIL does not change the answer: estimating a bounded walk means modelling every list ical.js runs
    // through (a MINUTELY rule steps its BYSECOND list too), and such rules only come in invitations.
    const nine = at('2026-10-21T09:00:00');
    expect(timeProblem(rule('FREQ=MINUTELY;BYMINUTE=0,15,30,45;BYHOUR=9;COUNT=8'), nine)).toBe(tooMany('MINUTELY'));
    expect(timeProblem(rule('FREQ=MINUTELY;BYHOUR=3;BYMINUTE=0;BYSECOND=0,30;UNTIL=20400101T000000Z'), nine)).toBe(tooMany('MINUTELY'));
    expect(timeProblem(rule('FREQ=MINUTELY;INTERVAL=1440;BYHOUR=3;COUNT=2'), midnight)).toBe('FREQ=MINUTELY whose time filters never match a time it steps on');
    expect(timeProblem(rule('FREQ=MINUTELY;BYHOUR=9;BYMINUTE=0'), midnight)).toBe(tooMany('MINUTELY')); // cached
    // Refused before ical.js sees it: a listing of a series from 1990 answers at once.
    const p = parts(...vevent('UID:sec', 'DTSTART:19900101T030000Z', 'DTEND:19900101T030100Z', 'RRULE:FREQ=SECONDLY;BYHOUR=3;BYMINUTE=0;BYSECOND=0'));
    const r = expandSeries(p, { from: d('2026-10-19T00:00:00Z'), to: d('2026-10-26T00:00:00Z'), zone: NY });
    expect(r).toMatchObject({ truncated: 'rule', ruleProblem: tooMany('SECONDLY') });
  });

  it('finds the first instance of a dense series whose walk can stray without reading every instance nearby', { timeout: 3000 }, () => {
    // Every second from 09:00 floating (13:00Z in New York), plus an all-day date years later.
    const dense = parts(...vevent('UID:dn', 'DTSTART:20261021T090000', 'DTEND:20261021T090001', 'RRULE:FREQ=SECONDLY', 'RDATE;VALUE=DATE:20300101'));
    expect(firstInstance(dense.master as Component, NY)?.toString()).toBe('2026-10-21T09:00:00');
    // An RDATE written another way that comes before the rule's first instance is still found.
    const early = parts(...vevent('UID:de', 'DTSTART:20261021T090000', 'DTEND:20261021T090001', 'RRULE:FREQ=MINUTELY', 'RDATE:20261021T120000Z'));
    expect(firstInstance(early.master as Component, NY)?.toString()).toBe('2026-10-21T12:00:00Z');
    // One nearby that an EXDATE removes leaves the walk waiting through the dense rule: past its bound it gives up, loudly.
    const gone = parts(...vevent('UID:dg', 'DTSTART:20261021T090000', 'DTEND:20261021T090001', 'RRULE:FREQ=MINUTELY', 'RDATE:20261021T200000Z', 'EXDATE:20261021T200000Z'));
    expect(() => firstInstance(gone.master as Component, NY, 100)).toThrow(/the series' first occurrence could not be located: the series has more than 100 occurrences/);
    expect(firstInstance(gone.master as Component, NY)?.toString()).toBe('2026-10-21T09:00:00');
  });

  it('reads a DURATION\'s hours as exact time and its days as calendar days, across a DST change', () => {
    const span = (...lines: string[]) => expandSeries(parts(...NY_TZ, ...vevent('UID:du', ...lines)), { from: d('2026-10-01T00:00:00Z'), to: d('2026-12-01T00:00:00Z'), zone: NY }).occurrences[0]!;
    // 00:30 EDT plus two hours is 01:30 EST (06:30Z), not the wall time 02:30 EST.
    expect(span('DTSTART;TZID=America/New_York:20261101T003000', 'DURATION:PT2H').end.toISOString()).toBe('2026-11-01T06:30:00.000Z');
    // A day is the same wall time the next day (noon to noon is 25 hours that weekend), then the hour.
    expect(span('DTSTART;TZID=America/New_York:20261031T120000', 'DURATION:P1DT1H').end.toISOString()).toBe('2026-11-01T18:00:00.000Z');
    // A negative one ends at the start.
    const back = span('DTSTART;TZID=America/New_York:20261031T120000', 'DURATION:-PT1H');
    expect(back.end.getTime()).toBe(back.start.getTime());
    // A series with a DURATION gives it to each instance nominally: noon to noon, 25 hours across the change (its own
    // first occurrence included); one with a DTEND gives every instance the same exact length (RFC 5545 §3.8.5.3).
    const ends = (...lines: string[]) =>
      expandSeries(parts(...NY_TZ, ...vevent('UID:ds', ...lines)), { from: d('2026-10-01T00:00:00Z'), to: d('2026-12-01T00:00:00Z'), zone: NY }).occurrences.map((o) => o.end.toISOString());
    expect(ends('DTSTART;TZID=America/New_York:20261031T120000', 'DURATION:P1D', 'RRULE:FREQ=WEEKLY;COUNT=2')).toEqual(['2026-11-01T17:00:00.000Z', '2026-11-08T17:00:00.000Z']);
    expect(ends('DTSTART;TZID=America/New_York:20261024T120000', 'DTEND;TZID=America/New_York:20261025T120000', 'RRULE:FREQ=WEEKLY;COUNT=2')).toEqual(['2026-10-25T16:00:00.000Z', '2026-11-01T16:00:00.000Z']);
  });

  it('names the other instances an exclusion would also remove, and gives up loudly past its bound', () => {
    const p = parts(...NY_TZ, ...vevent('UID:ax', 'DTSTART;TZID=America/New_York:20261021T000000', 'DURATION:PT1M', 'RRULE:FREQ=HOURLY;COUNT=200', 'RDATE;VALUE=DATE:20261023'));
    const master = p.master as Component;
    const midnight = ICAL.Time.fromData({ year: 2026, month: 10, day: 23, hour: 0, minute: 0, second: 0, isDate: false }, (master.getFirstPropertyValue('dtstart') as ICAL.Time).zone);
    expect(alsoExcluded(master, midnight, '2026-10-23', d('2026-10-23T04:00:00Z'), NY)).toEqual(['2026-10-23T04:00:00Z']);
    expect(() => alsoExcluded(master, midnight, '2026-10-23', d('2026-10-23T04:00:00Z'), NY, 10)).toThrow(/the occurrences next to 2026-10-23 could not be located/);
    // A series of one kind only has nothing to collide with.
    expect(alsoExcluded(parts(...STANDUP).master as Component, midnight, '2026-10-23', d('2026-10-23T04:00:00Z'), NY)).toEqual([]);
  });

  it('removes an all-day date by an EXDATE at the midnight that starts it in the writer\'s zone, wherever it is read', () => {
    // An Outlook-style exception to an all-day series: the organizer's local midnight.
    const p = parts(...vevent('UID:ad', 'DTSTART;VALUE=DATE:20261019', 'DTEND;VALUE=DATE:20261020', 'RRULE:FREQ=WEEKLY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20261026T000000'));
    for (const zone of [NY, 'Europe/Berlin', 'Asia/Tokyo', 'UTC']) {
      expect(expandSeries(p, { from: d('2026-10-01T00:00:00Z'), to: d('2026-12-01T00:00:00Z'), zone }).occurrences.map((o) => o.occ), zone).toEqual(['2026-10-19', '2026-11-02']);
    }
  });

  it('lists the first instance and the overrides of a rule it refuses to walk, and says why', () => {
    // FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30 spins forever inside ical.js: it must never reach it.
    const p = parts(
      ...vevent('UID:z', 'DTSTART:20261020T130000Z', 'DTEND:20261020T140000Z', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', 'SUMMARY:Z'),
      ...vevent('UID:z', 'RECURRENCE-ID:20261022T130000Z', 'DTSTART:20261022T150000Z', 'SUMMARY:Z moved'),
    );
    const r = expandSeries(p, { from: d('2026-10-19T00:00:00Z'), to: d('2026-10-26T00:00:00Z'), zone: NY });
    expect(r).toMatchObject({ truncated: 'rule', ruleProblem: 'BYMONTH and BYMONTHDAY name a day that never occurs' });
    expect(r.occurrences.map((o) => [o.occ, o.isOverride])).toEqual([
      ['2026-10-20T13:00:00Z', false],
      ['2026-10-22T13:00:00Z', true],
    ]);
    expect(() => seriesWalker(p.master as Component, NY)).toThrow(UnexpandableRuleError);
    expect(() => findOccurrence(p, '2026-10-21T13:00:00Z', NY)).toThrow(/repeat rule cannot be expanded \(BYMONTH and BYMONTHDAY/);
    // An override is found without walking the rule at all.
    expect(findOccurrence(p, '2026-10-22T13:00:00Z', NY)).toMatchObject({ isOverride: true });
    expect(() => rulePosition(p.master as Component, d('2026-10-22T13:00:00Z'), NY)).toThrow(UnexpandableRuleError);
  });

  it('turns an ical.js failure (at the start or mid-walk) into a reported stop, keeping what it found', () => {
    // ical.js refuses to construct this iterator ("Malformed values in BYDAY combined with BYMONTHDAY parts").
    const malformed = parts(...vevent('UID:m', 'DTSTART:20261020T130000Z', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=31;BYDAY=MO;BYMONTH=2'));
    const r1 = expandSeries(malformed, { from: d('2026-10-19T00:00:00Z'), to: d('2026-10-26T00:00:00Z'), zone: NY });
    expect(r1).toMatchObject({ truncated: 'rule', ruleProblem: expect.stringMatching(/Malformed values/) });
    expect(r1.occurrences).toHaveLength(1);
    expect(() => rulePosition(malformed.master as Component, d('2026-10-22T13:00:00Z'), NY)).toThrow(/Malformed values/);
    // 600 excluded days in a row (ical.js gave up after 500): the walk skips them and finds the next one.
    const exdates = Array.from({ length: 600 }, (_, i) => `EXDATE:${new Date(Date.UTC(2026, 9, 21 + i, 13)).toISOString().replace(/[-:]|\.000/g, '')}`);
    const holey = parts(...vevent('UID:e', 'DTSTART:20261020T130000Z', 'DTEND:20261020T140000Z', 'RRULE:FREQ=DAILY', ...exdates));
    const r2 = expandSeries(holey, { from: d('2026-10-19T00:00:00Z'), to: d('2028-07-01T00:00:00Z'), zone: NY });
    expect(r2.truncated).toBeUndefined();
    expect(r2.occurrences.slice(0, 3).map((o) => o.occ)).toEqual(['2026-10-20T13:00:00Z', '2028-06-12T13:00:00Z', '2028-06-13T13:00:00Z']);
    // Five weeks of excluded days on an every-minute rule: more instances than one walk may skip, a reported stop.
    const weeks = Array.from({ length: 35 }, (_, i) => `EXDATE;VALUE=DATE:${new Date(Date.UTC(2026, 9, 21 + i)).toISOString().slice(0, 10).replace(/-/g, '')}`);
    const minutely = parts(...vevent('UID:n', 'DTSTART:20261020T130000Z', 'RRULE:FREQ=MINUTELY', ...weeks));
    const r3 = expandSeries(minutely, { from: d('2026-10-19T00:00:00Z'), to: d('2026-10-26T00:00:00Z'), zone: NY });
    expect(r3).toMatchObject({ truncated: 'rule', ruleProblem: `more than ${MAX_SKIPPED} excluded occurrences` });
    expect(r3.occurrences).toHaveLength(11 * 60);
  });

  it('skips instances far before the window cheaply, still finding an override moved into it from there', () => {
    const p = parts(
      ...vevent('UID:y', 'DTSTART;VALUE=DATE:19900101', 'DTEND;VALUE=DATE:19900102', 'RRULE:FREQ=DAILY', 'SUMMARY:Daily'),
      // The 1995-06-01 instance was moved into the window.
      ...vevent('UID:y', 'RECURRENCE-ID;VALUE=DATE:19950601', 'DTSTART;VALUE=DATE:20261021', 'DTEND;VALUE=DATE:20261022', 'SUMMARY:Moved far'),
    );
    const r = expandSeries(p, { from: d('2026-10-20T04:00:00Z'), to: d('2026-10-22T04:00:00Z'), zone: NY });
    expect(r.truncated).toBeUndefined();
    expect(r.occurrences.map((o) => [o.occ, o.startYmd, textProp(o.comp, 'summary')])).toEqual([
      ['2026-10-20', '2026-10-20', 'Daily'],
      ['2026-10-21', '2026-10-21', 'Daily'],
      ['1995-06-01', '2026-10-21', 'Moved far'],
    ]);
    expect(findOccurrence(p, '2026-10-21', NY)).toMatchObject({ startYmd: '2026-10-21', isOverride: false });
    expect(rulePosition(p.master as Component, d('2026-10-21T04:00:00Z'), NY).before).toBe(13442);
  });
});

describe('the display zone and the day zone', () => {
  const window = { from: d('2026-10-18T00:00:00Z'), to: d('2026-10-26T00:00:00Z'), zone: NY };
  const view = (p: EventParts, dayZone?: string) =>
    expandSeries(p, { ...window, ...(dayZone ? { dayZone } : {}) }).occurrences.map((o) => [o.occ, o.start.toISOString(), o.end.toISOString()]);
  const floating = parts(...vevent('UID:f', 'DTSTART:20261020T090000', 'DTEND:20261020T100000', 'RRULE:FREQ=DAILY;COUNT=3'));
  // A zoned series with a floating EXDATE: excluded by its reading in the display zone.
  const zoned = parts(
    ...NY_TZ,
    ...vevent('UID:zx', 'DTSTART;TZID=America/New_York:20261020T090000', 'DTEND;TZID=America/New_York:20261020T100000', 'RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20261022T090000'),
  );
  const allDay = parts(
    ...vevent('UID:a', 'DTSTART;VALUE=DATE:20261020', 'DTEND;VALUE=DATE:20261021', 'RRULE:FREQ=DAILY;COUNT=2'),
    ...vevent('UID:a', 'RECURRENCE-ID;VALUE=DATE:20261021', 'DTSTART;VALUE=DATE:20261023', 'DTEND;VALUE=DATE:20261024'),
  );

  it('reads floating values and makes keys in the display zone, whatever the day zone', () => {
    expect(view(floating).map((o) => o[1])).toEqual(['2026-10-20T13:00:00.000Z', '2026-10-21T13:00:00.000Z', '2026-10-22T13:00:00.000Z']);
    expect(view(zoned).map((o) => o[0])).toEqual(['2026-10-20T13:00:00Z', '2026-10-21T13:00:00Z', '2026-10-23T13:00:00Z', '2026-10-24T13:00:00Z']);
    for (const dayZone of ['Europe/London', 'Asia/Tokyo', 'UTC']) {
      expect(view(floating, dayZone), dayZone).toEqual(view(floating));
      expect(view(zoned, dayZone), dayZone).toEqual(view(zoned));
    }
  });

  it('bounds all-day occurrences (natural, moved and single) by midnights in the day zone, keyed by date', () => {
    expect(view(allDay, 'Asia/Tokyo')).toEqual([
      ['2026-10-20', '2026-10-19T15:00:00.000Z', '2026-10-20T15:00:00.000Z'],
      ['2026-10-21', '2026-10-22T15:00:00.000Z', '2026-10-23T15:00:00.000Z'],
    ]);
    expect(view(allDay, 'Europe/London')[0]).toEqual(['2026-10-20', '2026-10-19T23:00:00.000Z', '2026-10-20T23:00:00.000Z']);
    expect(view(allDay)[0]).toEqual(['2026-10-20', '2026-10-20T04:00:00.000Z', '2026-10-21T04:00:00.000Z']);
    const one = parts(...vevent('UID:o', 'DTSTART;VALUE=DATE:20261020'));
    expect(view(one, 'Asia/Tokyo')).toEqual([[undefined, '2026-10-19T15:00:00.000Z', '2026-10-20T15:00:00.000Z']]);
    expect(singleOccurrence(one.master as Component, NY, 'Europe/London').start.toISOString()).toBe('2026-10-19T23:00:00.000Z');
    expect(singleOccurrence(one.master as Component, NY).start.toISOString()).toBe('2026-10-20T04:00:00.000Z');
  });

  it('finds an occurrence by the display zone\'s key, its all-day days in the day zone', () => {
    const tokyo = { dayZone: 'Asia/Tokyo' };
    expect(findOccurrence(floating, '2026-10-21T13:00:00Z', NY, tokyo)).toMatchObject({ occ: '2026-10-21T13:00:00Z', start: d('2026-10-21T13:00:00Z') });
    expect(findOccurrence(allDay, '2026-10-20', NY, tokyo)).toMatchObject({ isOverride: false, start: d('2026-10-19T15:00:00Z') });
    expect(findOccurrence(allDay, '2026-10-21', NY, tokyo)).toMatchObject({ isOverride: true, startYmd: '2026-10-23', start: d('2026-10-22T15:00:00Z') });
    expect(findOccurrence(allDay, '2026-10-21', NY)).toMatchObject({ start: d('2026-10-23T04:00:00Z') });
  });

  it('starts a DATE instance of a timed series at its midnight in the display zone, so the walk is not ended before a timed one', () => {
    // Walked in New York's order: the 21st's midnight (04:00Z), then 05:00Z. From Los Angeles's midnight (07:00Z) the
    // DATE instance would look past a window ending at 06:00Z and end the walk before the 05:00Z instance.
    const p = parts(
      ...NY_TZ,
      ...vevent('UID:m', 'DTSTART;TZID=America/New_York:20261020T090000', 'DTEND;TZID=America/New_York:20261020T100000', 'RDATE;VALUE=DATE:20261021', 'RDATE:20261021T050000Z'),
    );
    const r = expandSeries(p, { from: d('2026-10-20T00:00:00Z'), to: d('2026-10-21T06:00:00Z'), zone: NY, dayZone: 'America/Los_Angeles' });
    expect(r.occurrences.map((o) => [o.occ, o.start.toISOString()])).toEqual([
      ['2026-10-20T13:00:00Z', '2026-10-20T13:00:00.000Z'],
      ['2026-10-21', '2026-10-21T04:00:00.000Z'],
      ['2026-10-21T05:00:00Z', '2026-10-21T05:00:00.000Z'],
    ]);
  });
});
