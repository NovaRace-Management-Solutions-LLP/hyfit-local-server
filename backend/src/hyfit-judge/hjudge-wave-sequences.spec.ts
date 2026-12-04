import { HjudgeJudgeService } from './services/hjudge-judge.service';
import { buildCheckinRoster } from './hjudge-checkin-rr.util';
import {
  hasWave,
  normaliseContestDate,
  normaliseWaveTime,
  waveKeyOf,
} from './hjudge-wave-key.util';

/**
 * One cognitive colour sequence per wave (migration 152).
 *
 * The key decides which athletes share colours, so it is pinned here: the
 * same wave typed differently must be one wave, and two days must be two.
 * The claim tests pin what a judge sees: the wave's own colours, or a refusal
 * when the wave has none yet.
 */

describe('waveKeyOf', () => {
  it.each([
    ['9:00 AM', '09:00'],
    ['09:00', '09:00'],
    [' 9.00 ', '09:00'],
    ['9am', '09:00'],
    ['9:00 a.m.', '09:00'],
    ['12:30 PM', '12:30'],
    ['12:05 am', '00:05'],
    ['9:30 PM', '21:30'],
    ['21:30:00', '21:30'],
    ['2026-12-05T09:00:00', '09:00'],
  ])('reads %p as the time %p', (input, expected) => {
    expect(normaliseWaveTime(input)).toBe(expected);
    expect(waveKeyOf(input)).toBe(expected);
  });

  it('treats a non-time wave name case- and space-insensitively', () => {
    expect(waveKeyOf('Wave  a')).toBe('WAVE A');
    expect(waveKeyOf(' wave A ')).toBe('WAVE A');
  });

  it('does not read a bare wave number as a time', () => {
    expect(normaliseWaveTime('3')).toBeNull();
    expect(waveKeyOf('3')).toBe('3');
  });

  it('refuses impossible times rather than inventing one', () => {
    expect(normaliseWaveTime('25:00')).toBeNull();
    expect(normaliseWaveTime('13:00 pm')).toBeNull();
    expect(normaliseWaveTime('9:75')).toBeNull();
  });

  it('has no key for an athlete with no wave', () => {
    for (const blank of ['', '  ', 'Wave pending', 'TBD', undefined, null]) {
      expect(hasWave(blank)).toBe(false);
      expect(waveKeyOf(blank)).toBeNull();
    }
  });

  it('keeps the same time on two days as two waves', () => {
    const saturday = waveKeyOf('9:00 AM', '2026-12-05');
    const sunday = waveKeyOf('09:00', '06.12.2026');
    expect(saturday).toBe('2026-12-05|09:00');
    expect(sunday).toBe('2026-12-06|09:00');
    expect(saturday).not.toBe(sunday);
  });

  it('reads the contest date in the formats RaceResult writes', () => {
    expect(normaliseContestDate('2026-12-5')).toBe('2026-12-05');
    expect(normaliseContestDate('05.12.2026')).toBe('2026-12-05');
    expect(normaliseContestDate('05/12/2026')).toBe('2026-12-05');
    expect(normaliseContestDate('')).toBe('');
  });
});

const EVENT = '11111111-1111-1111-1111-111111111111';
const JUDGE = 'JDG-01';
const WAVE_COLOURS = ['R', 'G', 'B', 'Y', 'R', 'G', 'B', 'Y', 'R', 'G'];

const row = (over: Record<string, unknown> = {}) => ({
  Bib: 101,
  'First Name': 'Asha',
  Lastname: 'Menon',
  Contest: 'Female Open',
  ContestID: 6,
  Club: 'Fitness Club 19',
  Wave: '09:20',
  Transponder1: 'TR-8801',
  wristbandid: 'WB-5502',
  jugedby: '',
  ...over,
});

const mapping = { listPath: '', bib: 'bib', contestId: 'ContestID' };
const update = { wristband: 'wristbandID', transponder1: 'Transponder1' };

function fakeRaceResult(rows: Record<string, unknown>[]) {
  const state = rows.map((r) => ({ ...r }));
  const writes: string[] = [];
  const service = {
    loadConfig: jest.fn(async () => ({ updateMapping: update }) as any),
    canWrite: jest.fn(() => true),
    writeField: jest.fn(async (_c: any, bib: string, field: string, value: string) => {
      writes.push(`${bib}:${field}=${value}`);
      const record = state.find((r) => String(r.Bib) === String(bib));
      if (record) record[field] = value;
    }),
    findByCode: jest.fn(async (_e: string, code: string) => {
      const roster = buildCheckinRoster(state, mapping, update);
      const entry = roster.entries.find(
        (e) => e.person.wristbandCode.toLowerCase() === code.toLowerCase(),
      );
      if (!entry) return null;
      return {
        equipment: { stage2Ready: false },
        matchedAssetType: 'wristband',
        entry,
        roster,
      };
    }),
    fetchAthlete: jest.fn(async () => null),
  };
  return { service, writes };
}

const waves = (byKey: Record<string, string[]>, available = true) => ({
  mapForEvent: jest.fn(async () => ({
    available,
    byKey: new Map(Object.entries(byKey)),
  })),
});

describe('claim, with wave colours', () => {
  it("hands the judge the athlete's wave colours", async () => {
    const { service } = fakeRaceResult([row()]);
    const result = await new HjudgeJudgeService(
      service as any,
      waves({ '09:20': WAVE_COLOURS }) as any,
    ).claim(EVENT, { code: 'WB-5502' }, JUDGE);

    expect(result?.cognitiveSequence).toEqual(WAVE_COLOURS);
    expect(result?.waveKey).toBe('09:20');
    expect(result?.participant?.cognitiveSequence).toEqual(WAVE_COLOURS);
  });

  it('gives two athletes in one wave the same colours', async () => {
    const { service } = fakeRaceResult([
      row(),
      row({ Bib: 102, wristbandid: 'WB-6000', Wave: '9:20 AM' }),
    ]);
    const judge = new HjudgeJudgeService(
      service as any,
      waves({ '09:20': WAVE_COLOURS }) as any,
    );
    const first = await judge.claim(EVENT, { code: 'WB-5502' }, JUDGE);
    const second = await judge.claim(EVENT, { code: 'WB-6000' }, 'JDG-02');
    expect(first?.cognitiveSequence).toEqual(second?.cognitiveSequence);
  });

  it('refuses a fresh claim when the wave has no colours yet, without taking the athlete', async () => {
    const { service, writes } = fakeRaceResult([row()]);
    await expect(
      new HjudgeJudgeService(service as any, waves({}) as any).claim(
        EVENT,
        { code: 'WB-5502' },
        JUDGE,
      ),
    ).rejects.toThrow(/Wave 09:20 has no cognitive colours yet/);
    // Refused BEFORE the hold is written, so the athlete is still free.
    expect(writes).toHaveLength(0);
  });

  it('refuses an athlete with no wave at all', async () => {
    const { service } = fakeRaceResult([row({ Wave: '' })]);
    await expect(
      new HjudgeJudgeService(service as any, waves({}) as any).claim(
        EVENT,
        { code: 'WB-5502' },
        JUDGE,
      ),
    ).rejects.toThrow(/has no wave in the start list/);
  });

  it('still lets a judge resume their own athlete whose wave has no colours', async () => {
    const { service } = fakeRaceResult([row({ jugedby: JUDGE })]);
    const result = await new HjudgeJudgeService(
      service as any,
      waves({}) as any,
    ).claim(EVENT, { code: 'WB-5502' }, JUDGE);
    expect(result?.resumed).toBe(true);
    expect(result?.cognitiveSequence).toHaveLength(10);
  });

  it('keeps the old random sequence on a database without migration 152', async () => {
    const { service } = fakeRaceResult([row()]);
    const result = await new HjudgeJudgeService(
      service as any,
      waves({}, false) as any,
    ).claim(EVENT, { code: 'WB-5502' }, JUDGE);
    expect(result?.cognitiveSequence).toHaveLength(10);
  });
});

import { HjudgeWaveSequencesService } from './services/hjudge-wave-sequences.service';
import { hjudgeSyncConfig } from './hjudge-sync.config';

describe('resetWave', () => {
  const ADMIN = { id: '22222222-2222-2222-2222-222222222222' } as any;
  const A = ['R', 'G', 'B', 'Y', 'R', 'G', 'B', 'Y', 'R', 'G'];
  const B = ['Y', 'G', 'B', 'R', 'Y', 'G', 'B', 'R', 'Y', 'G'];

  function fakeDb(deliveryMode = 'online') {
    const statements: { sql: string; params?: unknown[] }[] = [];
    const client = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        statements.push({ sql, params });
        if (/SELECT wave_key, wave_label, sequence/.test(sql)) {
          return {
            rows: [
              { wave_key: '09:00', wave_label: '9:00 AM', sequence: A },
              { wave_key: '10:00', wave_label: '10:00', sequence: B },
            ],
          };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const db = {
      q1: jest.fn(async () => ({ delivery_mode: deliveryMode })),
      q: jest.fn(async () => ({ rows: [] })),
      tx: jest.fn(async (fn: (c: any) => Promise<unknown>) => fn(client)),
    };
    const raceResult = {
      loadConfig: jest.fn(async () => ({})),
      isConfigured: jest.fn(() => false),
    };
    const service = new HjudgeWaveSequencesService(db as any, raceResult as any);
    return { service, statements };
  }

  it('gives only that wave new colours, different from every wave', async () => {
    const { service, statements } = fakeDb();
    const out = await service.resetWave(EVENT, '09:00', ADMIN);
    expect(out.resetWave).toBe('9:00 AM');

    const unlock = statements.findIndex((s) => /set_config\('hyfit.wave_reset'/.test(s.sql));
    const update = statements.findIndex((s) => /UPDATE wave_cognitive_sequences/.test(s.sql));
    expect(unlock).toBeGreaterThan(-1);
    expect(update).toBeGreaterThan(unlock);

    const [, waveKey, sequence] = statements[update].params as [string, string, string[]];
    expect(waveKey).toBe('09:00');
    expect(sequence).toHaveLength(10);
    expect(sequence.join('')).not.toBe(A.join(''));
    expect(sequence.join('')).not.toBe(B.join(''));
  });

  it('refuses a wave that has no colours yet', async () => {
    const { service } = fakeDb();
    await expect(service.resetWave(EVENT, '11:00', ADMIN)).rejects.toThrow(/no colours to reset/);
  });

  it('refuses on prod for an offline event', async () => {
    const role = hjudgeSyncConfig.nodeRole;
    (hjudgeSyncConfig as any).nodeRole = 'prod';
    try {
      const { service, statements } = fakeDb('offline');
      await expect(service.resetWave(EVENT, '09:00', ADMIN)).rejects.toThrow(/local server/);
      expect(statements).toHaveLength(0);
    } finally {
      (hjudgeSyncConfig as any).nodeRole = role;
    }
  });
});
