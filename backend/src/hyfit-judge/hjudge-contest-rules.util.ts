/**
 * Completion criteria: the shape, the validator, and the defaults.
 *
 * This is the free-standing half of the contest-rules feature — no database, no
 * Nest — so the same code answers three callers that must not disagree:
 *
 *   the service     validating what an admin typed or imported before it is
 *                   stored;
 *   the export      rendering rows back out as the document an import accepts;
 *   the tablet      via `/contest-rules`, which returns exactly the document
 *                   below and lets the app resolve a band offline.
 *
 * WHY THE REP COUNT IS A FIELD. These criteria used to be eight const arrays in
 * `hyfit_judge/lib/models/contest_rules.dart`, each station a list of display
 * chips: `['2 + 2 kg', '12-inch box', '20 reps']`. The rep count — the value an
 * organiser actually corrects — was a phrase inside a string, so nothing could
 * read it, validate it, or change it without an APK rebuild. Here it is
 * `reps: 20` with a `repUnit`, and `detail` carries what is left. Rendering
 * `[...detail, `${reps} ${repUnit}`].join(' · ')` reproduces every string the
 * hardcoded build showed, character for character — which is what makes this a
 * move rather than a redesign.
 */

/** The six stations, in course order. Names only; the loads are per contest. */
export const contestStationNames = [
  'Dumbbell Step-Ups',
  "Farmer's Carry",
  'Bear Crawl',
  'Burpees to Plate',
  'Front Carry + Air Squats',
  'Tyre Flips',
] as const;

export const contestStationCount = contestStationNames.length;

/** The separator the tablet joins a station's parts with. */
export const criteriaSeparator = ' · ';

export type StationCriteria = {
  /** 1..6 — the position on the course, not an index. */
  station: number;
  /** '' = use the standard name for that position. */
  name: string;
  /** null where the station is measured in distance alone. */
  reps: number | null;
  /** The noun: 'reps', 'squats', 'flips'. Ignored when reps is null. */
  repUnit: string;
  /**
   * How many reps one tap of the tablet's + button counts.
   *
   * Null turns the counter OFF for this station: the judge watches and taps
   * Complete, which is what every station did before this existed. Set it where
   * the count is high enough to lose — 30 tyre flips counted in tens is three
   * taps and a number the judge can look away from, rather than thirty
   * individual presses or a tally held in their head while an athlete moves.
   *
   * A STEP, not a target: the target is `reps`. Ten with a target of 30 means
   * three taps to the standard; a judge who taps a fourth is recording that the
   * athlete did more, which is theirs to record and not this field's to refuse.
   */
  repStep: number | null;
  /** Loads, box height, carry distance — everything but the rep count. */
  detail: string[];
};

export type ContestRuleBand = {
  label: string;
  /** Inclusive. Both null = the band covers every age. */
  minAge: number | null;
  maxAge: number | null;
  /**
   * The leg between stations — the six runs the tablet titles "200 m Run 1".
   * One value for the band, because the six legs of a course are the same lap.
   * Null prints "Run 1" rather than inventing a distance.
   */
  runDistance: number | null;
  /** 'm', 'km', 'yd'. Ignored when runDistance is null. */
  runDistanceUnit: string;
  stations: StationCriteria[];
};

export type ContestRule = {
  contestId: string;
  name: string;
  timeSlot: string;
  /** ISO date, or '' for "the event's own date". */
  contestDate: string;
  showsAthleteAge: boolean;
  outOfBandLabel: string;
  bands: ContestRuleBand[];
};

/** The interchange document: what export writes and import accepts. */
export type ContestRulesDocument = {
  version: number;
  kind: typeof CONTEST_RULES_KIND;
  exportedAt?: string;
  event?: { id?: string; name?: string };
  stationNames: string[];
  contests: ContestRule[];
};

export const CONTEST_RULES_KIND = 'hyfit.contest-rules' as const;
export const CONTEST_RULES_VERSION = 1;

/* -------------------------------------------------------------- rendering */

/** One station as the tablet prints it: '2 + 2 kg · 12-inch box · 20 reps'. */
export function stationDisplayText(station: StationCriteria): string {
  const parts = [...station.detail.map((part) => part.trim()).filter(Boolean)];
  if (station.reps !== null && station.reps !== undefined) {
    const unit = station.repUnit.trim() || 'reps';
    parts.push(`${station.reps} ${unit}`);
  }
  return parts.join(criteriaSeparator);
}

/**
 * A run leg as the tablet titles it: '200 m Run 3', or 'Run 3' with no distance.
 *
 * The distance used to be `'200 m Run $number'` in `race_format.dart` — one
 * string for every contest, kids included. Rendered here and in the Dart model
 * from the same two fields, so the console's preview is what the judge sees.
 */
export function runDisplayName(
  band: Pick<ContestRuleBand, 'runDistance' | 'runDistanceUnit'>,
  runNumber: number,
): string {
  const distance = band.runDistance;
  if (distance === null || distance === undefined) return `Run ${runNumber}`;
  const unit = band.runDistanceUnit?.trim() || 'm';
  return `${distance} ${unit} Run ${runNumber}`;
}

/** The standard name for a position, when the band does not override it. */
export function stationName(station: StationCriteria): string {
  const named = station.name.trim();
  if (named) return named;
  return contestStationNames[station.station - 1] ?? `Station ${station.station}`;
}

/**
 * The band that applies to an athlete of this age, or null.
 *
 * A band with no bounds matches anybody, INCLUDING an athlete whose age is
 * unknown — a contest with one set of criteria has nothing to resolve, so a
 * missing date of birth must not blank the panel there. A band that names a
 * range needs a real age, which is why NextGen with no DOB shows nothing: the
 * loads differ across the bands and guessing which one is worse than saying so.
 */
export function bandForAge(
  bands: ContestRuleBand[],
  age: number | null,
): ContestRuleBand | null {
  const unbounded = bands.find((b) => b.minAge === null && b.maxAge === null);
  if (age === null || age === undefined) return unbounded ?? null;
  const matched = bands.find(
    (b) =>
      (b.minAge === null || age >= b.minAge) &&
      (b.maxAge === null || age <= b.maxAge),
  );
  return matched ?? null;
}

/** Age on a given date, the way the roster's date of birth is read. */
export function ageOnDate(dateOfBirth: Date, on: Date): number {
  let age = on.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const month = on.getUTCMonth() - dateOfBirth.getUTCMonth();
  if (month < 0 || (month === 0 && on.getUTCDate() < dateOfBirth.getUTCDate())) {
    age -= 1;
  }
  return age;
}

/* ------------------------------------------------------------- validation */

export class ContestRulesError extends Error {}

const asString = (value: unknown) => (value === null || value === undefined ? '' : String(value)).trim();

function fail(where: string, what: string): never {
  throw new ContestRulesError(`${where}: ${what}`);
}

function normaliseStation(value: unknown, where: string): StationCriteria {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(where, 'each station must be an object');
  }
  const raw = value as Record<string, unknown>;

  const station = Number(raw.station);
  if (!Number.isInteger(station) || station < 1 || station > contestStationCount) {
    fail(where, `station must be a whole number from 1 to ${contestStationCount}`);
  }

  // Absent and null both mean "this station has no rep count" — a distance-only
  // station such as the Bear Crawl. An empty string does too, because that is
  // what a cleared number input posts.
  const repsRaw = raw.reps;
  let reps: number | null = null;
  if (repsRaw !== null && repsRaw !== undefined && asString(repsRaw) !== '') {
    const parsed = Number(repsRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 10_000) {
      fail(where, 'reps must be a whole number from 0 to 10000, or empty');
    }
    reps = parsed;
  }

  // The counter's step. Absent, null and '' all mean "no counter here", which
  // is what every station was before it existed.
  const stepRaw = raw.repStep ?? raw.rep_step;
  let repStep: number | null = null;
  if (stepRaw !== null && stepRaw !== undefined && asString(stepRaw) !== '') {
    const parsed = Number(stepRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
      fail(where, 'repStep must be a whole number of 1 or more, or empty');
    }
    repStep = parsed;
  }
  // A counter with nothing to count is a control the judge cannot use and
  // cannot explain. Refused here rather than hidden by the app, so the mistake
  // surfaces where it was made.
  if (repStep !== null && reps === null) {
    fail(where, 'repStep needs a rep count to count towards — set reps, or clear the step');
  }

  const detailRaw = raw.detail ?? [];
  if (!Array.isArray(detailRaw)) fail(where, 'detail must be a list of strings');
  const detail = detailRaw.map(asString).filter(Boolean);
  if (detail.length > 8) fail(where, 'a station carries at most 8 detail parts');

  return {
    station,
    name: asString(raw.name),
    reps,
    repUnit: asString(raw.repUnit) || 'reps',
    repStep,
    detail,
  };
}

function normaliseBand(value: unknown, where: string): ContestRuleBand {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(where, 'each band must be an object');
  }
  const raw = value as Record<string, unknown>;

  const bound = (key: 'minAge' | 'maxAge'): number | null => {
    const given = raw[key];
    if (given === null || given === undefined || asString(given) === '') return null;
    const parsed = Number(given);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 120) {
      fail(where, `${key} must be a whole number from 0 to 120, or empty`);
    }
    return parsed;
  };

  const minAge = bound('minAge');
  const maxAge = bound('maxAge');
  if (minAge !== null && maxAge !== null && minAge > maxAge) {
    fail(where, 'minAge is above maxAge');
  }

  // Absent, null and '' all mean "these runs carry no distance". '' is what a
  // cleared number input posts, exactly as for a station's rep count.
  const runRaw = raw.runDistance ?? raw.run_distance;
  let runDistance: number | null = null;
  if (runRaw !== null && runRaw !== undefined && asString(runRaw) !== '') {
    const parsed = Number(runRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100_000) {
      fail(where, 'runDistance must be a whole number from 0 to 100000, or empty');
    }
    runDistance = parsed;
  }

  const stationsRaw = raw.stations ?? [];
  if (!Array.isArray(stationsRaw)) fail(where, 'stations must be a list');
  const stations = stationsRaw.map((station, index) =>
    normaliseStation(station, `${where} station ${index + 1}`),
  );

  // Two entries for one position would make what a judge is shown depend on
  // array order, which is the whole class of bug this table exists to end.
  const seen = new Set<number>();
  for (const station of stations) {
    if (seen.has(station.station)) {
      fail(where, `station ${station.station} is listed twice`);
    }
    seen.add(station.station);
  }

  return {
    label: asString(raw.label),
    minAge,
    maxAge,
    runDistance,
    runDistanceUnit:
      asString(raw.runDistanceUnit ?? raw.run_distance_unit) || 'm',
    stations: stations.sort((a, b) => a.station - b.station),
  };
}

/** True when two bands would both match some age. */
function bandsOverlap(a: ContestRuleBand, b: ContestRuleBand): boolean {
  const lowA = a.minAge ?? 0;
  const highA = a.maxAge ?? 120;
  const lowB = b.minAge ?? 0;
  const highB = b.maxAge ?? 120;
  return lowA <= highB && lowB <= highA;
}

export function normaliseContestRule(value: unknown, where = 'contest'): ContestRule {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail(where, 'each contest must be an object');
  }
  const raw = value as Record<string, unknown>;

  const contestId = asString(raw.contestId ?? raw.contest_id);
  if (!contestId) fail(where, 'contestId is required');
  const label = `contest ${contestId}`;

  const name = asString(raw.name);
  if (!name) fail(label, 'name is required');

  const contestDate = asString(raw.contestDate ?? raw.contest_date);
  if (contestDate && !/^\d{4}-\d{2}-\d{2}$/.test(contestDate)) {
    fail(label, 'contestDate must be YYYY-MM-DD, or empty for the event date');
  }

  const bandsRaw = raw.bands ?? [];
  if (!Array.isArray(bandsRaw)) fail(label, 'bands must be a list');
  const bands = bandsRaw.map((band, index) =>
    normaliseBand(band, `${label} band ${index + 1}`),
  );

  // Ordered narrowest-first so the console lists them the way they read, and so
  // the overlap check below reports the earlier pair rather than an arbitrary
  // one. A band with no bounds sorts last: it is the catch-all.
  bands.sort((a, b) => (a.minAge ?? 999) - (b.minAge ?? 999));

  for (let i = 0; i < bands.length; i += 1) {
    for (let j = i + 1; j < bands.length; j += 1) {
      if (bandsOverlap(bands[i], bands[j])) {
        fail(
          label,
          `age bands "${bands[i].label || 'unnamed'}" and "${bands[j].label || 'unnamed'}" both match the same age — a judge would be shown whichever the database returned first`,
        );
      }
    }
  }

  return {
    contestId,
    name,
    timeSlot: asString(raw.timeSlot ?? raw.time_slot),
    contestDate,
    showsAthleteAge:
      raw.showsAthleteAge === undefined && raw.shows_athlete_age === undefined
        ? true
        : Boolean(raw.showsAthleteAge ?? raw.shows_athlete_age),
    outOfBandLabel: asString(raw.outOfBandLabel ?? raw.out_of_band_label),
    bands,
  };
}

/**
 * An uploaded or pasted document, checked and normalised.
 *
 * The `kind` guard earns its place: the console's other screens export JSON
 * too — a certificate layout, a results dump — and importing one of those here
 * would otherwise wipe an event's criteria with a silent zero-contest replace.
 */
export function parseContestRulesDocument(value: unknown): ContestRulesDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ContestRulesError('The file is not a JSON object');
  }
  const raw = value as Record<string, unknown>;

  const kind = asString(raw.kind);
  if (kind && kind !== CONTEST_RULES_KIND) {
    throw new ContestRulesError(
      `This file says it is "${kind}", not a ${CONTEST_RULES_KIND} export`,
    );
  }

  const version = Number(raw.version ?? CONTEST_RULES_VERSION);
  if (!Number.isInteger(version) || version < 1 || version > CONTEST_RULES_VERSION) {
    throw new ContestRulesError(
      `This file is version ${raw.version}; this server understands up to ${CONTEST_RULES_VERSION}`,
    );
  }

  const contestsRaw = raw.contests;
  if (!Array.isArray(contestsRaw)) {
    throw new ContestRulesError('The file has no "contests" list');
  }
  const contests = contestsRaw.map((contest, index) =>
    normaliseContestRule(contest, `contest ${index + 1}`),
  );

  const seen = new Set<string>();
  for (const contest of contests) {
    if (seen.has(contest.contestId)) {
      throw new ContestRulesError(
        `Contest ${contest.contestId} appears twice in the file`,
      );
    }
    seen.add(contest.contestId);
  }

  const stationNamesRaw = raw.stationNames ?? raw.station_names ?? contestStationNames;
  const stationNames = Array.isArray(stationNamesRaw)
    ? stationNamesRaw.map(asString)
    : [...contestStationNames];

  return {
    version: CONTEST_RULES_VERSION,
    kind: CONTEST_RULES_KIND,
    stationNames: stationNames.length ? stationNames : [...contestStationNames],
    contests,
  };
}

/* ---------------------------------------------------------------- defaults */

/* The criteria the tablet had compiled in, as a seed.
 *
 * These are the eight const arrays from `contest_rules.dart`, transcribed once
 * so a fresh event can be populated with a click instead of retyped. They are a
 * STARTING POINT and nothing reads them at judging time: the moment an event
 * has rows, the rows are what the tablets are shown. Kept here rather than
 * dropped so the first event on a new server does not begin with an empty
 * criteria panel at every station.
 *
 * Three of the eight were byte-identical duplicates of another
 * (`_femalePro` = `_maleOpen`, `_bloodline` = `_nextGenHeavy`), which is what
 * copying a list to change one number gets you. They are one definition each
 * here; where the loads genuinely differ, they are still separate.
 */
/* Seeded with a counter wherever the count is 30 or more.
 *
 * A judge does not need a tally for ten burpees; they do for thirty tyre flips
 * with an athlete moving in front of them, which is the case this was asked
 * for. Ten is the step because it divides every count in this catalogue — three
 * taps to a 30, two to a 20 — and because a judge who loses their place loses
 * at most one tap's worth.
 *
 * This is the ONE default that adds something to the judge's screen rather than
 * reproducing what the APK showed. It is a control, not a requirement: nothing
 * is blocked if it is never touched, and clearing the step in the console turns
 * the station back into the watch-and-tap it was. */
const counterThreshold = 30;
const defaultRepStep = 10;

const s = (
  station: number,
  reps: number | null,
  repUnit: string,
  ...detail: string[]
): StationCriteria => ({
  station,
  name: '',
  reps,
  repUnit,
  repStep: reps !== null && reps >= counterThreshold ? defaultRepStep : null,
  detail,
});

const nextGenLight: StationCriteria[] = [
  s(1, 20, 'reps', '2 + 2 kg', '12-inch box'),
  s(2, null, 'reps', '4 + 4 kg', '100 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 10, 'reps'),
  s(5, 20, 'squats', '5 kg', '20 m carry'),
  s(6, 10, 'flips', '15 kg'),
];

const nextGenHeavy: StationCriteria[] = [
  s(1, 20, 'reps', '5 + 5 kg', '12-inch box'),
  s(2, null, 'reps', '6 + 6 kg', '100 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 10, 'reps'),
  s(5, 20, 'squats', '10 kg', '20 m carry'),
  s(6, 10, 'flips', '15 kg'),
];

// The lighter NextGen loads with the heavier front carry — the one station on
// which Grand Masters differs from the 8–11 band.
const grandMasters: StationCriteria[] = [
  s(1, 20, 'reps', '2 + 2 kg', '12-inch box'),
  s(2, null, 'reps', '4 + 4 kg', '100 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 10, 'reps'),
  s(5, 20, 'squats', '10 kg', '20 m carry'),
  s(6, 10, 'flips', '15 kg'),
];

const maleOpen: StationCriteria[] = [
  s(1, 30, 'reps', '10 + 10 kg', '16-inch box'),
  s(2, null, 'reps', '16 + 16 kg', '200 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 30, 'reps'),
  s(5, 30, 'squats', '30 kg', '20 m carry'),
  s(6, 30, 'flips', '50 kg'),
];

const femaleOpen: StationCriteria[] = [
  s(1, 30, 'reps', '5 + 5 kg', '12-inch box'),
  s(2, null, 'reps', '12 + 12 kg', '200 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 30, 'reps'),
  s(5, 30, 'squats', '20 kg', '20 m carry'),
  s(6, 30, 'flips', '30 kg'),
];

const malePro: StationCriteria[] = [
  s(1, 30, 'reps', '15 + 15 kg', '20-inch box'),
  s(2, null, 'reps', '24 + 24 kg', '200 m'),
  s(3, null, 'reps', '20 m'),
  s(4, 30, 'reps'),
  s(5, 30, 'squats', '45 kg', '20 m carry'),
  s(6, 30, 'flips', '65 kg'),
];

/* Every seeded band runs 200 m.
 *
 * That is what `race_format.dart` printed for EVERY contest — kids included —
 * so it is what the defaults have to say. Whether an 8-year-old really runs the
 * same lap as a Pro is a question the hardcoded string made unanswerable, and
 * seeding a guess would be inventing an answer rather than exposing the
 * question. Correct the NextGen, Grand Masters and Bloodline bands in the
 * console if 200 m is wrong for them. */
const defaultRunDistance = 200;

const openAges = (label = '16–84 years'): ContestRuleBand[] => [
  {
    label,
    minAge: null,
    maxAge: null,
    runDistance: defaultRunDistance,
    runDistanceUnit: 'm',
    stations: [],
  },
];

const withStations = (
  bands: ContestRuleBand[],
  stations: StationCriteria[],
): ContestRuleBand[] => bands.map((band) => ({ ...band, stations }));

/** The hardcoded catalogue, as the document an import would accept. */
export function defaultContestRules(): ContestRule[] {
  const banded = (
    label: string,
    minAge: number,
    maxAge: number,
    stations: StationCriteria[],
  ): ContestRuleBand => ({
    label,
    minAge,
    maxAge,
    runDistance: defaultRunDistance,
    runDistanceUnit: 'm',
    stations,
  });

  const nextGenBands: ContestRuleBand[] = [
    banded('8–9 years', 8, 9, nextGenLight),
    banded('10–11 years', 10, 11, nextGenLight),
    banded('12–13 years', 12, 13, nextGenHeavy),
    banded('14–15 years', 14, 15, nextGenHeavy),
  ];
  const grandMasterBands: ContestRuleBand[] = [
    banded('55–64 years', 55, 64, grandMasters),
    banded('65–74 years', 65, 74, grandMasters),
    banded('75–84 years', 75, 84, grandMasters),
  ];

  return [
    {
      contestId: '1',
      name: 'NextGen Boys',
      timeSlot: '4–8 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: 'Outside 8–15 years',
      bands: nextGenBands,
    },
    {
      contestId: '2',
      name: 'NextGen Girls',
      timeSlot: '4–8 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: 'Outside 8–15 years',
      bands: nextGenBands,
    },
    {
      contestId: '3',
      name: 'Grand Masters Male',
      timeSlot: '5–7 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: 'Outside 55–84 years',
      bands: grandMasterBands,
    },
    {
      contestId: '4',
      name: 'Grand Masters Female',
      timeSlot: '5–7 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: 'Outside 55–84 years',
      bands: grandMasterBands,
    },
    {
      contestId: '5',
      name: 'Male Open',
      timeSlot: '7 AM–12 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), maleOpen),
    },
    {
      contestId: '6',
      name: 'Female Open',
      timeSlot: '1–5 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), femaleOpen),
    },
    {
      contestId: '7',
      name: 'Male Pro',
      timeSlot: '5–8 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), malePro),
    },
    {
      // The Pro women race the men's Open loads. Identical by design, not by
      // copy-paste — the hardcoded build had them as two separate arrays that
      // happened to match byte for byte.
      contestId: '8',
      name: 'Female Pro',
      timeSlot: '11 AM–3 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), maleOpen),
    },
    {
      contestId: '9',
      name: 'Bloodline Doubles',
      timeSlot: '6–8 PM',
      contestDate: '',
      // An adult and a child on one clock: printing either one's age beside
      // "Kids 8–15 years" reads as a data error.
      showsAthleteAge: false,
      outOfBandLabel: '',
      bands: withStations(openAges('Kids 8–15 years'), nextGenHeavy),
    },
    {
      contestId: '10',
      name: 'Male Doubles',
      timeSlot: '7 AM–12 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), maleOpen),
    },
    {
      contestId: '11',
      name: 'Female Doubles',
      timeSlot: '1–5 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), femaleOpen),
    },
    {
      contestId: '12',
      name: 'Mixed Doubles',
      timeSlot: '7 AM–12 PM',
      contestDate: '',
      showsAthleteAge: true,
      outOfBandLabel: '',
      bands: withStations(openAges(), maleOpen),
    },
  ];
}
