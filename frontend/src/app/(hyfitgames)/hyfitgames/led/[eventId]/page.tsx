"use client";

/* The start-line LED screen: one wave's cognitive colours, full screen, in a
 * single row of ten.
 *
 * Run on the laptop wired to the LED wall, signed in to the admin console.
 *
 * Every wave runs the same sequence, anchored on its wave time T:
 *
 *   Get ready countdown   (30 s)   ends T − colours − countdown
 *   Cognitive colours     (20 s)   ends T − countdown
 *   Full-screen countdown (10 s)   ends at T
 *   START                 ( 5 s)   from T
 *
 * so a 09:00 wave counts down from 08:59:00, shows its colours 08:59:30 –
 * 08:59:50, counts 10 → 1 to 09:00:00 and shows START until 09:00:05. Each
 * length is set in the controls bar and kept in this laptop's browser.
 * The time of day (HH:MM:SS) is always in the top-right corner, and every
 * countdown ticks with it.
 *
 * AUTO (the default) runs on the wave times. A wave's time is the start
 * list's Wave (e.g. "09:00" / "9:00 AM") on its ContestDate ("05.12.2026" /
 * "2026-12-05"), read on this laptop's clock. Only today's waves are
 * scheduled, so on a two-day event Sunday's 09:00 wave never comes up on
 * Saturday. If two waves are closer than one sequence, the later wave's
 * sequence takes over. A wave with no recognisable time or date can't be
 * scheduled: run it from MANUAL.
 *
 * MANUAL is the operator's override: pick any wave, press Start sequence and
 * the same sequence runs from now.
 *
 * Keyboard, for a clicker or a keyboard at the desk:
 *   ← / →   previous / next wave (manual)    Space   hide colours (auto) / start-stop (manual)
 *   F       full screen                      H       hide the controls
 *
 * The colours are the wave's from the admin Waves screen (migration 152). The
 * athletes recall them after the race at the finish kiosk (the HYFIT Recall
 * app, migration 154).
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { judgeApi } from "../../lib/api";
import { FieldSessionProvider, FieldSignIn, useFieldSession } from "../../lib/field-session";
import { colorChoices, type ColorKey } from "../../judge/lib/cognitive-sequence";

type Wave = {
    waveKey: string;
    label: string;
    contestDate: string;
    participants: number;
    sequence: string[] | null;
};

type WavesState = { waves: Wave[]; orphaned: Wave[]; feedError: string };

type Timed = Wave & { startsAt: number | null };

/** Seconds for each step of the sequence. */
type Timings = { ready: number; colours: number; countdown: number; start: number };

const DEFAULT_TIMINGS: Timings = { ready: 30, colours: 20, countdown: 10, start: 5 };
const TIMING_CHOICES: Record<keyof Timings, number[]> = {
    ready: [0, 10, 15, 20, 30, 45, 60],
    colours: [5, 10, 15, 20, 25, 30, 45, 60],
    countdown: [0, 5, 10, 15, 20, 30],
    start: [0, 3, 5, 10, 15],
};
const TIMING_LABELS: Record<keyof Timings, string> = {
    ready: "Get ready",
    colours: "Colours",
    countdown: "Countdown",
    start: "START",
};
const TIMINGS_STORAGE_KEY = "hyfit.led.timings";

type Phase = "waiting" | "ready" | "colours" | "countdown" | "start" | "done";

/** Where `now` is in the sequence of a wave at `at`, and ms left in that step. */
function phaseAt(at: number, now: number, t: Timings): { phase: Phase; left: number } {
    const coloursAt = at - (t.colours + t.countdown) * 1000;
    const countdownAt = at - t.countdown * 1000;
    const readyAt = coloursAt - t.ready * 1000;
    if (now < readyAt) return { phase: "waiting", left: readyAt - now };
    if (now < coloursAt) return { phase: "ready", left: coloursAt - now };
    if (now < countdownAt) return { phase: "colours", left: countdownAt - now };
    if (now < at) return { phase: "countdown", left: at - now };
    if (now < at + t.start * 1000) return { phase: "start", left: at + t.start * 1000 - now };
    return { phase: "done", left: 0 };
}

const sequenceStart = (at: number, t: Timings) => at - (t.ready + t.colours + t.countdown) * 1000;

/** The start of the second `ms` is in. */
const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;

const clock = (ms: number) => {
    const d = new Date(ms);
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
};

const secs = (ms: number) => Math.ceil(ms / 1000);

/** "9:00 AM" → "09:00", "21.30" → "21:30"; null if not a time. Mirrors
 *  normaliseWaveTime in backend/src/hyfit-judge/hjudge-wave-key.util.ts. */
function waveTime(label: string): string | null {
    const text = label.trim().toLowerCase().replace(/\./g, (_dot, offset: number, whole: string) =>
        /\d/.test(whole[offset - 1] ?? "") && /\d/.test(whole[offset + 1] ?? "") ? ":" : "",
    );
    const match =
        /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/.exec(text) ?? /^\d{4}-\d{2}-\d{2}[t ](\d{2}):(\d{2})/.exec(text);
    if (!match) return null;
    let hours = Number(match[1]);
    const minutes = match[2] === undefined ? 0 : Number(match[2]);
    const meridiem = match[3];
    if (match[2] === undefined && !meridiem) return null; // "3" is a wave number
    if (minutes > 59) return null;
    if (meridiem) {
        if (hours < 1 || hours > 12) return null;
        if (meridiem === "am" && hours === 12) hours = 0;
        if (meridiem === "pm" && hours !== 12) hours += 12;
    }
    if (hours > 23) return null;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

/** The server sends ContestDate as YYYY-MM-DD when it recognised it. */
function startOf(wave: Wave): number | null {
    const time = waveTime(wave.label);
    const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(wave.contestDate ?? "");
    if (!time || !date) return null;
    const [h, m] = time.split(":").map(Number);
    return new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]), h, m, 0, 0).getTime();
}

const localDay = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export default function LedPage() {
    return (
        <FieldSessionProvider>
            <LedScreen />
        </FieldSessionProvider>
    );
}

function LedScreen() {
    const { eventId } = useParams<{ eventId: string }>();
    const { user, ready } = useFieldSession();
    const [waves, setWaves] = useState<Timed[]>([]);
    const [err, setErr] = useState("");
    const [mode, setMode] = useState<"auto" | "manual">("auto");
    const [controls, setControls] = useState(true);
    const [now, setNow] = useState(() => Date.now());

    // The sequence lengths, kept on this laptop.
    const [timings, setTimingsState] = useState<Timings>(DEFAULT_TIMINGS);
    useEffect(() => {
        try {
            const saved = JSON.parse(window.localStorage.getItem(TIMINGS_STORAGE_KEY) ?? "null");
            if (saved && typeof saved === "object") {
                const next = { ...DEFAULT_TIMINGS };
                for (const key of Object.keys(DEFAULT_TIMINGS) as (keyof Timings)[]) {
                    const v = Number(saved[key]);
                    if (Number.isFinite(v) && v >= (key === "colours" ? 1 : 0)) next[key] = v;
                }
                setTimingsState(next);
            }
        } catch {
            /* keep the defaults */
        }
    }, []);
    const setTiming = (key: keyof Timings, value: number) => {
        setTimingsState((t) => {
            const next = { ...t, [key]: value };
            window.localStorage.setItem(TIMINGS_STORAGE_KEY, JSON.stringify(next));
            return next;
        });
    };

    // Manual: the chosen wave, and the wave time its running sequence counts to.
    const [index, setIndex] = useState(0);
    const [manualAt, setManualAt] = useState<number | null>(null);

    // Auto: waves whose colours the operator hid early.
    const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());

    const load = useCallback(async () => {
        try {
            const data = await judgeApi<WavesState>(`/admin/wave-sequences?eventId=${encodeURIComponent(eventId)}`);
            // Only waves that have colours can be shown.
            const list = [...data.waves, ...data.orphaned]
                .filter((w) => w.sequence?.length === 10)
                .map((w) => ({ ...w, startsAt: startOf(w) }))
                .sort((a, b) => (a.startsAt ?? Infinity) - (b.startsAt ?? Infinity) || a.waveKey.localeCompare(b.waveKey));
            setWaves(list);
            setErr(data.feedError || "");
        } catch (e: any) {
            setErr(e.message);
        }
    }, [eventId]);

    useEffect(() => {
        if (user) void load();
    }, [user, load]);

    // The schedule clock. It ticks just after each whole second of the
    // laptop clock, so the HH:MM:SS clock and every countdown change together.
    useEffect(() => {
        let id = 0;
        const tick = () => {
            const t = Date.now();
            setNow(t);
            id = window.setTimeout(tick, 1000 - (t % 1000) + 5);
        };
        tick();
        return () => window.clearTimeout(id);
    }, []);

    // ---- Auto: what the schedule says is on the wall right now ----------
    const today = localDay(now);
    const todays = useMemo(
        () => waves.filter((w) => w.startsAt !== null && localDay(w.startsAt) === today),
        [waves, today],
    );
    const unscheduled = useMemo(() => waves.filter((w) => w.startsAt === null), [waves]);

    const live = useMemo(() => {
        // The latest of today's waves whose sequence is running; otherwise the
        // next one to come.
        let active: Timed | null = null;
        let upcoming: Timed | null = null;
        for (const w of todays) {
            const at = w.startsAt as number;
            if (now >= at + timings.start * 1000) continue; // finished
            if (now >= sequenceStart(at, timings)) active = w;
            else if (!upcoming) upcoming = w;
        }
        const wave = active ?? upcoming;
        const { phase, left } = wave ? phaseAt(wave.startsAt as number, now, timings) : { phase: "waiting" as Phase, left: 0 };
        return { wave, phase, left, next: active ? upcoming : null };
    }, [todays, now, timings]);

    // ---- Manual ---------------------------------------------------------
    const manualWave = waves[Math.min(index, Math.max(0, waves.length - 1))];
    const manual = manualAt === null ? { phase: "waiting" as Phase, left: 0 } : phaseAt(manualAt, now, timings);

    useEffect(() => {
        if (manualAt !== null && manual.phase === "done") setManualAt(null);
    }, [manualAt, manual.phase]);

    const stop = useCallback(() => setManualAt(null), []);
    // The sequence starts now, on a whole second so it ticks with the clock.
    const run = useCallback(() => {
        if (!manualWave) return;
        setManualAt(wholeSecond(Date.now()) + (timings.ready + timings.colours + timings.countdown) * 1000);
    }, [manualWave, timings]);

    const running = mode === "auto" ? live.phase !== "waiting" : manualAt !== null;

    // Pick up a wave reset or newly generated colours without a reload, but
    // never while a sequence is on the wall.
    useEffect(() => {
        if (!user || running) return;
        const id = window.setInterval(() => void load(), 30000);
        return () => window.clearInterval(id);
    }, [user, running, load]);

    const step = useCallback(
        (delta: number) => {
            if (!waves.length) return;
            stop();
            setIndex((i) => (i + delta + waves.length) % waves.length);
        },
        [waves.length, stop],
    );

    const switchMode = (next: "auto" | "manual") => {
        stop();
        setMode(next);
        if (next === "manual" && live.wave) {
            const i = waves.findIndex((w) => w.waveKey === live.wave?.waveKey);
            if (i >= 0) setIndex(i);
        }
    };

    const hideAuto = useCallback(() => {
        if (live.phase !== "colours" || !live.wave) return;
        const key = live.wave.waveKey;
        setDismissed((d) => new Set(d).add(key));
    }, [live]);

    const fullscreen = useCallback(() => {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen?.();
    }, []);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if ((e.target as HTMLElement)?.tagName === "SELECT") return;
            if (e.key === "ArrowRight" && mode === "manual") step(1);
            else if (e.key === "ArrowLeft" && mode === "manual") step(-1);
            else if (e.key === " ") {
                e.preventDefault();
                if (mode === "auto") hideAuto();
                else if (manualAt !== null) stop();
                else run();
            } else if (e.key === "f" || e.key === "F") fullscreen();
            else if (e.key === "h" || e.key === "H") setControls((c) => !c);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [mode, step, run, stop, hideAuto, manualAt, fullscreen]);

    // ---- What the wall shows --------------------------------------------
    const wave = mode === "auto" ? live.wave : manualWave;
    const { phase, left } = mode === "auto" ? live : manual;
    const coloursHidden = mode === "auto" && phase === "colours" && !!wave && dismissed.has(wave.waveKey);

    const tiles = useMemo(
        () =>
            (wave?.sequence ?? []).map((key) => colorChoices[key as ColorKey] ?? { label: key, color: "#777", textColor: "#fff" }),
        [wave],
    );

    if (!ready) return <div className="fixed inset-0 bg-black" />;
    if (!user) {
        return (
            <div className="mx-auto max-w-md p-6">
                <h1 className="text-2xl font-black uppercase tracking-wide">LED screen</h1>
                <p className="mt-1 text-sm text-fog">Sign in to show a wave&apos;s cognitive colours.</p>
                <FieldSignIn what="the wave colours" />
            </div>
        );
    }

    let idle = "";
    if (!waves.length) idle = err || "No wave has colours yet. Generate them on the admin Waves screen.";
    else if (mode === "auto" && !wave)
        idle = todays.length ? "No more waves today" : "No waves scheduled today";

    return (
        <div className="fixed inset-0 flex select-none flex-col bg-black text-white">
            {/* The wall */}
            <div className="relative flex flex-1 flex-col items-center justify-center gap-[4vh] px-[2vw]">
                {/* Time of day, always on the wall. */}
                <p className="absolute right-[2vw] top-[2vh] text-[3vw] font-black tabular-nums text-neutral-300">{clock(now)}</p>
                {idle || !wave ? (
                    <p className="text-center text-[3vw] font-bold text-neutral-400">{idle}</p>
                ) : phase === "countdown" ? (
                    <p className="text-[38vh] font-black leading-none tabular-nums">{secs(left)}</p>
                ) : phase === "start" ? (
                    <p className="text-[24vh] font-black uppercase leading-none tracking-[0.08em]">Start</p>
                ) : (
                    <>
                        <p className="text-[4vw] font-black uppercase tracking-[0.12em]">
                            Wave {wave.label}
                            {wave.contestDate ? <span className="ml-[2vw] text-neutral-400">{wave.contestDate}</span> : null}
                        </p>
                        {phase === "colours" && !coloursHidden ? (
                            <>
                                <div className="grid w-full grid-cols-10 gap-[0.8vw]">
                                    {tiles.map((tile, i) => (
                                        <div
                                            key={i}
                                            className="flex aspect-[3/4] flex-col items-center justify-center rounded-[1vw]"
                                            style={{ background: tile.color, color: tile.textColor }}
                                        >
                                            <span className="text-[2.4vw] font-black opacity-70">{i + 1}</span>
                                            <span className="text-[1.6vw] font-black uppercase">{tile.label}</span>
                                        </div>
                                    ))}
                                </div>
                                <p className="text-[3vw] font-black tabular-nums text-neutral-300">{secs(left)}s</p>
                            </>
                        ) : (
                            <>
                                <p className="text-[6vw] font-black uppercase tracking-[0.1em] text-neutral-500">Get ready</p>
                                {phase === "ready" && (
                                    <p className="text-[10vw] font-black leading-none tabular-nums text-neutral-200">{secs(left)}</p>
                                )}
                            </>
                        )}
                    </>
                )}
            </div>

            {/* The operator's controls. H hides them for a clean wall. */}
            {controls && (
                <div className="flex flex-wrap items-center gap-3 border-t border-neutral-800 bg-neutral-950 px-4 py-3 text-sm">
                    <div className="flex overflow-hidden rounded-lg border border-neutral-700">
                        {(["auto", "manual"] as const).map((m) => (
                            <button
                                key={m}
                                onClick={() => switchMode(m)}
                                className={`px-3 py-2 font-bold uppercase ${mode === m ? "bg-red-700 text-white" : "text-neutral-400"}`}
                            >
                                {m === "auto" ? "Auto (wave time)" : "Manual"}
                            </button>
                        ))}
                    </div>

                    {mode === "auto" ? (
                        <>
                            <span className="text-neutral-300">
                                {today} · {todays.length} wave{todays.length === 1 ? "" : "s"} today
                                {live.wave && live.phase === "waiting"
                                    ? ` · Wave ${live.wave.label} sequence at ${clock(sequenceStart(live.wave.startsAt as number, timings))}`
                                    : ""}
                                {live.next ? ` · next Wave ${live.next.label}` : ""}
                            </span>
                            <button
                                onClick={hideAuto}
                                disabled={live.phase !== "colours" || coloursHidden}
                                className="rounded-lg bg-neutral-200 px-4 py-2 font-black uppercase text-black disabled:opacity-30"
                            >
                                Hide colours
                            </button>
                            {unscheduled.length > 0 && (
                                <span className="text-amber-400">
                                    {unscheduled.length} wave{unscheduled.length === 1 ? " has" : "s have"} no date/time — use Manual
                                </span>
                            )}
                        </>
                    ) : (
                        <>
                            <button onClick={() => step(-1)} className="rounded-lg border border-neutral-700 px-3 py-2 font-bold">
                                ← Prev
                            </button>
                            <select
                                value={manualWave?.waveKey ?? ""}
                                onChange={(e) => {
                                    stop();
                                    setIndex(Math.max(0, waves.findIndex((w) => w.waveKey === e.target.value)));
                                }}
                                className="rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2"
                            >
                                {waves.map((w) => (
                                    <option key={w.waveKey} value={w.waveKey}>
                                        Wave {w.label}
                                        {w.contestDate ? ` · ${w.contestDate}` : ""} · {w.participants} athletes
                                        {w.startsAt === null ? " · no date/time" : ""}
                                    </option>
                                ))}
                            </select>
                            <button onClick={() => step(1)} className="rounded-lg border border-neutral-700 px-3 py-2 font-bold">
                                Next →
                            </button>
                            <button
                                onClick={manualAt !== null ? stop : run}
                                disabled={!manualWave}
                                className={`rounded-lg px-5 py-2 font-black uppercase tracking-wide disabled:opacity-40 ${
                                    manualAt !== null ? "bg-neutral-200 text-black" : "bg-red-700 text-white"
                                }`}
                            >
                                {manualAt !== null ? "Stop" : "Start sequence"}
                            </button>
                        </>
                    )}

                    {(Object.keys(TIMING_CHOICES) as (keyof Timings)[]).map((key) => {
                        const value = timings[key];
                        const choices = TIMING_CHOICES[key].includes(value)
                            ? TIMING_CHOICES[key]
                            : [...TIMING_CHOICES[key], value].sort((a, b) => a - b);
                        return (
                            <label key={key} className="flex items-center gap-2 text-neutral-400">
                                {TIMING_LABELS[key]}
                                <select
                                    value={value}
                                    onChange={(e) => setTiming(key, Number(e.target.value))}
                                    className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-2 text-white"
                                >
                                    {choices.map((s) => (
                                        <option key={s} value={s}>
                                            {s ? `${s}s` : "off"}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        );
                    })}
                    <button onClick={fullscreen} className="rounded-lg border border-neutral-700 px-3 py-2 font-bold">
                        Full screen
                    </button>
                    <button onClick={() => void load()} className="rounded-lg border border-neutral-700 px-3 py-2">
                        Reload waves
                    </button>
                    <span className="ml-auto text-xs text-neutral-500">
                        {mode === "auto" ? "Space hide colours" : "← → wave · Space start/stop"} · F full screen · H hide controls
                    </span>
                </div>
            )}
        </div>
    );
}
