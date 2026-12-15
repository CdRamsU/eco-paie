import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type Line, type Me, type Month, type Payment, type School, api, formatDate, formatFrancs, message, monthLabel } from "./api.ts";
import { SignatureField, type SignatureInput } from "./signature.tsx";
import { Money, Modal, useMoneyText } from "./ui.tsx";

function Breakdown({ p, label }: { p: Pick<Line, "gross" | "advance" | "otherDeduction" | "schoolFeeDeduction" | "totalDeductions" | "net" | "cdfRate">; label: string }) {
  const rows: [string, number][] = [["Avance", p.advance], ["Autre retenue", p.otherDeduction], ["Scolarité enfant", p.schoolFeeDeduction]];
  const rest = Math.round((p.totalDeductions - p.advance - p.otherDeduction - p.schoolFeeDeduction) * 100) / 100;
  if (rest > 0) rows.push(["Retenues (sans détail)", rest]);
  return (
    <dl className="breakdown">
      <div><dt>Salaire brut</dt><dd><Money n={p.gross} rate={p.cdfRate} /></dd></div>
      {rows.filter(([, v]) => v > 0).map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Money n={v} rate={p.cdfRate} minus /></dd></div>)}
      <div className="total"><dt>{label}</dt><dd><Money n={p.net} rate={p.cdfRate} /></dd></div>
    </dl>
  );
}

export function PayDialog({ line, month, onClose, onStale, onPaid }: { line: Line; month: Month; onClose: () => void; onStale: () => void; onPaid: (l: Line) => void }) {
  const [signature, setSignature] = useState<SignatureInput | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const money = useMoneyText();
  async function pay() {
    setBusy(true); setError("");
    try { onPaid(await api<Line>(`/payroll/${month.month}/${line.staffId}/pay`, "POST", { expectedNet: line.net, expectedRate: line.cdfRate, signature })); }
    catch (e) { setError(message(e)); setBusy(false); onStale(); } // shows the new amount behind the message
  }
  return (
    <Modal title={line.fullName} sub={`${monthLabel(month.month)} · ${line.staffNo}`} onClose={onClose}>
      <Breakdown p={line} label="À remettre" />
      <SignatureField hasSaved={line.hasSavedSignature} allowNone onChange={setSignature} />
      {error && <p className="alert error" role="alert">{error}</p>}
      <button type="button" className="primary big" disabled={busy || !signature} onClick={pay}>{busy ? "Enregistrement…" : `Confirmer le paiement de ${money.both(line.net, { rate: line.cdfRate })}`}</button>
    </Modal>
  );
}

/** Several employees at once. Everyone starts ticked: untick whoever is not being paid now. */
export function GroupPayDialog({ month, initial, onClose, onStale, onPaid }: { month: Month; initial: string; onClose: () => void; onStale: () => void; onPaid: (text: string) => void }) {
  const todo = month.lines.filter((l) => !l.paymentId), departments = [...new Set(todo.map((l) => l.department))];
  const [chosen, setDepartment] = useState(initial);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const money = useMoneyText();
  const department = departments.includes(chosen) ? chosen : departments[0] ?? "";
  const people = todo.filter((l) => l.department === department), payable = people.filter((l) => l.net >= 0), picked = payable.filter((l) => !skipped.has(l.staffId));
  const rate = people[0]?.cdfRate ?? null; // nobody here is paid yet: all at today's rate
  const total = picked.reduce((sum, l) => sum + Math.round(l.net * 100), 0) / 100;
  const cdf = rate === null ? null : picked.reduce((sum, l) => sum + Math.round((Math.round(l.net * 100) * rate) / 100), 0);
  const count = `${picked.length} employé${picked.length > 1 ? "s" : ""}`;
  const toggle = (id: string) => setSkipped((s) => { const next = new Set(s); if (!next.delete(id)) next.add(id); return next; });
  async function pay() {
    setBusy(true); setError("");
    try {
      await api(`/payroll/${month.month}/pay`, "POST", { expectedRate: rate, payments: picked.map((l) => ({ staffId: l.staffId, expectedNet: l.net })) });
      onPaid(`${count} payé${picked.length > 1 ? "s" : ""}, à faire signer.`);
    } catch (e) { setError(message(e)); setBusy(false); onStale(); }
  }
  return (
    <Modal title="Payer un département" sub={monthLabel(month.month)} onClose={onClose}>
      {!people.length ? <p className="muted">Tout le monde est déjà payé.</p> : <>
        <label>Département<select value={department} disabled={busy} onChange={(e) => { setDepartment(e.target.value); setSkipped(new Set()); setError(""); }}>{departments.map((d) => <option key={d}>{d}</option>)}</select></label>
        <div className="picks">
          <label className="all"><input type="checkbox" disabled={busy} checked={picked.length > 0 && picked.length === payable.length} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && picked.length < payable.length; }}
            onChange={() => setSkipped(new Set(picked.length === payable.length ? payable.map((l) => l.staffId) : []))} /><span>Tous</span><small>{picked.length} sur {people.length}</small></label>
          <div>{people.map((l) => <label key={l.staffId}><input type="checkbox" disabled={busy || l.net < 0} checked={l.net >= 0 && !skipped.has(l.staffId)} onChange={() => toggle(l.staffId)} />
            <span>{l.fullName}<small>{l.net < 0 ? "Les retenues dépassent le salaire" : l.totalDeductions > 0 ? `Retenues : ${money.main(l.totalDeductions, { rate: l.cdfRate })}` : l.staffNo}</small></span><Money n={l.net} rate={l.cdfRate} /></label>)}</div>
        </div>
        <p className="muted small">Décochez les absents. Chaque paiement sera marqué « à signer ».</p>
        {error && <p className="alert error" role="alert">{error}</p>}
        <button type="button" className="primary big" disabled={busy || !picked.length} onClick={pay}>{busy ? "Enregistrement…" : picked.length ? `Payer ${count} : ${money.both(total, { cdf })}` : "Choisissez au moins un employé"}</button>
      </>}
    </Modal>
  );
}

const SIGNED = { pad: "Signé par l’employé le", reused: "Signature réutilisée le", imported: "Signature reprise de l’ancien système, datée du" } as const;

export function ReceiptDialog({ id, month, me, school, onClose, onChanged }: { id: string; month: Month; me: Me; school: School; onClose: () => void; onChanged: (text: string, close?: boolean) => void }) {
  const [p, setP] = useState<Payment | null>(null);
  const [mode, setMode] = useState<"view" | "sign" | "cancel">("view");
  const [signature, setSignature] = useState<SignatureInput | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api<Payment>(`/payments/${id}`).then(setP).catch((e) => setError(message(e))), [id]);
  useEffect(() => { void load(); }, [load]);
  async function run(action: () => Promise<void>) {
    setBusy(true); setError("");
    try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  }
  const sign = () => run(async () => { await api(`/payments/${id}/sign`, "POST", signature); await load(); setMode("view"); onChanged("Signature enregistrée."); });
  const cancel = (e: FormEvent) => { e.preventDefault(); void run(async () => { await api(`/payments/${id}/reverse`, "POST", { reason }); onChanged("Paiement annulé. L’annulation reste dans le journal.", true); }); };
  const open = !month.closedAt;
  return (
    <Modal title="Reçu de paiement" onClose={onClose}>
      {p && <article className="receipt">
        <header>{school.logo && <img src={school.logo} alt="" />}<div><strong>{school.name}</strong><span>{school.location}</span></div></header>
        <h3>Reçu de paie — {monthLabel(p.month)}</h3>
        <p><strong>{p.fullName}</strong><br />{[p.staffNo, p.jobTitle, p.department].filter(Boolean).join(" · ")}</p>
        <Breakdown p={p} label="Net payé" />
        {Math.abs(p.gross - p.totalDeductions - p.net) > 0.004 && <p className="alert notice warn">À vérifier : brut − retenues ne correspond pas au net. Montants repris tels quels de l’ancien système.</p>}
        {p.cdfRate !== null && <p className="muted small">Taux du jour du paiement : 1 $ = {formatFrancs(p.cdfRate)}</p>}
        {p.note && <p>Note : {p.note}</p>}
        <p className="muted small">Payé le {formatDate(p.paidAt)}{p.paidBy ? ` par ${p.paidBy}` : ""}{p.source === "import_paper" ? " · registre papier" : ""}</p>
        <div className="receipt-sign">
          <div>{p.signatureImage && <img src={p.signatureImage} alt={`Signature de ${p.fullName}`} />}<span>{p.signatureMethod ? `${SIGNED[p.signatureMethod]} ${formatDate(p.signedAt!)}` : "Employé (non signé)"}</span></div>
          <div><span>{month.signatory}</span></div>
        </div>
      </article>}
      {mode === "sign" && p && <><SignatureField hasSaved={p.hasSavedSignature} allowNone={false} onChange={setSignature} />
        <button type="button" className="primary big" disabled={busy || !signature} onClick={sign}>Enregistrer la signature</button></>}
      {mode === "cancel" && <form className="stack" onSubmit={cancel}>
        <label>Raison de l’annulation<input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={200} autoFocus /></label>
        <div className="row"><button type="button" onClick={() => setMode("view")}>Retour</button><button type="submit" className="danger" disabled={busy}>Annuler ce paiement</button></div>
      </form>}
      {error && <p className="alert error" role="alert">{error}</p>}
      {mode === "view" && p && <div className="row no-print">
        <button type="button" className="primary" onClick={() => window.print()}>Imprimer</button>
        {open && !p.signatureMethod && me.role !== "lecteur" && <button type="button" onClick={() => setMode("sign")}>Faire signer</button>}
        <span className="spacer" />
        {open && me.role === "admin" && <button type="button" className="danger" onClick={() => setMode("cancel")}>Annuler le paiement</button>}
      </div>}
    </Modal>
  );
}

export function CloseDialog({ month, onClose, onDone }: { month: Month; onClose: () => void; onDone: (text: string) => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const money = useMoneyText();
  const t = month.totals, label = monthLabel(month.month), reopening = !!month.closedAt;
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      await api(`/payroll/${month.month}/${reopening ? "reopen" : "close"}`, "POST", reopening ? { reason } : {});
      onDone(`${label} est ${reopening ? "rouvert" : "clôturé"}.`);
    } catch (err) { setError(message(err)); setBusy(false); }
  }
  const checks: [boolean, string][] = [
    [t.paid === t.staff, t.paid === t.staff ? "Tous les employés sont payés" : `${t.staff - t.paid} employé(s) non payé(s), ${money.main(t.netRemaining, { cdf: t.netRemainingCdf })} restants`],
    [t.unsigned === 0, t.unsigned ? `${t.unsigned} paiement(s) sans signature` : "Tous les paiements sont signés"],
    [t.unbalanced === 0, t.unbalanced ? `${t.unbalanced} montant(s) à vérifier` : "Les montants sont cohérents"],
  ];
  return (
    <Modal title={`${reopening ? "Rouvrir" : "Clôturer"} ${label}`} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {reopening ? <label>Raison de la réouverture<input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} maxLength={200} autoFocus /></label>
          : <><ul className="checks">{checks.map(([ok, text]) => <li key={text} className={ok ? "ok" : "todo"}>{text}</li>)}</ul>
            <p className="muted">Après la clôture, plus aucun montant, paiement ou signature de ce mois ne peut changer.</p></>}
        {error && <p className="alert error" role="alert">{error}</p>}
        <button type="submit" className="primary big" disabled={busy}>{reopening ? "Rouvrir le mois" : checks.every(([ok]) => ok) ? "Clôturer le mois" : "Clôturer malgré tout"}</button>
      </form>
    </Modal>
  );
}
