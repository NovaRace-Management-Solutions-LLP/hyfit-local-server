"use client";

/* The Recall screen: cognitive recall at the finish line (migration 154).
 *
 * The flow it runs: the wave's colours (Waves screen) are shown on the LED at
 * the start; after the race the athlete scans their wristband at a kiosk
 * running the HYFIT Recall app and taps the ten colours back. The server scores
 * the entry against the wave and writes it to RaceResult.
 *
 * MODE decides who scores recall for this event:
 *   Judge tablet — the judge app's race submission, as before.
 *   Finish kiosk — the Recall app alone; a judge submission's colours are
 *                  ignored, so the two never overwrite each other.
 *
 * One entry per athlete. Clear an entry (with a reason) to let them try again;
 * the cleared entry stays in the list.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { appPath, judgeApi } from "../../../../../lib/api";
import { Spinner, ErrorNote, Empty, Chip } from "../../../../../lib/ui";
import { FieldSignIn, useFieldSession } from "../../../../../lib/field-session";
import { colorChoices, type ColorKey } from "../../../../../judge/lib/cognitive-sequence";
import EventPicker from "../event-picker";
import KioskSetupQr, { type KioskEvent, type KioskInfo } from "./kiosk-setup-qr";
import RecallCategoriesPanel, { type RecallCategories } from "./recall-categories";

type Recall = {
    id: string;
    bib: string;
    athleteName: string | null;
    partnerBib?: string | null;
    enteredByBib?: string | null;
    waveLabel: string | null;
    response: string[];
    sequence: string[];
    correctCount: number;
    penaltySeconds: number;
    bonusSeconds: number;
    submittedAt: string;
    submittedByName: string | null;
    deviceLabel: string | null;
    raceresultStatus: "pending" | "written" | "failed" | "skipped";
    raceresultError: string | null;
    clearedAt: string | null;
    clearedByName: string | null;
    clearReason: string | null;
};

type RecallState = {
    mode: "judge" | "kiosk";
    event?: KioskEvent;
    kiosk?: KioskInfo;
    categories?: RecallCategories;
    migrationApplied: boolean;
    recalls: Recall[];
    summary: { entries: number; perfect: number; penalised: number; notWritten: number };
};

const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

function Entered({ response, sequence }: { response: string[]; sequence: string[] }) {
    return (
        <div className="flex gap-0.5">
            {response.map((key, i) => {
                const choice = colorChoices[key as ColorKey];
                const right = key === sequence[i];
                return (
                    <span
                        key={i}
                        title={`${i + 1}. entered ${choice?.label ?? key}${right ? "" : `, was ${colorChoices[sequence[i] as ColorKey]?.label ?? sequence[i]}`}`}
                        className={`flex h-6 w-6 items-center justify-center rounded text-[10px] font-black ${right ? "" : "ring-2 ring-hyred ring-offset-1 ring-offset-coal"}`}
                        style={{ background: choice?.color ?? "#777", color: choice?.textColor ?? "#fff" }}
                    >
                        {right ? key : "✕"}
                    </span>
                );
            })}
        </div>
    );
}

export default function RecallPage() {
    const { id: eventId } = useParams<{ id: string }>();
    const { user, ready } = useFieldSession();
    const scoped = (path: string) => `${path}${path.includes("?") ? "&" : "?"}eventId=${encodeURIComponent(eventId)}`;

    const [state, setState] = useState<RecallState | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState("");
    const [err, setErr] = useState("");
    const [query, setQuery] = useState("");
    const [clearing, setClearing] = useState("");
    const [reason, setReason] = useState("");
    const [showCleared, setShowCleared] = useState(false);

    const load = useCallback(async () => {
        setErr("");
        try {
            setState(await judgeApi<RecallState>(scoped("/admin/recalls")));
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setLoading(false);
        }
    }, [eventId]);

    useEffect(() => {
        setState(null);
        setMsg("");
        setLoading(true);
    }, [eventId]);

    useEffect(() => {
        if (user) void load();
        else if (ready) setLoading(false);
    }, [user, ready, load]);

    // Entries arrive from the kiosk while this screen is open.
    useEffect(() => {
        if (!user) return;
        const id = window.setInterval(() => void load(), 15000);
        return () => window.clearInterval(id);
    }, [user, load]);

    const post = async (path: string, body: Record<string, unknown>, done: string) => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
            setState(await judgeApi<RecallState>(scoped(path), { method: "POST", body: JSON.stringify({ eventId, ...body }) }));
            setMsg(done);
            return true;
        } catch (e: any) {
            setErr(e.message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    if (!ready || (loading && user)) return <Spinner />;

    const header = (
        <>
            <h1 className="text-2xl font-black uppercase tracking-wide">Recall</h1>
            <p className="mt-1 text-sm text-fog">
                Cognitive recall at the finish line: colours on the LED at the start, entered by the athlete at the
                kiosk after the race.
            </p>
        </>
    );

    if (!user) {
        return (
            <div>
                {header}
                <FieldSignIn what="the recall entries" />
            </div>
        );
    }

    const q = query.trim().toLowerCase();
    const rows = (state?.recalls ?? []).filter(
        (r) =>
            (showCleared || !r.clearedAt) &&
            (!q || r.bib.toLowerCase().includes(q) || (r.athleteName ?? "").toLowerCase().includes(q)),
    );

    return (
        <div>
            {header}
            <EventPicker eventId={eventId} segment="recall" />

            {msg && <div className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-sm text-good">{msg}</div>}
            <div className="mt-3">
                <ErrorNote msg={err} />
            </div>

            {state && !state.migrationApplied && (
                <div className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    <b>This database is missing migration 154.</b> Apply{" "}
                    <code>backend/sql/154_hyfit_v2_cognitive_recall_kiosk.sql</code>, then reload.
                </div>
            )}

            {state && (
                <div className="mt-6 grid gap-4 md:grid-cols-2">
                    <div className="rounded-2xl border border-smoke bg-coal p-4">
                        <p className="text-xs font-bold uppercase tracking-widest text-fog">Who scores recall</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                            {(["judge", "kiosk"] as const).map((mode) => (
                                <button
                                    key={mode}
                                    disabled={busy || state.mode === mode || !state.migrationApplied}
                                    onClick={() =>
                                        void post(
                                            "/admin/recalls/mode",
                                            { mode },
                                            mode === "kiosk"
                                                ? "Recall is now scored at the finish kiosk. Judge tablets' colours are ignored."
                                                : "Recall is now scored by the judge tablets again.",
                                        )
                                    }
                                    className={`rounded-lg px-4 py-2.5 text-sm font-bold uppercase tracking-wide disabled:cursor-default ${
                                        state.mode === mode ? "bg-hyred text-onfill" : "border border-smoke text-fog hover:text-chalk"
                                    }`}
                                >
                                    {mode === "kiosk" ? "Finish kiosk" : "Judge tablet"}
                                </button>
                            ))}
                        </div>
                        <p className="mt-3 text-xs text-fog">
                            {state.mode === "kiosk"
                                ? "Athletes enter their colours on the HYFIT Recall app after finishing. Any colours a judge tablet submits are ignored."
                                : "Recall is part of the judge tablet's race, as before. The HYFIT Recall app refuses entries until you switch to Finish kiosk."}
                        </p>
                    </div>
                    <div className="rounded-2xl border border-smoke bg-coal p-4">
                        <p className="text-xs font-bold uppercase tracking-widest text-fog">Start-line LED</p>
                        <p className="mt-3 text-sm">
                            Open this on the laptop connected to the LED screen. In Auto it shows each wave's colours in one row at the wave time (start-list Wave + ContestDate, laptop clock), today's waves only. Manual lets you show any wave yourself.
                        </p>
                        <a
                            href={appPath(`/hyfitgames/led/${eventId}`)}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-3 inline-block rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk"
                        >
                            Open LED screen ↗
                        </a>
                    </div>
                </div>
            )}

            {state?.kiosk && state.migrationApplied && (
                <KioskSetupQr
                    event={state.event ?? { id: eventId, name: "" }}
                    kiosk={state.kiosk}
                    busy={busy}
                    canManage={user?.role === "super_admin" || user?.role === "event_admin"}
                    onRotate={() =>
                        void post(
                            "/admin/recalls/kiosk-key",
                            {},
                            "New kiosk setup code ready. Scan it on each kiosk tablet.",
                        )
                    }
                />
            )}

            {state?.categories && state.migrationApplied && (
                <RecallCategoriesPanel
                    categories={state.categories}
                    busy={busy}
                    canManage={user?.role === "super_admin" || user?.role === "event_admin"}
                    onChoose={(category, mode) =>
                        void post(
                            "/admin/recalls/category",
                            { category: category.key, mode },
                            `${category.name}: ${
                                (mode === "auto" ? category.auto : mode) === "team"
                                    ? "one partner enters for both."
                                    : "every athlete enters for themselves."
                            }`,
                        )
                    }
                />
            )}

            {state && (
                <div className="mt-6 flex flex-wrap items-center gap-3">
                    <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        placeholder="Search bib or name"
                        className="rounded-lg border border-smoke bg-coal px-3 py-2 text-sm"
                    />
                    <label className="flex items-center gap-2 text-sm text-fog">
                        <input type="checkbox" checked={showCleared} onChange={(e) => setShowCleared(e.target.checked)} />
                        Show cleared
                    </label>
                    <span className="text-xs text-fog">
                        {state.summary.entries} entries · {state.summary.perfect} perfect · {state.summary.penalised} penalised
                        {state.summary.notWritten ? ` · ${state.summary.notWritten} not in RaceResult` : ""}
                    </span>
                </div>
            )}

            {state && !rows.length ? (
                <div className="mt-6">
                    <Empty
                        title={state.recalls.length ? "Nobody matches" : "No recall entries yet"}
                        hint={state.mode === "kiosk" ? "Entries appear here as athletes submit at the kiosk." : undefined}
                    />
                </div>
            ) : state ? (
                <div className="mt-4 overflow-x-auto rounded-lg border border-smoke">
                    <table className="w-full min-w-[980px] text-sm">
                        <thead className="bg-coal text-xs uppercase tracking-wider text-fog">
                            <tr>
                                <th className="px-3 py-2 text-left">Time</th>
                                <th className="px-3 py-2 text-left">Bib</th>
                                <th className="px-3 py-2 text-left">Athlete</th>
                                <th className="px-3 py-2 text-left">Wave</th>
                                <th className="px-3 py-2 text-left">Entered</th>
                                <th className="px-3 py-2 text-right">Correct</th>
                                <th className="px-3 py-2 text-left">Result</th>
                                <th className="px-3 py-2 text-left">RaceResult</th>
                                <th className="px-3 py-2 text-right" />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((r) => (
                                <tr key={r.id} className={`border-t border-smoke align-middle ${r.clearedAt ? "opacity-50" : ""}`}>
                                    <td className="px-3 py-2 text-xs text-fog">
                                        {when(r.submittedAt)}
                                        {r.deviceLabel ? <div>{r.deviceLabel}</div> : null}
                                    </td>
                                    <td className="px-3 py-2 font-mono">{r.bib}</td>
                                    <td className="px-3 py-2 font-medium">
                                        {r.athleteName || "—"}
                                        {r.partnerBib && (
                                            <span className="block text-[11px] font-normal text-fog">
                                                Team with BIB {r.partnerBib}
                                                {r.enteredByBib && r.enteredByBib !== r.bib ? " · entered by partner" : ""}
                                            </span>
                                        )}
                                    </td>
                                    <td className="px-3 py-2 font-mono text-fog">{r.waveLabel || "—"}</td>
                                    <td className="px-3 py-2">
                                        <Entered response={r.response} sequence={r.sequence} />
                                    </td>
                                    <td className="px-3 py-2 text-right font-bold tabular-nums">{r.correctCount}/10</td>
                                    <td className="px-3 py-2">
                                        {r.bonusSeconds ? (
                                            <Chip tone="ok">−{r.bonusSeconds}s bonus</Chip>
                                        ) : r.penaltySeconds ? (
                                            <Chip tone="warn">+{r.penaltySeconds}s penalty</Chip>
                                        ) : (
                                            <Chip>No change</Chip>
                                        )}
                                    </td>
                                    <td className="px-3 py-2 text-xs">
                                        {r.raceresultStatus === "written" ? (
                                            <span className="text-good">Written</span>
                                        ) : (
                                            <div className="flex flex-col items-start gap-1">
                                                <span className="text-warn" title={r.raceresultError ?? ""}>
                                                    {r.raceresultStatus === "skipped" ? "No update endpoint" : r.raceresultStatus === "failed" ? "Failed" : "Pending"}
                                                </span>
                                                {!r.clearedAt && (
                                                    <button
                                                        disabled={busy}
                                                        onClick={() => void post("/admin/recalls/retry", { recallId: r.id }, `Resent BIB ${r.bib} to RaceResult.`)}
                                                        className="rounded border border-smoke px-2 py-0.5 font-bold uppercase text-fog hover:text-chalk disabled:opacity-40"
                                                    >
                                                        Retry
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </td>
                                    <td className="px-3 py-2 text-right">
                                        {r.clearedAt ? (
                                            <span className="text-xs text-fog">
                                                Cleared {when(r.clearedAt)}
                                                {r.clearedByName ? ` · ${r.clearedByName}` : ""}
                                                {r.clearReason ? <div>“{r.clearReason}”</div> : null}
                                            </span>
                                        ) : clearing === r.id ? (
                                            <div className="flex flex-col items-end gap-2">
                                                <input
                                                    autoFocus
                                                    value={reason}
                                                    onChange={(e) => setReason(e.target.value)}
                                                    placeholder="Reason (required)"
                                                    className="w-56 rounded border border-smoke bg-coal px-2 py-1 text-xs"
                                                />
                                                <div className="flex gap-2">
                                                    <button
                                                        disabled={busy || !reason.trim()}
                                                        onClick={async () => {
                                                            if (
                                                                await post(
                                                                    "/admin/recalls/clear",
                                                                    { recallId: r.id, reason },
                                                                    r.partnerBib
                                                                        ? `BIB ${r.bib} and partner BIB ${r.partnerBib} can enter their colours again.`
                                                                        : `BIB ${r.bib} can enter their colours again.`,
                                                                )
                                                            ) {
                                                                setClearing("");
                                                                setReason("");
                                                            }
                                                        }}
                                                        className="rounded bg-hyred px-2 py-1 text-xs font-bold uppercase text-onfill disabled:opacity-40"
                                                    >
                                                        Clear entry
                                                    </button>
                                                    <button
                                                        onClick={() => {
                                                            setClearing("");
                                                            setReason("");
                                                        }}
                                                        className="rounded border border-smoke px-2 py-1 text-xs font-bold uppercase text-fog"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ) : (
                                            <button
                                                disabled={busy}
                                                onClick={() => setClearing(r.id)}
                                                className="rounded border border-smoke px-2 py-1 text-xs font-bold uppercase text-fog hover:text-chalk disabled:opacity-40"
                                                title="Let this athlete enter their colours again"
                                            >
                                                Clear
                                            </button>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : null}
        </div>
    );
}
