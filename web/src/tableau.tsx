import { type CSSProperties, useEffect, useState } from "react";
import { ApiError, type Francs, api, formatDate, formatDateTime, message, monthLabel } from "./api.ts";
import { isOld } from "./sauvegardes.tsx";
import { Icon, Money, type PageProps, useMoneyText } from "./ui.tsx";

interface Progress extends Francs<"netRemaining"> { staff: number; paid: number; netRemaining: number }
interface MonthState extends Progress, Francs<"gross" | "deductions" | "net" | "netPaid"> { month: string; closed: boolean; unsigned: number; gross: number; deductions: number; net: number; netPaid: number }
interface Dashboard {
  current: MonthState; departments: (Progress & { department: string })[]; unfinished: MonthState[];
  recent: { id: string; fullName: string; month: string; net: number; paidAt: string; cdfRate: number | null }[];
  lastBackup?: string | null; external?: { drives: number; lastCopy: string | null }; // absent unless administrator
}
interface Task { key: string; href: string; title: string; note: string; warn?: boolean }

const count = (n: number, one: string, many: string) => `${n.toLocaleString("fr-FR")} ${n > 1 ? many : one}`;
const toPay = (n: number) => count(n, "employé à payer", "employés à payer");
const toSign = (n: number) => count(n, "reçu à signer", "reçus à signer");

/** Unpaid salaries first, then signatures and closings, each from the oldest month. */
function tasks(d: Dashboard, admin: boolean): Task[] {
  const list: Task[] = [];
  if (admin && isOld(d.lastBackup, 2))
    list.push({ key: "backup", href: "#/parametres/backups", title: "Faire une sauvegarde", note: d.lastBackup ? `La dernière date du ${formatDate(d.lastBackup)}.` : "Aucune sauvegarde pour le moment.", warn: true });
  if (admin && d.external && isOld(d.external.lastCopy, 3))
    list.push({ key: "drive", href: "#/parametres/backups", title: d.external.drives ? "Brancher le disque de sauvegarde" : "Protéger les données sur un disque externe", warn: true,
      note: d.external.drives ? `Dernière copie : ${d.external.lastCopy ? formatDate(d.external.lastCopy) : "aucune"}.` : "Elles ne sont que sur cet ordinateur." });
  for (const m of d.unfinished) {
    const left = m.staff - m.paid, parts = [left > 0 && toPay(left), m.unsigned > 0 && toSign(m.unsigned)].filter(Boolean);
    if (parts.length) list.push({ key: m.month, href: `#/paie/${m.month}`, title: monthLabel(m.month), note: parts.join(", "), warn: left > 0 });
    else if (admin) list.push({ key: m.month, href: `#/paie/${m.month}`, title: monthLabel(m.month), note: "Tout est payé. Mois à clôturer." });
  }
  return list.sort((a, b) => Number(b.warn ?? false) - Number(a.warn ?? false));
}

export function TableauPage({ me, onSignedOut }: PageProps) {
  const [d, setD] = useState<Dashboard | null>(null);
  const [error, setError] = useState("");
  const { both } = useMoneyText();
  useEffect(() => {
    let alive = true;
    const load = () => api<Dashboard>("/dashboard").then((x) => { if (alive) { setD(x); setError(""); } }).catch((e) => { if (!alive) return; if (e instanceof ApiError && e.status === 401) onSignedOut(); else setError(message(e)); });
    const back = () => { if (!document.hidden) void load(); };
    void load();
    document.addEventListener("visibilitychange", back);
    return () => { alive = false; document.removeEventListener("visibilitychange", back); };
  }, [onSignedOut]);

  if (error) return <p className="alert error" role="alert">{error}</p>;
  if (!d) return <p className="muted" role="status">Chargement…</p>;
  const c = d.current, left = c.staff - c.paid, canPay = me.role !== "lecteur", href = `#/paie/${c.month}`, todo = tasks(d, me.role === "admin");
  return <div className="stats">
    <section className="card stat-card now">
      <div className="card-top">
        <div><h2>{monthLabel(c.month)}</h2><p className="muted">{!c.staff ? "Aucun employé dans la paie de ce mois." : left ? `${toPay(left)} sur ${c.staff}` : c.closed ? "Mois payé et clôturé." : "Tout le monde est payé."}</p></div>
        {c.closed && <span className="pill"><Icon name="lock" />Clôturé</span>}
        {c.staff ? <a className={canPay && left && !c.closed ? "button primary" : "button"} href={href}>{canPay && left && !c.closed ? (c.paid ? "Continuer la paie" : "Commencer la paie") : "Voir la paie"}</a>
          : canPay && <a className="button primary" href="#/personnel">Ouvrir le personnel</a>}
      </div>
      {c.staff > 0 && <progress max={c.staff} value={c.paid} aria-label="Employés payés" />}
      {c.staff > 0 && <ul className="month-facts">
        <li>Déjà payé : <b>{both(c.netPaid, { cdf: c.netPaidCdf })}</b></li>
        <li>Reste à payer : <b>{both(c.netRemaining, { cdf: c.netRemainingCdf })}</b></li>
        {c.unsigned > 0 && <li><b>{toSign(c.unsigned)}</b></li>}
      </ul>}
    </section>

    {c.staff > 0 && <dl className="tiles kpis">
      <div className="card count"><dt>Paiements</dt><dd>{c.paid} / {c.staff}<small>Payés / employés</small></dd></div>
      <div className="card gross"><dt>Brut total</dt><dd><Money n={c.gross} cdf={c.grossCdf} /><small>Avant avances et retenues</small></dd></div>
      <div className="card cut"><dt>Déductions</dt><dd><Money n={c.deductions} cdf={c.deductionsCdf} /><small>Avances, scolarité et autres</small></dd></div>
      <div className="card net"><dt>Net à payer</dt><dd><Money n={c.net} cdf={c.netCdf} /><small>Après déductions</small></dd></div>
    </dl>}

    <div className="pair">
      <div className="stats">
      <section className="card stat-card"><h2>À faire</h2>
        {todo.length ? <ul className="tasks">{todo.map((t) => <li key={t.key}><a href={t.href} className={t.warn ? "warn" : undefined}><span><b>{t.title}</b><small>{t.note}</small></span><Icon name="right" /></a></li>)}</ul>
          : <p className="muted">Rien en attente dans les mois précédents.</p>}
        {d.lastBackup && <p className="muted small">Dernière sauvegarde : {formatDateTime(d.lastBackup)}.</p>}</section>
      <section className="card stat-card"><h2>Derniers paiements</h2>
        {d.recent.length ? <ul className="list">{d.recent.map((p) => <li key={p.id}><span><b>{p.fullName}</b><small>{monthLabel(p.month)} · payé le {formatDate(p.paidAt)}</small></span><Money n={p.net} rate={p.cdfRate} /></li>)}</ul>
          : <p className="muted">Les paiements apparaîtront ici.</p>}</section>
      </div>
      {d.departments.length > 0 && <section className="card stat-card"><h2>Par département</h2>
        <ul className="hbars track">{d.departments.map((x) => <li key={x.department}><span><b>{x.department}</b><small>{x.paid} sur {x.staff} payés</small></span>{x.paid < x.staff ? <Money n={x.netRemaining} cdf={x.netRemainingCdf} /> : <small>Terminé</small>}<i style={{ "--v": x.paid / x.staff } as CSSProperties} /></li>)}</ul>
        {left > 0 && <p className="muted small">Les montants sont ceux qui restent à payer.</p>}</section>}
    </div>
  </div>;
}
