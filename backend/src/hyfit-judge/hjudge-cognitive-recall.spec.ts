import { HjudgeCognitiveRecallService } from './services/hjudge-cognitive-recall.service';
import { buildCheckinRoster } from './hjudge-checkin-rr.util';

/**
 * Finish-line recall (migration 154): an athlete scans in at the kiosk and taps
 * back their wave's colours. Pinned here: the score and the four RaceResult
 * fields, that the kiosk never sees the sequence, one entry per athlete, and
 * that a resent entry returns the original result instead of failing.
 */

const EVENT = '11111111-1111-1111-1111-111111111111';
const KIOSK = { id: '33333333-3333-3333-3333-333333333333', eventId: EVENT } as any;
const WAVE = ['R', 'G', 'B', 'Y', 'R', 'G', 'B', 'Y', 'R', 'G'];
const op = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const rows = [
  { Bib: 101, 'First Name': 'Asha', Lastname: 'Menon', Contest: 'Female Open', ContestID: 6, Wave: '9:20 AM', Club: '', wristbandid: 'WB-5502' },
  { Bib: 102, 'First Name': 'Ravi', Lastname: 'Rao', Contest: 'Male Open', ContestID: 5, Wave: '', Club: '', wristbandid: 'WB-6000' },
  // A doubles pair (contest 10 is Male Doubles), and a doubles athlete alone.
  { Bib: 201, 'First Name': 'Arun', Lastname: 'K', Contest: 'Male Doubles', ContestID: 10, Wave: '9:20 AM', Club: 'T-1', wristbandid: 'WB-201' },
  { Bib: 202, 'First Name': 'Vijay', Lastname: 'S', Contest: 'Male Doubles', ContestID: 10, Wave: '9:20 AM', Club: 'T-1', wristbandid: 'WB-202' },
  { Bib: 203, 'First Name': 'Solo', Lastname: 'D', Contest: 'Male Doubles', ContestID: 10, Wave: '9:20 AM', Club: 'T-2', wristbandid: 'WB-203' },
  // An open category Event Control can turn into a team one.
  { Bib: 301, 'First Name': 'Meera', Lastname: 'P', Contest: 'Corporate Pairs', ContestID: 7, Wave: '9:20 AM', Club: 'ACME', wristbandid: 'WB-301' },
  { Bib: 302, 'First Name': 'Kiran', Lastname: 'J', Contest: 'Corporate Pairs', ContestID: 7, Wave: '9:20 AM', Club: 'ACME', wristbandid: 'WB-302' },
];

function setup({
  mode = 'kiosk',
  waves = { '09:20': WAVE } as Record<string, string[]>,
  canWrite = true,
  categories = {} as Record<string, string>,
} = {}) {
  const table: any[] = [];
  const writes: string[] = [];
  const roster = buildCheckinRoster(rows, { listPath: '', bib: 'bib', club: 'club', contestId: 'ContestID' } as any, { wristband: 'wristbandID' });

  const toRow = (r: any) => ({
    id: r.id, bib: r.bib, athleteName: r.athlete_name, waveKey: r.wave_key, waveLabel: r.wave_label,
    response: r.response, sequence: r.sequence, correctCount: r.correct_count,
    penaltySeconds: r.penalty_seconds, bonusSeconds: r.bonus_seconds, submittedAt: r.submitted_at,
    submittedByName: null, deviceLabel: null, raceresultStatus: r.raceresult_status,
    raceresultError: r.raceresult_error, clearedAt: r.cleared_at, clearedByName: null, clearReason: null,
    pairGroup: r.pair_group ?? null, partnerBib: r.partner_bib ?? null, enteredByBib: r.entered_by_bib ?? null,
    entryMs: r.entry_ms ?? null,
  });

  let opSeq = 0;
  const insert = (sql: string, p: any[]) => {
    if (table.some((x) => x.bib === p[2] && !x.cleared_at)) {
      throw Object.assign(new Error('duplicate'), { code: '23505' });
    }
    const r = {
      id: op(900 + table.length), operation_id: p[1] ?? `server-op-${++opSeq}`, bib: p[2], athlete_name: p[3],
      wave_key: p[4], wave_label: p[5], sequence: p[6], response: p[7], correct_count: p[8],
      penalty_seconds: p[9], bonus_seconds: p[10], submitted_at: 'now',
      raceresult_status: 'pending', raceresult_error: null, cleared_at: null,
      pair_group: /pair_group/.test(sql) ? p[13] : null,
      partner_bib: /pair_group/.test(sql) ? p[14] : null,
      entered_by_bib: /pair_group/.test(sql) ? p[15] : null,
      // Always the last parameter when sent.
      entry_ms: /entry_ms/.test(sql) ? p[p.length - 1] : null,
    };
    table.push(r);
    return { rows: [{ id: r.id }], rowCount: 1 };
  };

  const db = {
    q1: jest.fn(async (sql: string, p: any[] = []) => {
      if (/cognitive_recall_mode AS mode/.test(sql)) return { mode };
      if (/cognitive_recall_categories AS map/.test(sql)) return { map: categories };
      if (/'pair_group'\) = \$1 AND r.id <> \$2/.test(sql)) {
        const r = table.find((x) => x.pair_group === p[0] && x.id !== p[1]);
        return r ? toRow(r) : null;
      }
      if (/WHERE r.operation_id = \$1/.test(sql)) {
        const r = table.find((x) => x.operation_id === p[0]);
        return r ? toRow(r) : null;
      }
      if (/WHERE r.id = \$1/.test(sql)) {
        const r = table.find((x) => x.id === p[0]);
        return r ? toRow(r) : null;
      }
      if (/r.cleared_at IS NULL AND r.deleted_at IS NULL/.test(sql)) {
        const r = table.find((x) => x.bib === p[1] && !x.cleared_at);
        return r ? toRow(r) : null;
      }
      return null;
    }),
    q: jest.fn(async (sql: string, p: any[] = []) => {
      if (/INSERT INTO cognitive_recalls/.test(sql)) return insert(sql, p);
      if (/SET raceresult_status/.test(sql)) {
        const r = table.find((x) => x.id === p[0]);
        r.raceresult_status = p[1];
        r.raceresult_error = p[2];
      }
      if (/SET cleared_at = now\(\)/.test(sql)) {
        const target = table.find((x) => x.id === p[0]);
        let n = 0;
        for (const x of table) {
          if (!x.cleared_at && (x.id === p[0] || (target?.pair_group && x.pair_group === target.pair_group))) {
            x.cleared_at = 'now';
            n += 1;
          }
        }
        return { rows: [], rowCount: n };
      }
      return { rows: [], rowCount: 1 };
    }),
    // A transaction: all-or-nothing, like the real one.
    tx: jest.fn(async (fn: (client: any) => Promise<any>) => {
      const before = table.length;
      try {
        return await fn({ query: async (sql: string, p: any[]) => insert(sql, p) });
      } catch (error) {
        table.length = before;
        throw error;
      }
    }),
  };
  const raceResult = {
    loadConfig: jest.fn(async () => ({ updateMapping: {} })),
    isConfigured: jest.fn(() => true),
    canWrite: jest.fn(() => canWrite),
    fetchFullRoster: jest.fn(async () => roster),
    writeField: jest.fn(async (_c: any, bib: string, field: string, value: string) => {
      writes.push(`${bib}:${field}=${value}`);
    }),
  };
  const waveSequences = {
    mapForEvent: jest.fn(async () => ({ available: true, byKey: new Map(Object.entries(waves)) })),
  };
  const service = new HjudgeCognitiveRecallService(db as any, raceResult as any, waveSequences as any);
  return { service, table, writes };
}

describe('kiosk lookup', () => {
  it('finds the athlete by wristband or typed bib, and never sends the colours', async () => {
    const { service } = setup();
    for (const code of ['WB-5502', '101']) {
      const out = await service.lookup(EVENT, code);
      expect(out.athlete).toMatchObject({ bib: '101', name: 'Asha Menon', wave: '9:20 AM' });
      expect(out.canEnter).toBe(true);
      expect(JSON.stringify(out)).not.toContain(WAVE.join(''));
      expect(out).not.toHaveProperty('sequence');
    }
  });

  it('says why an athlete cannot enter', async () => {
    expect((await setup({ mode: 'judge' }).service.lookup(EVENT, '101')).blocked).toMatch(/not switched on/);
    expect((await setup({ waves: {} }).service.lookup(EVENT, '101')).blocked).toMatch(/no colours yet/);
    expect((await setup().service.lookup(EVENT, '102')).blocked).toMatch(/no wave/);
  });

  it('refuses a code nobody is wearing', async () => {
    await expect(setup().service.lookup(EVENT, 'WB-0000')).rejects.toThrow(/could not find/);
  });
});

describe('kiosk submit', () => {
  it('scores against the wave and writes the four RaceResult fields', async () => {
    const { service, writes } = setup();
    const out = await service.submit(EVENT, { code: 'WB-5502', response: WAVE, operationId: op(1) }, KIOSK);
    expect(out).toMatchObject({ correctCount: 10, bonusSeconds: 30, penaltySeconds: 0, saved: true, replayed: false });
    expect(writes).toEqual([
      '101:cognitiveskillpenalty=0',
      '101:cognitiveskillbonus=30',
      `101:cognitivepattershown=${WAVE.join('')}`,
      `101:cognitiverecalled=${WAVE.join('')}`,
    ]);
    expect(JSON.stringify(out)).not.toContain(WAVE.join(''));
  });

  it('writes the entry time as decimal seconds when the kiosk sends it', async () => {
    const { service, writes, table } = setup();
    await service.submit(EVENT, { code: 'WB-5502', response: WAVE, operationId: op(30), entryMs: 23481 }, KIOSK);
    expect(table[0].entry_ms).toBe(23481);
    expect(writes).toContain('101:cognitiverecallentrytime=23.481');
  });

  it('ignores a missing or broken entry time and still scores the entry', async () => {
    for (const [n, entryMs] of [[31, undefined], [32, -5], [33, 'soon'], [34, 99 * 60 * 60 * 1000]] as const) {
      const { service, writes, table } = setup();
      const out = await service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(n), entryMs }, KIOSK);
      expect(out).toMatchObject({ correctCount: 10, saved: true });
      expect(table[0].entry_ms).toBeNull();
      expect(writes.some((w) => w.includes('cognitiverecallentrytime'))).toBe(false);
    }
  });

  it('charges the 30s penalty at five or fewer correct', async () => {
    const { service } = setup();
    const wrong = ['Y', 'Y', 'Y', 'R', 'Y', 'Y', 'Y', 'R', 'R', 'G'];
    const out = await service.submit(EVENT, { bib: '101', response: wrong, operationId: op(2) }, KIOSK);
    expect(out.correctCount).toBe(2);
    expect(out.penaltySeconds).toBe(30);
  });

  it('allows one entry per athlete', async () => {
    const { service } = setup();
    await service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(3) }, KIOSK);
    await expect(
      service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(4) }, KIOSK),
    ).rejects.toThrow(/already entered/);
  });

  it('returns the original result when the same entry is sent twice', async () => {
    const { service, table, writes } = setup();
    await service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(5) }, KIOSK);
    const again = await service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(5) }, KIOSK);
    expect(again.replayed).toBe(true);
    expect(again.correctCount).toBe(10);
    expect(table).toHaveLength(1);
    expect(writes).toHaveLength(4);
  });

  it('refuses a malformed entry before touching anything', async () => {
    const { service, table } = setup();
    await expect(service.submit(EVENT, { bib: '101', response: ['R'], operationId: op(6) }, KIOSK)).rejects.toThrow(/exactly 10/);
    await expect(
      service.submit(EVENT, { bib: '101', response: [...WAVE.slice(0, 9), 'X'], operationId: op(7) }, KIOSK),
    ).rejects.toThrow(/R, G, B or Y/);
    await expect(service.submit(EVENT, { bib: '101', response: WAVE, operationId: 'nope' }, KIOSK)).rejects.toThrow(/operationId/);
    expect(table).toHaveLength(0);
  });

  it('refuses when the event does not use the kiosk', async () => {
    await expect(
      setup({ mode: 'judge' }).service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(8) }, KIOSK),
    ).rejects.toThrow(/not switched on/);
  });

  it('keeps the entry and marks it unwritten when RaceResult has no update endpoint', async () => {
    const { service, table } = setup({ canWrite: false });
    const out = await service.submit(EVENT, { bib: '101', response: WAVE, operationId: op(9) }, KIOSK);
    expect(out.saved).toBe(false);
    expect(table[0].raceresult_status).toBe('skipped');
  });
});

describe('team categories', () => {
  it('a doubles entry is the team\'s: scored once, written to both bibs', async () => {
    const { service, table, writes } = setup();
    const look = await service.lookup(EVENT, 'WB-201');
    expect(look.canEnter).toBe(true);
    expect(look.team).toEqual({ partner: { bib: '202', name: 'Vijay S' } });

    const out = await service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(20), entryMs: 31000 }, KIOSK);
    expect(out).toMatchObject({ correctCount: 10, bonusSeconds: 30, partner: { bib: '202', saved: true } });
    expect(table.map((r) => [r.bib, r.entered_by_bib, r.partner_bib])).toEqual([
      ['201', '201', '202'],
      ['202', '201', '201'],
    ]);
    expect(table[0].pair_group).toBe(table[1].pair_group);
    for (const bib of ['201', '202']) {
      expect(writes).toEqual(
        expect.arrayContaining([
          `${bib}:cognitiveskillbonus=30`,
          `${bib}:cognitivepattershown=${WAVE.join('')}`,
          `${bib}:cognitiverecalled=${WAVE.join('')}`,
          `${bib}:cognitiverecallentrytime=31.000`,
        ]),
      );
    }
  });

  it('the partner cannot enter a second time', async () => {
    const { service } = setup();
    await service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(21) }, KIOSK);
    const look = await service.lookup(EVENT, 'WB-202');
    expect(look.canEnter).toBe(false);
    expect(look.blocked).toMatch(/partner has already entered/);
    await expect(
      service.submit(EVENT, { code: 'WB-202', response: WAVE, operationId: op(22) }, KIOSK),
    ).rejects.toThrow(/already entered/);
  });

  it('a resent team entry returns the original result, partner included', async () => {
    const { service, table } = setup();
    await service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(23) }, KIOSK);
    const again = await service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(23) }, KIOSK);
    expect(again).toMatchObject({ replayed: true, partner: { bib: '202' } });
    expect(table).toHaveLength(2);
  });

  it('an athlete with no partner found is sent to Event Control, nothing written', async () => {
    const { service, table, writes } = setup();
    expect((await service.lookup(EVENT, 'WB-203')).blocked).toMatch(/partner was not found/);
    await expect(
      service.submit(EVENT, { code: 'WB-203', response: WAVE, operationId: op(24) }, KIOSK),
    ).rejects.toThrow(/partner was not found/);
    expect(table).toHaveLength(0);
    expect(writes).toHaveLength(0);
  });

  it('Event Control chooses: a category made a team, and doubles made individual', async () => {
    const madeTeam = setup({ categories: { 'corporate pairs': 'team' } });
    expect((await madeTeam.service.lookup(EVENT, 'WB-301')).team?.partner.bib).toBe('302');
    expect((await setup().service.lookup(EVENT, 'WB-301')).team).toBeNull();

    const solo = setup({ categories: { 'male doubles': 'individual' } });
    const look = await solo.service.lookup(EVENT, 'WB-203');
    expect(look.team).toBeNull();
    expect(look.canEnter).toBe(true);
    await solo.service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(25) }, KIOSK);
    expect(solo.table).toHaveLength(1);
  });

  it('clearing either partner clears both', async () => {
    const { service, table } = setup();
    await service.submit(EVENT, { code: 'WB-201', response: WAVE, operationId: op(26) }, KIOSK);
    await service.clear(EVENT, table[1].id, 'Tapped wrong', KIOSK);
    expect(table.every((r) => r.cleared_at)).toBe(true);
    expect((await service.lookup(EVENT, 'WB-202')).canEnter).toBe(true);
  });

  it('the Recall screen lists categories with their pairs', async () => {
    const { service } = setup({ categories: { 'corporate pairs': 'team' } });
    const { categories } = await service.listForConsole(EVENT);
    const byName = Object.fromEntries(categories.list.map((c: any) => [c.name, c]));
    expect(byName['Male Doubles']).toMatchObject({ mode: 'team', auto: 'team', override: null, pairs: 1, unpaired: 1 });
    expect(byName['Corporate Pairs']).toMatchObject({ mode: 'team', auto: 'individual', override: 'team', pairs: 1 });
    expect(byName['Female Open']).toMatchObject({ mode: 'individual', pairs: 0 });
  });
});
