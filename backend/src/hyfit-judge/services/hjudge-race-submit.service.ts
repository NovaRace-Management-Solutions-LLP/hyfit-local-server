import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { hjudgeConfig } from '../hjudge.config';
import { HjudgeRaceResultService } from './hjudge-raceresult.service';
import { HjudgeCognitiveRecallService } from './hjudge-cognitive-recall.service';
import {
  cognitiveAdjustment,
  cognitiveSequenceLength,
  isValidCognitiveSequence,
  timeOfDayFieldKeys,
  timeOfDayValues,
  timingBackupFieldKeys,
  timingBackupValues,
  validateStationOutcome,
  type TimeOfDayFieldKey,
  type TimingBackupFieldKey,
} from '../hjudge-race-rules';
import {
  resolveUpdateFields,
  stationUpdateFieldKey,
  type UpdateFieldKey,
} from '../hjudge-update-mapping.util';

/**
 * A finished race, turned into RaceResult field values and pushed.
 *
 * The judge tablet owns the race while it is being run — the stages, the
 * boundary timestamps, the station outcomes, the recall taps — and hands the
 * whole thing here to be scored and delivered. Nothing is stored: there is no
 * race session, no split row, no outbox. The submission IS the record, and
 * RaceResult is where it lands.
 *
 * The derivation deliberately does NOT move to the tablet with the state.
 * `timingBackupValues` and the station-outcome rules are what decide an
 * athlete's official time, and two copies of that in two languages is the
 * failure this codebase has paid for four times already. The tablet sends what
 * it observed; the rules that turn observations into a result stay here.
 */

export interface RaceBoundary {
  stageId: string;
  boundaryAt: string;
}

export interface StationOutcomeInput {
  stationNumber: number;
  outcome: 'none' | 'penalty' | 'ics';
  penaltySeconds?: number;
  note?: string;
  /**
   * What the tablet's rep counter reached, and the standard it was counting
   * towards. Both absent for a station with no counter configured, which is
   * every station that existed before one did.
   */
  repsCompleted?: number;
  repsRequired?: number;
}

export interface RaceSubmission {
  /**
   * The tablet's own id for this handing-in, echoed back in the receipt.
   *
   * THE HANDSHAKE. A race is deleted from the tablet's ledger only against a
   * receipt whose `submissionId` is the one it sent, so a 200 that arrived from
   * somewhere else — a captive portal, a stale proxy, a different venue's
   * server on the same LAN address — cannot be mistaken for delivery of THIS
   * race. Stable across retries: the same race resent carries the same id, and
   * because every field is SET rather than appended, receiving it twice is
   * exactly as correct as receiving it once.
   *
   * Optional, so a tablet on the older build keeps working — it just gets a
   * receipt with an empty id and falls back to trusting the 200, which is what
   * it does today.
   */
  submissionId?: string;
  /**
   * The event the TABLET believes this server is running, from its own session.
   *
   * Checked against the session's event and refused on a mismatch. This is the
   * wrong-network guard: a judge whose tablet joined the wrong wifi and signed
   * in against a different venue's server would otherwise have this race
   * scored and written into that venue's RaceResult, with nothing anywhere
   * saying it went to the wrong place. Refusing is recoverable — the race stays
   * on the tablet; writing it into the wrong event is not.
   */
  expectedEventId?: string;
  /** Every athlete the result belongs to — one for a solo, two for a pair. */
  bibs: string[];
  raceMode: 'single' | 'doubles';
  contestId?: string;
  boundaries: RaceBoundary[];
  stationOutcomes?: StationOutcomeInput[];
  cognitive?: { sequence: string[]; response: string[] };
  athleteNote?: string;
  /**
   * An override for the completion status.
   *
   * Left unset by the tablet in the normal case: finishing a race IS the thing
   * that marks an athlete completed, so the value below is written on every
   * submission rather than waiting to be asked for. This exists for the cases
   * that are not a normal finish and will need a different value once those
   * values are known.
   */
  status?: string;
}

/**
 * What `Status` is set to when a race is handed in.
 *
 * `Status` is RaceResult's BUILT-IN participant status, and its vocabulary is
 * fixed, not free text — `getParticipantStatus` in
 * `publicRoutes/utils/live-helpers.ts` (which every live-results and
 * statistics view reads) is `0 = Completed, 1 = OOC, 2 = DSQ, 3 = DNF,
 * 4 = DNS`. Handing a race in is what marks an athlete completed, so `0` goes
 * out with every submission UNLESS the race itself says otherwise: a station
 * marked ICS means the athlete never finished the course, i.e. `1` (OOC) —
 * see `RACE_OOC_STATUS` below and where it is chosen in `fieldsFor`.
 *
 * The field name itself is overridable per event in the update mapping; these
 * values are not, and deliberately live in one place for that reason.
 */
const RACE_COMPLETED_STATUS = '0';

/** See `RACE_COMPLETED_STATUS` — set instead of it when any station is ICS. */
const RACE_OOC_STATUS = '1';

/**
 * What `statusofathelet` is set to when a race is handed in.
 *
 * NOT the same vocabulary as `Status`, and that is the whole point of it being
 * a separate constant. `statusofathelet` is a CUSTOM field on the RaceResult
 * side, and this app defines its meaning: a plain yes/no flag for "this
 * athlete's race is done", read back off the participant feed by
 * `buildCheckinRoster` through `readRecordFlag` — where `1` is done and `0` is
 * still to run.
 *
 * The two were written the same value until now, which inverted the flag the
 * moment `RACE_COMPLETED_STATUS` was corrected to `'0'`: a clean finisher was
 * stamped `statusofathelet = 0`, read back as NOT completed, and so stayed
 * claimable — while an OOC athlete got `1` and read as done. That flag is the
 * only thing standing between a finished race and a second judge re-running it
 * (`HjudgeJudgeService.claim`), so the inversion handed every clean finisher
 * back to the roster as Ready.
 *
 * `1` for EVERY submission, including OOC and DSQ: the question this field
 * answers is "has this athlete's race been handed in", not "did they finish
 * well". A station marked ICS still ends the race, and re-running that athlete
 * would overwrite the real record field by field.
 */
const RACE_HANDED_IN = '1';

/**
 * The proof a race actually landed — the other half of the handshake.
 *
 * The tablet holds a finished race in its own ledger until it gets one of
 * these back and every identity on it checks out. Until then the race is not
 * delivered, however encouraging the HTTP status looked: a 200 says only that
 * *something* answered the address the tablet dialled, and on the wrong wifi
 * that something is not this server.
 */
export interface RaceReceipt {
  /** Echoed straight back from the submission — see `RaceSubmission`. */
  submissionId: string;
  /** The event this race was actually written into. */
  eventId: string;
  /** Which server install did the writing — see `hjudgeConfig.serverId`. */
  serverId: string;
  /** The athletes it was written for, as the server parsed them. */
  bibs: string[];
  /** How many fields each athlete had set, and how many writes that came to. */
  fieldsWritten: number;
  totalWrites: number;
  /** When this server accepted it. */
  acceptedAt: string;
}

/** One RaceResult field, already resolved to that event's spelling. */
interface FieldWrite {
  key: UpdateFieldKey;
  value: string;
}

@Injectable()
export class HjudgeRaceSubmitService {
  private readonly logger = new Logger(HjudgeRaceSubmitService.name);

  constructor(
    private readonly rr: HjudgeRaceResultService,
    // Optional so callers that build this service with RaceResult alone (the
    // unit tests) keep today's behaviour.
    @Optional() private readonly recall?: HjudgeCognitiveRecallService,
  ) {}

  /** Seconds, to three decimals — RaceResult's format for every timing field. */
  private seconds(milliseconds: number | null) {
    return milliseconds === null ? '' : (milliseconds / 1000).toFixed(3);
  }

  private validate(data: RaceSubmission) {
    // Bounded and printable, because it is echoed back and logged. Anything
    // else is refused rather than trimmed: an id the tablet did not send back
    // is an id it cannot match its own race against, which would leave a race
    // that WAS written sitting undelivered on the device for ever.
    const submissionId = String(data.submissionId ?? '').trim();
    if (submissionId && !/^[A-Za-z0-9._:-]{1,64}$/.test(submissionId)) {
      throw new BadRequestException(
        'The submission id must be 1-64 characters of A-Z, a-z, 0-9, dot, dash, colon or underscore',
      );
    }

    const bibs = (data.bibs ?? [])
      .map((bib) => String(bib ?? '').trim())
      .filter(Boolean);
    if (!bibs.length) throw new BadRequestException('At least one BIB is required');
    if (bibs.some((bib) => !/^\d+$/.test(bib)))
      throw new BadRequestException('Every BIB must be numeric');
    if (data.raceMode === 'doubles' && bibs.length !== 2)
      throw new BadRequestException('A doubles race is two athletes');
    if (data.raceMode !== 'doubles' && bibs.length !== 1)
      throw new BadRequestException('A solo race is one athlete');

    if (!Array.isArray(data.boundaries) || !data.boundaries.length)
      throw new BadRequestException('A race with no timings cannot be submitted');
    for (const boundary of data.boundaries) {
      if (!boundary?.stageId || Number.isNaN(Date.parse(boundary.boundaryAt)))
        throw new BadRequestException(
          `"${boundary?.stageId ?? 'unknown'}" has no readable boundary time`,
        );
    }

    // The station rules are the reason a penalty cannot simply be typed in: a
    // 10-second Bear Crawl penalty is legal, a 10-second Tyre Flip penalty is
    // not, and an ICS carries no seconds at all.
    for (const outcome of data.stationOutcomes ?? []) {
      const seconds = Number(outcome.penaltySeconds ?? 0);
      if (
        !validateStationOutcome(
          Number(outcome.stationNumber),
          String(outcome.outcome),
          seconds,
          String(outcome.note ?? ''),
          String(data.contestId ?? ''),
        )
      ) {
        throw new BadRequestException(
          `Station ${outcome.stationNumber} cannot be recorded as ${outcome.outcome}${seconds ? ` with ${seconds}s` : ''} in this contest`,
        );
      }
    }

    // Strict, and worth being strict about — the sequence is what the recall is
    // scored against. But the message has to name the problem, because this
    // rejects the WHOLE race: a tablet sending a malformed block loses every
    // split and every station with it, and "the cognitive sequence is invalid"
    // gave nobody a way to find out why.
    if (data.cognitive) {
      const sequence = data.cognitive.sequence;
      if (!isValidCognitiveSequence(sequence)) {
        const seen = Array.isArray(sequence) ? sequence : [];
        throw new BadRequestException(
          `The cognitive sequence is invalid (${seen.length} colours: ${
            seen.join('') || 'none'
          }). It must be ${cognitiveSequenceLength} of R/G/B/Y, all four present, none three in a row. Omit the cognitive block entirely if no recall was run.`,
        );
      }
      if (!Array.isArray(data.cognitive.response))
        throw new BadRequestException('The cognitive response is invalid');
    }

    return { bibs, submissionId };
  }

  /** Everything this race writes, as our field keys. */
  private fieldsFor(data: RaceSubmission, timeZone: string): FieldWrite[] {
    const writes: FieldWrite[] = [];

    const timings = timingBackupValues(data.boundaries, data.raceMode);
    for (const key of timingBackupFieldKeys as readonly TimingBackupFieldKey[]) {
      writes.push({ key, value: this.seconds(timings[key]) });
    }

    // The same boundaries again, as clock times rather than gaps. Derived here
    // from what the tablet already sends, so no tablet needs reinstalling to
    // start filling these in.
    const timesOfDay = timeOfDayValues(
      data.boundaries,
      data.raceMode,
      timeZone,
    );
    for (const key of timeOfDayFieldKeys as readonly TimeOfDayFieldKey[]) {
      writes.push({ key, value: timesOfDay[key] });
    }

    for (const outcome of data.stationOutcomes ?? []) {
      const station = Number(outcome.stationNumber);
      // Both fields are written for every station that was judged, including
      // the clean ones — leaving one unwritten would let a previous attempt's
      // value stand.
      //
      // ZERO, not blank. These are numeric fields on the RaceResult side and
      // they are summed there; a blank is not a number, so it either breaks the
      // total or renders as an empty cell that reads like "not judged" rather
      // than "judged, nothing to report". An ICS carries no seconds by rule
      // (validateStationOutcome enforces it), so its penalty is a real 0 too.
      writes.push({
        key: stationUpdateFieldKey(station, 'penalty'),
        value:
          outcome.outcome === 'penalty'
            ? String(Number(outcome.penaltySeconds ?? 0))
            : '0',
      });
      writes.push({
        key: stationUpdateFieldKey(station, 'ics'),
        value: outcome.outcome === 'ics' ? '1' : '0',
      });
      // The judge's own words about that station, written for every judged
      // station including the empty ones — clearing a note has to actually
      // clear it, and an unwritten field would leave a previous attempt's
      // standing. Blank here, not zero: an empty note is empty, not nothing.
      writes.push({
        key: stationUpdateFieldKey(station, 'note'),
        value: stationNoteWithShortfall(outcome),
      });
    }

    if (data.cognitive) {
      const { penaltySeconds, bonusSeconds } = cognitiveAdjustment(
        data.cognitive.response,
        data.cognitive.sequence,
      );
      writes.push({ key: 'cognitiveskillpenalty', value: String(penaltySeconds) });
      writes.push({ key: 'cognitiveskillbonus', value: String(bonusSeconds) });
      // The raw sequence and response themselves, not just their score — ten
      // letters each, e.g. "RGBYRGBYRG" — so the record can be re-checked or
      // disputed against what was actually shown and tapped, not only the
      // penalty/bonus `cognitiveAdjustment` derived from them.
      writes.push({
        key: 'cognitivepattershown',
        value: data.cognitive.sequence.join(''),
      });
      writes.push({
        key: 'cognitiverecalled',
        value: data.cognitive.response.join(''),
      });
    }

    if (data.athleteNote !== undefined) {
      writes.push({ key: 'athletenotes', value: String(data.athleteNote ?? '') });
    }
    // Handing the race in is what settles the athlete's status, so both status
    // fields are written every time rather than only when the tablet asks. An
    // explicit status on the submission overrides the derivation, for a finish
    // that is not a normal one. Otherwise: any station recorded ICS makes the
    // whole race OOC, exactly as the judge tablet's own OOC banner already
    // shows the judge — see `RACE_COMPLETED_STATUS`.
    const hasIcs = (data.stationOutcomes ?? []).some(
      (outcome) => outcome.outcome === 'ics',
    );
    const completed = data.status
      ? String(data.status)
      : hasIcs
        ? RACE_OOC_STATUS
        : RACE_COMPLETED_STATUS;
    writes.push({ key: 'status', value: completed });
    // The completion FLAG, not a copy of the status above — see
    // `RACE_HANDED_IN`. This is what the roster reads to decide whether an
    // athlete may be claimed again.
    writes.push({ key: 'statusofathelet', value: RACE_HANDED_IN });

    return writes;
  }

  /**
   * Scores the race and writes it to RaceResult, for every athlete on it.
   *
   * Sequential rather than parallel: RaceResult is one self-hosted server being
   * written to by every tablet on the course at once, and a race is ~40 fields.
   * Failing part-way leaves the athlete's earlier fields written and the rest
   * not — which is recoverable, because every write sets a value rather than
   * adding one, so re-submitting the same race repairs it.
   */
  async submit(eventId: string, data: RaceSubmission, judgeStaffId = '') {
    const { bibs, submissionId } = this.validate(data);

    // BEFORE anything is written, and before the RaceResult config is even
    // loaded. A race meant for another event must not reach `writeField` at
    // all: those writes SET values on a live participant record, and there is
    // no undo for having stamped one venue's times onto another venue's
    // athlete. Refusing costs the judge a retry on the right network; not
    // refusing costs two events their results.
    const expected = String(data.expectedEventId ?? '').trim();
    if (expected && expected.toLowerCase() !== String(eventId).toLowerCase()) {
      throw new ConflictException(
        `This race was recorded for event ${expected}, but this server is running event ${eventId}. ` +
          'The race is still on the tablet — check the event server address and the network, then submit again.',
      );
    }

    const config = await this.rr.loadConfig(eventId);
    if (!this.rr.canWrite(config)) {
      throw new BadRequestException(
        'This event has no RaceResult update endpoint. Set one in Operations before judging.',
      );
    }

    // An event whose recall happens at the finish-line kiosk (migration 154)
    // takes the cognitive score from the kiosk alone. The judge tablet's
    // cognitive block is dropped here, so the two can never overwrite each
    // other's score in RaceResult.
    const kioskRecall =
      Boolean(data.cognitive) &&
      (await this.recall?.recallMode(eventId)) === 'kiosk';
    if (kioskRecall) {
      this.logger.log(
        `Ignoring the judge's cognitive block for BIB ${bibs.join(' + ')}: this event records recall at the finish kiosk.`,
      );
    }
    const writes = this.fieldsFor(
      kioskRecall ? { ...data, cognitive: undefined } : data,
      config.timeZone,
    );

    // Who handed this race in, stamped at the moment it lands.
    //
    // `judgedby` is written at claim too, but a claim can be resumed, taken
    // over or predate a tablet swap — the submission is the act that produces
    // the result, so it is the one whose author the record should carry.
    //
    // Taken from the SESSION, never the payload: attribution a client can set
    // is not attribution.
    if (judgeStaffId.trim()) {
      writes.push({ key: 'judgedby', value: judgeStaffId.trim() });
    }

    const written: string[] = [];

    for (const bib of bibs) {
      for (const write of writes) {
        // Usually one field, and more than one where the event mirrors a value
        // into a second column.
        for (const fieldName of resolveUpdateFields(
          config.updateMapping,
          write.key,
        )) {
          await this.rr.writeField(config, bib, fieldName, write.value);
          written.push(`${bib}:${fieldName}`);
        }
      }
    }

    // The resolved field NAMES, not just a count. `savevalue` answers 200 with
    // a body of `0` for a field the event does not have, so a name that is
    // wrong is invisible at the HTTP layer — this line is the only place it
    // becomes findable.
    this.logger.log(
      `Race submitted for BIB ${bibs.join(' + ')} — ${writes.length} fields each: ` +
        writes
          .flatMap((write) =>
            resolveUpdateFields(config.updateMapping, write.key),
          )
          .join(', '),
    );

    const receipt: RaceReceipt = {
      submissionId,
      eventId,
      serverId: hjudgeConfig.serverId,
      bibs,
      fieldsWritten: writes.length,
      totalWrites: written.length,
      acceptedAt: new Date().toISOString(),
    };

    // The receipt is nested AND the old top-level fields are kept. A tablet on
    // the previous build reads `bibs`/`fieldsWritten` off the root and would
    // see an empty body if they moved; a tablet on this build reads `receipt`
    // and refuses to delete its race without one. Both have to work on the
    // same event day, because tablets are updated one at a time between heats.
    return {
      bibs,
      fieldsWritten: writes.length,
      totalWrites: written.length,
      state: 'completed' as const,
      receipt,
    };
  }
}

/**
 * The station note, with a rep shortfall recorded in front of it.
 *
 * WHY THE NOTE AND NOT A FIELD OF ITS OWN. A tally that says the athlete did 45
 * of 30 required reps is judging evidence, and evidence that only ever lived on
 * the tablet is evidence nobody can review. RaceResult has no rep field to
 * write it to, and `savevalue` answers 200 for a field that does not exist just
 * as it does for one that does — so inventing `station3reps` would fail
 * silently and look like success. The note is a field that provably exists and
 * is already written for every judged station.
 *
 * ONLY ON A SHORTFALL. A station where the athlete met the standard is the
 * normal case and needs no annotation; prefixing "30/30 reps" onto every note
 * would bury the judge's own words under noise on the nine races in ten where
 * nothing went wrong. Going OVER is not a shortfall either — a judge who
 * counted 40 of 30 saw the athlete do 40, and that is not a defect to flag.
 */
export function stationNoteWithShortfall(outcome: StationOutcomeInput): string {
  const note = String(outcome.note ?? '');
  const done = Number(outcome.repsCompleted);
  const required = Number(outcome.repsRequired);
  if (!Number.isFinite(done) || !Number.isFinite(required) || required <= 0) {
    return note;
  }
  if (done >= required) return note;
  const shortfall = `${done}/${required} reps`;
  return note.trim() ? `${shortfall} · ${note}` : shortfall;
}
