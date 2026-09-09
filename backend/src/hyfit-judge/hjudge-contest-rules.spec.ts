import {
  CONTEST_RULES_KIND,
  ContestRulesError,
  bandForAge,
  contestStationNames,
  defaultContestRules,
  normaliseContestRule,
  parseContestRulesDocument,
  runDisplayName,
  stationDisplayText,
  stationName,
} from './hjudge-contest-rules.util';

/* The strings the hardcoded APK printed, station by station.
 *
 * THIS IS THE POINT OF THE WHOLE MIGRATION and the reason this table is written
 * out by hand rather than derived: the criteria moved from eight const arrays in
 * `contest_rules.dart` into rows, and the only way to know that was a MOVE and
 * not a rewrite is to assert that the new representation prints exactly what the
 * old one did. Every value below was copied from the Dart source before it was
 * deleted. A failure here means an athlete is being judged against a different
 * standard than the build that came before, which is worse than a crash.
 */
const HARDCODED: Record<string, string[]> = {
  // NextGen 8–11 (contests 1 and 2, lighter band)
  nextGenLight: [
    '2 + 2 kg · 12-inch box · 20 reps',
    '4 + 4 kg · 100 m',
    '20 m',
    '10 reps',
    '5 kg · 20 m carry · 20 squats',
    '15 kg · 10 flips',
  ],
  // NextGen 12–15, and Bloodline Doubles, which was a byte-identical copy
  nextGenHeavy: [
    '5 + 5 kg · 12-inch box · 20 reps',
    '6 + 6 kg · 100 m',
    '20 m',
    '10 reps',
    '10 kg · 20 m carry · 20 squats',
    '15 kg · 10 flips',
  ],
  grandMasters: [
    '2 + 2 kg · 12-inch box · 20 reps',
    '4 + 4 kg · 100 m',
    '20 m',
    '10 reps',
    '10 kg · 20 m carry · 20 squats',
    '15 kg · 10 flips',
  ],
  // Male Open, and Female Pro / Male Doubles / Mixed Doubles, which shared it
  maleOpen: [
    '10 + 10 kg · 16-inch box · 30 reps',
    '16 + 16 kg · 200 m',
    '20 m',
    '30 reps',
    '30 kg · 20 m carry · 30 squats',
    '50 kg · 30 flips',
  ],
  femaleOpen: [
    '5 + 5 kg · 12-inch box · 30 reps',
    '12 + 12 kg · 200 m',
    '20 m',
    '30 reps',
    '20 kg · 20 m carry · 30 squats',
    '30 kg · 30 flips',
  ],
  malePro: [
    '15 + 15 kg · 20-inch box · 30 reps',
    '24 + 24 kg · 200 m',
    '20 m',
    '30 reps',
    '45 kg · 20 m carry · 30 squats',
    '65 kg · 30 flips',
  ],
};

const rules = () => defaultContestRules();
const contest = (id: string) => rules().find((r) => r.contestId === id)!;
const printed = (contestId: string, age: number | null) =>
  bandForAge(contest(contestId).bands, age)!.stations.map(stationDisplayText);

describe('contest rules — the defaults still print what the APK printed', () => {
  it('NextGen resolves the lighter loads for 8–11 and the heavier for 12–15', () => {
    for (const contestId of ['1', '2']) {
      expect(printed(contestId, 8)).toEqual(HARDCODED.nextGenLight);
      expect(printed(contestId, 11)).toEqual(HARDCODED.nextGenLight);
      expect(printed(contestId, 12)).toEqual(HARDCODED.nextGenHeavy);
      expect(printed(contestId, 15)).toEqual(HARDCODED.nextGenHeavy);
    }
  });

  it('NextGen shows nothing outside 8–15, and nothing with no age', () => {
    expect(bandForAge(contest('1').bands, 16)).toBeNull();
    expect(bandForAge(contest('1').bands, 7)).toBeNull();
    // No date of birth: the loads differ across the bands, so guessing one is
    // worse than showing the judge nothing.
    expect(bandForAge(contest('1').bands, null)).toBeNull();
    expect(contest('1').outOfBandLabel).toBe('Outside 8–15 years');
  });

  it('Grand Masters bands the label but not the loads', () => {
    for (const contestId of ['3', '4']) {
      for (const age of [55, 64, 65, 74, 75, 84]) {
        expect(printed(contestId, age)).toEqual(HARDCODED.grandMasters);
      }
      expect(bandForAge(contest(contestId).bands, 54)).toBeNull();
      expect(bandForAge(contest(contestId).bands, 85)).toBeNull();
      expect(bandForAge(contest(contestId).bands, 65)!.label).toBe('65–74 years');
    }
  });

  it('the open and pro contests print their own loads at every age', () => {
    const expected: Record<string, string[]> = {
      '5': HARDCODED.maleOpen,
      '6': HARDCODED.femaleOpen,
      '7': HARDCODED.malePro,
      // Female Pro, Male Doubles and Mixed Doubles were byte-identical copies
      // of Male Open in the hardcoded build. Asserted, not assumed: if that was
      // a copy-paste error rather than the rule, this is where it gets noticed.
      '8': HARDCODED.maleOpen,
      '9': HARDCODED.nextGenHeavy,
      '10': HARDCODED.maleOpen,
      '11': HARDCODED.femaleOpen,
      '12': HARDCODED.maleOpen,
    };
    for (const [contestId, stations] of Object.entries(expected)) {
      expect(printed(contestId, 30)).toEqual(stations);
      // An unbounded band covers an athlete with no date of birth too — there
      // is nothing to resolve, so a missing DOB must not blank the panel.
      expect(printed(contestId, null)).toEqual(stations);
    }
  });

  it('keeps the time slots and the age-display rule', () => {
    const slots: Record<string, string> = {
      '1': '4–8 PM',
      '2': '4–8 PM',
      '3': '5–7 PM',
      '4': '5–7 PM',
      '5': '7 AM–12 PM',
      '6': '1–5 PM',
      '7': '5–8 PM',
      '8': '11 AM–3 PM',
      '9': '6–8 PM',
      '10': '7 AM–12 PM',
      '11': '1–5 PM',
      '12': '7 AM–12 PM',
    };
    for (const [contestId, slot] of Object.entries(slots)) {
      expect(contest(contestId).timeSlot).toBe(slot);
    }
    // Bloodline is an adult and a child on one clock: printing either age
    // beside 'Kids 8–15 years' reads as a data error.
    expect(contest('9').showsAthleteAge).toBe(false);
    expect(contest('9').bands[0].label).toBe('Kids 8–15 years');
    expect(contest('5').showsAthleteAge).toBe(true);
  });

  it('names every station from the standard six unless overridden', () => {
    const stations = contest('5').bands[0].stations;
    expect(stations.map(stationName)).toEqual([...contestStationNames]);
    expect(stationName({ ...stations[0], name: 'Box Steps' })).toBe('Box Steps');
  });

  /* The run leg the tablet used to hardcode as `'200 m Run $number'` for every
     contest, kids included. The defaults keep 200 m everywhere on purpose —
     seeding a different distance for NextGen would be inventing an answer to a
     question the hardcoded string made unanswerable. */
  it('seeds every band with the 200 m run the APK printed', () => {
    for (const rule of rules()) {
      for (const band of rule.bands) {
        expect(band.runDistance).toBe(200);
        expect(band.runDistanceUnit).toBe('m');
      }
    }
  });

  it('titles a run the way the stage card did', () => {
    const band = contest('1').bands[0];
    expect(runDisplayName(band, 1)).toBe('200 m Run 1');
    expect(runDisplayName(band, 6)).toBe('200 m Run 6');
    // No distance is not an error — it is a course nobody has measured yet, and
    // 'Run 3' is honest where '200 m Run 3' would be a guess.
    expect(runDisplayName({ runDistance: null, runDistanceUnit: 'm' }, 3)).toBe(
      'Run 3',
    );
    expect(
      runDisplayName({ runDistance: 400, runDistanceUnit: 'yd' }, 2),
    ).toBe('400 yd Run 2');
    // A blank unit falls back rather than printing '100  Run 1'.
    expect(runDisplayName({ runDistance: 100, runDistanceUnit: ' ' }, 1)).toBe(
      '100 m Run 1',
    );
  });

  /* The tablet's rep counter. Seeded only where the count is high enough to
     lose track of — a judge does not need a tally for ten burpees. */
  it('seeds a counter step on the 30-count stations and nowhere else', () => {
    const open = contest('5').bands[0].stations;
    expect(open.map((station) => station.reps)).toEqual([30, null, null, 30, 30, 30]);
    expect(open.map((station) => station.repStep)).toEqual([10, null, null, 10, 10, 10]);

    // NextGen counts 20 and 10, both below the threshold: no counter, and the
    // station behaves exactly as it did before the control existed.
    const nextGen = contest('1').bands[0].stations;
    expect(nextGen.every((station) => station.repStep === null)).toBe(true);
  });

  it('carries the rep count as a number, which is what it was moved for', () => {
    const reps = contest('5').bands[0].stations.map((s) => s.reps);
    expect(reps).toEqual([30, null, null, 30, 30, 30]);
    expect(contest('1').bands[0].stations.map((s) => s.reps)).toEqual([
      20, null, null, 10, 20, 10,
    ]);
  });
});

describe('contest rules — validation', () => {
  const valid = {
    contestId: '5',
    name: 'Male Open',
    bands: [
      {
        label: '16–84 years',
        stations: [{ station: 1, reps: 30, repUnit: 'reps', detail: ['10 + 10 kg'] }],
      },
    ],
  };

  it('accepts a minimal contest and fills the defaults', () => {
    const rule = normaliseContestRule(valid);
    expect(rule.showsAthleteAge).toBe(true);
    expect(rule.timeSlot).toBe('');
    expect(rule.bands[0].minAge).toBeNull();
    expect(rule.bands[0].stations[0].name).toBe('');
  });

  it('refuses a contest with no id or no name', () => {
    expect(() => normaliseContestRule({ ...valid, contestId: ' ' })).toThrow(
      ContestRulesError,
    );
    expect(() => normaliseContestRule({ ...valid, name: '' })).toThrow(
      ContestRulesError,
    );
  });

  it('refuses a station outside 1–6 and a duplicated position', () => {
    const withStations = (stations: unknown[]) => ({
      ...valid,
      bands: [{ label: '', stations }],
    });
    expect(() =>
      normaliseContestRule(withStations([{ station: 7, detail: [] }])),
    ).toThrow(/1 to 6/);
    expect(() =>
      normaliseContestRule(
        withStations([
          { station: 2, detail: [] },
          { station: 2, detail: [] },
        ]),
      ),
    ).toThrow(/listed twice/);
  });

  it('refuses a rep count that is not a whole number, and allows an empty one', () => {
    const withReps = (reps: unknown) => ({
      ...valid,
      bands: [{ label: '', stations: [{ station: 1, reps, detail: [] }] }],
    });
    expect(() => normaliseContestRule(withReps(12.5))).toThrow(/whole number/);
    expect(() => normaliseContestRule(withReps(-1))).toThrow(/whole number/);
    // A cleared number input posts ''. That is a distance-only station, not an
    // error — the Bear Crawl has never had a rep count.
    expect(normaliseContestRule(withReps('')).bands[0].stations[0].reps).toBeNull();
    expect(normaliseContestRule(withReps(null)).bands[0].stations[0].reps).toBeNull();
  });

  it('refuses a run distance that is not a whole number, and allows an empty one', () => {
    const withRun = (runDistance: unknown) => ({
      ...valid,
      bands: [{ label: '', runDistance, stations: [] }],
    });
    expect(() => normaliseContestRule(withRun(200.5))).toThrow(/whole number/);
    expect(() => normaliseContestRule(withRun(-5))).toThrow(/whole number/);
    expect(normaliseContestRule(withRun('')).bands[0].runDistance).toBeNull();
    expect(normaliseContestRule(withRun(null)).bands[0].runDistance).toBeNull();
    expect(normaliseContestRule(withRun(100)).bands[0].runDistance).toBe(100);
  });

  it('defaults the run unit to metres', () => {
    const band = normaliseContestRule({
      ...valid,
      bands: [{ label: '', runDistance: 200, stations: [] }],
    }).bands[0];
    expect(band.runDistanceUnit).toBe('m');
  });

  it('refuses a counter step that is not a positive whole number', () => {
    const withStep = (repStep: unknown) => ({
      ...valid,
      bands: [
        { label: '', stations: [{ station: 1, reps: 30, repStep, detail: [] }] },
      ],
    });
    expect(() => normaliseContestRule(withStep(0))).toThrow(/1 or more/);
    expect(() => normaliseContestRule(withStep(-10))).toThrow(/1 or more/);
    expect(() => normaliseContestRule(withStep(2.5))).toThrow(/1 or more/);
    expect(normaliseContestRule(withStep('')).bands[0].stations[0].repStep).toBeNull();
    expect(normaliseContestRule(withStep(5)).bands[0].stations[0].repStep).toBe(5);
  });

  /* A counter with no target counts towards nothing — the judge gets a control
     they cannot use and cannot explain. Caught where the mistake was made. */
  it('refuses a counter step on a station with no rep count', () => {
    expect(() =>
      normaliseContestRule({
        ...valid,
        bands: [
          {
            label: '',
            stations: [{ station: 3, reps: null, repStep: 10, detail: ['20 m'] }],
          },
        ],
      }),
    ).toThrow(/needs a rep count to count towards/);
  });

  /* The invariant the database cannot state without btree_gist: two bands that
     both match one age would make the loads a judge is shown depend on row
     order, which is exactly the class of bug this table replaced. */
  it('refuses overlapping age bands', () => {
    expect(() =>
      normaliseContestRule({
        ...valid,
        bands: [
          { label: '8–11', minAge: 8, maxAge: 11, stations: [] },
          { label: '10–13', minAge: 10, maxAge: 13, stations: [] },
        ],
      }),
    ).toThrow(/both match the same age/);
  });

  it('treats an unbounded band as overlapping everything', () => {
    expect(() =>
      normaliseContestRule({
        ...valid,
        bands: [
          { label: 'all', stations: [] },
          { label: '8–11', minAge: 8, maxAge: 11, stations: [] },
        ],
      }),
    ).toThrow(/both match the same age/);
  });

  it('refuses a band whose minimum is above its maximum', () => {
    expect(() =>
      normaliseContestRule({
        ...valid,
        bands: [{ label: 'x', minAge: 40, maxAge: 20, stations: [] }],
      }),
    ).toThrow(/minAge is above maxAge/);
  });
});

describe('contest rules — the import document', () => {
  const document = {
    version: 1,
    kind: CONTEST_RULES_KIND,
    stationNames: [...contestStationNames],
    contests: defaultContestRules(),
  };

  /* The round trip is the contract the export/import pair rests on: a file
     written by this server has to come back through the parser unchanged, or
     "export from prod, import at the venue" quietly means "nearly". */
  it('parses its own export back to the same contests', () => {
    const parsed = parseContestRulesDocument(document);
    expect(parsed.contests).toEqual(document.contests);
    expect(parsed.kind).toBe(CONTEST_RULES_KIND);
  });

  it('survives a JSON round trip', () => {
    const parsed = parseContestRulesDocument(
      JSON.parse(JSON.stringify(document)),
    );
    expect(parsed.contests).toEqual(document.contests);
  });

  /* The console exports certificate layouts and results dumps too. Importing
     one of those here would otherwise wipe an event's criteria with a silent
     zero-contest replace. */
  it('refuses a file that is some other kind of export', () => {
    expect(() =>
      parseContestRulesDocument({ ...document, kind: 'hyfit.certificate' }),
    ).toThrow(/not a hyfit.contest-rules export/);
  });

  it('refuses a version it does not understand', () => {
    expect(() => parseContestRulesDocument({ ...document, version: 99 })).toThrow(
      /understands up to/,
    );
  });

  it('refuses a file with no contests list, and one naming a contest twice', () => {
    expect(() => parseContestRulesDocument({ version: 1 })).toThrow(
      /no "contests" list/,
    );
    expect(() =>
      parseContestRulesDocument({
        ...document,
        contests: [contest('5'), contest('5')],
      }),
    ).toThrow(/appears twice/);
  });

  /* A file with no `kind` is accepted: an organiser hand-writing one contest's
     criteria in a text editor should not have to know the magic string. The
     guard exists to catch a file that claims to be something else, not to
     demand ceremony from one that claims nothing. */
  it('accepts a bare document with no kind or version', () => {
    const parsed = parseContestRulesDocument({ contests: [valid()] });
    expect(parsed.contests[0].contestId).toBe('5');
    expect(parsed.stationNames).toEqual([...contestStationNames]);
  });

  function valid() {
    return {
      contestId: '5',
      name: 'Male Open',
      bands: [{ label: '', stations: [] }],
    };
  }
});
