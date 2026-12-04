/**
 * Which wave an athlete is in, as one comparable key.
 *
 * The start list spells a wave time however the organiser typed it: "9:00 AM",
 * "09:00", "9.00", " 09:00 ". Those are one wave, and grouping on the raw text
 * would hand the same wave two different colour sequences. So a recognisable
 * time becomes 24-hour HH:MM; anything else ("Wave A", "Elite") is compared
 * case- and whitespace-insensitively.
 *
 * The contest date is part of the key when the feed carries one, so 09:00 on
 * Saturday and 09:00 on Sunday are two waves. A single-day start list has no
 * date column and the key is the time alone.
 *
 * No wave at all — blank, or the importer's 'Wave pending' placeholder — is
 * null: those athletes are not in a wave and get no colours until they are.
 *
 * Used by the Waves screen (grouping), the generator (one row per key), and the
 * judge routes (looking an athlete's colours up). One function, so the three
 * cannot disagree about which wave somebody is in.
 */

const NO_WAVE = new Set(['', 'wave pending', 'pending', '-', '—', 'n/a', 'na', 'tbd', 'tba']);

export function cleanWaveLabel(wave: unknown): string {
  return String(wave ?? '')
    .trim()
    .replace(/\s+/g, ' ');
}

export function hasWave(wave: unknown): boolean {
  return !NO_WAVE.has(cleanWaveLabel(wave).toLowerCase());
}

/** "9:00 AM" → "09:00", "21.30" → "21:30", "9am" → "09:00"; null if not a time. */
export function normaliseWaveTime(label: string): string | null {
  const text = label.trim().toLowerCase().replace(/\./g, (dot, offset, whole) =>
    // A dot between digits is a separator ("9.00"); in "a.m." it is not.
    /\d/.test(whole[offset - 1] ?? '') && /\d/.test(whole[offset + 1] ?? '')
      ? ':'
      : '',
  );
  const match =
    /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/.exec(text) ??
    // An ISO date-time ("2026-12-05T09:00:00"): the time part.
    /^\d{4}-\d{2}-\d{2}[t ](\d{2}):(\d{2})/.exec(text);
  if (!match) return null;

  let hours = Number(match[1]);
  const minutes = match[2] === undefined ? 0 : Number(match[2]);
  const meridiem = match[3];
  // A bare number with no minutes and no am/pm ("3") is a wave NUMBER, not a time.
  if (match[2] === undefined && !meridiem) return null;
  if (minutes > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'am' && hours === 12) hours = 0;
    if (meridiem === 'pm' && hours !== 12) hours += 12;
  }
  if (hours > 23) return null;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/** ISO YYYY-MM-DD when the date is recognisable, otherwise the trimmed text. */
export function normaliseContestDate(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  // RaceResult's own formats: DD.MM.YYYY and DD/MM/YYYY.
  const dmy = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(text);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  return text.toUpperCase();
}

export function waveKeyOf(wave: unknown, contestDate?: unknown): string | null {
  if (!hasWave(wave)) return null;
  const label = cleanWaveLabel(wave);
  const base = normaliseWaveTime(label) ?? label.toUpperCase();
  const date = normaliseContestDate(contestDate);
  return date ? `${date}|${base}` : base;
}
