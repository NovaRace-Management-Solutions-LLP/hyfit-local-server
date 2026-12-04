"use client";

/* The Waves screen: one cognitive colour sequence per wave.
 *
 * The start list is read live from the event's RaceResult participant endpoint
 * (set on Operations) and grouped by wave time. "Generate cognitive colours"
 * gives every wave that has none its own ten colours; every athlete in that
 * wave is then shown the same sequence on the judge tablets.
 *
 * A WAVE'S COLOURS DO NOT CHANGE ON THEIR OWN. Generating again only fills in
 * waves that have none, and the database refuses any other edit. The one way
 * to change a wave's colours is its Reset button, which gives that wave alone a
 * new sequence (migration 153). Races already submitted keep their scores.
 *
 * Which server may generate: the one the event's tablets read from — prod for
 * an online event, the venue's local server for an offline one. Elsewhere this
 * screen is read-only and says where to go.
 */

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { judgeApi } from "../../../../../lib/api";
import { Spinner, ErrorNote, Empty, Chip } from "../../../../../lib/ui";
import { FieldSignIn, useFieldSession } from "../../../../../lib/field-session";
import { colorChoices, type ColorKey } from "../../../../../judge/lib/cognitive-sequence";
import EventPicker from "../event-picker";

type Wave = {
    waveKey: string;
    label: string;
    contestDate: string;
    participants: number;
    sequence: string[] | null;
    generatedAt: string | null;
    generatedBy: string | null;
    resetCount?: number;
    lastResetAt?: string | null;
    lastResetBy?: string | null;
};

type WavesState = {
    role: "prod" | "local";
    deliveryMode: "online" | "offline";
    canGenerate: boolean;
    reason: string;
    migrationApplied: boolean;
    feedError: string;
    fetchedAt: string;
    totalParticipants: number;
    withoutWave: number;
    waves: Wave[];
    orphaned: Wave[];
    pending: number;
};

type GenerateResult = WavesState & { created: number; createdWaves: string[] };
type ResetResult = WavesState & { resetWave: string };

const when = (iso: string | null) =>
    iso
        ? new Date(iso).toLocaleString([], {
              day: "2-digit",
              month: "short",
              hour: "2-digit",
              minute: "2-digit",
          })
        : "";

function Colours({ sequence }: { sequence: string[] }) {
    return (
        <div className="flex flex-wrap gap-1" aria-label={sequence.map((c) => colorChoices[c as ColorKey]?.label ?? c).join(", ")}>
            {sequence.map((key, index) => {
                const choice = colorChoices[key as ColorKey];
                return (
                    <span
                        key={index}
                        title={`${index + 1}. ${choice?.label ?? key}`}
                        className="flex h-7 w-7 items-center justify-center rounded-md text-[11px] font-black"
                        style={{ background: choice?.color ?? "#777", color: choice?.textColor ?? "#fff" }}
                    >
                        {key}
                    </span>
                );
            })}
        </div>
    );
}

export default function WavesPage() {
    const { id: eventId } = useParams<{ id: string }>();
    const { user, ready } = useFieldSession();
    const scoped = (path: string) =>
        `${path}${path.includes("?") ? "&" : "?"}eventId=${encodeURIComponent(eventId)}`;

    const [state, setState] = useState<WavesState | null>(null);
    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState(false);
    const [resetting, setResetting] = useState("");
    const [msg, setMsg] = useState("");
    const [err, setErr] = useState("");

    const load = useCallback(async () => {
        setErr("");
        try {
            setState(await judgeApi<WavesState>(scoped("/admin/wave-sequences")));
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setLoading(false);
        }
    }, [eventId]);

    useEffect(() => {
        setState(null);
        setMsg("");
        setConfirming(false);
        setResetting("");
        setLoading(true);
    }, [eventId]);

    useEffect(() => {
        if (user) void load();
        else if (ready) setLoading(false);
    }, [user, ready, load]);

    const generate = async () => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
            const out = await judgeApi<GenerateResult>(scoped("/admin/wave-sequences/generate"), {
                method: "POST",
                body: JSON.stringify({ eventId }),
            });
            setState(out);
            setMsg(
                out.created
                    ? `Generated colours for ${out.created} wave${out.created === 1 ? "" : "s"}: ${out.createdWaves.join(", ")}.`
                    : "Every wave already has colours. Nothing was changed.",
            );
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setBusy(false);
            setConfirming(false);
        }
    };

    const reset = async (wave: Wave) => {
        setBusy(true);
        setErr("");
        setMsg("");
        try {
            const out = await judgeApi<ResetResult>(scoped("/admin/wave-sequences/reset"), {
                method: "POST",
                body: JSON.stringify({ eventId, waveKey: wave.waveKey }),
            });
            setState(out);
            setMsg(`Wave ${out.resetWave} has new colours. Every other wave is unchanged.`);
        } catch (e: any) {
            setErr(e.message);
        } finally {
            setBusy(false);
            setResetting("");
        }
    };

    if (!ready || (loading && user)) return <Spinner />;

    const header = (
        <>
            <h1 className="text-2xl font-black uppercase tracking-wide">Waves</h1>
            <p className="mt-1 text-sm text-fog">
                One cognitive colour sequence per wave. Everyone in a wave memorises the same ten colours. A
                wave&apos;s colours only change if you reset that wave.
            </p>
        </>
    );

    if (!user) {
        return (
            <div>
                {header}
                <FieldSignIn what="the wave colours" />
            </div>
        );
    }

    const pending = state?.pending ?? 0;
    const canGenerate = Boolean(state?.canGenerate && state.migrationApplied && !state.feedError);

    return (
        <div>
            {header}
            <EventPicker eventId={eventId} segment="waves" />

            {msg && <div className="mt-3 rounded-lg bg-good-soft px-3 py-2 text-sm text-good">{msg}</div>}
            <div className="mt-3">
                <ErrorNote msg={err} />
            </div>

            {state && !state.migrationApplied && (
                <div className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    <b>This database is missing migration 152.</b> Apply{" "}
                    <code>backend/sql/152_hyfit_v2_wave_cognitive_sequences.sql</code>, then reload. Until then the
                    judge tablets give every race its own random colours, as before.
                </div>
            )}

            {state && !state.canGenerate && (
                <div className="mt-3 rounded-lg border border-smoke bg-coal px-3 py-2 text-sm text-fog">
                    <b className="text-chalk">Read-only here.</b> {state.reason}
                </div>
            )}

            {state?.feedError && (
                <div className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    {state.feedError}
                </div>
            )}

            {state && (
                <div className="mt-6 flex flex-wrap items-center gap-3">
                    {confirming ? (
                        <>
                            <span className="text-sm">
                                Generate colours for <b>{pending}</b> wave{pending === 1 ? "" : "s"}? They can&apos;t be
                                changed afterwards.
                            </span>
                            <button
                                onClick={() => void generate()}
                                disabled={busy}
                                className="rounded-lg bg-hyred px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                            >
                                {busy ? "Generating…" : "Yes, generate"}
                            </button>
                            <button
                                onClick={() => setConfirming(false)}
                                disabled={busy}
                                className="rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                            >
                                Cancel
                            </button>
                        </>
                    ) : (
                        <button
                            onClick={() => setConfirming(true)}
                            disabled={busy || !canGenerate || pending === 0}
                            className="rounded-lg bg-hyred px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                        >
                            Generate cognitive colours
                        </button>
                    )}
                    <button
                        onClick={() => {
                            setLoading(true);
                            void load();
                        }}
                        disabled={busy}
                        className="rounded-lg border border-smoke px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                    >
                        Reload start list
                    </button>
                    <span className="text-xs text-fog">
                        {state.totalParticipants} athletes · {state.waves.length} wave
                        {state.waves.length === 1 ? "" : "s"}
                        {pending ? ` · ${pending} without colours` : ""}
                        {state.fetchedAt ? ` · read ${when(state.fetchedAt)}` : ""}
                    </span>
                </div>
            )}

            {state && state.withoutWave > 0 && (
                <p className="mt-3 text-sm text-warn">
                    {state.withoutWave} athlete{state.withoutWave === 1 ? " has" : "s have"} no wave in the start list
                    and can&apos;t be judged until one is set in RaceResult.
                </p>
            )}

            {state && !state.waves.length && !state.feedError ? (
                <div className="mt-6">
                    <Empty
                        title="No waves in the start list"
                        hint="Check the participant endpoint and the Wave field mapping on Operations."
                    />
                </div>
            ) : state && state.waves.length > 0 ? (
                <WaveTable
                    waves={state.waves}
                    canReset={canGenerate}
                    busy={busy}
                    resetting={resetting}
                    onAskReset={setResetting}
                    onReset={(wave) => void reset(wave)}
                />
            ) : null}

            {state && state.orphaned.length > 0 && (
                <>
                    <h2 className="mb-2 mt-8 text-xs font-bold uppercase tracking-[0.18em] text-fog">
                        No longer in the start list
                    </h2>
                    <p className="mb-2 text-sm text-fog">
                        These waves have colours but nobody in today&apos;s start list is in them, usually because a
                        wave time was changed in RaceResult. They are kept because athletes may have raced against
                        them.
                    </p>
                    <WaveTable
                        waves={state.orphaned}
                        canReset={canGenerate}
                        busy={busy}
                        resetting={resetting}
                        onAskReset={setResetting}
                        onReset={(wave) => void reset(wave)}
                    />
                </>
            )}
        </div>
    );
}

function WaveTable({
    waves,
    canReset,
    busy,
    resetting,
    onAskReset,
    onReset,
}: {
    waves: Wave[];
    canReset: boolean;
    busy: boolean;
    /** The waveKey whose reset is awaiting confirmation, or "". */
    resetting: string;
    onAskReset: (waveKey: string) => void;
    onReset: (wave: Wave) => void;
}) {
    const showDate = waves.some((w) => w.contestDate);
    return (
        <div className="mt-4 overflow-x-auto rounded-lg border border-smoke">
            <table className="w-full min-w-[720px] text-sm">
                <thead className="bg-coal text-xs uppercase tracking-wider text-fog">
                    <tr>
                        <th className="px-3 py-2 text-left">Wave time</th>
                        {showDate && <th className="px-3 py-2 text-left">Date</th>}
                        <th className="px-3 py-2 text-right">Athletes</th>
                        <th className="px-3 py-2 text-left">Cognitive colours</th>
                        <th className="px-3 py-2 text-left">Generated</th>
                        {canReset && <th className="px-3 py-2 text-right">Reset</th>}
                    </tr>
                </thead>
                <tbody>
                    {waves.map((wave) => (
                        <tr key={wave.waveKey} className="border-t border-smoke align-middle">
                            <td className="px-3 py-2 font-mono font-semibold">{wave.label}</td>
                            {showDate && <td className="px-3 py-2 text-fog">{wave.contestDate || "—"}</td>}
                            <td className="px-3 py-2 text-right tabular-nums">{wave.participants}</td>
                            <td className="px-3 py-2">
                                {wave.sequence ? <Colours sequence={wave.sequence} /> : <Chip tone="warn">Not generated</Chip>}
                            </td>
                            <td className="px-3 py-2 text-xs text-fog">
                                {wave.generatedAt ? (
                                    <>
                                        {when(wave.generatedAt)}
                                        {wave.generatedBy ? ` · ${wave.generatedBy}` : ""}
                                    </>
                                ) : (
                                    "—"
                                )}
                                {wave.resetCount ? (
                                    <div className="mt-0.5 text-warn">
                                        Reset {wave.resetCount}×
                                        {wave.lastResetAt ? ` · last ${when(wave.lastResetAt)}` : ""}
                                        {wave.lastResetBy ? ` · ${wave.lastResetBy}` : ""}
                                    </div>
                                ) : null}
                            </td>
                            {canReset && (
                                <td className="px-3 py-2 text-right">
                                    {!wave.sequence ? null : resetting === wave.waveKey ? (
                                        <div className="flex flex-col items-end gap-2">
                                            <span className="max-w-[260px] text-left text-xs text-fog">
                                                New colours for wave <b className="text-chalk">{wave.label}</b>?
                                                Races already submitted keep their scores. A tablet that has already
                                                opened an athlete from this wave keeps the old colours.
                                            </span>
                                            <div className="flex gap-2">
                                                <button
                                                    onClick={() => onReset(wave)}
                                                    disabled={busy}
                                                    className="rounded-lg bg-hyred px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-onfill disabled:opacity-40"
                                                >
                                                    {busy ? "Resetting…" : "Yes, reset"}
                                                </button>
                                                <button
                                                    onClick={() => onAskReset("")}
                                                    disabled={busy}
                                                    className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                                                >
                                                    Cancel
                                                </button>
                                            </div>
                                        </div>
                                    ) : (
                                        <button
                                            onClick={() => onAskReset(wave.waveKey)}
                                            disabled={busy}
                                            className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-fog hover:text-chalk disabled:opacity-40"
                                        >
                                            Reset
                                        </button>
                                    )}
                                </td>
                            )}
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
