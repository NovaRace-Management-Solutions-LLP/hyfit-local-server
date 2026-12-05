"use client";

/* The start-line LED screen: one wave's cognitive colours, full screen, in a
 * single row of ten.
 *
 * Run on the laptop wired to the LED wall, signed in to the admin console.
 *
 * AUTO (the default) runs on the wave times. A wave's start is its wave time
 * (the start list's Wave, e.g. "09:00" / "9:00 AM") on its ContestDate
 * ("05.12.2026" / "2026-12-05"), read on this laptop's clock. Only today's
 * waves are scheduled, so on a two-day event Sunday's 09:00 wave never comes
 * up on Saturday. The wall shows the next wave and "Get ready"; a countdown
 * appears only in the last 30 seconds before its wave time. At the wave time its colours appear on their own and hide after the
 * auto-hide time (or stay until the next wave starts, if auto-hide is off).
 * A wave with no recognisable time or date can't be scheduled: show it from
 * MANUAL.
 *
 * MANUAL is the operator's override: pick any wave, press Show.
 *
 * Keyboard, for a clicker or a keyboard at the desk:
 *   ← / →   previous / next wave (manual)    Space   show / hide
 *   F       full screen                      H       hide the controls
 *
 * The colours are the wave's from the admin Waves screen (migration 152). The
 * athletes recall them after the race at the finish kiosk (the HYFIT Recall
 * app, migration 154).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

const TIMER_CHOICES = [0, 10, 15, 20, 30, 45, 60, 90, 120];
const DEFAULT_TIMER = 30;
/** Auto: the "Get ready" countdown appears only this many seconds before a wave time. */
const COUNTDOWN_SECONDS = 30;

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

const countdown = (ms: number) => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(sec).padStart(2, "0");
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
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
    const [timer, setTimer] = useState(DEFAULT_TIMER);
    const [controls, setControls] = useState(true);
    const [now, setNow] = useState(() => Date.now());

    // Manual mode
    const [index, setIndex] = useState(0);
    const [showing, setShowing] = useState(false);
    const [remaining, setRemaining] = useState(0);
    const hideAt = useRef<number | null>(null);

    // Auto mode: waves the operator hid early, so they don't come back.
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

    // The schedule clock.
    useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), 250);
        return () => window.clearInterval(id);
    }, []);

    // ---- Auto: what the schedule says is on the wall right now ----------
    const today = localDay(now);
    const todays = useMemo(
        () => waves.filter((w) => w.startsAt !== null && localDay(w.startsAt) === today),
        [waves, today],
    );
    const unscheduled = useMemo(() => waves.filter((w) => w.startsAt === null), [waves]);

    const live = useMemo(() => {
        // The latest of today's waves that has started.
        let current: Timed | null = null;
        let next: Timed | null = null;
        for (const w of todays) {
            if ((w.startsAt as number) <= now) current = w;
            else {
                next = w;
                break;
            }
        }
        if (current && !dismissed.has(current.waveKey)) {
            const start = current.startsAt as number;
            const end = timer > 0 ? start + timer * 1000 : next ? (next.startsAt as number) : Infinity;
            if (now < end) {
                return { wave: current, showing: true, left: end === Infinity ? 0 : end - now, next };
            }
        }
        return { wave: next, showing: false, left: next ? (next.startsAt as number) - now : 0, next };
    }, [todays, now, timer, dismissed]);

    const autoShowing = mode === "auto" && live.showing;

    // Pick up a wave reset or newly generated colours without a reload, but
    // never while colours are on the wall.
    useEffect(() => {
        if (!user || showing || autoShowing) return;
        const id = window.setInterval(() => void load(), 30000);
        return () => window.clearInterval(id);
    }, [user, showing, autoShowing, load]);

    // ---- Manual ---------------------------------------------------------
    const manualWave = waves[Math.min(index, Math.max(0, waves.length - 1))];

    const hide = useCallback(() => {
        setShowing(false);
        hideAt.current = null;
        setRemaining(0);
    }, []);

    const show = useCallback(() => {
        if (!manualWave) return;
        setShowing(true);
        if (timer > 0) {
            hideAt.current = Date.now() + timer * 1000;
            setRemaining(timer);
        } else {
            hideAt.current = null;
        }
    }, [manualWave, timer]);

    useEffect(() => {
        if (!showing || hideAt.current === null) return;
        const left = Math.ceil((hideAt.current - now) / 1000);
        if (left <= 0) hide();
        else setRemaining(left);
    }, [showing, now, hide]);

    const step = useCallback(
        (delta: number) => {
            if (!waves.length) return;
            hide();
            setIndex((i) => (i + delta + waves.length) % waves.length);
        },
        [waves.length, hide],
    );

    const switchMode = (next: "auto" | "manual") => {
        hide();
        setMode(next);
        if (next === "manual" && live.wave) {
            const i = waves.findIndex((w) => w.waveKey === live.wave?.waveKey);
            if (i >= 0) setIndex(i);
        }
    };

    const hideAuto = useCallback(() => {
        if (!live.showing || !live.wave) return;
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
                else if (showing) hide();
                else show();
            } else if (e.key === "f" || e.key === "F") fullscreen();
            else if (e.key === "h" || e.key === "H") setControls((c) => !c);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [mode, step, show, hide, hideAuto, showing, fullscreen]);

    // ---- What the wall shows --------------------------------------------
    const wave = mode === "auto" ? live.wave : manualWave;
    const onWall = mode === "auto" ? live.showing : showing;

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

    const secondsLeft = mode === "auto" ? Math.ceil(live.left / 1000) : remaining;

    return (
        <div className="fixed inset-0 flex select-none flex-col bg-black text-white">
            {/* The wall */}
            <div className="flex flex-1 flex-col items-center justify-center gap-[4vh] px-[2vw]">
                {idle || !wave ? (
                    <p className="text-center text-[3vw] font-bold text-neutral-400">{idle}</p>
                ) : (
                    <>
                        <p className="text-[4vw] font-black uppercase tracking-[0.12em]">
                            Wave {wave.label}
                            {wave.contestDate ? <span className="ml-[2vw] text-neutral-400">{wave.contestDate}</span> : null}
                        </p>
                        {onWall ? (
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
                        ) : (
                            <>
                                <p className="text-[6vw] font-black uppercase tracking-[0.1em] text-neutral-500">Get ready</p>
                                {/* The countdown only runs in the last COUNTDOWN_SECONDS before the wave time. */}
                                {mode === "auto" && live.left > 0 && live.left <= COUNTDOWN_SECONDS * 1000 && (
                                    <p className="text-[5vw] font-black tabular-nums text-neutral-300">{countdown(live.left)}</p>
                                )}
                            </>
                        )}
                        {onWall && secondsLeft > 0 && (
                            <p className="text-[3vw] font-black tabular-nums text-neutral-300">{secondsLeft}s</p>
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
                                {new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })} ·{" "}
                                {today} · {todays.length} wave{todays.length === 1 ? "" : "s"} today
                                {live.showing && live.next ? ` · next Wave ${live.next.label}` : ""}
                            </span>
                            <button
                                onClick={hideAuto}
                                disabled={!live.showing}
                                className="rounded-lg bg-neutral-200 px-4 py-2 font-black uppercase text-black disabled:opacity-30"
                            >
                                Hide now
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
                                    hide();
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
                                onClick={showing ? hide : show}
                                disabled={!manualWave}
                                className={`rounded-lg px-5 py-2 font-black uppercase tracking-wide disabled:opacity-40 ${
                                    showing ? "bg-neutral-200 text-black" : "bg-red-700 text-white"
                                }`}
                            >
                                {showing ? "Hide colours" : "Show colours"}
                            </button>
                        </>
                    )}

                    <label className="flex items-center gap-2 text-neutral-400">
                        Auto-hide
                        <select
                            value={timer}
                            onChange={(e) => setTimer(Number(e.target.value))}
                            className="rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-2 text-white"
                        >
                            {TIMER_CHOICES.map((s) => (
                                <option key={s} value={s}>
                                    {s ? `after ${s}s` : mode === "auto" ? "off (until next wave)" : "off"}
                                </option>
                            ))}
                        </select>
                    </label>
                    <button onClick={fullscreen} className="rounded-lg border border-neutral-700 px-3 py-2 font-bold">
                        Full screen
                    </button>
                    <button onClick={() => void load()} className="rounded-lg border border-neutral-700 px-3 py-2">
                        Reload waves
                    </button>
                    <span className="ml-auto text-xs text-neutral-500">
                        {mode === "auto" ? "Space hide now" : "← → wave · Space show/hide"} · F full screen · H hide controls
                    </span>
                </div>
            )}
        </div>
    );
}
