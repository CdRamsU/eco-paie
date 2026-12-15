import { type FormEvent, useCallback, useEffect, useState } from "react";
import { ApiError, type Identity, type Me, type Month, type School, type Staff, type StaffFile, type StaffList, api, message, monthLabel, parseAmount, searchable, shiftMonth, thisMonth } from "./api.ts";
import { ReceiptDialog } from "./dialogs.tsx";
import { Modal, Money, useMoneyText, useSubmit, useToast } from "./ui.tsx";

const CONTRACTS = ["Temps plein", "Temps partiel", "Contrat"];
const NEW = "\u0000new";
const upcoming = (s: Staff) => !s.active && s.nextActive === true;

function Status({ s }: { s: Staff }) {
  if (upcoming(s)) return <span className="pill warn">Commence en {monthLabel(s.nextFrom!).toLowerCase()}</span>;
  if (!s.active) return <span className="pill">Inactif</span>;
  if (s.nextActive === false) return <span className="pill warn">Jusqu’en {monthLabel(shiftMonth(s.nextFrom!, -1)).toLowerCase()}</span>;
  return <span className="pill good">Actif</span>;
}

function IdentityFields({ list, value }: { list: StaffList; value?: Identity }) {
  const [department, setDepartment] = useState(value?.department ?? (list.departments.length ? "" : NEW));
  const known = (pick: (s: Staff) => string) => [...new Set(list.staff.map(pick))].filter(Boolean).sort();
  const contracts = [...new Set([...CONTRACTS, ...(value ? [value.contractType] : [])])];
  return <>
    <label>Nom complet<input name="fullName" defaultValue={value?.fullName} required maxLength={120} autoComplete="off" autoFocus /></label>
    <div className="two">
      <label>Poste<input name="jobTitle" list="jobs" defaultValue={value?.jobTitle} maxLength={120} autoComplete="off" /></label>
      <label>Matière enseignée<input name="subject" list="subjects" defaultValue={value?.subject} maxLength={120} placeholder="Facultatif" autoComplete="off" /></label>
      <label>Département<select name="department" value={department} required onChange={(e) => setDepartment(e.target.value)}>
        <option value="" disabled>Choisir…</option>{list.departments.map((d) => <option key={d}>{d}</option>)}<option value={NEW}>Nouveau département…</option></select></label>
      <label>Contrat<select name="contractType" defaultValue={value?.contractType ?? CONTRACTS[0]}>{contracts.map((c) => <option key={c}>{c}</option>)}</select></label>
    </div>
    {department === NEW && <label>Nom du nouveau département<input name="newDepartment" required maxLength={120} autoComplete="off" /></label>}
    <datalist id="jobs">{known((s) => s.jobTitle).map((v) => <option key={v} value={v} />)}</datalist>
    <datalist id="subjects">{known((s) => s.subject).map((v) => <option key={v} value={v} />)}</datalist>
  </>;
}

function MonthSelect({ label, name, first, preferred }: { label: string; name: string; first: string; preferred: string }) {
  const start = preferred < first ? first : preferred;
  const months: string[] = [];
  for (let m = first; m <= shiftMonth(start, 12); m = shiftMonth(m, 1)) months.push(m);
  return <label>{label}<select name={name} defaultValue={start}>{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</select></label>;
}

function PayFields({ currency, value }: { currency: string; value?: { base: number; allowance: number; schoolFeeDeduction: number } }) {
  const field = (name: string, label: string, v = 0, required = false) =>
    <label>{label}<input name={name} inputMode="decimal" defaultValue={v ? String(v).replace(".", ",") : ""} placeholder="0" required={required} maxLength={12} autoComplete="off" /></label>;
  return <div className="two">
    {field("base", `Salaire de base (${currency})`, value?.base, true)}
    {field("allowance", `Prime fixe (${currency})`, value?.allowance)}
    {field("schoolFeeDeduction", `Retenue scolarité enfant (${currency})`, value?.schoolFeeDeduction)}
  </div>;
}

const readIdentity = (f: FormData) => {
  const get = (k: string) => String(f.get(k) ?? "");
  return { fullName: get("fullName"), jobTitle: get("jobTitle"), subject: get("subject"), contractType: get("contractType"), department: get("department") === NEW ? get("newDepartment") : get("department") };
};
function readPay(f: FormData) {
  const [base, allowance, schoolFeeDeduction] = ["base", "allowance", "schoolFeeDeduction"].map((k) => parseAmount(String(f.get(k) ?? ""))) as [number, number, number];
  if (![base, allowance, schoolFeeDeduction].every(Number.isFinite)) throw new Error("Saisissez les montants en chiffres.");
  return { base, allowance, schoolFeeDeduction };
}

function AddDialog({ list, onClose, onDone }: { list: StaffList; onClose: () => void; onDone: (text: string) => void }) {
  const { busy, run, alert } = useSubmit();
  const [twin, setTwin] = useState<Staff | null>(null);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), identity = readIdentity(f);
    const same = list.staff.find((s) => searchable(s.fullName) === searchable(identity.fullName));
    if (same && same.id !== twin?.id) return setTwin(same);
    void run(async () => {
      const r = await api<{ staffNo: string }>("/staff", "POST", { identity, terms: { ...readPay(f), from: f.get("from"), active: true } });
      onDone(`${identity.fullName} est dans la paie sous le matricule ${r.staffNo}.`);
    });
  }
  return (
    <Modal title="Ajouter un employé" sub="Le matricule est attribué automatiquement." onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <IdentityFields list={list} />
        <PayFields currency={list.currency} />
        <MonthSelect label="Premier mois de paie" name="from" first={shiftMonth(thisMonth(), -12)} preferred={thisMonth()} />
        {twin && <p className="alert notice warn" role="alert">{twin.fullName} existe déjà ({twin.staffNo}{twin.active ? "" : ", inactif"}). {twin.active ? "" : "Pour son retour, ouvrez plutôt sa fiche. "}Si c’est une autre personne, ajoutez-la quand même.</p>}
        {alert}
        <button type="submit" className="primary big" disabled={busy}>{twin ? "Ajouter quand même" : "Ajouter à la paie"}</button>
      </form>
    </Modal>
  );
}

type Mode = "view" | "edit" | "salary" | "leave" | "return" | "undo" | "signature";

function FileDialog({ id, list, me, onClose, onChanged, onReceipt }: { id: string; list: StaffList; me: Me; onClose: () => void; onChanged: (text: string) => void; onReceipt: (paymentId: string, month: string) => void }) {
  const [p, setP] = useState<StaffFile | null>(null);
  const [mode, setMode] = useState<Mode>("view");
  const [all, setAll] = useState(false);
  const { busy, run, reset, alert } = useSubmit();
  const load = useCallback(async () => setP(await api<StaffFile>(`/staff/${id}`)), [id]);
  useEffect(() => { void run(load); }, [load]);
  const { main: money } = useMoneyText();
  const go = (m: Mode) => { reset(); setMode(m); };
  const act = (text: string, action: () => Promise<unknown>) => run(async () => { await action(); await load(); setMode("view"); onChanged(text); });
  if (!p) return <Modal title="Fiche employé" onClose={onClose}>{alert || <p className="muted">Chargement…</p>}</Modal>;

  const latest = p.history[0]!, first = p.history.at(-1)!, canEdit = me.role !== "lecteur";
  const form = (onSubmit: (f: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); onSubmit(new FormData(e.currentTarget)); };
  const terms = (f: FormData, text: string) => act(text, async () => api(`/staff/${id}/terms`, "POST", { ...readPay(f), from: f.get("from"), active: true }));
  const foot = (label: string, danger = false) => <>{alert}<div className="row"><button type="button" onClick={() => go("view")}>Retour</button><span className="spacer" /><button type="submit" className={danger ? "danger" : "primary"} disabled={busy}>{label}</button></div></>;
  const describe = (h: StaffFile["history"][number]) => !h.active ? "Hors paie" : `${money(h.base + h.allowance)}${h.schoolFeeDeduction ? `, scolarité − ${money(h.schoolFeeDeduction)}` : ""}`;

  return (
    <Modal title={p.fullName} sub={[p.staffNo, p.jobTitle].filter(Boolean).join(" · ")} onClose={onClose}>
      {mode === "view" && <>
        <div><Status s={p} /></div>
        <dl className="facts">
          <div><dt>Département</dt><dd>{p.department}</dd></div><div><dt>Contrat</dt><dd>{p.contractType}</dd></div>
          {p.subject && <div><dt>Matière enseignée</dt><dd>{p.subject}</dd></div>}
          <div><dt>Salaire de base</dt><dd><Money n={p.base} /></dd></div>
          {p.allowance > 0 && <div><dt>Prime fixe</dt><dd><Money n={p.allowance} /></dd></div>}
          {p.schoolFeeDeduction > 0 && <div><dt>Retenue scolarité enfant</dt><dd><Money n={p.schoolFeeDeduction} minus /></dd></div>}
        </dl>
        {canEdit && <div className="row">
          {latest.active ? <><button type="button" className="primary" onClick={() => go("salary")}>Changer le salaire</button><button type="button" onClick={() => go("edit")}>Modifier la fiche</button><span className="spacer" /><button type="button" className="danger" onClick={() => go("leave")}>Départ</button></>
            : <><button type="button" className="primary" onClick={() => go("return")}>Remettre dans la paie</button><button type="button" onClick={() => go("edit")}>Modifier la fiche</button></>}
        </div>}
        <section><h3>Salaires et présence</h3><ul className="list">{p.history.map((h) => <li key={h.from}><span>Depuis {monthLabel(h.from).toLowerCase()}</span><b>{describe(h)}</b>
          {canEdit && h === latest && h !== first && <button type="button" className="link" onClick={() => go("undo")}>Supprimer</button>}</li>)}</ul></section>
        <section><h3>Paiements</h3>{p.payments.length ? <ul className="list">{p.payments.slice(0, all ? undefined : 6).map((x) => <li key={x.id}>
          <span>{monthLabel(x.month)}{!x.signatureMethod && <small> · non signé</small>}</span><b><Money n={x.net} rate={x.cdfRate} /></b><button type="button" className="link" aria-label={`Reçu de ${monthLabel(x.month)}`} onClick={() => onReceipt(x.id, x.month)}>Reçu</button></li>)}</ul> : <p className="muted">Aucun paiement.</p>}
          {!all && p.payments.length > 6 && <button type="button" className="link" onClick={() => setAll(true)}>Voir les {p.payments.length} paiements</button>}</section>
        {p.savedSignature && <section><h3>Signature enregistrée</h3><div className="row"><img className="saved-sign" src={p.savedSignature} alt={`Signature de ${p.fullName}`} />
          {canEdit && <button type="button" className="link" onClick={() => go("signature")}>Supprimer</button>}</div></section>}
        {alert}
      </>}

      {mode === "edit" && <form className="stack" onSubmit={form((f) => { void act("Fiche enregistrée.", () => api(`/staff/${id}`, "PUT", readIdentity(f))); })}>
        <IdentityFields list={list} value={p} /><p className="muted small">Les reçus déjà émis gardent l’ancien nom et l’ancien poste.</p>{foot("Enregistrer")}</form>}

      {(mode === "salary" || mode === "return") && <form className="stack" onSubmit={form((f) => { void terms(f, mode === "salary" ? `Nouveau salaire enregistré pour ${p.fullName}.` : `${p.fullName} est de nouveau dans la paie.`); })}>
        <PayFields currency={list.currency} value={latest} />
        <MonthSelect label="À partir de" name="from" first={latest.from} preferred={thisMonth()} />
        <p className="muted small">Les mois précédents et les mois déjà payés ne changent pas.</p>{foot(mode === "salary" ? "Enregistrer le salaire" : "Remettre dans la paie")}</form>}

      {mode === "leave" && <form className="stack" onSubmit={form((f) => {
        const last = String(f.get("last"));
        void act(`Dernier mois de paie de ${p.fullName} : ${monthLabel(last).toLowerCase()}.`, () => api(`/staff/${id}/terms`, "POST", { base: latest.base, allowance: latest.allowance, schoolFeeDeduction: latest.schoolFeeDeduction, from: shiftMonth(last, 1), active: false }));
      })}>
        <MonthSelect label="Dernier mois de paie" name="last" first={shiftMonth(latest.from, -1)} preferred={thisMonth()} />
        <p className="muted small">Les mois encore dus jusqu’à cette date restent à payer. L’historique et les reçus sont conservés.</p>{foot("Enregistrer le départ", true)}</form>}

      {mode === "undo" && <form className="stack" onSubmit={form(() => { void act("Changement supprimé.", () => api(`/staff/${id}/terms/${latest.from}`, "DELETE")); })}>
        <p>Supprimer le changement de {monthLabel(latest.from).toLowerCase()} ({describe(latest).toLowerCase()}) ? Ce qui était prévu avant s’appliquera de nouveau.</p>{foot("Supprimer le changement", true)}</form>}

      {mode === "signature" && <form className="stack" onSubmit={form(() => { void act("Signature enregistrée supprimée.", () => api(`/staff/${id}/signature`, "DELETE")); })}>
        <p>Supprimer la signature enregistrée de {p.fullName} ? Les reçus déjà signés ne changent pas. Cette signature ne pourra plus être réutilisée.</p>{foot("Supprimer la signature", true)}</form>}
    </Modal>
  );
}

type Dialog = { kind: "add" } | { kind: "file"; id: string } | { kind: "receipt"; id: string; staffId: string; month: Month } | null;

export function PersonnelPage({ me, school, onSignedOut }: { me: Me; school: School; onSignedOut: () => void }) {
  const [list, setList] = useState<StaffList | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"active" | "left" | "all">("active");
  const [department, setDepartment] = useState("");
  const [toast, show] = useToast();
  const fail = useCallback((e: unknown) => { if (e instanceof ApiError && e.status === 401) onSignedOut(); else show(message(e), true); }, [onSignedOut, show]);
  const load = useCallback(() => api<StaffList>("/staff").then(setList).catch(fail), [fail]);
  useEffect(() => { void load(); }, [load]);
  if (!list) return <><p className="muted" role="status">Chargement…</p>{toast}</>;

  const here = (s: Staff) => s.active || upcoming(s);
  const rows = list.staff.filter((s) => (filter === "all" || here(s) === (filter === "active")) && (!department || s.department === department)
    && searchable(`${s.fullName} ${s.staffNo} ${s.jobTitle} ${s.subject}`).includes(searchable(query)));
  const count = list.staff.filter(here).length;
  const receipt = (staffId: string) => (id: string, month: string) => { api<Month>(`/payroll/${month}`).then((m) => setDialog({ kind: "receipt", id, staffId, month: m })).catch(fail); };
  const back = (staffId: string) => setDialog({ kind: "file", id: staffId });

  return (
    <>
      <div className="filters">
        <input type="search" aria-label="Rechercher un employé" placeholder="Rechercher un employé" value={query} onChange={(e) => setQuery(e.target.value)} />
        <div className="segmented" role="group" aria-label="Afficher">
          {([["active", `Actifs (${count})`], ["left", `Inactifs (${list.staff.length - count})`], ["all", "Tous"]] as const).map(([k, label]) => <button key={k} type="button" aria-pressed={filter === k} onClick={() => setFilter(k)}>{label}</button>)}
        </div>
        {list.departments.length > 1 && <select aria-label="Département" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">Tous les départements</option>{list.departments.map((d) => <option key={d}>{d}</option>)}</select>}
        {me.role !== "lecteur" && <button type="button" className="primary" onClick={() => setDialog({ kind: "add" })}>Ajouter un employé</button>}
      </div>
      <div className="tablewrap">
        <table className="staff">
          <thead><tr><th>Employé</th><th>Département</th><th className="num">Salaire</th><th>Statut</th></tr></thead>
          <tbody>
            {rows.map((s) => <tr key={s.id} onClick={() => setDialog({ kind: "file", id: s.id })}>
              <td><button type="button" className="name">{s.fullName}</button><small>{[s.staffNo, s.jobTitle, s.subject].filter(Boolean).join(" · ")}</small></td>
              <td>{s.department}</td>
              <td className="num"><Money n={s.base + s.allowance} /></td>
              <td><Status s={s} /></td>
            </tr>)}
            {!rows.length && <tr><td colSpan={4} className="empty">{list.staff.length ? "Aucun employé ne correspond." : "Aucun employé. Ajoutez le premier."}</td></tr>}
          </tbody>
        </table>
      </div>
      {dialog?.kind === "add" && <AddDialog list={list} onClose={() => setDialog(null)} onDone={(text) => { setDialog(null); show(text); void load(); }} />}
      {dialog?.kind === "file" && <FileDialog key={dialog.id} id={dialog.id} list={list} me={me} onClose={() => setDialog(null)} onReceipt={receipt(dialog.id)} onChanged={(text) => { show(text); void load(); }} />}
      {dialog?.kind === "receipt" && <ReceiptDialog id={dialog.id} month={dialog.month} me={me} school={school} onClose={() => back(dialog.staffId)} onChanged={(text, close) => { show(text); if (close) back(dialog.staffId); }} />}
      {toast}
    </>
  );
}
