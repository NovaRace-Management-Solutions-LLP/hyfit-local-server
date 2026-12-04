"use client";

/* The device-configuration QR: what provisions a judge tablet for this event.
 *
 * A tablet is set up ONCE, by scanning this, and then only ever asks for a
 * staff ID and a PIN. Before this screen the code came out of
 * `hyfit_judge/tool/make_config_qr.py` — a Python script, run on a laptop with
 * segno installed, against a JSON file somebody hand-edited. That is a fine
 * tool for the person who wrote the app and a poor one at 6 am at a venue,
 * which is exactly when a tablet needs re-pointing.
 *
 * THE PAYLOAD MUST MATCH `parseDeviceConfig()` in the app
 * (`hyfit_judge/lib/models/device_config.dart`) and the validation in
 * `make_config_qr.py`. All three are the same contract:
 *
 *   { "v": 1, "apiBaseUrl": "…", "eventId": "…", "eventName": "…",
 *     "venue": "…", "label": "…", "stationCode": "…" }
 *
 * `apiBaseUrl` is the only required field, and it is the host WITHOUT the
 * `/api/hyfit-judge` prefix — the app appends that itself.
 *
 * WHY ASCII-ONLY. QR byte mode declares no charset unless an ECI header is
 * present, so a decoder guesses between ISO-8859-1 and UTF-8 and encoders
 * disagree about which they emit. A literal `·` in a venue name — and this
 * product uses them everywhere — can come back as mojibake on some scanners.
 * Escaping every non-ASCII character to `\uXXXX` keeps the symbol pure ASCII,
 * and Dart's `jsonDecode` turns the escape back into the right character. This
 * is the same choice `make_config_qr.py` documents at length; it is repeated
 * here because it is invisible and easy to "simplify" away.
 *
 * ERROR LEVEL Q (25%) for the same reason the script uses it: these get
 * printed, taped to a table and scuffed by a lanyard for two days.
 */

import { useMemo, useState } from "react";
import { QrCode, byteLength, fitsInQr } from "../../../../../tools/qr-code";

export type ConfigEvent = {
    id: string;
    name: string;
    venue?: string | null;
};

/** The app reads v1. Bump only alongside `DeviceConfig.schemaVersion`. */
const SCHEMA_VERSION = 1;

/* Escapes every non-ASCII character, and nothing else. `JSON.stringify` emits
   UTF-8 for them, so the escaping is done here rather than relied on. */
export function asciiJson(value: unknown): string {
    return JSON.stringify(value).replace(/[\u0080-\uffff]/g, (char) =>
        `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
}

/* The app appends `/api/hyfit-judge` itself, so a base URL that already ends in
   it would produce `/api/hyfit-judge/api/hyfit-judge/...` and 404 on every
   call. Stripped rather than rejected: pasting the API root is the obvious
   mistake, and silently correcting the obvious mistake is better than a red
   box that makes an operator guess. Trailing slashes go for the same reason. */
export function normaliseBaseUrl(raw: string): string {
    let url = raw.trim().replace(/\/+$/, "");
    if (url.toLowerCase().endsWith("/api/hyfit-judge")) {
        url = url.slice(0, -"/api/hyfit-judge".length);
    }
    return url.replace(/\/+$/, "");
}

/** Why this address will not work from a tablet, if it will not. */
export function baseUrlProblem(url: string): string {
    if (!url) return "A server address is required.";
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return "That is not a valid address. It must start with http:// or https://.";
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "The address must start with http:// or https://.";
    }
    if (!parsed.hostname) return "The address has no host.";
    /* THE MISTAKE THIS SCREEN EXISTS TO CATCH. At a venue the console is very
       often open on the same laptop that runs the server, where the address bar
       says localhost — and a tablet scanning `http://localhost:3000` looks for a
       server on ITSELF and finds nothing. The symptom is every tablet failing to
       sign in with a network error, half an hour before the first wave. */
    if (["localhost", "127.0.0.1", "::1", "0.0.0.0"].includes(parsed.hostname)) {
        return `Tablets cannot reach ${parsed.hostname} — that address means "this device" on whatever scans it. Use this machine's address on the venue network, e.g. http://192.168.1.20:${parsed.port || "3000"}.`;
    }
    return "";
}

export default function DeviceConfigQr({ event }: { event: ConfigEvent }) {
    /* Defaults to the origin the console is being served from, which in both
       deployments is the server the tablets should talk to: at a venue this
       page IS the venue server, and on prod it is prod. Editable because the
       one case that breaks is the common one — an operator on the server's own
       laptop, seeing localhost. */
    const [baseUrl, setBaseUrl] = useState(() =>
        typeof window === "undefined" ? "" : window.location.origin,
    );
    const [label, setLabel] = useState("");
    const [stationCode, setStationCode] = useState("");
    const [copied, setCopied] = useState(false);

    const normalised = useMemo(() => normaliseBaseUrl(baseUrl), [baseUrl]);
    const problem = useMemo(() => baseUrlProblem(normalised), [normalised]);

    /* Empty optional fields are omitted rather than sent as "". The app treats
       them the same, but a symbol is a fixed budget and every byte spent on
       `"stationCode":""` is a byte of error correction not spent on the venue
       name. */
    const payload = useMemo(
        () =>
            asciiJson({
                v: SCHEMA_VERSION,
                apiBaseUrl: normalised,
                eventId: event.id,
                eventName: event.name,
                ...(event.venue?.trim() ? { venue: event.venue.trim() } : {}),
                ...(label.trim() ? { label: label.trim() } : {}),
                ...(stationCode.trim() ? { stationCode: stationCode.trim() } : {}),
            }),
        [normalised, event.id, event.name, event.venue, label, stationCode],
    );

    const bytes = byteLength(payload);
    // Checked before the code is mounted: over capacity, qrcode.react throws
    // mid-render, and in a client component that takes the whole page down.
    const fits = fitsInQr(payload, "Q");

    const fileName = useMemo(() => {
        const slug = (text: string) =>
            text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
        return [
            "hyfit-device-config",
            slug(event.name) || "event",
            label.trim() ? slug(label) : "",
        ]
            .filter(Boolean)
            .join("-");
    }, [event.name, label]);

    const copy = async () => {
        try {
            await navigator.clipboard.writeText(payload);
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // A browser that refuses clipboard access is not worth an error
            // banner — the payload is on screen and selectable.
        }
    };

    const field =
        "w-full rounded-lg border border-smoke bg-ink px-3 py-2 text-sm outline-none focus:border-hyred";
    const caption = "block text-[10px] font-bold uppercase tracking-widest text-fog";

    return (
        <div className="rounded-xl border border-smoke bg-coal p-5">
            <h2 className="text-sm font-bold uppercase tracking-wide">App setup code</h2>
            <p className="mt-1 text-xs text-fog">
                Scan this from the HYFIT Judge or Check-in app to point a tablet at this server and this event. A
                device is set up once and then only asks for a staff ID and PIN.
            </p>

            <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,1fr)_auto]">
                <div className="space-y-3">
                    <div>
                        <label className={caption} htmlFor="cfg-base">
                            Server address
                        </label>
                        <input
                            id="cfg-base"
                            value={baseUrl}
                            onChange={(e) => setBaseUrl(e.target.value)}
                            className={`${field} mt-1 font-mono`}
                            placeholder="http://192.168.1.20:3000"
                            spellCheck={false}
                        />
                        {problem ? (
                            <p className="mt-1 text-xs text-warn">{problem}</p>
                        ) : (
                            <p className="mt-1 text-[11px] text-fog">
                                Without <span className="font-mono">/api/hyfit-judge</span> — the app adds that
                                itself.
                            </p>
                        )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                            <label className={caption} htmlFor="cfg-label">
                                Device label (optional)
                            </label>
                            <input
                                id="cfg-label"
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                className={`${field} mt-1`}
                                placeholder="Day 1 · Judge 3"
                            />
                        </div>
                        <div>
                            <label className={caption} htmlFor="cfg-station">
                                Check-in station (optional)
                            </label>
                            <input
                                id="cfg-station"
                                value={stationCode}
                                onChange={(e) => setStationCode(e.target.value)}
                                className={`${field} mt-1 font-mono`}
                                placeholder="S1-03"
                            />
                            <p className="mt-1 text-[11px] text-fog">
                                Only for a check-in counter tablet. Leave blank for a judge.
                            </p>
                        </div>
                    </div>

                    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
                        <dt className="text-fog">Event</dt>
                        <dd className="truncate text-chalk">{event.name}</dd>
                        <dt className="text-fog">Event ID</dt>
                        <dd className="truncate font-mono text-chalk">{event.id}</dd>
                        {event.venue?.trim() && (
                            <>
                                <dt className="text-fog">Venue</dt>
                                <dd className="truncate text-chalk">{event.venue}</dd>
                            </>
                        )}
                        <dt className="text-fog">Payload</dt>
                        <dd className={fits ? "text-chalk" : "text-bad"}>
                            {bytes} bytes{fits ? "" : " — too large to encode"}
                        </dd>
                    </dl>

                    <div className="flex flex-wrap items-center gap-2">
                        <button
                            type="button"
                            onClick={copy}
                            className="rounded-lg border border-smoke px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-fog hover:text-chalk"
                        >
                            {copied ? "Copied" : "Copy JSON"}
                        </button>
                        <span className="text-[11px] text-fog">
                            The same payload the app&apos;s Paste configuration box accepts.
                        </span>
                    </div>
                </div>

                <div className="flex justify-center lg:justify-end">
                    {!fits ? (
                        <p className="max-w-xs text-xs text-bad">
                            This configuration is too long for one QR code. Shorten the device label, or the event
                            name.
                        </p>
                    ) : (
                        <QrCode
                            value={payload}
                            level="Q"
                            size={232}
                            downloadName={fileName}
                            caption={
                                problem
                                    ? "This code will not work from a tablet until the address is fixed."
                                    : "Judge app → Set up device → Scan"
                            }
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
