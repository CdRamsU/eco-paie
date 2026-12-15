import { type CSSProperties, useContext, useEffect, useState } from "react";
import { ApiError, type Francs, api, message, monthLabel, shiftMonth, thisMonth } from "./api.ts";
import { Amount, type Sums, short, yearLabel } from "./rapports.tsx";
import { CurrencyContext, Money, type PageProps, useMoneyText } from "./ui.tsx";

type Part = "advance" | "schoolFee" | "other" | "unexplained";
type Stat = Sums & Record<Part, number> & Francs<Part> & { staff: number; signed: number };
interface Stats { year: number; startMonth: number; months: (Stat & { month: string })[]; departments: (Stat & { department: string })[]; total: Stat }

const PARTS: [Part, string][] = [["schoolFee", "Scolarité des enfants"], ["advance", "Avances"], ["other", "Autres retenues"], ["unexplained", "Sans détail (ancien système)"]];
const compact = (n: number) => n.toLocaleString("fr-FR", { notation: "compact", maximumFractionDigits: 1 });
const percent = (part: number, whole: number) => (whole ? part / whole : 0).toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 1 });
const plural = (n: number, word: string) => `${n.toLocaleString("fr-FR")} ${word}${n > 1 ? "s" : ""}`;
const height = (share: number) => ({ "--v": Math.max(0, share) }) as CSSProperties;
/** A round step that needs at most four lines. */
function scale(max: number) {
  const unit = 10 ** Math.floor(Math.log10(max / 4 || 1));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * unit).find((s) => s * 4 >= max)!;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

function Months({ s }: { s: Stats }) {
  const c = useContext(CurrencyContext), { both } = useMoneyText();
  const value = (m: Stat) => (c.cdfFirst ? m.netCdf ?? 0 : m.net);
  const first = `${s.year}-${String(s.startMonth).padStart(2, "0")}`;
  const slots = Array.from({ length: 12 }, (_, i) => { const month = shiftMonth(first, i); return { month, m: s.months.find((x) => x.month === month) }; });
  const ticks = scale(Math.max(...s.months.map(value), 1)), top = ticks.at(-1)!;
  return <section className="card stat-card">
    <h2>Net payé par mois <small>en {c.cdfFirst ? "CDF" : c.currency}</small></h2>
    <div className="columns">
      {ticks.map((t) => <span key={t} className="tick" style={height(t / top)} aria-hidden="true"><em>{compact(t)}</em></span>)}
      <ol>{slots.map(({ month, m }) => <li key={month}>
        {m ? <div className="slot" tabIndex={0} role="img" aria-label={`${monthLabel(month)} : ${both(m.net, { cdf: m.netCdf })}, ${plural(m.payments, "paiement")}`}>
          <span className="bar" style={height(value(m) / top)} />
          <span className="tip" aria-hidden="true"><b>{both(m.net, { cdf: m.netCdf })}</b>{monthLabel(month)}<br />{plural(m.payments, "paiement")}</span>
        </div> : <div className="slot" />}
        <span className="x" aria-hidden="true"><span>{short(month)}</span><span>{short(month)[0]!.toUpperCase()}</span></span>
      </li>)}</ol>
    </div>
    <details><summary>Voir les chiffres</summary><div className="tablewrap"><table className="rep"><thead><tr><th>Mois</th><th className="num">Paiements</th><th className="num">Brut</th><th className="num">Retenues</th><th className="num">Net payé</th></tr></thead>
      <tbody>{s.months.map((m) => <tr key={m.month}><td>{monthLabel(m.month)}</td><td className="num">{m.payments}</td><td className="num"><Amount n={m.gross} cdf={m.grossCdf} /></td><td className="num"><Amount n={m.deductions} cdf={m.deductionsCdf} /></td><td className="num"><Amount n={m.net} cdf={m.netCdf} /></td></tr>)}</tbody></table></div></details>
  </section>;
}

/** Horizontal bars with their amounts written beside them. */
function Bars({ rows }: { rows: { label: string; n: number; cdf: number | null; note: string }[] }) {
  const max = Math.max(...rows.map((r) => r.n), 1);
  return <ul className="hbars">{rows.map((r) => <li key={r.label}><span><b>{r.label}</b><small>{r.note}</small></span><Money n={r.n} cdf={r.cdf} /><i style={height(r.n / max)} /></li>)}</ul>;
}

export function StatistiquesPage({ onSignedOut }: PageProps) {
  const [years, setYears] = useState<number[] | null>(null);
  const [year, setYear] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    const fail = (e: unknown) => { if (!current) return; if (e instanceof ApiError && e.status === 401) onSignedOut(); else setError(message(e)); };
    setError("");
    if (year === null) api<number[]>("/reports/years").then((ys) => { if (!current) return; const now = Number(thisMonth().slice(0, 4)); setYears(ys); setYear(ys.find((y) => y <= now) ?? ys[0] ?? null); }).catch(fail);
    else api<Stats>(`/reports/stats/${year}`).then((s) => { if (current) setStats(s); }).catch(fail);
    return () => { current = false; };
  }, [year, onSignedOut]);

  if (error) return <p className="alert error" role="alert">{error}</p>;
  if (years && !years.length) return <p className="card blank">Les statistiques apparaîtront après le premier paiement.</p>;
  if (!years || !stats) return <p className="muted" role="status">Chargement…</p>;
  const t = stats.total, count = t.payments || 1;
  return <>
    <div className="filters"><select aria-label="Année scolaire" value={year ?? ""} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{yearLabel(y, stats.startMonth)}</option>)}</select>
      <span className="muted small">Paiements enregistrés seulement, sans les paiements annulés.</span></div>
    <div className={stats.year === year ? "stats" : "stats stale"}>
      <dl className="tiles">
        <div className="card"><dt>Net payé</dt><dd><Money n={t.net} cdf={t.netCdf} /></dd></div>
        <div className="card"><dt>Net moyen par paiement</dt><dd><Money n={t.net / count} cdf={t.netCdf === null ? null : t.netCdf / count} /></dd></div>
        <div className="card"><dt>Employés payés</dt><dd>{t.staff}<small>{plural(t.payments, "paiement")}</small></dd></div>
        <div className="card"><dt>Reçus signés</dt><dd>{percent(t.signed, t.payments)}<small>{t.signed} sur {t.payments}</small></dd></div>
      </dl>
      <Months s={stats} />
      <div className="pair">
        <section className="card stat-card"><h2>Net payé par département</h2>
          <Bars rows={stats.departments.map((d) => ({ label: d.department, n: d.net, cdf: d.netCdf, note: `${percent(d.net, t.net)} · ${plural(d.staff, "employé")}` }))} /></section>
        <section className="card stat-card"><h2>Retenues</h2>
          {t.deductions > 0 ? <><p className="muted small"><Total t={t} /></p>
            <Bars rows={PARTS.filter(([k]) => t[k] !== 0).sort(([a], [b]) => t[b] - t[a]).map(([k, label]) => ({ label, n: t[k], cdf: t[`${k}Cdf`], note: `${percent(t[k], t.deductions)} des retenues` }))} /></> : <p className="muted">Aucune retenue cette année.</p>}</section>
      </div>
    </div>
  </>;
}
function Total({ t }: { t: Stat }) {
  return <>{useMoneyText().both(t.deductions, { cdf: t.deductionsCdf })} au total, soit {percent(t.deductions, t.gross)} du brut.</>;
}
