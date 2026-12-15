import { type ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { ApiError, type Francs, type School, type SignatureMethod, type StaffList, api, formatDate, formatFrancs, message, monthLabel, shiftMonth, thisMonth } from "./api.ts";
import { CurrencyContext, Icon, type PageProps, useToast } from "./ui.tsx";

interface Head { currency: string; signatory: string; footer: string; startMonth: number }
export interface Sums extends Francs<"gross" | "deductions" | "net"> { payments: number; gross: number; deductions: number; net: number }
interface MonthLine { staffId: string; staffNo: string; fullName: string; jobTitle: string; department: string; gross: number; advance: number; otherDeduction: number; schoolFeeDeduction: number; deductions: number; net: number; note: string; paidAt: string | null; signatureMethod: SignatureMethod; unbalanced: boolean; cdfRate: number | null }
interface DeptTotal extends Francs<"gross" | "deductions" | "net" | "netPaid" | "netRemaining"> { department: string; staff: number; paid: number; gross: number; deductions: number; net: number; netPaid: number; netRemaining: number }
interface MonthReport extends Head { month: string; closedAt: string | null; lines: MonthLine[]; departments: DeptTotal[]; total: DeptTotal }
interface YearReport extends Head { year: number; months: (Sums & { month: string })[]; total: Sums; staff: { id: string; staffNo: string; fullName: string; department: string; net: Record<string, { net: number; netCdf: number | null }>; total: Sums }[] }
interface PersonReport extends Head { year: number; staffNo: string; fullName: string; jobTitle: string; department: string; total: Sums; payments: { month: string; gross: number; deductions: number; net: number; note: string; paidAt: string; signatureMethod: SignatureMethod; unbalanced: boolean; cdfRate: number | null }[] }

const amount = (n: number) => n.toLocaleString("fr-FR", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 });
/** Like <Money>, without the symbol on the main amount: the report says its currency once. solo: no second line. */
export function Amount({ n, rate, cdf, solo }: { n: number; rate?: number | null; cdf?: number | null; solo?: boolean }) {
  const c = useContext(CurrencyContext), francs = cdf !== undefined ? cdf ?? (n === 0 && c.cdfRate !== null ? 0 : null) : rate == null ? null : Math.round((Math.round(n * 100) * rate) / 100);
  if (francs === null) return <>{amount(n)}</>;
  const [main, other] = c.cdfFirst ? [amount(francs), `${amount(n)} $`] : [amount(n), formatFrancs(francs)];
  return solo ? <>{main}</> : <span className="money dual"><span>{main}</span><small>{other}</small></span>;
}
const day = (v: string) => new Date(v).toLocaleDateString("fr-FR");
export const short = (m: string) => new Date(`${m}-15T12:00`).toLocaleDateString("fr-FR", { month: "short" });
export const yearLabel = (y: number, start: number) => (start === 1 ? String(y) : `${y}-${y + 1}`);
const signed = (s: SignatureMethod) => (!s ? "Non signé" : s === "reused" ? "Signature réutilisée" : "Signé");
const NOTE = "* Brut moins retenues ne correspond pas au net. Montants repris tels quels de l’ancien système.";

/** Opens directly in Excel set to French: semicolons, decimal commas, accents. Text can never be run as a formula. */
function downloadCsv(name: string, rows: (string | number)[][]) {
  const cell = (v: string | number) => (typeof v === "number" ? String(v).replace(".", ",") : `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`);
  const url = URL.createObjectURL(new Blob([`﻿${rows.map((r) => r.map(cell).join(";")).join("\r\n")}\r\n`], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Sheet({ school, head, title, sub, landscape, children }: { school: School; head: Head; title: string; sub: string; landscape?: boolean; children: ReactNode }) {
  return <article className={`card sheet${landscape ? " landscape" : ""}`}>
    <header>{school.logo && <img src={school.logo} alt="" />}<div><strong>{school.name}</strong><span>{school.location}</span></div><div className="sheet-title"><h2>{title}</h2><span>{sub}</span></div></header>
    {children}
    <footer><p>Montants en {school.cdfFirst ? "CDF" : head.currency}. {school.cdfRate !== null && `${school.cdfFirst ? "Dollars" : "Francs"} en gris. Taux du jour de chaque paiement ; à défaut, taux actuel : 1 $ = ${formatFrancs(school.cdfRate)}. `}Établi le {formatDate(new Date().toISOString())}.{head.footer && <><br />{head.footer}</>}</p><div>{head.signatory}</div></footer>
  </article>;
}

function MonthSheet({ r, school }: { r: MonthReport; school: School }) {
  const t = r.total;
  return <Sheet school={school} head={r} title={`Paie de ${monthLabel(r.month).toLowerCase()}`} sub={`${t.paid} payés sur ${t.staff}${r.closedAt ? " · mois clôturé" : ""}`}>
    <div className="tablewrap"><table className="rep"><thead><tr><th>Département</th><th className="num">Employés</th><th className="num">Payés</th><th className="num">Brut</th><th className="num">Retenues</th><th className="num">Net</th><th className="num">Net payé</th><th className="num">Reste à payer</th></tr></thead>
      <tbody>{r.departments.map((d) => <tr key={d.department}><td>{d.department}</td><td className="num">{d.staff}</td><td className="num">{d.paid}</td><td className="num"><Amount n={d.gross} cdf={d.grossCdf} /></td><td className="num"><Amount n={d.deductions} cdf={d.deductionsCdf} /></td><td className="num"><Amount n={d.net} cdf={d.netCdf} /></td><td className="num"><Amount n={d.netPaid} cdf={d.netPaidCdf} /></td><td className="num"><Amount n={d.netRemaining} cdf={d.netRemainingCdf} /></td></tr>)}</tbody>
      <tfoot><tr><td>Total</td><td className="num">{t.staff}</td><td className="num">{t.paid}</td><td className="num"><Amount n={t.gross} cdf={t.grossCdf} /></td><td className="num"><Amount n={t.deductions} cdf={t.deductionsCdf} /></td><td className="num"><Amount n={t.net} cdf={t.netCdf} /></td><td className="num"><Amount n={t.netPaid} cdf={t.netPaidCdf} /></td><td className="num"><Amount n={t.netRemaining} cdf={t.netRemainingCdf} /></td></tr></tfoot></table></div>
    <div className="tablewrap"><table className="rep"><thead><tr><th>Matricule</th><th>Employé</th><th className="num">Brut</th><th className="num">Retenues</th><th className="num">Net</th><th>Paiement</th><th>Signature</th></tr></thead>
      {r.departments.map((d) => <tbody key={d.department}><tr className="group"><th colSpan={7} scope="rowgroup">{d.department}</th></tr>
        {r.lines.filter((l) => l.department === d.department).map((l) => <tr key={l.staffId}><td>{l.staffNo}</td><td>{l.fullName}</td><td className="num"><Amount n={l.gross} rate={l.cdfRate} solo /></td><td className="num"><Amount n={l.deductions} rate={l.cdfRate} solo /></td><td className="num"><Amount n={l.net} rate={l.cdfRate} />{l.unbalanced && " *"}</td><td>{l.paidAt ? day(l.paidAt) : "Non payé"}</td><td>{l.paidAt ? signed(l.signatureMethod) : ""}</td></tr>)}</tbody>)}</table></div>
    {r.lines.some((l) => l.unbalanced) && <p className="muted small">{NOTE}</p>}
  </Sheet>;
}

function YearSheet({ r, school, onPerson }: { r: YearReport; school: School; onPerson: (id: string) => void }) {
  return <Sheet school={school} head={r} landscape title={`Journal de paie ${yearLabel(r.year, r.startMonth)}`} sub={`Net payé, ${r.staff.length} employés, ${r.total.payments} paiements`}>
    <div className="tablewrap"><table className="rep ledger"><thead><tr><th>Matricule</th><th>Employé</th>{r.months.map((m) => <th key={m.month} className="num" title={monthLabel(m.month)}>{short(m.month)}</th>)}<th className="num">Total</th></tr></thead>
      <tbody>{r.staff.map((s) => <tr key={s.id}><td>{s.staffNo}</td><td><button type="button" className="name" onClick={() => onPerson(s.id)}>{s.fullName}</button></td>{r.months.map((m) => <td key={m.month} className="num">{s.net[m.month] ? <Amount n={s.net[m.month]!.net} cdf={s.net[m.month]!.netCdf} solo /> : "—"}</td>)}<td className="num net"><Amount n={s.total.net} cdf={s.total.netCdf} /></td></tr>)}</tbody>
      <tfoot>{([["Brut", "gross"], ["Retenues", "deductions"], ["Net payé", "net"]] as const).map(([label, k]) => <tr key={k}><td colSpan={2}>{label}</td>{r.months.map((m) => <td key={m.month} className="num"><Amount n={m[k]} cdf={m[`${k}Cdf`]} solo /></td>)}<td className="num"><Amount n={r.total[k]} cdf={r.total[`${k}Cdf`]} /></td></tr>)}</tfoot></table></div>
    <p className="muted small">Seuls les mois avec au moins un paiement apparaissent. « — » : aucun paiement enregistré.</p>
  </Sheet>;
}

function PersonSheet({ r, school }: { r: PersonReport; school: School }) {
  return <Sheet school={school} head={r} title={`Paiements ${yearLabel(r.year, r.startMonth)}`} sub={r.fullName}>
    <p className="person"><strong>{r.fullName}</strong><br />{[r.staffNo, r.jobTitle, r.department].filter(Boolean).join(" · ")}</p>
    {r.payments.length ? <div className="tablewrap"><table className="rep"><thead><tr><th>Mois</th><th className="num">Brut</th><th className="num">Retenues</th><th className="num">Net payé</th><th>Payé le</th><th>Signature</th><th>Note</th></tr></thead>
      <tbody>{r.payments.map((p) => <tr key={p.month}><td>{monthLabel(p.month)}</td><td className="num"><Amount n={p.gross} rate={p.cdfRate} solo /></td><td className="num"><Amount n={p.deductions} rate={p.cdfRate} solo /></td><td className="num"><Amount n={p.net} rate={p.cdfRate} />{p.unbalanced && " *"}</td><td>{day(p.paidAt)}</td><td>{signed(p.signatureMethod)}</td><td>{p.note}</td></tr>)}</tbody>
      <tfoot><tr><td>Total ({r.total.payments})</td><td className="num"><Amount n={r.total.gross} cdf={r.total.grossCdf} /></td><td className="num"><Amount n={r.total.deductions} cdf={r.total.deductionsCdf} /></td><td className="num"><Amount n={r.total.net} cdf={r.total.netCdf} /></td><td colSpan={3} /></tr></tfoot></table></div>
      : <p className="muted">Aucun paiement pour cette année scolaire.</p>}
    {r.payments.some((p) => p.unbalanced) && <p className="muted small">{NOTE}</p>}
  </Sheet>;
}

/** Amounts stay in the currency of the salaries; francs are added as extra columns when they are in use. */
const extra = (on: boolean) => (...cells: (string | number)[]) => (on ? cells : []);
function exportMonth(r: MonthReport) {
  const fx = extra(r.total.netCdf !== null);
  downloadCsv(`paie-${r.month}.csv`, [["Matricule", "Employé", "Poste", "Département", "Brut", "Avance", "Autre retenue", "Scolarité", "Total retenues", "Net", "Payé le", "Signature", "Note", ...fx("Taux", "Net en CDF")],
    ...r.lines.map((l) => [l.staffNo, l.fullName, l.jobTitle, l.department, l.gross, l.advance, l.otherDeduction, l.schoolFeeDeduction, l.deductions, l.net, l.paidAt ? day(l.paidAt) : "", l.paidAt ? signed(l.signatureMethod) : "Non payé", l.note, ...fx(l.cdfRate ?? "", l.cdfRate === null ? "" : Math.round((Math.round(l.net * 100) * l.cdfRate) / 100))]),
    ["Total", "", "", "", r.total.gross, "", "", "", r.total.deductions, r.total.net, "", "", "", ...fx("", r.total.netCdf ?? "")]]);
}
function exportYear(r: YearReport) {
  const fx = extra(r.total.netCdf !== null);
  downloadCsv(`journal-paie-${yearLabel(r.year, r.startMonth)}.csv`, [["Matricule", "Employé", "Département", ...r.months.map((m) => monthLabel(m.month)), "Brut", "Retenues", "Net payé", ...fx("Net payé en CDF")],
    ...r.staff.map((s) => [s.staffNo, s.fullName, s.department, ...r.months.map((m) => s.net[m.month]?.net ?? ""), s.total.gross, s.total.deductions, s.total.net, ...fx(s.total.netCdf ?? "")]),
    ["Total", "", "", ...r.months.map((m) => m.net), r.total.gross, r.total.deductions, r.total.net, ...fx(r.total.netCdf ?? "")]]);
}
function exportPerson(r: PersonReport) {
  const fx = extra(r.total.netCdf !== null);
  downloadCsv(`paiements-${r.staffNo}-${yearLabel(r.year, r.startMonth)}.csv`, [["Mois", "Brut", "Retenues", "Net payé", "Payé le", "Signature", "Note", ...fx("Taux", "Net payé en CDF")],
    ...r.payments.map((p) => [monthLabel(p.month), p.gross, p.deductions, p.net, day(p.paidAt), signed(p.signatureMethod), p.note, ...fx(p.cdfRate ?? "", p.cdfRate === null ? "" : Math.round((Math.round(p.net * 100) * p.cdfRate) / 100))]), ["Total", r.total.gross, r.total.deductions, r.total.net, "", "", "", ...fx("", r.total.netCdf ?? "")]]);
}

type Kind = "month" | "year" | "person";
type Report = { key: string } & ({ kind: "month"; r: MonthReport } | { kind: "year"; r: YearReport } | { kind: "person"; r: PersonReport });

export function RapportsPage({ school, onSignedOut }: PageProps) {
  const [kind, setKind] = useState<Kind>("month");
  const [month, setMonth] = useState<string | null>(null);
  const [years, setYears] = useState<number[]>([]);
  const [year, setYear] = useState<number | null>(null);
  const [people, setPeople] = useState<StaffList["staff"]>([]);
  const [person, setPerson] = useState("");
  const [startMonth, setStartMonth] = useState(9);
  const [report, setReport] = useState<Report | null>(null);
  const [ready, setReady] = useState(false);
  const [toast, show] = useToast();
  const fail = useCallback((e: unknown) => { if (e instanceof ApiError && e.status === 401) onSignedOut(); else show(message(e), true); }, [onSignedOut, show]);

  useEffect(() => {
    Promise.all([api<{ month: string }>("/payroll/latest"), api<number[]>("/reports/years"), api<StaffList>("/staff")]).then(([latest, ys, list]) => {
      setMonth(latest.month); setYears(ys); setPeople(list.staff); setReady(true);
      const now = Number(thisMonth().slice(0, 4));
      setYear(ys.find((y) => y <= now) ?? ys[0] ?? null);
    }).catch(fail);
  }, [fail]);

  const path = kind === "month" ? month && `/reports/month/${month}` : kind === "year" ? year && `/reports/year/${year}` : year && person && `/reports/year/${year}/${person}`;
  useEffect(() => {
    if (!path) return;
    let current = true; // ignore an answer that arrives after another choice
    api<never>(path).then((r) => { if (current) { setReport({ key: path, kind, r } as Report); setStartMonth((r as Head).startMonth); } }).catch((e) => { if (current) fail(e); });
    return () => { current = false; };
  }, [path, kind, fail]);

  if (!ready || !month) return <><p className="muted" role="status">Chargement…</p>{toast}</>;
  const shown = report?.key === path ? report : null;
  const empty = !shown || (shown.kind === "month" ? !shown.r.lines.length : shown.kind === "year" ? !shown.r.staff.length : !shown.r.payments.length);
  const save = () => { if (shown?.kind === "month") exportMonth(shown.r); else if (shown?.kind === "year") exportYear(shown.r); else if (shown?.kind === "person") exportPerson(shown.r); };
  return <>
    <div className="filters">
      <div className="segmented" role="group" aria-label="Rapport">{([["month", "Mois"], ["year", "Année scolaire"], ["person", "Employé"]] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}>{label}</button>)}</div>
      {kind === "month" ? <div className="month"><button type="button" className="tb-icon-button" aria-label="Mois précédent" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" /></button><h2 aria-live="polite">{monthLabel(month)}</h2><button type="button" className="tb-icon-button" aria-label="Mois suivant" onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" /></button></div>
        : years.length > 0 && <select aria-label="Année scolaire" value={year ?? ""} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{yearLabel(y, startMonth)}</option>)}</select>}
      {kind === "person" && <select aria-label="Employé" value={person} onChange={(e) => setPerson(e.target.value)}><option value="" disabled>Choisir un employé…</option>{people.map((p) => <option key={p.id} value={p.id}>{p.fullName} ({p.staffNo})</option>)}</select>}
      <span className="spacer" />
      <button type="button" disabled={empty} onClick={save}>Exporter (Excel)</button>
      <button type="button" className="primary" disabled={empty} onClick={() => window.print()}>Imprimer</button>
    </div>
    {shown?.kind === "month" && (empty ? <p className="card blank">Aucune paie pour ce mois.</p> : <MonthSheet r={shown.r} school={school} />)}
    {shown?.kind === "year" && (empty ? <p className="card blank">Aucun paiement pour cette année scolaire.</p> : <YearSheet r={shown.r} school={school} onPerson={(id) => { setPerson(id); setKind("person"); }} />)}
    {shown?.kind === "person" && <PersonSheet r={shown.r} school={school} />}
    {!shown && <p className="card blank">{path ? "Chargement…" : years.length ? "Choisissez un employé." : "Aucun paiement enregistré pour le moment."}</p>}
    {toast}
  </>;
}
