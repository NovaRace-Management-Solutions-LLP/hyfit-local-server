"use client";

/* The HYFIT Recall kiosk's setup code. A tablet scans it once and is then a
 * kiosk for this event, with no staff sign-in: the code carries the server, the
 * event and the event's kiosk key (migration 155).
 *
 * THE PAYLOAD MUST MATCH `KioskConfig.parse()` in the app
 * (`hyfit_recall/lib/kiosk_config.dart`):
 *
 *   { "v": 1, "app": "hyfit-recall", "apiBaseUrl": "…", "eventId": "…",
 *     "eventName": "…", "venue": "…", "kioskKey": "…" }
 *
 * `app` stops a judge tablet and a kiosk from accepting each other's code.
 * ASCII-only and error level Q, for the reasons in `sync/device-config-qr.tsx`.
 */

import { useMemo, useState } from "react";
import { QrCode, byteLength, fitsInQr } from "../../../../../tools/qr-code";
import { asciiJson, baseUrlProblem, normaliseBaseUrl } from "../sync/device-config-qr";

export type KioskInfo = {
    available: boolean;
    key: string | null;
    createdAt: string | null;
    lastUsedAt: string | null;
};

export type KioskEvent = { id: string; name: string; venue?: string | null };

const when = (iso: string | null) =>
    iso ? new Date(iso).toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "never";

export default function KioskSetupQr({
    event,
    kiosk,
    busy,
    canManage,
    onRotate,
}: {
    event: KioskEvent;
    kiosk: KioskInfo;
    busy: boolean;
    canManage: boolean;
    onRotate: () => void;
}) {
    // The console's own origin is the server the kiosk should talk to (venue
    // laptop at a venue, prod on prod); editable for the localhost case.
    const [baseUrl, setBaseUrl] = useState(() => (typeof window === "undefined" ? "" : window.location.origin));
    const [confirming, setConfirming] = useState(false);
    const normalised = useMemo(() => normaliseBaseUrl(baseUrl), [baseUrl]);
    const problem = useMemo(() => baseUrlProblem(normalised), [normalised]);

    const payload = useMemo(
        () =>
            kiosk.key
                ? asciiJson({
                      v: 1,
                      app: "hyfit-recall",
                      apiBaseUrl: normalised,
                      eventId: event.id,
                      eventName: event.name,
                      ...(event.venue?.trim() ? { venue: event.venue.trim() } : {}),
                      kioskKey: kiosk.key,
                  })
                : "",
        [kiosk.key, normalised, event.id, event.name, event.venue],
    );
    const fits = payload ? fitsInQr(payload, "Q") : false;
    const slug = event.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "event";

    const field = "w-full rounded-lg border border-smoke bg-ink px-3 py-2 text-sm outline-none focus:border-hyred";

    return (
        <div className="mt-4 rounded-2xl border border-smoke bg-coal p-4">
            <p className="text-xs font-bold uppercase tracking-widest text-fog">Kiosk setup code</p>
            <p className="mt-2 text-sm">
                Open the HYFIT Recall app on the finish tablet and scan this. No sign-in is needed. The tablet becomes
                a kiosk for <b>{event.name || "this event"}</b>.
            </p>

            {!kiosk.available ? (
                <p className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    <b>This database is missing migration 155.</b> Apply{" "}
                    <code>backend/sql/155_hyfit_v2_recall_kiosk_keys.sql</code>, then reload.
                </p>
            ) : !kiosk.key ? (
                canManage ? (
                    <button
                        disabled={busy}
                        onClick={onRotate}
                        className="mt-3 rounded-lg bg-hyred px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-onfill disabled:opacity-50"
                    >
                        Create kiosk setup code
                    </button>
                ) : (
                    <p className="mt-3 text-sm text-fog">
                        {kiosk.createdAt ? "A setup code exists. An event admin can show it." : "No setup code yet. An event admin can create one."}
                    </p>
                )
            ) : (
                <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto]">
                    <div className="space-y-3">
                        <div>
                            <label className="block text-[10px] font-bold uppercase tracking-widest text-fog" htmlFor="kiosk-base">
                                Server address
                            </label>
                            <input
                                id="kiosk-base"
                                value={baseUrl}
                                onChange={(e) => setBaseUrl(e.target.value)}
                                className={`${field} mt-1 font-mono`}
                                spellCheck={false}
                            />
                            {problem && <p className="mt-1 text-xs text-warn">{problem}</p>}
                        </div>
                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                            <dt className="text-fog">Created</dt>
                            <dd>{when(kiosk.createdAt)}</dd>
                            <dt className="text-fog">Last used by a kiosk</dt>
                            <dd>{when(kiosk.lastUsedAt)}</dd>
                            <dt className="text-fog">Payload</dt>
                            <dd className={fits ? "" : "text-bad"}>
                                {byteLength(payload)} bytes{fits ? "" : " — too large to encode"}
                            </dd>
                        </dl>
                        <p className="text-xs text-fog">
                            Anyone with this code can enter recall colours for this event. Lost a tablet, or the code
                            was photographed? Replace it: every kiosk set up with the old code stops until it scans the
                            new one.
                        </p>
                        {canManage &&
                            (confirming ? (
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm text-warn">Every kiosk will need to scan the new code.</span>
                                    <button
                                        disabled={busy}
                                        onClick={() => {
                                            setConfirming(false);
                                            onRotate();
                                        }}
                                        className="rounded-lg bg-bad px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-onfill disabled:opacity-50"
                                    >
                                        Replace code
                                    </button>
                                    <button
                                        onClick={() => setConfirming(false)}
                                        className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-fog"
                                    >
                                        Keep
                                    </button>
                                </div>
                            ) : (
                                <button
                                    onClick={() => setConfirming(true)}
                                    className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-fog hover:text-chalk"
                                >
                                    Replace code…
                                </button>
                            ))}
                    </div>
                    <div className="flex justify-center lg:justify-end">
                        {fits ? (
                            <QrCode
                                value={payload}
                                level="Q"
                                size={232}
                                downloadName={`hyfit-recall-kiosk-${slug}`}
                                caption={
                                    problem
                                        ? "This code will not work from a tablet until the address is fixed."
                                        : "HYFIT Recall → Scan setup code"
                                }
                            />
                        ) : (
                            <p className="max-w-xs text-xs text-bad">Too long for one QR code. Shorten the event name.</p>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
