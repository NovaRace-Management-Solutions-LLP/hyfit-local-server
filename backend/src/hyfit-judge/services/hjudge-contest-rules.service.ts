import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { HjudgeDbService } from '../hjudge-db.service';
import {
  CONTEST_RULES_KIND,
  CONTEST_RULES_VERSION,
  ContestRule,
  ContestRuleBand,
  ContestRulesDocument,
  ContestRulesError,
  StationCriteria,
  contestStationNames,
  defaultContestRules,
  normaliseContestRule,
  parseContestRulesDocument,
} from '../hjudge-contest-rules.util';

/**
 * Completion criteria for a HYFIT event — the reps, loads and distances a judge
 * reads at each station before tapping Complete.
 *
 * These were eight const arrays inside the judge APK until migration 100. That
 * meant a wrong rep count was a rebuild, a re-sign and a re-install on every
 * tablet at the venue, which on an event morning is not a fix at all. They are
 * rows now, per event, edited in the console and pulled by the tablets.
 *
 * THREE READS, deliberately different:
 *
 *   the console   every contest with every band, for editing.
 *   the tablets   the same document, cached to the device, because a judge at
 *                 station 3 with no wifi still has to know what 30 reps means.
 *   the export    the console read plus provenance, as a file.
 *
 * WHAT THIS SERVICE DOES NOT DO is decide which band an athlete is in. That is
 * `bandForAge` in the util, and it runs on the tablet — the device holds the
 * roster and the date of birth already, and a judge whose server is unreachable
 * must still get the right loads for a twelve-year-old. Putting the resolution
 * here would have made the criteria panel a network call.
 */
@Injectable()
export class HjudgeContestRulesService {
  private readonly logger = new Logger(HjudgeContestRulesService.name);

  constructor(private readonly db: HjudgeDbService) {}

  /* ------------------------------------------------------------------ read */

  /**
   * Every contest rule for the event, bands folded in.
   *
   * One query with a lateral aggregate rather than two and a join in JS: a band
   * is meaningless apart from its contest, and returning them separately would
   * make an empty-bands contest indistinguishable from a missing one at the
   * point where the console decides whether to draw an editor.
   */
  async list(eventId: string): Promise<ContestRule[]> {
    const { rows } = await this.db.q(
      `SELECT r.contest_id, r.name, r.time_slot, r.contest_date,
              r.shows_athlete_age, r.out_of_band_label, r.sort_order,
              COALESCE(b.bands, '[]'::jsonb) AS bands
         FROM hyfit_v2.contest_rules r
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(
                    jsonb_build_object(
                      'label',           band.label,
                      'minAge',          band.min_age,
                      'maxAge',          band.max_age,
                      'runDistance',     band.run_distance,
                      'runDistanceUnit', band.run_distance_unit,
                      'stations',        band.stations)
                    ORDER BY band.sort_order, band.min_age NULLS LAST
                  ) AS bands
             FROM hyfit_v2.contest_rule_bands band
            WHERE band.rule_id = r.id
         ) b ON true
        WHERE r.event_id = $1
        ORDER BY r.sort_order,
                 -- Contest ids are text but read as numbers, so '10' must not
                 -- sort between '1' and '2' on a screen an organiser scans.
                 CASE WHEN r.contest_id ~ '^[0-9]+$'
                      THEN r.contest_id::bigint ELSE NULL END NULLS LAST,
                 r.contest_id`,
      [eventId],
    );

    return rows.map((row) => ({
      contestId: String(row.contest_id),
      name: String(row.name),
      timeSlot: String(row.time_slot ?? ''),
      contestDate: row.contest_date ? isoDate(row.contest_date) : '',
      showsAthleteAge: Boolean(row.shows_athlete_age),
      outOfBandLabel: String(row.out_of_band_label ?? ''),
      bands: (row.bands as ContestRuleBand[]).map((band) => ({
        label: String(band.label ?? ''),
        minAge: band.minAge === null || band.minAge === undefined ? null : Number(band.minAge),
        maxAge: band.maxAge === null || band.maxAge === undefined ? null : Number(band.maxAge),
        runDistance:
          band.runDistance === null || band.runDistance === undefined
            ? null
            : Number(band.runDistance),
        runDistanceUnit: String(band.runDistanceUnit ?? 'm') || 'm',
        stations: (band.stations ?? []) as StationCriteria[],
      })),
    }));
  }

  /** The console read: the rules plus what the screen needs around them. */
  async listForConsole(eventId: string) {
    const contests = await this.list(eventId);
    const event = await this.db.q1<{ event_date: Date | null }>(
      `SELECT event_date FROM hyfit_v2.events WHERE id = $1`,
      [eventId],
    );
    return {
      contests,
      stationNames: [...contestStationNames],
      /* The event's own date, because an AGE-BANDED contest cannot resolve
         without one and the failure is invisible from this screen otherwise.
         An athlete's age is taken on the contest date, or the event date when
         the contest names none — so an event with no date makes the age
         unknowable for everybody, and every banded contest silently shows a
         judge nothing while the unbanded ones carry on working. The console is
         where that is fixable, so it is where it has to be visible. */
      eventDate: event?.event_date ? isoDate(event.event_date) : '',
      /* Offered as a seed, not applied. An event with no rules yet needs a way
         to start from what the tablets used to ship with; an event that has
         been edited must never have that quietly reapplied over the top. */
      defaultsAvailable: contests.length === 0,
    };
  }

  /**
   * The tablet read.
   *
   * The whole catalogue in one response, which the app stores and resolves
   * against offline. It is small — a dozen contests of six stations — and the
   * alternative, a request per athlete, is a request at the moment a judge has
   * the worst connectivity and the least patience.
   */
  async listForDevice(eventId: string) {
    const contests = await this.list(eventId);
    const event = await this.db.q1<{ event_date: Date | null }>(
      `SELECT event_date FROM hyfit_v2.events WHERE id = $1`,
      [eventId],
    );
    return {
      version: CONTEST_RULES_VERSION,
      kind: CONTEST_RULES_KIND,
      eventDate: event?.event_date ? isoDate(event.event_date) : '',
      stationNames: [...contestStationNames],
      contests,
      fetchedAt: new Date().toISOString(),
    };
  }

  /** The export document: the console read plus where and when it came from. */
  async exportDocument(eventId: string): Promise<ContestRulesDocument> {
    const contests = await this.list(eventId);
    const event = await this.db.q1<{ name: string }>(
      `SELECT name FROM hyfit_v2.events WHERE id = $1`,
      [eventId],
    );
    return {
      version: CONTEST_RULES_VERSION,
      kind: CONTEST_RULES_KIND,
      exportedAt: new Date().toISOString(),
      event: { id: eventId, name: event?.name ?? '' },
      stationNames: [...contestStationNames],
      contests,
    };
  }

  /* ----------------------------------------------------------------- write */

  /**
   * Create or replace one contest's rules.
   *
   * Replace and not merge: the bands ARE the rule, and a partial update would
   * leave an event carrying a band the admin believed they had deleted. The
   * whole set arrives together from the editor, so this is also the shape the
   * screen already has.
   */
  async upsert(eventId: string, body: unknown) {
    const rule = this.parseOne(body);
    await this.db.tx(async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO hyfit_v2.contest_rules
           (event_id, contest_id, name, time_slot, contest_date,
            shows_athlete_age, out_of_band_label)
         VALUES ($1, $2, $3, $4, NULLIF($5::text, '')::date, $6, $7)
         ON CONFLICT (event_id, contest_id) DO UPDATE
           SET name = EXCLUDED.name,
               time_slot = EXCLUDED.time_slot,
               contest_date = EXCLUDED.contest_date,
               shows_athlete_age = EXCLUDED.shows_athlete_age,
               out_of_band_label = EXCLUDED.out_of_band_label
         RETURNING id`,
        [
          eventId,
          rule.contestId,
          rule.name,
          rule.timeSlot,
          rule.contestDate,
          rule.showsAthleteAge,
          rule.outOfBandLabel,
        ],
      );
      await this.writeBands(client, eventId, rows[0].id, rule.bands);
    });
    return { contest: (await this.list(eventId)).find((c) => c.contestId === rule.contestId) };
  }

  async remove(eventId: string, contestId: string) {
    const { rowCount } = await this.db.q(
      `DELETE FROM hyfit_v2.contest_rules WHERE event_id = $1 AND contest_id = $2`,
      [eventId, String(contestId).trim()],
    );
    if (!rowCount) throw new NotFoundException('No rules stored for that contest');
    return { deleted: contestId };
  }

  /**
   * Import a document.
   *
   * `replace` empties the event's rules first, so what is stored afterwards is
   * exactly the file — the mode you want when moving an event's configuration
   * from prod to a venue server, where "nearly the same" is the failure.
   * `merge` upserts the contests the file names and leaves the rest, for
   * pulling one corrected contest across.
   *
   * ONE TRANSACTION either way. A half-applied import would put a venue's
   * tablets on a mixture of two events' loads, and the judge would have no way
   * to tell.
   */
  async importDocument(
    eventId: string,
    payload: unknown,
    mode: 'replace' | 'merge' = 'replace',
  ) {
    let document: ContestRulesDocument;
    try {
      document = parseContestRulesDocument(payload);
    } catch (error) {
      if (error instanceof ContestRulesError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    if (mode === 'replace' && document.contests.length === 0) {
      throw new BadRequestException(
        'That file contains no contests. Importing it as a replace would delete every rule on this event — use merge, or check the file.',
      );
    }

    const before = await this.list(eventId);
    const beforeIds = new Set(before.map((c) => c.contestId));

    await this.db.tx(async (client) => {
      if (mode === 'replace') {
        // The bands go with them: the composite FK cascades.
        await client.query(
          `DELETE FROM hyfit_v2.contest_rules WHERE event_id = $1`,
          [eventId],
        );
      }
      for (const [index, rule] of document.contests.entries()) {
        const { rows } = await client.query<{ id: string }>(
          `INSERT INTO hyfit_v2.contest_rules
             (event_id, contest_id, name, time_slot, contest_date,
              shows_athlete_age, out_of_band_label, sort_order)
           VALUES ($1, $2, $3, $4, NULLIF($5::text, '')::date, $6, $7, $8)
           ON CONFLICT (event_id, contest_id) DO UPDATE
             SET name = EXCLUDED.name,
                 time_slot = EXCLUDED.time_slot,
                 contest_date = EXCLUDED.contest_date,
                 shows_athlete_age = EXCLUDED.shows_athlete_age,
                 out_of_band_label = EXCLUDED.out_of_band_label,
                 sort_order = EXCLUDED.sort_order
           RETURNING id`,
          [
            eventId,
            rule.contestId,
            rule.name,
            rule.timeSlot,
            rule.contestDate,
            rule.showsAthleteAge,
            rule.outOfBandLabel,
            index,
          ],
        );
        await this.writeBands(client, eventId, rows[0].id, rule.bands);
      }
    });

    const created = document.contests.filter((c) => !beforeIds.has(c.contestId)).length;
    const removed =
      mode === 'replace'
        ? before.filter(
            (c) => !document.contests.some((d) => d.contestId === c.contestId),
          ).length
        : 0;

    this.logger.log(
      `Contest rules imported for event ${eventId}: mode=${mode} contests=${document.contests.length} created=${created} removed=${removed}`,
    );

    return {
      mode,
      imported: document.contests.length,
      created,
      updated: document.contests.length - created,
      removed,
      contests: await this.list(eventId),
    };
  }

  /**
   * Seed the event from what the APK used to carry.
   *
   * Refuses an event that already has rules rather than merging into them. The
   * defaults are one edition's loads, and quietly folding them into an event
   * somebody has already corrected would undo that correction invisibly —
   * exactly the failure mode this whole migration is about.
   */
  async seedDefaults(eventId: string) {
    const existing = await this.list(eventId);
    if (existing.length) {
      throw new BadRequestException(
        `This event already has rules for ${existing.length} contest(s). Delete them, or import a file with replace, rather than seeding over the top.`,
      );
    }
    return this.importDocument(
      eventId,
      {
        version: CONTEST_RULES_VERSION,
        kind: CONTEST_RULES_KIND,
        stationNames: [...contestStationNames],
        contests: defaultContestRules(),
      },
      'replace',
    );
  }

  /* --------------------------------------------------------------- helpers */

  private parseOne(body: unknown): ContestRule {
    try {
      return normaliseContestRule(body);
    } catch (error) {
      if (error instanceof ContestRulesError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
  }

  /** Bands are rewritten wholesale — see `upsert` for why. */
  private async writeBands(
    client: { query: (text: string, params?: unknown[]) => Promise<unknown> },
    eventId: string,
    ruleId: string,
    bands: ContestRuleBand[],
  ) {
    await client.query(
      `DELETE FROM hyfit_v2.contest_rule_bands WHERE rule_id = $1`,
      [ruleId],
    );
    for (const [index, band] of bands.entries()) {
      await client.query(
        `INSERT INTO hyfit_v2.contest_rule_bands
           (rule_id, event_id, label, min_age, max_age,
            run_distance, run_distance_unit, stations, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
        [
          ruleId,
          eventId,
          band.label,
          band.minAge,
          band.maxAge,
          band.runDistance,
          band.runDistanceUnit,
          JSON.stringify(band.stations),
          index,
        ],
      );
    }
  }
}

/* `date` comes back from pg as a Date at local midnight. toISOString() would
   shift it a day either side of UTC, which for a contest date is the difference
   between day one and day two of the event. */
function isoDate(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
