"use client";

/* Team or Individual, per category (migration 156).
 *
 * In a Team category one partner's kiosk entry is the team's: scored once and
 * written to RaceResult for both bibs. Partners are found the way the judge
 * app finds a doubles pair: the other athlete in the same category with the
 * same club. Each category starts on the automatic rule (a doubles contest is
 * a team) and can be switched either way. */

export type RecallCategory = {
    key: string;
    name: string;
    athletes: number;
    auto: "team" | "individual";
    override: "team" | "individual" | null;
    mode: "team" | "individual";
    pairs: number;
    unpaired: number;
};

export type RecallCategories = { available: boolean; list: RecallCategory[]; error: string };

export default function RecallCategoriesPanel({
    categories,
    busy,
    canManage,
    onChoose,
}: {
    categories: RecallCategories;
    busy: boolean;
    canManage: boolean;
    onChoose: (category: RecallCategory, mode: "team" | "individual" | "auto") => void;
}) {
    return (
        <div className="mt-4 rounded-2xl border border-smoke bg-coal p-4">
            <p className="text-xs font-bold uppercase tracking-widest text-fog">Categories</p>
            <p className="mt-2 text-sm">
                In a <b>Team</b> category, one partner enters the colours for both. The score is written to RaceResult
                for both bibs, and the other partner can&apos;t enter again. Partners are the two athletes in the
                category with the same club.
            </p>

            {!categories.available && (
                <p className="mt-3 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
                    <b>This database is missing migration 156.</b> Apply{" "}
                    <code>backend/sql/156_hyfit_v2_recall_team_categories.sql</code> to choose team categories. Until
                    then every athlete enters for themselves.
                </p>
            )}
            {categories.error && <p className="mt-3 text-sm text-warn">{categories.error}</p>}

            {categories.list.length > 0 && (
                <div className="mt-3 overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead>
                            <tr className="text-left text-[10px] uppercase tracking-widest text-fog">
                                <th className="px-3 py-2">Category</th>
                                <th className="px-3 py-2">Athletes</th>
                                <th className="px-3 py-2">Recall entered as</th>
                                <th className="px-3 py-2">Pairs</th>
                            </tr>
                        </thead>
                        <tbody>
                            {categories.list.map((c) => (
                                <tr key={c.key} className="border-t border-smoke">
                                    <td className="px-3 py-2 font-medium">{c.name}</td>
                                    <td className="px-3 py-2 font-mono">{c.athletes}</td>
                                    <td className="px-3 py-2">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {(["individual", "team"] as const).map((mode) => (
                                                <button
                                                    key={mode}
                                                    disabled={busy || !canManage || !categories.available || c.mode === mode}
                                                    onClick={() => onChoose(c, mode === c.auto ? "auto" : mode)}
                                                    className={`rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide disabled:cursor-default ${
                                                        c.mode === mode
                                                            ? "bg-hyred text-onfill"
                                                            : "border border-smoke text-fog hover:text-chalk"
                                                    }`}
                                                >
                                                    {mode === "team" ? "Team (pair)" : "Individual"}
                                                </button>
                                            ))}
                                            <span className="text-[11px] text-fog">
                                                {c.override ? "set by you" : "automatic"}
                                            </span>
                                        </div>
                                    </td>
                                    <td className="px-3 py-2 text-xs">
                                        {c.mode === "team" ? (
                                            <>
                                                {c.pairs} pairs
                                                {c.unpaired > 0 && (
                                                    <span className="ml-1 text-warn">
                                                        · {c.unpaired} without a partner (blank or shared club). They
                                                        are sent to Event Control at the kiosk.
                                                    </span>
                                                )}
                                            </>
                                        ) : (
                                            <span className="text-fog">—</span>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </div>
    );
}
