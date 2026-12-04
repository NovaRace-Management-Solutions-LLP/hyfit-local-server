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
import { hjudgeSyncConfig } from '../hjudge-sync.config';
import {
  chooseUniqueCognitiveSequence,
  generateCognitiveSequence,
  isValidCognitiveSequence,
} from '../hjudge-race-rules';
import {
  cleanWaveLabel,
  normaliseContestDate,
  waveKeyOf,
} from '../hjudge-wave-key.util';
import type { HjudgeUser } from '../hjudge-auth.guard';

/** A wave's colours, as stored. */
export type WaveSequenceRow = {
  waveKey: string;
  waveLabel: string;
  contestDate: string;
  sequence: string[];
  participantCount: number;
  createdAt: string;
  createdByName: string | null;
  /** Migration 153. 0 / null on a database without it. */
  resetCount: number;
  lastResetAt: string | null;
  lastResetByName: string | null;
};

/** What a judge route needs: wave key → colours, for one event. */
export type WaveSequenceMap = {
  /** False when migration 152 has not been applied on this database. */
  available: boolean;
  byKey: Map<string, string[]>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actorId = (user: HjudgeUser) => (UUID.test(String(user.id ?? '')) ? user.id : null);

/**
 * The colours for one athlete: their wave's, or null when the wave has none yet.
 *
 * On a database without migration 152 (`available` false) it is a fresh random
 * sequence instead — what every race got before waves existed — so deploying
 * this code ahead of the SQL does not leave the web judge page refusing every
 * race. Shared by the roster and the wristband lookup so the two agree.
 */
export function waveSequenceFor(
  map: WaveSequenceMap | undefined,
  person: { wave?: string; contestDate?: string },
): string[] | null {
  if (!map?.available) return generateCognitiveSequence();
  const key = waveKeyOf(person.wave, person.contestDate);
  return key ? (map.byKey.get(key) ?? null) : null;
}

/** Postgres: relation does not exist. */
const UNDEFINED_TABLE = '42P01';

const MIGRATION_MISSING =
  'Wave colours need migration 152 on this database. Apply backend/sql/152_hyfit_v2_wave_cognitive_sequences.sql and reload.';

/**
 * One cognitive colour sequence per wave (migration 152).
 *
 * An admin generates them from the event's Waves screen; every athlete in a
 * wave is then shown the same ten colours. A wave's colours are never changed
 * once written — the table's trigger refuses it — so pressing Generate again
 * only fills in waves that have none yet.
 *
 * WHICH SERVER GENERATES. The tablets read colours from the server they are
 * connected to: prod for an online event, the venue's local server for an
 * offline one. So that server is the only one allowed to generate:
 *
 *   * a local server (HYFIT_NODE_ROLE=local) generates for its events, which
 *     are always offline ones pulled from prod;
 *   * prod generates for online events, and shows an offline event's Waves
 *     screen read-only, because its tablets never read prod.
 *
 * That keeps one writer per event, so two servers can never hand the same wave
 * two different sets of colours.
 */
@Injectable()
export class HjudgeWaveSequencesService {
  private readonly logger = new Logger(HjudgeWaveSequencesService.name);

  constructor(
    private readonly db: HjudgeDbService,
    private readonly raceResult: HjudgeRaceResultService,
  ) {}

  /** Every stored wave for an event, keyed for the judge routes. Never throws
   *  for a missing table: judging must keep working on a database that has not
   *  had 152 yet, and the caller decides what "no colours" means. */
  async mapForEvent(eventId: string): Promise<WaveSequenceMap> {
    try {
      const { rows } = await this.db.q<{ wave_key: string; sequence: string[] }>(
        `SELECT wave_key, sequence
           FROM wave_cognitive_sequences
          WHERE event_id = $1 AND deleted_at IS NULL`,
        [eventId],
      );
      return {
        available: true,
        byKey: new Map(
          rows
            .filter((row) => isValidCognitiveSequence(row.sequence))
            .map((row) => [row.wave_key, row.sequence]),
        ),
      };
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        this.logger.warn(MIGRATION_MISSING);
        return { available: false, byKey: new Map() };
      }
      throw error;
    }
  }

  /** See `waveSequenceFor`. */
  sequenceFor(
    map: WaveSequenceMap,
    person: { wave?: string; contestDate?: string },
  ): string[] | null {
    return waveSequenceFor(map, person);
  }

  /** The Waves screen: every wave in the start list beside its colours. */
  async listForConsole(eventId: string) {
    const owner = await this.ownership(eventId);
    const stored = await this.storedRows(eventId);
    const roster = await this.rosterWaves(eventId);

    const storedByKey = new Map(stored.rows.map((row) => [row.waveKey, row]));
    const waves = roster.waves.map((wave) => {
      const row = storedByKey.get(wave.waveKey);
      return {
        ...wave,
        sequence: row?.sequence ?? null,
        generatedAt: row?.createdAt ?? null,
        generatedBy: row?.createdByName ?? null,
        resetCount: row?.resetCount ?? 0,
        lastResetAt: row?.lastResetAt ?? null,
        lastResetBy: row?.lastResetByName ?? null,
      };
    });

    // Stored waves nobody in today's start list is in any more: a wave time
    // changed or emptied in RaceResult. Kept and shown, because athletes may
    // have raced against these colours.
    const inRoster = new Set(roster.waves.map((wave) => wave.waveKey));
    const orphaned = stored.rows
      .filter((row) => !inRoster.has(row.waveKey))
      .map((row) => ({
        waveKey: row.waveKey,
        label: row.waveLabel,
        contestDate: row.contestDate,
        participants: 0,
        sequence: row.sequence,
        generatedAt: row.createdAt,
        generatedBy: row.createdByName,
        resetCount: row.resetCount,
        lastResetAt: row.lastResetAt,
        lastResetBy: row.lastResetByName,
      }));

    return {
      ...owner,
      migrationApplied: stored.available,
      feedError: roster.error,
      fetchedAt: new Date().toISOString(),
      totalParticipants: roster.total,
      withoutWave: roster.withoutWave,
      waves,
      orphaned,
      pending: waves.filter((wave) => !wave.sequence).length,
    };
  }

  /**
   * "Generate cognitive colours": a sequence for every wave in the start list
   * that has none. Existing waves are never touched.
   *
   * Inside one transaction holding an advisory lock on the event, so two admins
   * pressing the button together cannot both pick colours for the same new
   * wave. The UNIQUE (event_id, wave_key) and ON CONFLICT DO NOTHING would stop
   * a second row regardless; the lock just makes the answer each of them sees
   * the true one.
   */
  async generateMissing(eventId: string, user: HjudgeUser) {
    const owner = await this.ownership(eventId);
    if (!owner.canGenerate) throw new ConflictException(owner.reason);

    const roster = await this.rosterWaves(eventId);
    if (roster.error) throw new ConflictException(roster.error);

    const created = await this.db
      .tx(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `hjudge:wave-sequences:${eventId}`,
        ]);
        const { rows: existing } = await client.query<{
          wave_key: string;
          sequence: string[];
        }>(
          `SELECT wave_key, sequence FROM wave_cognitive_sequences WHERE event_id = $1`,
          [eventId],
        );
        const haveKey = new Set(existing.map((row) => row.wave_key));
        // Different waves get different colours, so an earlier wave cannot pass
        // its sequence on to a later one. 4^10 sequences leaves plenty of room.
        const used = new Set<string>(existing.map((row) => row.sequence.join('')));

        const made: { waveKey: string; label: string; sequence: string[] }[] = [];
        for (const wave of roster.waves) {
          if (haveKey.has(wave.waveKey)) continue;
          const sequence = chooseUniqueCognitiveSequence(used);
          const inserted = await client.query(
            `INSERT INTO wave_cognitive_sequences
               (event_id, wave_key, wave_label, contest_date, sequence,
                participant_count, created_by)
             VALUES ($1, $2, $3, NULLIF($4, ''), $5, $6,
                     (SELECT id FROM users WHERE id = $7))
             ON CONFLICT (event_id, wave_key) DO NOTHING
             RETURNING id`,
            [
              eventId,
              wave.waveKey,
              wave.label,
              wave.contestDate,
              sequence,
              wave.participants,
              actorId(user),
            ],
          );
          if (inserted.rowCount) {
            used.add(sequence.join(''));
            made.push({ waveKey: wave.waveKey, label: wave.label, sequence });
          }
        }
        return made;
      })
      .catch((error) => {
        if ((error as { code?: string }).code === UNDEFINED_TABLE) {
          throw new ServiceUnavailableException(MIGRATION_MISSING);
        }
        throw error;
      });

    if (created.length) {
      await this.audit(user, eventId, created);
    }

    return {
      created: created.length,
      createdWaves: created.map((wave) => wave.label),
      ...(await this.listForConsole(eventId)),
    };
  }

  /**
   * The Reset button: replace ONE wave's colours with a new sequence.
   *
   * New colours straight away rather than clearing the wave, so there is no
   * window in which claims for that wave are refused. The new sequence differs
   * from every other wave's and from the one it replaces.
   *
   * The lock trigger (migration 153) only lets the sequence change inside a
   * transaction that has set `hyfit.wave_reset`, which is what this does —
   * nothing else can.
   *
   * What it does not change: races already submitted keep their scores (each
   * stores the sequence it was run with), and a tablet that already opened an
   * athlete from this wave keeps the colours it showed.
   */
  async resetWave(eventId: string, waveKey: string, user: HjudgeUser) {
    const key = String(waveKey ?? '').trim();
    if (!key) throw new BadRequestException('Say which wave to reset');

    const owner = await this.ownership(eventId);
    if (!owner.canGenerate) throw new ConflictException(owner.reason);

    const result = await this.db
      .tx(async (client) => {
        await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
          `hjudge:wave-sequences:${eventId}`,
        ]);
        const { rows } = await client.query<{
          wave_key: string;
          wave_label: string;
          sequence: string[];
        }>(
          `SELECT wave_key, wave_label, sequence
             FROM wave_cognitive_sequences
            WHERE event_id = $1 AND deleted_at IS NULL`,
          [eventId],
        );
        const target = rows.find((row) => row.wave_key === key);
        if (!target) {
          throw new NotFoundException(
            'That wave has no colours to reset. Generate them first.',
          );
        }
        const used = new Set<string>(rows.map((row) => row.sequence.join('')));
        const sequence = chooseUniqueCognitiveSequence(used);

        // Lifts the lock for this transaction only.
        await client.query(`SELECT set_config('hyfit.wave_reset', 'on', true)`);
        await client.query(
          `UPDATE wave_cognitive_sequences
              SET sequence = $3,
                  reset_count = reset_count + 1,
                  last_reset_at = now(),
                  last_reset_by = (SELECT id FROM users WHERE id = $4),
                  updated_at = now()
            WHERE event_id = $1 AND wave_key = $2`,
          [eventId, key, sequence, actorId(user)],
        );
        return { label: target.wave_label, previous: target.sequence, sequence };
      })
      .catch((error) => {
        const code = (error as { code?: string }).code;
        if (code === UNDEFINED_TABLE) {
          throw new ServiceUnavailableException(MIGRATION_MISSING);
        }
        // 42703: the reset columns are missing. 23514: 152's trigger, which
        // refuses every colour change — both mean 153 is not applied.
        if (code === '42703' || code === '23514') {
          throw new ServiceUnavailableException(
            'Resetting a wave needs migration 153 on this database. Apply backend/sql/153_hyfit_v2_wave_colour_reset.sql and try again.',
          );
        }
        throw error;
      });

    await this.auditReset(user, eventId, key, result);

    return {
      resetWave: result.label,
      ...(await this.listForConsole(eventId)),
    };
  }

  private async auditReset(
    user: HjudgeUser,
    eventId: string,
    waveKey: string,
    change: { label: string; previous: string[]; sequence: string[] },
  ) {
    try {
      await this.db.q(
        `INSERT INTO audit_events (actor_id, event_id, action, entity_type, entity_id, details)
         VALUES ((SELECT id FROM users WHERE id = $1), $2,
                 'wave_colours.reset', 'event', $3, $4)`,
        [
          actorId(user),
          eventId,
          eventId,
          JSON.stringify({ waveKey, ...change }),
        ],
      );
    } catch (error) {
      this.logger.warn(`Could not audit wave colour reset: ${(error as Error).message}`);
    }
  }

  /** Whether this server may generate colours for this event, and why not. */
  private async ownership(eventId: string) {
    const event = await this.db.q1<{ delivery_mode: string | null }>(
      `SELECT delivery_mode FROM events WHERE id = $1`,
      [eventId],
    );
    const deliveryMode = event?.delivery_mode === 'offline' ? 'offline' : 'online';
    const role = hjudgeSyncConfig.nodeRole;
    const canGenerate = role === 'local' || deliveryMode === 'online';
    return {
      role,
      deliveryMode,
      canGenerate,
      reason: canGenerate
        ? ''
        : "This is an offline event, so its judge tablets read colours from the venue's local server. Generate the wave colours there.",
    };
  }

  private async storedRows(
    eventId: string,
  ): Promise<{ available: boolean; rows: WaveSequenceRow[] }> {
    try {
      const { rows } = await this.db.q<WaveSequenceRow>(
        `SELECT s.wave_key AS "waveKey",
                s.wave_label AS "waveLabel",
                COALESCE(s.contest_date, '') AS "contestDate",
                s.sequence,
                s.participant_count AS "participantCount",
                s.created_at AS "createdAt",
                u.name AS "createdByName",
                -- 153's columns, read through to_jsonb so this query still
                -- works on a database that has 152 but not 153.
                COALESCE((to_jsonb(s) ->> 'reset_count')::int, 0) AS "resetCount",
                (to_jsonb(s) ->> 'last_reset_at')::timestamptz AS "lastResetAt",
                r.name AS "lastResetByName"
           FROM wave_cognitive_sequences s
           LEFT JOIN users u ON u.id = s.created_by
           LEFT JOIN users r ON r.id = (to_jsonb(s) ->> 'last_reset_by')::uuid
          WHERE s.event_id = $1 AND s.deleted_at IS NULL
          ORDER BY s.contest_date NULLS FIRST, s.wave_key`,
        [eventId],
      );
      return { available: true, rows };
    } catch (error) {
      if ((error as { code?: string }).code === UNDEFINED_TABLE) {
        return { available: false, rows: [] };
      }
      throw error;
    }
  }

  /** The start list, grouped by wave. Fresh: an admin who just added a wave
   *  time in RaceResult should see it on the next load, not a minute later. */
  private async rosterWaves(eventId: string) {
    const empty = {
      waves: [] as {
        waveKey: string;
        label: string;
        contestDate: string;
        participants: number;
      }[],
      total: 0,
      withoutWave: 0,
    };
    try {
      const config = await this.raceResult.loadConfig(eventId);
      if (!this.raceResult.isConfigured(config)) {
        return {
          ...empty,
          error:
            'This event has no RaceResult participant endpoint. Set one in Operations, then reload this screen.',
        };
      }
      const roster = await this.raceResult.fetchFullRoster(config, eventId, {
        fresh: true,
      });

      const groups = new Map<
        string,
        { waveKey: string; label: string; contestDate: string; participants: number }
      >();
      let withoutWave = 0;
      for (const { person } of roster.entries) {
        const waveKey = waveKeyOf(person.wave, person.contestDate);
        if (!waveKey) {
          withoutWave += 1;
          continue;
        }
        const group = groups.get(waveKey);
        if (group) group.participants += 1;
        else
          groups.set(waveKey, {
            waveKey,
            label: cleanWaveLabel(person.wave),
            contestDate: normaliseContestDate(person.contestDate),
            participants: 1,
          });
      }
      const waves = [...groups.values()].sort((a, b) =>
        a.waveKey < b.waveKey ? -1 : a.waveKey > b.waveKey ? 1 : 0,
      );
      return { waves, total: roster.entries.length, withoutWave, error: '' };
    } catch (error) {
      return {
        ...empty,
        error: `Could not read the start list from RaceResult: ${(error as Error).message}`,
      };
    }
  }

  /** Best-effort: an audit row that cannot be written does not undo the act. */
  private async audit(
    user: HjudgeUser,
    eventId: string,
    created: { waveKey: string; label: string; sequence: string[] }[],
  ) {
    try {
      await this.db.q(
        `INSERT INTO audit_events (actor_id, event_id, action, entity_type, entity_id, details)
         VALUES ((SELECT id FROM users WHERE id = $1), $2,
                 'wave_colours.generated', 'event', $3, $4)`,
        [actorId(user), eventId, eventId, JSON.stringify({ waves: created })],
      );
    } catch (error) {
      this.logger.warn(`Could not audit wave colour generation: ${(error as Error).message}`);
    }
  }
}
