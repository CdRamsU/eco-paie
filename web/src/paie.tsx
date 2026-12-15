import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, type Line, type Me, type Month, type School, api, message, monthLabel, parseAmount, searchable, shiftMonth } from "./api.ts";
import { CloseDialog, GroupPayDialog, PayDialog, ReceiptDialog } from "./dialogs.tsx";
import { Icon, Money, useMoneyText, useToast } from "./ui.tsx";

type Dialog = { kind: "pay"; staffId: string } | { kind: "receipt"; id: string } | { kind: "close" } | { kind: "group" } | null;
type Filter = "all" | "todo" | "paid" | "unsigned";
type Edit = Pick<Line, "advance" | "otherDeduction" | "note">;

/** Saves when leaving the field or pressing Enter; Escape restores the saved value. */
function Cell({ value, label, text, onSave }: { value: number | string; label: string; text?: boolean; onSave: (raw: string) => Promise<boolean> }) {
  const shown = value === 0 ? "" : String(value);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  return <input className={text ? "cell note" : "cell"} aria-label={label} inputMode={text ? "text" : "decimal"} placeholder={text ? "Ajouter…" : "0"} maxLength={text ? 200 : 12} value={draft}
    onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") setDraft(shown); }}
    onBlur={async () => { if (draft.trim() !== shown && !(await onSave(draft.trim()))) setDraft(shown); }} />;
}

export function PaiePage({ me, school, onSignedOut }: { me: Me; school: School; onSignedOut: () => void }) {
  const [month, setMonth] = useState<string | null>(() => /^#\/paie\/(20\d\d-(?:0[1-9]|1[0-2]))$/.exec(location.hash)?.[1] ?? null); // a link from the dashboard names the month
  const [data, setData] = useState<Month | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [department, setDepartment] = useState("");
  const [toast, show] = useToast();
  const money = useMoneyText();
  const wanted = useRef<string | null>(null);

  const fail = useCallback((e: unknown) => { if (e instanceof ApiError && e.status === 401) onSignedOut(); else show(message(e), true); }, [onSignedOut, show]);
  const load = useCallback(async (m: string) => {
    wanted.current = m;
    try { const d = await api<Month>(`/payroll/${m}`); if (wanted.current === m) setData(d); } catch (e) { fail(e); }
  }, [fail]);
  useEffect(() => { if (!month) api<{ month: string }>("/payroll/latest").then((r) => setMonth(r.month)).catch(fail); }, [month, fail]);
  useEffect(() => { if (month) void load(month); }, [month, load]);

  if (!month || !data) return <><p className="muted" role="status">Chargement…</p>{toast}</>;
  const t = data.totals, loading = data.month !== month, canEdit = me.role !== "lecteur" && !data.closedAt && !loading;
  // Always the live row: an advance typed just before clicking « Payer » is included.
  const paying = dialog?.kind === "pay" ? data.lines.find((l) => l.staffId === dialog.staffId) : undefined;
  const unit = school.cdfRate === null ? "" : " ($)"; // typed amounts are always in dollars
  const departments = [...new Set(data.lines.map((l) => l.department))];
  const rows = data.lines.filter((l) => (filter === "all" || (filter === "unsigned" ? l.paymentId && !l.signatureMethod : (filter === "paid") === !!l.paymentId)) && (!department || l.department === department)
    && searchable(`${l.fullName} ${l.staffNo} ${l.jobTitle}`).includes(searchable(query)));

  async function save(l: Line, field: keyof Edit, raw: string): Promise<boolean> {
    const value = field === "note" ? raw : parseAmount(raw);
    if (typeof value === "number" && !Number.isFinite(value)) { show("Saisissez un montant en chiffres.", true); return false; }
    try {
      await api(`/payroll/${data!.month}/${l.staffId}`, "PUT", { advance: l.advance, otherDeduction: l.otherDeduction, note: l.note, [field]: value });
      await load(data!.month);
      show(`Enregistré pour ${l.fullName}.`);
      return true;
    } catch (e) { fail(e); return false; }
  }
  const changed = (text: string, close = true) => { if (close) setDialog(null); show(text); void load(data.month); };

  return (
    <>
      <section className="paybar card" aria-label="Mois de paie">
        <div className="month">
          <button type="button" className="tb-icon-button" aria-label="Mois précédent" onClick={() => setMonth(shiftMonth(month, -1))}><Icon name="left" /></button>
          <h2 aria-live="polite">{monthLabel(month)}</h2>
          <button type="button" className="tb-icon-button" aria-label="Mois suivant" onClick={() => setMonth(shiftMonth(month, 1))}><Icon name="right" /></button>
        </div>
        <div className="progress"><span><b>{t.paid}</b> sur {t.staff} payés</span><progress max={t.staff || 1} value={t.paid} aria-label="Employés payés" /></div>
        <div className="remaining"><span>Reste à payer</span><b><Money n={t.netRemaining} cdf={t.netRemainingCdf} /></b></div>
        {data.closedAt ? <span className="pill"><Icon name="lock" />Clôturé</span> : null}
        {me.role === "admin" && t.staff > 0 && <button type="button" disabled={loading} onClick={() => setDialog({ kind: "close" })}>{data.closedAt ? "Rouvrir" : "Clôturer le mois"}</button>}
      </section>

      <div className="filters">
        <input type="search" aria-label="Rechercher un employé" placeholder="Rechercher un employé" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="segmented" role="group" aria-label="Afficher">
          {([["all", "Tous"], ["todo", "À payer"], ["paid", "Payés"], ["unsigned", "À signer"]] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>)}
        </div>
        {departments.length > 1 && <select aria-label="Département" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">Tous les départements</option>{departments.map((d) => <option key={d}>{d}</option>)}</select>}
        {canEdit && t.paid < t.staff && <button type="button" className="primary" onClick={() => setDialog({ kind: "group" })}>Payer un département</button>}
      </div>

      <div className="tablewrap" aria-busy={loading}>
        <table className="pay">
          <thead><tr><th>Employé</th><th className="num">Brut</th><th className="num">Avance{unit}</th><th className="num">Autre retenue{unit}</th><th>Note</th><th className="num">Net</th><th><span className="sr">Paiement</span></th></tr></thead>
          <tbody>
            {rows.map((l) => {
              const edit = canEdit && !l.paymentId;
              return (
                <tr key={l.staffId}>
                  <td className="who"><b>{l.fullName}</b><small>{[l.staffNo, l.jobTitle, l.department].filter(Boolean).join(" · ")}</small></td>
                  <td className="num" data-label="Brut"><Money n={l.gross} rate={l.cdfRate} /></td>
                  <td className="num" data-label="Avance">{edit ? <Cell key={data.month} value={l.advance} label={`Avance de ${l.fullName}`} onSave={(v) => save(l, "advance", v)} /> : l.advance ? <Money n={l.advance} rate={l.cdfRate} /> : "—"}</td>
                  <td className="num" data-label="Autre retenue">{edit ? <Cell key={data.month} value={l.otherDeduction} label={`Autre retenue de ${l.fullName}`} onSave={(v) => save(l, "otherDeduction", v)} /> : l.otherDeduction ? <Money n={l.otherDeduction} rate={l.cdfRate} /> : "—"}</td>
                  <td className="note-cell" data-label="Note">{edit ? <Cell key={data.month} text value={l.note} label={`Note pour ${l.fullName}`} onSave={(v) => save(l, "note", v)} /> : l.note || "—"}</td>
                  <td className="num net" data-label="Net"><Money n={l.net} rate={l.cdfRate} />{l.schoolFeeDeduction > 0 && <small>dont scolarité − {money.main(l.schoolFeeDeduction, { rate: l.cdfRate })}</small>}</td>
                  <td className="act">{l.paymentId
                    ? <button type="button" className={`paid${l.signatureMethod ? "" : " unsigned"}`} aria-label={`Reçu de ${l.fullName}`} onClick={() => setDialog({ kind: "receipt", id: l.paymentId! })}>{l.signatureMethod ? "Payé" : "Payé, à signer"}</button>
                    : canEdit ? <button type="button" className="primary" aria-label={`Payer ${l.fullName}`} onClick={() => setDialog({ kind: "pay", staffId: l.staffId })}>Payer</button> : <span className="pill">Non payé</span>}</td>
                </tr>
              );
            })}
            {!rows.length && <tr><td colSpan={7} className="empty">{data.lines.length ? "Aucun employé ne correspond." : "Aucune paie pour ce mois."}</td></tr>}
          </tbody>
          {data.lines.length > 0 && <tfoot><tr><td>Total du mois</td><td className="num" data-label="Brut"><Money n={t.gross} cdf={t.grossCdf} /></td><td className="num" colSpan={3} data-label="Retenues"><span className="with-label">Retenues <Money n={t.deductions} cdf={t.deductionsCdf} /></span></td><td className="num net" data-label="Net"><Money n={t.net} cdf={t.netCdf} /></td><td /></tr></tfoot>}
        </table>
      </div>

      {paying && <PayDialog line={paying} month={data} onClose={() => setDialog(null)} onStale={() => { void load(data.month); }} onPaid={(l) => changed(`${l.fullName} est payé.`)} />}
      {dialog?.kind === "group" && <GroupPayDialog month={data} initial={department} onClose={() => setDialog(null)} onStale={() => { void load(data.month); }} onPaid={(text) => changed(text)} />}
      {dialog?.kind === "receipt" && <ReceiptDialog id={dialog.id} month={data} me={me} school={school} onClose={() => setDialog(null)} onChanged={(text, close = false) => changed(text, close)} />}
      {dialog?.kind === "close" && <CloseDialog month={data} onClose={() => setDialog(null)} onDone={(text) => changed(text)} />}
      {toast}
    </>
  );
}
