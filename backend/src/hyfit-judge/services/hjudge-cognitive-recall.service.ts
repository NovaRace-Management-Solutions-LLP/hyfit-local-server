import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { HjudgeDbService } from '../hjudge-db.service';
import { HjudgeRaceResultService } from './hjudge-raceresult.service';
import { HjudgeWaveSequencesService } from './hjudge-wave-sequences.service';
import { resolveUpdateFields, type UpdateFieldKey } from '../hjudge-update-mapping.util';
import {
  cognitiveAdjustment,
  cognitiveColors,
  cognitiveSequenceLength,
} from '../hjudge-race-rules';
import {
  assetKey,
  bibKey,
  isDoublesContest,
  isDoublesContestId,
  type CheckinRoster,
  type CheckinRosterEntry,
} from '../hjudge-checkin-rr.util';
import { cleanWaveLabel, waveKeyOf } from '../hjudge-wave-key.util';
import type { HjudgeUser } from '../hjudge-auth.guard';
import { randomBytes, randomUUID } from 'node:crypto';

export type RecallMode = 'judge' | 'kiosk';
export type CategoryRecallMode = 'team' | 'individual';

/** A category's key in events.cognitive_recall_categories (migration 156). */
export const recallCategoryKey = (category: unknown) =>
  String(category ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

const clubKey = (club: unknown) =>
  String(club ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');

/** The automatic rule: a doubles contest is a team (the judge app's rule). */
const autoMode = (entry: CheckinRosterEntry): CategoryRecallMode =>
  isDoublesContestId(entry.person.contestId) || isDoublesContest(entry.person.category)
    ? 'team'
    : 'individual';

/**
 * An athlete's partner in a team category: the one other athlete in the same
 * category with the same club (a team IS the club — see `findTeammates`).
 * Matched by category rather than contest id because the category is what
 * Event Control chose as a team on the Recall screen.
 */
export function recallPartner(
  roster: CheckinRoster,
  entry: CheckinRosterEntry,
): { partner: CheckinRosterEntry | null; problem: string } {
  const club = clubKey(entry.person.club);
  if (!club) return { partner: null, problem: 'Your team has no team name in the start list.' };
  const category = recallCategoryKey(entry.person.category);
  const others = roster.entries.filter(
    (other) =>
      bibKey(other.person.bib) !== bibKey(entry.person.bib) &&
      recallCategoryKey(other.person.category) === category &&
      clubKey(other.person.club) === club,
  );
  if (others.length === 0) return { partner: null, problem: 'Your partner was not found in the start list.' };
  if (others.length > 1) {
    return { partner: null, problem: `${others.length + 1} athletes share your team name in the start list.` };
  }
  return { partner: others[0], problem: '' };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actorId = (user?: HjudgeUser | null) =>
  user && UUID.test(String(user.id ?? '')) ? user.id : null;

const UNDEFINED_TABLE = '42P01';
const UNDEFINED_COLUMN = '42703';
const UNIQUE_VIOLATION = '23505';

const TEAM_MIGRATION_MISSING =
  'Team recall needs migration 156 on this database. Apply backend/sql/156_hyfit_v2_recall_team_categories.sql and try again.';

const ENTRY_TIME_MIGRATION_MISSING =
  'The recall entry time needs migration 158 on this database. Apply backend/sql/158_hyfit_v2_recall_entry_time.sql and try again.';

/** Longest entry time accepted from a kiosk: anything above is a broken clock. */
const MAX_ENTRY_MS = 60 * 60 * 1000;

const MIGRATION_MISSING =
  'The finish-line recall needs migration 154 on this database. Apply backend/sql/154_hyfit_v2_cognitive_recall_kiosk.sql and try again.';

type RecallRow = {
  id: string;
  bib: string;
  athleteName: string | null;
  waveKey: string;
  waveLabel: string | null;
  response: string[];
  sequence: string[];
  correctCount: number;
  penaltySeconds: number;
  bonusSeconds: number;
  submittedAt: string;
  submittedByName: string | null;
  deviceLabel: string | null;
  raceresultStatus: 'pending' | 'written' | 'failed' | 'skipped';
  raceresultError: string | null;
  clearedAt: string | null;
  clearedByName: string | null;
  clearReason: string | null;
  pairGroup: string | null;
  partnerBib: string | null;
  enteredByBib: string | null;
  /** How long the athlete took to tap the colours ("Yes, enter my colours" to
   *  "Submit my colours"), measured on the kiosk. Null on an entry from before
   *  migration 158, or from a kiosk that did not send it. */
  entryMs: number | null;
};

/** The athlete's team in a team category, after the pairing was checked. */
type Team = { partner: CheckinRosterEntry | null; problem: string } | null;

/**
 * Cognitive recall at the finish line (migration 154), for the HYFIT Recall app.
 *
 * At the start the wave's colours are shown on an LED (/hyfitgames/led). After
 * the race the athlete scans their wristband at the kiosk and taps the ten
 * colours back; this scores the entry against THEIR WAVE's sequence (152) and
 * writes the same four RaceResult fields the judge app's submission writes.
 *
 * The kiosk never receives the sequence — not before the entry and not after.
 * Athletes from the same wave queue at the same kiosk, so showing the answer
 * to one would show it to the next. The result is the count and the
 * penalty/bonus only.
 *
 * One active entry per athlete. A second attempt is refused until Event
 * Control clears the first on the admin Recall screen.
 */
@Injectable()
export class HjudgeCognitiveRecallService {
  private readonly logger = new Logger(HjudgeCognitiveRecallService.name);

  constructor(
    private readonly db: HjudgeDbService,
    private readonly raceResult: HjudgeRaceResultService,
    private readonly waveSequences: HjudgeWaveSequencesService,
  ) {}

  /** The event's recall mode; 'judge' on a database without 154. */
  async recallMode(eventId: string): Promise<RecallMode> {
    try {
      const row = await this.db.q1<{ mode: string | null }>(
        `SELECT cognitive_recall_mode AS mode FROM events WHERE id = $1`,
        [eventId],
      );
      return row?.mode === 'kiosk' ? 'kiosk' : 'judge';
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_COLUMN) return 'judge';
      throw error;
    }
  }

  async setRecallMode(eventId: string, mode: string, user: HjudgeUser) {
    if (mode !== 'judge' && mode !== 'kiosk') {
      throw new BadRequestException("Recall mode must be 'judge' or 'kiosk'");
    }
    try {
      await this.db.q(
        `UPDATE events SET cognitive_recall_mode = $2 WHERE id = $1`,
        [eventId, mode],
      );
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_COLUMN) {
        throw new ServiceUnavailableException(MIGRATION_MISSING);
      }
      throw error;
    }
    await this.audit(user, eventId, 'cognitive_recall.mode', { mode });
    return this.listForConsole(eventId);
  }

  /**
   * Who scanned in at the kiosk, and whether they can enter colours.
   *
   * Accepts whatever the athlete has: the wristband QR, the transponder, or a
   * bib typed in by hand.
   */
  async lookup(eventId: string, code: string) {
    const { entry, roster } = await this.findAthlete(eventId, code);
    const mode = await this.recallMode(eventId);
    const person = entry.person;
    const waveKey = waveKeyOf(person.wave, person.contestDate);
    const waves = await this.waveSequences.mapForEvent(eventId);
    const existing = await this.activeFor(eventId, person.bib);
    const team = await this.teamFor(eventId, roster, entry);
    const partner = team?.partner ?? null;
    const partnerExisting = partner ? await this.activeFor(eventId, partner.person.bib) : null;

    let blocked = '';
    if (mode !== 'kiosk') {
      blocked =
        'Finish-line recall is not switched on for this event. Ask Event Control to turn it on in the admin Recall screen.';
    } else if (!waveKey) {
      blocked = 'You have no wave in the start list. Please see Event Control.';
    } else if (!waves.byKey.has(waveKey)) {
      blocked = `Wave ${cleanWaveLabel(person.wave)} has no colours yet. Please see Event Control.`;
    } else if (existing) {
      blocked =
        existing.enteredByBib && bibKey(existing.enteredByBib) !== bibKey(person.bib)
          ? 'Your partner has already entered the colours for your team. Please see Event Control if this is wrong.'
          : 'You have already entered your colours. Please see Event Control if this is wrong.';
    } else if (team?.problem) {
      blocked = `${team.problem} A team's colours are entered once for both partners, so please see Event Control.`;
    } else if (partnerExisting) {
      blocked = `Your partner ${partner!.person.name} has already entered colours. Please see Event Control if this is wrong.`;
    }

    return {
      athlete: {
        bib: person.bib,
        name: person.name,
        category: person.category,
        wave: cleanWaveLabel(person.wave),
        waveKey,
      },
      // A team category: this entry counts for both partners.
      team: partner ? { partner: { bib: partner.person.bib, name: partner.person.name } } : null,
      canEnter: !blocked,
      blocked,
      // The athlete's own earlier result, never the sequence.
      previous: existing ? this.publicResult(existing) : null,
    };
  }

  /** Score one kiosk entry and hand it to RaceResult. */
  async submit(
    eventId: string,
    body: {
      code?: string;
      bib?: string;
      response?: unknown;
      operationId?: string;
      deviceLabel?: string;
      entryMs?: unknown;
    },
    // Null from the kiosk, which has no staff sign-in (its key is the
    // credential); a staff session when one is used.
    user: HjudgeUser | null = null,
  ) {
    const operationId = String(body?.operationId ?? '').trim();
    if (!UUID.test(operationId)) {
      throw new BadRequestException('A recall must carry a uuid operationId');
    }
    const response = this.validResponse(body?.response);
    const entryMs = this.validEntryMs(body?.entryMs);

    // A resend of an entry that already landed (the tablet lost the reply):
    // the original result, not a duplicate error.
    const replay = await this.byOperation(operationId);
    if (replay) return { ...(await this.resultFor(replay)), replayed: true };

    if ((await this.recallMode(eventId)) !== 'kiosk') {
      throw new ConflictException(
        'Finish-line recall is not switched on for this event. Ask Event Control to turn it on in the admin Recall screen.',
      );
    }

    const { entry, roster } = await this.findAthlete(eventId, String(body?.code ?? body?.bib ?? ''));
    const person = entry.person;
    const team = await this.teamFor(eventId, roster, entry);
    if (team?.problem) {
      throw new ConflictException(
        `${team.problem} A team's colours are entered once for both partners, so please see Event Control.`,
      );
    }
    const partner = team?.partner ?? null;
    const waveKey = waveKeyOf(person.wave, person.contestDate);
    if (!waveKey) {
      throw new ConflictException('You have no wave in the start list. Please see Event Control.');
    }
    const waves = await this.waveSequences.mapForEvent(eventId);
    const sequence = waves.byKey.get(waveKey);
    if (!sequence) {
      throw new ConflictException(
        `Wave ${cleanWaveLabel(person.wave)} has no colours yet. Please see Event Control.`,
      );
    }

    const score = cognitiveAdjustment(response, sequence);
    const label = cleanWaveLabel(person.wave);
    const device = String(body?.deviceLabel ?? '').slice(0, 120) || null;
    const pairGroup = partner ? randomUUID() : null;
    let ids: string[];
    try {
      ids = await this.db.tx(async (client) => {
        const insert = async (
          rowOperation: string | null,
          bib: string,
          name: string,
          partnerBib: string | null,
        ) => {
          const params: unknown[] = [
            eventId,
            rowOperation,
            bib,
            name,
            waveKey,
            label,
            sequence,
            response,
            score.correctCount,
            score.penaltySeconds,
            score.bonusSeconds,
            actorId(user),
            device,
          ];
          // Optional columns only when there is a value for them, so an entry
          // without one still works on a database without that migration:
          // team columns (156) on a team entry, entry_ms (158) when timed.
          let extraCols = '';
          let extraVals = '';
          const extra = (column: string, value: unknown) => {
            params.push(value);
            extraCols += `, ${column}`;
            extraVals += `, $${params.length}`;
          };
          if (pairGroup) {
            extra('pair_group', pairGroup);
            extra('partner_bib', partnerBib);
            extra('entered_by_bib', person.bib);
          }
          // A team enters once, so both partners' rows carry the same time.
          if (entryMs !== null) extra('entry_ms', entryMs);
          const { rows } = await client.query<{ id: string }>(
            `INSERT INTO cognitive_recalls
               (event_id, operation_id, bib, athlete_name, wave_key, wave_label,
                sequence, response, correct_count, penalty_seconds, bonus_seconds,
                submitted_by, device_label${extraCols})
             VALUES ($1, COALESCE($2::uuid, gen_random_uuid()), $3, $4, $5, $6, $7, $8, $9, $10, $11,
                     (SELECT id FROM users WHERE id = $12), $13${extraVals})
             RETURNING id`,
            params,
          );
          return rows[0].id;
        };
        const own = await insert(operationId, person.bib, person.name, partner?.person.bib ?? null);
        // The partner's row: same score, its own (server-made) operation id.
        if (!partner) return [own];
        return [own, await insert(null, partner.person.bib, partner.person.name, person.bib)];
      });
    } catch (error) {
      const code = (error as { code?: string; constraint?: string }).code;
      if (code === UNDEFINED_TABLE) throw new ServiceUnavailableException(MIGRATION_MISSING);
      if (code === UNDEFINED_COLUMN) {
        throw new ServiceUnavailableException(
          /entry_ms/.test((error as Error).message ?? '') ? ENTRY_TIME_MIGRATION_MISSING : TEAM_MIGRATION_MISSING,
        );
      }
      if (code === UNIQUE_VIOLATION) {
        // Same operation raced itself in: answer as the replay would.
        const again = await this.byOperation(operationId);
        if (again) return { ...(await this.resultFor(again)), replayed: true };
        throw new ConflictException(
          partner
            ? 'Colours are already entered for you or your partner. Please see Event Control if this is wrong.'
            : 'You have already entered your colours. Please see Event Control if this is wrong.',
        );
      }
      throw error;
    }

    // Each partner's row writes its own bib: the same four fields, the same
    // values — what the judge app writes to both halves of a doubles race.
    const rows: RecallRow[] = [];
    for (const id of ids) rows.push(await this.writeToRaceResult(eventId, (await this.rowById(id))!));
    const [row, partnerRow] = rows;
    return {
      ...this.publicResult(row),
      partner: partnerRow
        ? { bib: partnerRow.bib, name: partnerRow.athleteName ?? '', saved: partnerRow.raceresultStatus === 'written' }
        : null,
      replayed: false,
    };
  }

  /** The admin Recall screen. */
  async listForConsole(eventId: string) {
    const mode = await this.recallMode(eventId);
    const event = await this.eventInfo(eventId);
    const kiosk = await this.kioskKey(eventId);
    const categories = await this.categoriesForConsole(eventId);
    try {
      const { rows } = await this.db.q<RecallRow>(
        `${this.selectRows()} WHERE r.event_id = $1 ORDER BY r.submitted_at DESC`,
        [eventId],
      );
      const active = rows.filter((row) => !row.clearedAt);
      return {
        mode,
        event,
        kiosk,
        categories,
        migrationApplied: true,
        recalls: rows,
        summary: {
          entries: active.length,
          perfect: active.filter((row) => row.correctCount === cognitiveSequenceLength).length,
          penalised: active.filter((row) => row.penaltySeconds > 0).length,
          notWritten: active.filter((row) => row.raceresultStatus !== 'written').length,
        },
      };
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        return {
          mode,
          event,
          kiosk,
          categories,
          migrationApplied: false,
          recalls: [],
          summary: { entries: 0, perfect: 0, penalised: 0, notWritten: 0 },
        };
      }
      throw error;
    }
  }

  /** Event Control lets an athlete try again. The old entry is kept, marked cleared. */
  async clear(eventId: string, recallId: string, reason: string, user: HjudgeUser) {
    if (!UUID.test(String(recallId ?? ''))) throw new BadRequestException('Unknown entry');
    const why = String(reason ?? '').trim();
    if (!why) throw new BadRequestException('Say why this entry is being cleared');
    const result = await this.db.q(
      `UPDATE cognitive_recalls
          SET cleared_at = now(), cleared_by = (SELECT id FROM users WHERE id = $3),
              clear_reason = $4, updated_at = now()
        WHERE event_id = $2 AND cleared_at IS NULL
          AND (id = $1
               -- A team entry is one row per partner: clearing either clears both.
               OR (to_jsonb(cognitive_recalls) ->> 'pair_group') =
                  (SELECT to_jsonb(x) ->> 'pair_group' FROM cognitive_recalls x WHERE x.id = $1))`,
      [recallId, eventId, actorId(user), why.slice(0, 500)],
    );
    if (!result.rowCount) throw new NotFoundException('That entry is not active');
    await this.audit(user, eventId, 'cognitive_recall.cleared', { recallId, reason: why });
    return this.listForConsole(eventId);
  }

  /** Resend a score that did not reach RaceResult. */
  async retryWrite(eventId: string, recallId: string) {
    if (!UUID.test(String(recallId ?? ''))) throw new BadRequestException('Unknown entry');
    const row = await this.rowById(recallId);
    if (!row || row.clearedAt) throw new NotFoundException('That entry is not active');
    const owned = await this.db.q1(
      `SELECT 1 FROM cognitive_recalls WHERE id = $1 AND event_id = $2`,
      [recallId, eventId],
    );
    if (!owned) throw new NotFoundException('That entry is not active');
    await this.writeToRaceResult(eventId, row);
    return this.listForConsole(eventId);
  }

  // ------------------------------------------------------- team categories

  /** Event Control's per-category choices; `available` false without 156. */
  async categoryOverrides(
    eventId: string,
  ): Promise<{ available: boolean; overrides: Record<string, CategoryRecallMode> }> {
    try {
      const row = await this.db.q1<{ map: Record<string, unknown> | null }>(
        `SELECT cognitive_recall_categories AS map FROM events WHERE id = $1`,
        [eventId],
      );
      const overrides: Record<string, CategoryRecallMode> = {};
      for (const [key, value] of Object.entries(row?.map ?? {})) {
        if (value === 'team' || value === 'individual') overrides[key] = value;
      }
      return { available: true, overrides };
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_COLUMN) return { available: false, overrides: {} };
      throw error;
    }
  }

  /**
   * Set a category to Team or Individual, or back to the automatic rule
   * (`auto`). Entries already made keep how they were made.
   */
  async setCategoryMode(eventId: string, category: string, mode: string, user: HjudgeUser) {
    const key = recallCategoryKey(category);
    if (!key) throw new BadRequestException('Choose a category');
    if (mode !== 'team' && mode !== 'individual' && mode !== 'auto') {
      throw new BadRequestException("A category is 'team', 'individual' or 'auto'");
    }
    try {
      await this.db.q(
        mode === 'auto'
          ? `UPDATE events SET cognitive_recall_categories = cognitive_recall_categories - $2 WHERE id = $1`
          : `UPDATE events SET cognitive_recall_categories = cognitive_recall_categories || jsonb_build_object($2::text, $3::text) WHERE id = $1`,
        mode === 'auto' ? [eventId, key] : [eventId, key, mode],
      );
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_COLUMN) {
        throw new ServiceUnavailableException(TEAM_MIGRATION_MISSING);
      }
      throw error;
    }
    await this.audit(user, eventId, 'cognitive_recall.category', { category: key, mode });
    return this.listForConsole(eventId);
  }

  /** The Recall screen's category list, with how many pairs each team category has. */
  private async categoriesForConsole(eventId: string) {
    const { available, overrides } = await this.categoryOverrides(eventId);
    let roster: CheckinRoster;
    try {
      const config = await this.raceResult.loadConfig(eventId);
      if (!this.raceResult.isConfigured(config)) {
        return { available, list: [], error: 'This event has no RaceResult participant endpoint.' };
      }
      roster = await this.raceResult.fetchFullRoster(config, eventId);
    } catch (error) {
      return { available, list: [], error: `Could not read the start list: ${(error as Error).message}` };
    }

    const byKey = new Map<string, CheckinRosterEntry[]>();
    for (const entry of roster.entries) {
      const key = recallCategoryKey(entry.person.category);
      if (!key) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), entry]);
    }
    const list = [...byKey.entries()].map(([key, entries]) => {
      const auto = entries.some((e) => autoMode(e) === 'team') ? 'team' : 'individual';
      const override = overrides[key] ?? null;
      const mode: CategoryRecallMode = override ?? auto;
      let pairs = 0;
      let unpaired = 0;
      if (mode === 'team') {
        const clubs = new Map<string, number>();
        for (const e of entries) {
          const club = clubKey(e.person.club);
          if (!club) unpaired += 1;
          else clubs.set(club, (clubs.get(club) ?? 0) + 1);
        }
        for (const count of clubs.values()) {
          if (count === 2) pairs += 1;
          else unpaired += count;
        }
      }
      return {
        key,
        name: entries[0].person.category.trim(),
        athletes: entries.length,
        auto,
        override,
        mode,
        pairs,
        unpaired,
      };
    });
    list.sort((a, b) => a.name.localeCompare(b.name));
    return { available, list, error: '' };
  }

  /** Null for an individual category; the pairing check for a team one. */
  private async teamFor(eventId: string, roster: CheckinRoster, entry: CheckinRosterEntry): Promise<Team> {
    const { overrides } = await this.categoryOverrides(eventId);
    const mode = overrides[recallCategoryKey(entry.person.category)] ?? autoMode(entry);
    return mode === 'team' ? recallPartner(roster, entry) : null;
  }

  // ------------------------------------------------------------- kiosk keys

  /** What the app checks right after scanning its setup code. */
  async kioskHello(eventId: string) {
    return {
      event: await this.eventInfo(eventId),
      mode: await this.recallMode(eventId),
    };
  }

  /** The event's active kiosk key, for the setup QR. Null when none was made
   *  yet, or on a database without migration 155 (`available` false). */
  async kioskKey(eventId: string) {
    try {
      const row = await this.db.q1<{ key: string; createdAt: string; lastUsedAt: string | null }>(
        `SELECT kiosk_key AS key, created_at AS "createdAt", last_used_at AS "lastUsedAt"
           FROM recall_kiosk_keys
          WHERE event_id = $1 AND revoked_at IS NULL AND deleted_at IS NULL`,
        [eventId],
      );
      return { available: true, key: row?.key ?? null, createdAt: row?.createdAt ?? null, lastUsedAt: row?.lastUsedAt ?? null };
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        return { available: false, key: null, createdAt: null, lastUsedAt: null };
      }
      throw error;
    }
  }

  /**
   * Make the event's kiosk key, or replace it. Replacing cuts off every tablet
   * set up with the old code until it scans the new one.
   */
  async rotateKioskKey(eventId: string, user: HjudgeUser) {
    const key = randomBytes(24).toString('base64url');
    try {
      await this.db.tx(async (client) => {
        await client.query(
          `UPDATE recall_kiosk_keys
              SET revoked_at = now(), revoked_by = (SELECT id FROM users WHERE id = $2), updated_at = now()
            WHERE event_id = $1 AND revoked_at IS NULL`,
          [eventId, actorId(user)],
        );
        await client.query(
          `INSERT INTO recall_kiosk_keys (event_id, kiosk_key, created_by)
           VALUES ($1, $2, (SELECT id FROM users WHERE id = $3))`,
          [eventId, key, actorId(user)],
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        throw new ServiceUnavailableException(
          'Kiosk setup needs migration 155 on this server. Apply backend/sql/155_hyfit_v2_recall_kiosk_keys.sql and try again.',
        );
      }
      throw error;
    }
    await this.audit(user, eventId, 'cognitive_recall.kiosk_key', {});
    return this.listForConsole(eventId);
  }

  private async eventInfo(eventId: string) {
    const row = await this.db.q1<{ id: string; name: string; venue: string | null }>(
      `SELECT id, name, venue FROM events WHERE id = $1`,
      [eventId],
    );
    return { id: row?.id ?? eventId, name: row?.name ?? '', venue: row?.venue ?? null };
  }

  // ---------------------------------------------------------------- helpers

  /** The kiosk's entry time in whole milliseconds, or null if it sent none or nonsense. */
  private validEntryMs(value: unknown): number | null {
    if (value === undefined || value === null || value === '') return null;
    const ms = Number(value);
    if (!Number.isFinite(ms) || ms < 0 || ms > MAX_ENTRY_MS) return null;
    return Math.round(ms);
  }

  private validResponse(value: unknown): string[] {
    if (!Array.isArray(value) || value.length !== cognitiveSequenceLength) {
      throw new BadRequestException(`Enter exactly ${cognitiveSequenceLength} colours`);
    }
    const response = value.map((v) => String(v ?? '').trim().toUpperCase());
    if (!response.every((v) => cognitiveColors.has(v))) {
      throw new BadRequestException('Colours must be R, G, B or Y');
    }
    return response;
  }

  private async findAthlete(
    eventId: string,
    code: string,
  ): Promise<{ entry: CheckinRosterEntry; roster: CheckinRoster }> {
    const wanted = String(code ?? '').trim();
    if (!wanted) throw new BadRequestException('Scan your wristband or enter your bib');
    const config = await this.raceResult.loadConfig(eventId);
    if (!this.raceResult.isConfigured(config)) {
      throw new ServiceUnavailableException(
        'This event has no RaceResult participant endpoint. Please see Event Control.',
      );
    }
    // Fresh: an athlete added to the start list this morning has to be found.
    const roster = await this.raceResult.fetchFullRoster(config, eventId, { fresh: true });
    const asset = assetKey(wanted);
    const found =
      roster.entries.find((e) => assetKey(e.person.wristbandCode) === asset) ??
      roster.entries.find((e) => assetKey(e.person.transponderCode) === asset) ??
      roster.byBib.get(bibKey(wanted));
    if (!found) {
      throw new NotFoundException(
        'We could not find that wristband or bib. Please try again or see Event Control.',
      );
    }
    return { entry: found, roster };
  }

  private async writeToRaceResult(eventId: string, row: RecallRow): Promise<RecallRow> {
    const config = await this.raceResult.loadConfig(eventId);
    let status: RecallRow['raceresultStatus'] = 'written';
    let error: string | null = null;
    if (!this.raceResult.canWrite(config)) {
      status = 'skipped';
      error = 'This event has no RaceResult update endpoint.';
    } else {
      const writes: { key: UpdateFieldKey; value: string }[] = [
        { key: 'cognitiveskillpenalty', value: String(row.penaltySeconds) },
        { key: 'cognitiveskillbonus', value: String(row.bonusSeconds) },
        { key: 'cognitivepattershown', value: row.sequence.join('') },
        { key: 'cognitiverecalled', value: row.response.join('') },
      ];
      // Decimal seconds, like the judge app's timing fields (e.g. "23.481").
      if (row.entryMs !== null) {
        writes.push({ key: 'cognitiverecallentrytime', value: (row.entryMs / 1000).toFixed(3) });
      }
      try {
        for (const write of writes) {
          for (const fieldName of resolveUpdateFields(config.updateMapping, write.key)) {
            await this.raceResult.writeField(config, row.bib, fieldName, write.value);
          }
        }
      } catch (writeError) {
        status = 'failed';
        error = (writeError as Error).message || 'RaceResult did not accept the write';
        this.logger.warn(`Recall for BIB ${row.bib} not written to RaceResult: ${error}`);
      }
    }
    await this.db.q(
      `UPDATE cognitive_recalls
          SET raceresult_status = $2, raceresult_error = $3,
              raceresult_written_at = CASE WHEN $2 = 'written' THEN now() ELSE raceresult_written_at END,
              updated_at = now()
        WHERE id = $1`,
      [row.id, status, error],
    );
    return { ...row, raceresultStatus: status, raceresultError: error };
  }

  /** A replayed entry's result, with its partner when it was a team entry. */
  private async resultFor(row: RecallRow) {
    let partner: { bib: string; name: string; saved: boolean } | null = null;
    if (row.pairGroup) {
      const other = await this.db.q1<RecallRow>(
        `${this.selectRows()} WHERE (to_jsonb(r) ->> 'pair_group') = $1 AND r.id <> $2`,
        [row.pairGroup, row.id],
      );
      if (other) partner = { bib: other.bib, name: other.athleteName ?? '', saved: other.raceresultStatus === 'written' };
    }
    return { ...this.publicResult(row), partner };
  }

  /** What the kiosk may show: the athlete's own score, never the sequence. */
  private publicResult(row: RecallRow) {
    return {
      bib: row.bib,
      name: row.athleteName,
      wave: row.waveLabel,
      correctCount: row.correctCount,
      total: cognitiveSequenceLength,
      penaltySeconds: row.penaltySeconds,
      bonusSeconds: row.bonusSeconds,
      submittedAt: row.submittedAt,
      saved: row.raceresultStatus === 'written',
    };
  }

  private selectRows() {
    return `SELECT r.id, r.bib, r.athlete_name AS "athleteName",
                   r.wave_key AS "waveKey", r.wave_label AS "waveLabel",
                   r.response, r.sequence,
                   r.correct_count AS "correctCount",
                   r.penalty_seconds AS "penaltySeconds",
                   r.bonus_seconds AS "bonusSeconds",
                   r.submitted_at AS "submittedAt",
                   u.name AS "submittedByName",
                   r.device_label AS "deviceLabel",
                   r.raceresult_status AS "raceresultStatus",
                   r.raceresult_error AS "raceresultError",
                   r.cleared_at AS "clearedAt",
                   c.name AS "clearedByName",
                   r.clear_reason AS "clearReason",
                   -- 156's columns, read so a database without it still works.
                   to_jsonb(r) ->> 'pair_group' AS "pairGroup",
                   to_jsonb(r) ->> 'partner_bib' AS "partnerBib",
                   to_jsonb(r) ->> 'entered_by_bib' AS "enteredByBib",
                   -- 158's column, the same way.
                   (to_jsonb(r) ->> 'entry_ms')::int AS "entryMs"
              FROM cognitive_recalls r
              LEFT JOIN users u ON u.id = r.submitted_by
              LEFT JOIN users c ON c.id = r.cleared_by`;
  }

  private async rowById(id: string): Promise<RecallRow | null> {
    return this.db.q1<RecallRow>(`${this.selectRows()} WHERE r.id = $1`, [id]);
  }

  private async byOperation(operationId: string): Promise<RecallRow | null> {
    try {
      return await this.db.q1<RecallRow>(`${this.selectRows()} WHERE r.operation_id = $1`, [
        operationId,
      ]);
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        throw new ServiceUnavailableException(MIGRATION_MISSING);
      }
      throw error;
    }
  }

  private async activeFor(eventId: string, bib: string): Promise<RecallRow | null> {
    try {
      return await this.db.q1<RecallRow>(
        `${this.selectRows()}
          WHERE r.event_id = $1 AND lower(btrim(r.bib)) = lower(btrim($2))
            AND r.cleared_at IS NULL AND r.deleted_at IS NULL`,
        [eventId, bib],
      );
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) return null;
      throw error;
    }
  }

  private async audit(user: HjudgeUser, eventId: string, action: string, details: unknown) {
    try {
      await this.db.q(
        `INSERT INTO audit_events (actor_id, event_id, action, entity_type, entity_id, details)
         VALUES ((SELECT id FROM users WHERE id = $1), $2, $3, 'event', $4, $5)`,
        [actorId(user), eventId, action, eventId, JSON.stringify(details)],
      );
    } catch (error) {
      this.logger.warn(`Could not audit ${action}: ${(error as Error).message}`);
    }
  }
}
