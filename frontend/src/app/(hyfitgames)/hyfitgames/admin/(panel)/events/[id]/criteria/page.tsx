"use client";

/* The Criteria screen: what an athlete has to do at each station.
 *
 * "20 reps", "2 + 2 kg", "12-inch box" — the completion criteria a judge reads
 * on the tablet before tapping Complete. Until migration 100 these were const
 * arrays compiled into the judge APK, so correcting a rep count on the morning
 * of an event meant a rebuild, a re-sign and a re-install on every tablet at the
 * venue. They are event configuration, and this is where they are configured.
 *
 * THE REP COUNT IS ITS OWN FIELD, not a phrase inside the detail chips. That is
 * the whole reason the data moved: in the old form "20 reps" was free text in a
 * list of strings, so the one value anybody ever needs to change was the one
 * value nothing could read. The preview line under each station shows exactly
 * what the tablet will print, so the editor and the tablet cannot drift.
 *
 * AGE BANDS are why criteria hang off a band rather than the contest. Most
 * contests have one band covering everybody; NextGen has four, because an
 * eight-year-old and a fifteen-year-old lift different weights in the same
 * contest. A band with no ages set covers every athlete, including one whose
 * date of birth is missing from the roster.
 *
 * EXPORT AND IMPORT ARE THE POINT OF THE TOOLBAR, not a nicety. An offline
 * event runs against a venue server with its own database and nothing syncs
 * criteria between the two, so the JSON file is how prod's rules reach the
 * laptop in the hall — and how last year's edition becomes this year's starting
 * point.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { judgeApi, judgeUpload } from "../../../../../lib/api";
import { Spinner, ErrorNote, Empty, Chip } from "../../../../../lib/ui";
import { FieldSignIn, useFieldSession } from "../../../../../lib/field-session";
import EventPicker from "../event-picker";

type Station = {
    station: number;
    name: string;
    reps: number | null;
    repUnit: string;
    /** How many reps one tap of the tablet's + button counts. Null = no counter. */
    repStep: number | null;
    detail: string[];
};

type Band = {
    label: string;
    minAge: number | null;
    maxAge: number | null;
    /** The leg between stations. Null prints "Run 1" with no distance. */
    runDistance: number | null;
    runDistanceUnit: string;
    stations: Station[];
};

type Contest = {
    contestId: string;
    name: string;
    timeSlot: string;
    contestDate: string;
    showsAthleteAge: boolean;
    outOfBandLabel: string;
    bands: Band[];
};

const SEPARATOR = " · ";

/* Exactly what the tablet prints. Kept in step with `stationDisplayText` on the
   backend and `displayText` in the Dart model — three renderers of one rule, so
   the preview here is a promise rather than an approximation. */
const displayText = (station: Station) => {
    const parts = station.detail.map((d) => d.trim()).filter(Boolean);
    if (station.reps !== null) parts.push(`${station.reps} ${station.repUnit.trim() || "reps"}`);
    return parts.join(SEPARATOR);
};

/* The run leg as the tablet titles it — the same rule as `runDisplayName` on
   the backend and `runLabel` in the Dart model. This was `'200 m Run $number'`
   compiled into the APK for every contest. */
const runLabel = (band: Band, runNumber: number) =>
    band.runDistance === null
        ? `Run ${runNumber}`
        : `${band.runDistance} ${band.runDistanceUnit.trim() || "m"} Run ${runNumber}`;

/* What the counter does at this station, in the judge's terms. The step is a
   control on the tablet, not part of the printed criteria, so it gets its own
   line rather than joining the display string. */
const counterHint = (station: Station) => {
    if (station.repStep === null) return "";
    if (station.reps === null) return "needs a rep count";
    const taps = Math.ceil(station.reps / station.repStep);
    return `+${station.repStep} per tap · ${taps} tap${taps === 1 ? "" : "s"} to ${station.reps}`;
};

const bandRange = (band: Band) => {
    if (band.minAge === null && band.maxAge === null) return "All ages";
    if (band.minAge !== null && band.maxAge !== null) return `${band.minAge}–${band.maxAge}`;
    return band.minAge !== null ? `${band.minAge}+` : `up to ${band.maxAge}`;
};

const emptyStation = (station: number): Station => ({
    station,
    name: "",
    reps: null,
    repUnit: "reps",
    repStep: null,
    detail: [],
});

const sixStations = (existing: Station[] = []) =>
    Array.from({ length: 6 }, (_, i) => existing.find((s) => s.station === i + 1) ?? emptyStation(i + 1));

const blankContest = (contestId: string): Contest => ({
    contestId,
    name: "",
    timeSlot: "",
    contestDate: "",
    showsAthleteAge: true,
    outOfBandLabel: "",
    bands: [
        {
            label: "",
            minAge: null,
            maxAge: null,
            // Not pre-filled with 200: a new contest's lap is a fact the
            // organiser has and this screen does not.
            runDistance: null,
            runDistanceUnit: "m",
            stations: sixStations(),
        },
    ],
});

export default function CriteriaPage() {
    const { id: eventId } = useParams<{ id: string }>();
    const { user, ready } = useFieldSession();
    const scoped = (path: string) =>
        `${path}${path.includes("?") ? "&" : "?"}eventId=${encodeURIComponent(eventId)}`;

    const [contests, setContests] = useState<Contest[]>([]);
    const [stationNames, setStationNames] = useState<string[]>([]);
    const [eventDate, setEventDate] = useState("");
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const [err, setErr] = useState("");
    const [editing, setEditing] = useState<Contest | null>(null);
    const [importing, setImporting] = useState(false);
    const [importMode, setImportMode] = useState<"replace" | "merge">("replace");
    const [pasted, setPasted] = useState("");
    const [confirmDelete, setConfirmDelete] = useState("");
    const fileInput = useRef<HTMLInputElement>(null);

    const load = useCallback(async () => {
        setErr("");
        try {
            const data = await judgeApi<{
                contests: Contest[];
                stationNames: string[];
                eventDate: string;
            }>(scoped("/admin/contest-rules"));
            setContests(data.contests ?? []);
            setStationNames(data.stationNames ?? []);
            setEventDate(data.eventDate ?? "");
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setLoading(false);
        }
    }, [eventId]);

    useEffect(() => {
        setMsg("");
        setEditing(null);
        setContests([]);
        setLoading(true);
    }, [eventId]);

    useEffect(() => {
        if (user) void load();
        else if (ready) setLoading(false);
    }, [user, ready, load]);

    const stationLabel = (n: number) => stationNames[n - 1] ?? `Station ${n}`;

    /* A contest is age-banded when any band names a bound. Those are the ones
       an undated event breaks; a single unbounded band needs no age at all. */
    const bandedContests = useMemo(
        () =>
            contests.filter(
                (c) =>
                    !c.contestDate &&
                    c.bands.some((b) => b.minAge !== null || b.maxAge !== null),
            ).length,
        [contests],
    );
    const needsEventDate = !eventDate && bandedContests > 0;

    const totals = useMemo(
        () => ({
            bands: contests.reduce((sum, c) => sum + c.bands.length, 0),
            /* A contest with a band that has no stations is the one state that
               looks configured and is not: the tablet shows the athlete's slot
               and category, then an empty criteria panel at every station. */
            incomplete: contests.filter((c) =>
                c.bands.some((b) => b.stations.length === 0),
            ).length,
            /* A band with no run distance is a milder gap than one with no
               stations — the judge still gets a usable stage card, it just
               says "Run 3" — but it is the field most likely to be forgotten
               on a contest added by hand, so it is counted here. */
            noRun: contests.filter((c) => c.bands.some((b) => b.runDistance === null))
                .length,
        }),
        [contests],
    );

    const run = async (what: () => Promise<string>) => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
            setMsg(await what());
            await load();
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const save = (contest: Contest) =>
        run(async () => {
            await judgeApi(scoped(`/admin/contest-rules/${encodeURIComponent(contest.contestId)}`), {
                method: "PUT",
                body: JSON.stringify(contest),
            });
            setEditing(null);
            return `Contest ${contest.contestId} saved — the tablets pick it up on their next sync`;
        });

    const remove = (contestId: string) =>
        run(async () => {
            await judgeApi(scoped(`/admin/contest-rules/${encodeURIComponent(contestId)}`), {
                method: "DELETE",
            });
            setConfirmDelete("");
            return `Contest ${contestId} deleted — athletes in it now show no criteria`;
        });

    const seed = () =>
        run(async () => {
            const out = await judgeApi<{ imported: number }>(scoped("/admin/contest-rules/defaults"), {
                method: "POST",
                body: JSON.stringify({}),
            });
            return `${out.imported} contests seeded from the criteria the tablets used to ship with. Check them against this year's rules before the event.`;
        });

    /* Downloaded in the browser rather than streamed from the API, so the file
       lands with a name that says which event and which day it came from — a
       folder of files called `export.json` is how the wrong year's loads get
       imported at a venue. */
    const exportJson = async () => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
            const doc = await judgeApi<any>(scoped("/admin/contest-rules/export"));
            const name = String(doc?.event?.name ?? "event")
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, "");
            const url = URL.createObjectURL(
                new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" }),
            );
            const link = document.createElement("a");
            link.href = url;
            link.download = `hyfit-criteria-${name || "event"}-${new Date().toISOString().slice(0, 10)}.json`;
            link.click();
            URL.revokeObjectURL(url);
            setMsg(`Exported ${doc?.contests?.length ?? 0} contests`);
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setBusy(false);
        }
    };

    const importFile = (file: File) =>
        run(async () => {
            const out = await judgeUpload<{ imported: number; created: number; removed: number }>(
                scoped("/admin/contest-rules/upload"),
                file,
                { mode: importMode },
            );
            setImporting(false);
            return importSummary(out, importMode);
        });

    const importPasted = () =>
        run(async () => {
            let parsed: unknown;
            try {
                parsed = JSON.parse(pasted);
            } catch (e: any) {
                // Thrown rather than returned: `run` turns it into the error
                // note, which is where a syntax error belongs.
                throw new Error(`That is not valid JSON: ${e.message}`);
            }
            const out = await judgeApi<{ imported: number; created: number; removed: number }>(
                scoped("/admin/contest-rules/import"),
                { method: "POST", body: JSON.stringify({ document: parsed, mode: importMode }) },
            );
            setPasted("");
            setImporting(false);
            return importSummary(out, importMode);
        });

    if (!ready || (loading && user)) return <Spinner />;

    if (!user) {
        return (
            <div>
                <h1 className="text-2xl font-black uppercase tracking-wide">Completion criteria</h1>
                <p className="mt-1 text-sm text-fog">What an athlete must do at each station</p>
                <FieldSignIn what="the completion criteria" />
            </div>
        );
    }

    if (editing) {
        return (
            <ContestEditor
                contest={editing}
                stationLabel={stationLabel}
                busy={busy}
                err={err}
                onChange={setEditing}
                onCancel={() => {
                    setEditing(null);
                    setErr("");
                }}
                onSave={() => save(editing)}
            />
        );
    }

    return (
        <div>
            <h1 className="text-2xl font-black uppercase tracking-wide">Completion criteria</h1>
            <p className="mt-1 text-sm text-fog">
                The reps, loads and distances the judge tablets show at each station — per contest, for this event
            </p>
            <EventPicker eventId={eventId} segment="criteria" />

            {msg && <div className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-sm text-good">{msg}</div>}
            <ErrorNote msg={err} />

            {/* THE SILENT FAILURE THIS BANNER EXISTS FOR.
                An athlete's age is taken on the contest date, or the event date
                when the contest names none. With neither, no age can be worked
                out for ANYBODY — so every age-banded contest shows the judge an
                empty criteria panel while the unbanded ones keep working, which
                reads in the field as "criteria are broken for some athletes"
                and is fixed nowhere near this screen. */}
            {needsEventDate && (
                <div className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    <b>This event has no date set.</b> {bandedContests} contest
                    {bandedContests === 1 ? "" : "s"} here resolve criteria by the athlete&apos;s age, and an age
                    needs a date to be measured on — so judges will see no criteria at all for those athletes. Set
                    the event date on the Events screen, or give each contest its own date below.
                </div>
            )}

            <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                    onClick={() => setEditing(blankContest(nextContestId(contests)))}
                    disabled={busy}
                    className="rounded-lg bg-hyred px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                >
                    Add contest
                </button>
                <button
                    onClick={exportJson}
                    disabled={busy || !contests.length}
                    className="rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                >
                    Export JSON
                </button>
                <button
                    onClick={() => {
                        setImporting((v) => !v);
                        setErr("");
                    }}
                    disabled={busy}
                    className="rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                >
                    {importing ? "Close import" : "Import JSON"}
                </button>
                {!contests.length && (
                    <button
                        onClick={seed}
                        disabled={busy}
                        className="rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                    >
                        Seed built-in defaults
                    </button>
                )}
            </div>

            {importing && (
                <div className="mt-4 rounded-2xl border border-smoke bg-coal p-4">
                    <p className="text-xs font-bold uppercase tracking-widest text-fog">Import criteria</p>
                    <div className="mt-3 flex flex-wrap items-center gap-4">
                        {(["replace", "merge"] as const).map((mode) => (
                            <label key={mode} className="flex items-center gap-2 text-sm">
                                <input
                                    type="radio"
                                    checked={importMode === mode}
                                    onChange={() => setImportMode(mode)}
                                    className="accent-hyred"
                                />
                                <span className="font-semibold capitalize">{mode}</span>
                                <span className="text-xs text-fog">
                                    {mode === "replace"
                                        ? "make this event match the file exactly"
                                        : "update the contests the file names, leave the rest"}
                                </span>
                            </label>
                        ))}
                    </div>
                    {importMode === "replace" && contests.length > 0 && (
                        <p className="mt-2 text-xs text-warn">
                            Replace deletes the {contests.length} contest{contests.length === 1 ? "" : "s"} already
                            stored here that the file does not name. Export first if you have not.
                        </p>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-3">
                        <input
                            ref={fileInput}
                            type="file"
                            accept="application/json,.json"
                            className="hidden"
                            onChange={(e) => {
                                const file = e.target.files?.[0];
                                // Cleared so choosing the same file twice fires
                                // again — an admin who fixed the file and
                                // re-picked it would otherwise see nothing.
                                e.target.value = "";
                                if (file) void importFile(file);
                            }}
                        />
                        <button
                            onClick={() => fileInput.current?.click()}
                            disabled={busy}
                            className="rounded-lg bg-hyred px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                        >
                            {busy ? "Importing…" : "Choose a .json file"}
                        </button>
                        <span className="text-xs text-fog">or paste the document below</span>
                    </div>

                    <textarea
                        value={pasted}
                        onChange={(e) => setPasted(e.target.value)}
                        rows={6}
                        spellCheck={false}
                        placeholder='{"kind":"hyfit.contest-rules","version":1,"contests":[…]}'
                        className="mt-3 w-full rounded-lg border border-smoke bg-ink px-3 py-2 font-mono text-xs outline-none focus:border-hyred"
                    />
                    <button
                        onClick={importPasted}
                        disabled={busy || !pasted.trim()}
                        className="mt-2 rounded-lg border border-smoke px-4 py-2 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                    >
                        Import pasted JSON
                    </button>
                </div>
            )}

            {contests.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-xs text-fog">
                    <span>
                        <b className="text-chalk">{contests.length}</b> contests · {totals.bands} age band
                        {totals.bands === 1 ? "" : "s"}
                    </span>
                    {totals.incomplete > 0 && (
                        <span className="text-warn">
                            {totals.incomplete} with a band carrying no stations — judges see an empty panel
                        </span>
                    )}
                    {totals.noRun > 0 && (
                        <span className="text-warn">
                            {totals.noRun} with a band that has no run distance
                        </span>
                    )}
                </div>
            )}

            {!contests.length ? (
                <div className="mt-6">
                    <Empty
                        title="No criteria configured for this event"
                        hint="Seed the built-in defaults to start from what the tablets used to ship with, import a file from another event, or add a contest by hand."
                    />
                </div>
            ) : (
                <div className="mt-4 space-y-3">
                    {contests.map((contest) => (
                        <div key={contest.contestId} className="rounded-2xl border border-smoke bg-coal p-4">
                            <div className="flex flex-wrap items-start gap-3">
                                <div className="min-w-48 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="font-mono text-xs text-fog">#{contest.contestId}</span>
                                        <span className="font-bold text-chalk">{contest.name}</span>
                                        {!contest.showsAthleteAge && <Chip>Age hidden</Chip>}
                                    </div>
                                    <p className="mt-0.5 text-xs text-fog">
                                        {[contest.timeSlot, contest.contestDate].filter(Boolean).join(" · ") ||
                                            "No slot set"}
                                    </p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        onClick={() =>
                                            setEditing({
                                                ...contest,
                                                bands: contest.bands.map((b) => ({
                                                    ...b,
                                                    stations: sixStations(b.stations),
                                                })),
                                            })
                                        }
                                        className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk"
                                    >
                                        Edit
                                    </button>
                                    {confirmDelete === contest.contestId ? (
                                        <>
                                            <button
                                                onClick={() => remove(contest.contestId)}
                                                disabled={busy}
                                                className="rounded-lg bg-hyred px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                                            >
                                                Delete?
                                            </button>
                                            <button
                                                onClick={() => setConfirmDelete("")}
                                                className="text-xs font-bold uppercase tracking-widest text-fog hover:text-chalk"
                                            >
                                                Cancel
                                            </button>
                                        </>
                                    ) : (
                                        <button
                                            onClick={() => setConfirmDelete(contest.contestId)}
                                            className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-bad"
                                        >
                                            Delete
                                        </button>
                                    )}
                                </div>
                            </div>

                            <div className="mt-3 space-y-3">
                                {contest.bands.map((band, i) => (
                                    <div key={i} className="rounded-lg border border-smoke/60 p-3">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <Chip>{bandRange(band)}</Chip>
                                            <span className="text-xs font-semibold text-chalk">
                                                {band.label || "Unnamed band"}
                                            </span>
                                            {band.runDistance === null ? (
                                                <Chip tone="warn">No run distance</Chip>
                                            ) : (
                                                <Chip>
                                                    {band.runDistance} {band.runDistanceUnit.trim() || "m"} runs
                                                </Chip>
                                            )}
                                        </div>
                                        {band.stations.length === 0 ? (
                                            <p className="mt-2 text-xs text-warn">
                                                No stations — the tablet shows an empty criteria panel
                                            </p>
                                        ) : (
                                            <ol className="mt-2 space-y-1">
                                                {band.stations.map((station) => (
                                                    <li
                                                        key={station.station}
                                                        className="flex flex-wrap items-baseline gap-x-3 text-xs"
                                                    >
                                                        <span className="w-40 shrink-0 text-fog">
                                                            {station.station}. {station.name || stationLabel(station.station)}
                                                        </span>
                                                        <span className="font-mono text-chalk">
                                                            {displayText(station) || "—"}
                                                        </span>
                                                        {station.repStep !== null && (
                                                            <span className="text-fog">
                                                                counter +{station.repStep}
                                                            </span>
                                                        )}
                                                    </li>
                                                ))}
                                            </ol>
                                        )}
                                    </div>
                                ))}
                                {contest.outOfBandLabel && (
                                    <p className="text-[11px] text-fog">
                                        Outside every band: “{contest.outOfBandLabel}”, and no criteria shown
                                    </p>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}

function importSummary(
    out: { imported: number; created: number; removed: number },
    mode: "replace" | "merge",
) {
    return (
        `${out.imported} contests imported (${mode}) · ${out.created} new` +
        (out.removed ? ` · ${out.removed} removed` : "")
    );
}

/* The next unused contest id, as a number.
 *
 * A suggestion only — the field is editable, because the id is the feed's
 * ContestID and RaceResult decides it, not this screen. */
function nextContestId(contests: Contest[]) {
    const used = new Set(contests.map((c) => c.contestId));
    for (let i = 1; i < 200; i += 1) if (!used.has(String(i))) return String(i);
    return "";
}

/* ------------------------------------------------------------------ editor */

function ContestEditor({
    contest,
    stationLabel,
    busy,
    err,
    onChange,
    onCancel,
    onSave,
}: {
    contest: Contest;
    stationLabel: (n: number) => string;
    busy: boolean;
    err: string;
    onChange: (c: Contest) => void;
    onCancel: () => void;
    onSave: () => void;
}) {
    const set = (patch: Partial<Contest>) => onChange({ ...contest, ...patch });

    const setBand = (index: number, patch: Partial<Band>) =>
        set({ bands: contest.bands.map((b, i) => (i === index ? { ...b, ...patch } : b)) });

    const setStation = (bandIndex: number, station: number, patch: Partial<Station>) =>
        setBand(bandIndex, {
            stations: contest.bands[bandIndex].stations.map((s) =>
                s.station === station ? { ...s, ...patch } : s,
            ),
        });

    const field =
        "w-full rounded-lg border border-smoke bg-ink px-3 py-2 text-sm outline-none focus:border-hyred";
    const label = "block text-[10px] font-bold uppercase tracking-widest text-fog";

    /* An age typed into a bounds box. Empty means unbounded, which is a
       different fact from zero — a band with `minAge: 0` still refuses an
       athlete whose date of birth the roster does not carry. */
    const ageValue = (value: string): number | null => {
        const trimmed = value.trim();
        if (!trimmed) return null;
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? Math.trunc(parsed) : null;
    };

    return (
        <div>
            <h1 className="text-2xl font-black uppercase tracking-wide">
                {contest.name || "New contest"}
            </h1>
            <p className="mt-1 text-sm text-fog">
                Contest {contest.contestId || "—"} · what the judge tablets show at each station
            </p>
            <ErrorNote msg={err} />

            <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                    <label className={label}>Contest ID (from RaceResult)</label>
                    <input
                        value={contest.contestId}
                        onChange={(e) => set({ contestId: e.target.value })}
                        className={`${field} mt-1 font-mono`}
                        placeholder="5"
                    />
                </div>
                <div>
                    <label className={label}>Name shown on the tablet</label>
                    <input
                        value={contest.name}
                        onChange={(e) => set({ name: e.target.value })}
                        className={`${field} mt-1`}
                        placeholder="Male Open"
                    />
                </div>
                <div>
                    <label className={label}>Time slot</label>
                    <input
                        value={contest.timeSlot}
                        onChange={(e) => set({ timeSlot: e.target.value })}
                        className={`${field} mt-1`}
                        placeholder="7 AM–12 PM"
                    />
                </div>
                <div>
                    <label className={label}>Contest date</label>
                    <input
                        type="date"
                        value={contest.contestDate}
                        onChange={(e) => set({ contestDate: e.target.value })}
                        className={`${field} mt-1`}
                    />
                    <p className="mt-1 text-[11px] text-fog">
                        Blank uses the event date. This is also the date an athlete&apos;s age is taken on.
                    </p>
                </div>
                <div>
                    <label className={label}>Label when no band matches</label>
                    <input
                        value={contest.outOfBandLabel}
                        onChange={(e) => set({ outOfBandLabel: e.target.value })}
                        className={`${field} mt-1`}
                        placeholder="Outside 8–15 years"
                    />
                </div>
                <div className="flex items-end">
                    <label className="flex items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            checked={contest.showsAthleteAge}
                            onChange={(e) => set({ showsAthleteAge: e.target.checked })}
                            className="accent-hyred"
                        />
                        Show the athlete&apos;s own age
                    </label>
                </div>
            </div>

            <div className="mt-7 flex items-center justify-between">
                <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-fog">Age bands</h2>
                <button
                    onClick={() =>
                        set({
                            bands: [
                                ...contest.bands,
                                {
                                    label: "",
                                    minAge: null,
                                    maxAge: null,
                                    // Copied from the band above: a second age
                                    // band is a different set of loads on the
                                    // same course, so the lap is the one thing
                                    // that almost never differs.
                                    runDistance: contest.bands.at(-1)?.runDistance ?? null,
                                    runDistanceUnit: contest.bands.at(-1)?.runDistanceUnit ?? "m",
                                    stations: sixStations(),
                                },
                            ],
                        })
                    }
                    className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk"
                >
                    Add band
                </button>
            </div>
            <p className="mt-1 text-[11px] text-fog">
                One band with no ages set covers everybody. Add bands only where the loads actually differ by age —
                two bands that both match one age are refused on save, because a judge would be shown whichever
                happened to be stored first.
            </p>

            <div className="mt-3 space-y-4">
                {contest.bands.map((band, bandIndex) => (
                    <div key={bandIndex} className="rounded-2xl border border-smoke bg-coal p-4">
                        <div className="flex flex-wrap items-end gap-3">
                            <div className="min-w-40 flex-1">
                                <label className={label}>Band label</label>
                                <input
                                    value={band.label}
                                    onChange={(e) => setBand(bandIndex, { label: e.target.value })}
                                    className={`${field} mt-1`}
                                    placeholder="10–11 years"
                                />
                            </div>
                            <div className="w-24">
                                <label className={label}>Min age</label>
                                <input
                                    value={band.minAge ?? ""}
                                    onChange={(e) => setBand(bandIndex, { minAge: ageValue(e.target.value) })}
                                    className={`${field} mt-1`}
                                    inputMode="numeric"
                                    placeholder="any"
                                />
                            </div>
                            <div className="w-24">
                                <label className={label}>Max age</label>
                                <input
                                    value={band.maxAge ?? ""}
                                    onChange={(e) => setBand(bandIndex, { maxAge: ageValue(e.target.value) })}
                                    className={`${field} mt-1`}
                                    inputMode="numeric"
                                    placeholder="any"
                                />
                            </div>
                            {/* The lap between stations. One value for the band:
                                the six legs of a HYFIT course are the same run,
                                and this used to be "200 m" hardcoded in the APK
                                for every contest — kids included. */}
                            <div className="w-28">
                                <label className={label}>Run distance</label>
                                <input
                                    value={band.runDistance ?? ""}
                                    onChange={(e) => {
                                        const raw = e.target.value.trim();
                                        setBand(bandIndex, {
                                            runDistance: raw === "" ? null : Number(raw),
                                        });
                                    }}
                                    className={`${field} mt-1`}
                                    inputMode="numeric"
                                    placeholder="200"
                                />
                            </div>
                            <div className="w-20">
                                <label className={label}>Unit</label>
                                <input
                                    value={band.runDistanceUnit}
                                    onChange={(e) =>
                                        setBand(bandIndex, { runDistanceUnit: e.target.value })
                                    }
                                    className={`${field} mt-1`}
                                    placeholder="m"
                                />
                            </div>
                            {contest.bands.length > 1 && (
                                <button
                                    onClick={() =>
                                        set({ bands: contest.bands.filter((_, i) => i !== bandIndex) })
                                    }
                                    className="rounded-lg border border-smoke px-3 py-2 text-xs font-bold uppercase tracking-wide text-fog hover:text-bad"
                                >
                                    Remove band
                                </button>
                            )}
                        </div>

                        {/* The promise, for the run leg: this is the title the
                            tablet puts on the stage card and its Complete
                            button, for all six legs. */}
                        <p className="mt-2 font-mono text-[11px] text-good">
                            {runLabel(band, 1)} … {runLabel(band, 6)}
                            {band.runDistance === null && (
                                <span className="ml-2 font-sans text-warn">
                                    no distance set — the tablet shows &ldquo;Run 1&rdquo;
                                </span>
                            )}
                        </p>

                        <div className="mt-4 overflow-x-auto">
                            <table className="w-full min-w-[720px] text-sm">
                                <thead className="text-[10px] uppercase tracking-widest text-fog">
                                    <tr>
                                        <th className="px-2 py-1 text-left">Station</th>
                                        <th className="px-2 py-1 text-left">Reps</th>
                                        <th className="px-2 py-1 text-left">Unit</th>
                                        <th className="px-2 py-1 text-left">Count by</th>
                                        <th className="px-2 py-1 text-left">
                                            Detail — loads, box, distance (comma separated)
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {band.stations.map((station) => (
                                        <tr key={station.station} className="border-t border-smoke/60 align-top">
                                            <td className="px-2 py-2">
                                                <div className="text-xs font-semibold text-chalk">
                                                    {station.station}. {stationLabel(station.station)}
                                                </div>
                                                <input
                                                    value={station.name}
                                                    onChange={(e) =>
                                                        setStation(bandIndex, station.station, {
                                                            name: e.target.value,
                                                        })
                                                    }
                                                    className={`${field} mt-1 !py-1 !text-xs`}
                                                    placeholder="rename (optional)"
                                                />
                                            </td>
                                            <td className="px-2 py-2">
                                                <input
                                                    value={station.reps ?? ""}
                                                    onChange={(e) => {
                                                        const raw = e.target.value.trim();
                                                        setStation(bandIndex, station.station, {
                                                            // Empty is a real value here: the Bear Crawl
                                                            // and the Farmer's Carry are distances, not reps.
                                                            reps: raw === "" ? null : Number(raw),
                                                        });
                                                    }}
                                                    className={`${field} !w-20 !py-1`}
                                                    inputMode="numeric"
                                                    placeholder="—"
                                                />
                                            </td>
                                            <td className="px-2 py-2">
                                                <input
                                                    value={station.repUnit}
                                                    onChange={(e) =>
                                                        setStation(bandIndex, station.station, {
                                                            repUnit: e.target.value,
                                                        })
                                                    }
                                                    className={`${field} !w-24 !py-1`}
                                                    placeholder="reps"
                                                />
                                            </td>
                                            {/* The tablet's counter. Empty = no
                                                counter: the judge watches and
                                                taps Complete, which is what
                                                every station did before this
                                                existed. */}
                                            <td className="px-2 py-2">
                                                <input
                                                    value={station.repStep ?? ""}
                                                    onChange={(e) => {
                                                        const raw = e.target.value.trim();
                                                        setStation(bandIndex, station.station, {
                                                            repStep: raw === "" ? null : Number(raw),
                                                        });
                                                    }}
                                                    className={`${field} !w-20 !py-1`}
                                                    inputMode="numeric"
                                                    placeholder="off"
                                                />
                                                {counterHint(station) && (
                                                    <p
                                                        className={`mt-1 text-[11px] ${
                                                            station.reps === null ? "text-warn" : "text-fog"
                                                        }`}
                                                    >
                                                        {counterHint(station)}
                                                    </p>
                                                )}
                                            </td>
                                            <td className="px-2 py-2">
                                                <input
                                                    value={station.detail.join(", ")}
                                                    onChange={(e) =>
                                                        setStation(bandIndex, station.station, {
                                                            detail: e.target.value
                                                                .split(",")
                                                                .map((d) => d.trim())
                                                                .filter(Boolean),
                                                        })
                                                    }
                                                    className={`${field} !py-1`}
                                                    placeholder="10 + 10 kg, 16-inch box"
                                                />
                                                {/* The promise: this is the string the tablet prints. */}
                                                <p className="mt-1 font-mono text-[11px] text-good">
                                                    {displayText(station) || "nothing will be shown"}
                                                </p>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                ))}
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-3">
                <button
                    onClick={onSave}
                    disabled={busy || !contest.contestId.trim() || !contest.name.trim()}
                    className="rounded-lg bg-hyred px-5 py-2.5 text-sm font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                >
                    {busy ? "Saving…" : "Save contest"}
                </button>
                <button
                    onClick={onCancel}
                    className="text-xs font-bold uppercase tracking-widest text-fog hover:text-chalk"
                >
                    Cancel
                </button>
                <span className="text-xs text-fog">
                    Tablets pick this up on their next sync — they cache criteria to work offline.
                </span>
            </div>
        </div>
    );
}
