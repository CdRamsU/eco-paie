import { type ChangeEvent, type FormEvent, type ReactNode, useCallback, useEffect, useState } from "react";
import { type Account, ApiError, type LogRow, type Me, ROLES, type Role, type SchoolSettings, api, formatDateTime, formatFrancs, formatMoney, message, monthLabel, parseAmount } from "./api.ts";
import { BackupsTab } from "./sauvegardes.tsx";
import { CurrencyContext, Modal, Money, type PageProps, useSubmit, useToast } from "./ui.tsx";

type Notify = { show: (text: string, bad?: boolean) => void; fail: (e: unknown) => void };
const onSubmit = (run: (f: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); run(new FormData(e.currentTarget)); };

export function PasswordForm({ label = "Mot de passe actuel", onDone }: { label?: string; onDone: () => void }) {
  const { busy, run, alert } = useSubmit();
  const [version, setVersion] = useState(0); // empties the fields afterwards
  return (
    <form key={version} className="stack" onSubmit={onSubmit((f) => { void run(async () => {
      if (f.get("next") !== f.get("confirm")) throw new Error("Les deux nouveaux mots de passe ne correspondent pas.");
      await api("/password", "POST", { current: f.get("current"), next: f.get("next") });
      setVersion((v) => v + 1); onDone();
    }); })}>
      <label>{label}<input name="current" type="password" autoComplete="current-password" required /></label>
      <label>Nouveau mot de passe<input name="next" type="password" autoComplete="new-password" required minLength={12} /></label>
      <label>Répétez le nouveau mot de passe<input name="confirm" type="password" autoComplete="new-password" required /></label>
      <p className="muted small">Au moins 12 caractères. Vos autres appareils seront déconnectés.</p>
      {alert}<button type="submit" className="primary" disabled={busy}>Changer le mot de passe</button>
    </form>
  );
}

/** Any picture becomes a small PNG, so the logo stays light and contains nothing but pixels. */
async function toLogo(file: File): Promise<string> {
  const img = await createImageBitmap(file).catch(() => { throw new Error("Ce fichier n’est pas une image lisible. Utilisez un PNG ou un JPEG."); });
  const k = Math.min(1, 256 / Math.max(img.width, img.height)), c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/png");
}

function FrancsCard({ s, show, onSaved }: { s: SchoolSettings; show: Notify["show"]; onSaved: () => Promise<void> }) {
  const [on, setOn] = useState(s.cdfRate !== null);
  const [rate, setRate] = useState(s.cdfRate === null ? "" : String(s.cdfRate).replace(".", ","));
  const [first, setFirst] = useState(s.cdfFirst);
  const { busy, run, alert } = useSubmit();
  const n = parseAmount(rate), valid = Number.isFinite(n) && n >= 1;
  return <section className="card"><h2>Dollar et franc congolais</h2>
    <form className="stack" onSubmit={onSubmit(() => { void run(async () => {
      if (on && !valid) throw new Error("Indiquez le taux : combien de francs pour 1 dollar.");
      await api("/school/francs", "PUT", { cdfRate: on ? n : null, cdfFirst: on && first });
      await onSaved(); show(on ? `Taux enregistré : 1 $ = ${formatFrancs(n)}.` : "Les francs ne sont plus affichés.");
    }); })}>
      <label className="check"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />Afficher aussi le franc congolais (CDF)</label>
      {on && <>
        <label>Taux de change : francs pour 1 dollar<input inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} required maxLength={12} placeholder="Votre taux" autoComplete="off" /></label>
        <div className="field"><span className="field-label">Devise principale</span><div className="segmented" role="group" aria-label="Devise principale">
          <button type="button" aria-pressed={!first} onClick={() => setFirst(false)}>Dollar (USD)</button><button type="button" aria-pressed={first} onClick={() => setFirst(true)}>Franc (CDF)</button></div></div>
        {valid && <div className="preview"><span>Exemple</span><CurrencyContext value={{ currency: "USD", cdfRate: n, cdfFirst: first }}><b><Money n={100} /></b></CurrencyContext></div>}
        <p className="muted small">Les salaires restent enregistrés et saisis en dollars. Un nouveau taux s’applique aux prochains paiements : les reçus déjà émis gardent le leur.</p></>}
      {alert}<button type="submit" className="primary" disabled={busy}>Enregistrer</button>
    </form></section>;
}

function SchoolTab({ show, fail, onRefresh }: Notify & { onRefresh: () => void }) {
  const [s, setS] = useState<SchoolSettings | null>(null);
  const [logo, setLogo] = useState<string | null>(null);
  const [edit, setEdit] = useState<SchoolSettings["departments"][number] | null>(null);
  const { busy, run, alert } = useSubmit();
  const dept = useSubmit();
  const load = useCallback(() => api<SchoolSettings>("/school").then((d) => { setS(d); setLogo(d.logo); }).catch(fail), [fail]);
  useEffect(() => { void load(); }, [load]);
  if (!s) return <p className="muted">Chargement…</p>;
  const pick = (e: ChangeEvent<HTMLInputElement>) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void run(async () => setLogo(await toLogo(file))); };
  const currencies = [["USD", "Dollar américain"], ["CDF", "Franc congolais"], ["EUR", "Euro"], ["XAF", "Franc CFA (CEMAC)"], ["XOF", "Franc CFA (UEMOA)"], ["RWF", "Franc rwandais"], ["BIF", "Franc burundais"], ["UGX", "Shilling ougandais"], ["KES", "Shilling kényan"], ["TZS", "Shilling tanzanien"], ["ZMW", "Kwacha zambien"]];
  const saveDept = (text: string, action: () => Promise<unknown>) => dept.run(async () => { await action(); await load(); setEdit(null); show(text); });
  return <div className="panels">
    <section className="card"><h2>École</h2>
      <form className="stack" onSubmit={onSubmit((f) => { void run(async () => {
        await api("/school", "PUT", { name: f.get("name"), location: f.get("location"), signatory: f.get("signatory"), staffPrefix: f.get("staffPrefix"), currency: f.get("currency") ?? s.currency, yearStartMonth: Number(f.get("yearStartMonth")), reportFooter: f.get("reportFooter"), logo });
        await load(); onRefresh(); show("École enregistrée.");
      }); })}>
        <div className="row">{logo ? <img className="logo-preview" src={logo} alt="Logo de l’école" /> : <span className="logo-preview none">Aucun logo</span>}
          <label className="filebtn">Choisir un logo<input type="file" accept="image/png,image/jpeg,image/webp" onChange={pick} /></label>
          {logo && <button type="button" className="link" onClick={() => setLogo(null)}>Retirer</button>}</div>
        <label>Nom de l’école<input name="name" defaultValue={s.name} required maxLength={120} /></label>
        <div className="two">
          <label>Ville<input name="location" defaultValue={s.location} maxLength={120} /></label>
          <label>Signataire des reçus et rapports<input name="signatory" defaultValue={s.signatory} required maxLength={80} /></label>
          <label>Préfixe des matricules<input name="staffPrefix" defaultValue={s.staffPrefix} required pattern="[A-Za-z]{2,6}" title="2 à 6 lettres" /></label>
          <label>Devise des salaires<select name="currency" defaultValue={s.currency} disabled={s.hasPayments}>{currencies.map(([c, n]) => <option key={c} value={c}>{n} ({c})</option>)}</select></label>
          <label>Début de l’année scolaire<select name="yearStartMonth" defaultValue={s.yearStartMonth}>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{monthLabel(`2000-${String(i + 1).padStart(2, "0")}`).split(" ")[0]}</option>)}</select></label>
          <label>Pied de page des rapports<input name="reportFooter" defaultValue={s.reportFooter} maxLength={300} placeholder="Facultatif" /></label>
        </div>
        <p className="muted small">{s.hasPayments ? "La devise est fixée : des paiements existent déjà. " : ""}Un nouveau préfixe ne s’applique qu’aux prochains employés.</p>
        {alert}<button type="submit" className="primary" disabled={busy}>Enregistrer</button>
      </form></section>
    <div className="stack">
    {s.currency === "USD" && <FrancsCard s={s} show={show} onSaved={async () => { await load(); onRefresh(); }} />}
    <section className="card"><h2>Départements</h2>
      {s.departments.length ? <ul className="list">{s.departments.map((d) => <li key={d.id}><span>{d.name}<small> · {d.staff} employé{d.staff > 1 ? "s" : ""}</small></span><button type="button" className="link" aria-label={`Modifier ${d.name}`} onClick={() => { dept.reset(); setEdit(d); }}>Modifier</button></li>)}</ul> : <p className="muted">Aucun département.</p>}
      <p className="muted small">Pour en ajouter un, choisissez « Nouveau département » dans la fiche d’un employé.</p></section>
    </div>
    {edit && <Modal title="Modifier le département" onClose={() => setEdit(null)}>
      <form className="stack" onSubmit={onSubmit((f) => { void saveDept("Département enregistré.", () => api(`/departments/${edit.id}`, "PUT", { name: f.get("name") })); })}>
        <label>Nom<input name="name" defaultValue={edit.name} required maxLength={120} autoFocus /></label>
        <p className="muted small">Les reçus déjà émis gardent l’ancien nom.</p>{dept.alert}
        <div className="row">{edit.staff === 0 && <button type="button" className="danger" disabled={dept.busy} onClick={() => { void saveDept("Département supprimé.", () => api(`/departments/${edit.id}`, "DELETE")); }}>Supprimer</button>}<span className="spacer" /><button type="submit" className="primary" disabled={dept.busy}>Enregistrer</button></div>
      </form></Modal>}
  </div>;
}

const RIGHTS: Record<Role, string> = {
  admin: "Tout, y compris les paramètres, annuler un paiement et clôturer un mois.",
  comptable: "Paie et personnel : payer, saisir les avances, gérer les employés et les salaires.",
  lecteur: "Consulter seulement. Ne peut rien modifier.",
};
function RolePicker({ value, disabled }: { value: Role; disabled?: boolean }) {
  return <fieldset className="roles" disabled={disabled}><legend>Droits</legend>{(Object.keys(ROLES) as Role[]).map((r) =>
    <label key={r}><input type="radio" name="role" value={r} defaultChecked={r === value} /><span><b>{ROLES[r]}</b>{RIGHTS[r]}</span></label>)}</fieldset>;
}

function UsersTab({ me, show, fail, onRefresh }: Notify & { me: Me; onRefresh: () => void }) {
  const [users, setUsers] = useState<Account[] | null>(null);
  const [dialog, setDialog] = useState<{ kind: "new" } | { kind: "edit"; user: Account } | { kind: "password"; name: string; password: string } | null>(null);
  const { busy, run, reset, alert } = useSubmit();
  const load = useCallback(() => api<Account[]>("/users").then(setUsers).catch(fail), [fail]);
  useEffect(() => { void load(); }, [load]);
  if (!users) return <p className="muted">Chargement…</p>;
  const open = (d: typeof dialog) => { reset(); setDialog(d); };
  const update = (u: Account, change: Partial<Account>, text: string) => run(async () => {
    await api(`/users/${u.id}`, "PUT", { displayName: u.displayName, role: u.role, isActive: u.isActive, ...change });
    await load(); if (u.id === me.id) onRefresh(); setDialog(null); show(text);
  });
  return <section className="card">
    <div className="card-top"><h2>Utilisateurs</h2><button type="button" className="primary" onClick={() => open({ kind: "new" })}>Ajouter un utilisateur</button></div>
    <ul className="list">{users.map((u) => <li key={u.id}><span><b>{u.displayName}</b>{u.id === me.id && <small> · vous</small>}<br /><small>{u.username} · {ROLES[u.role]}</small></span>
      <span className="end">{!u.isActive ? <span className="pill">Désactivé</span> : u.locked ? <span className="pill warn">Bloqué 15 min</span> : u.mustChangePassword ? <span className="pill warn">Pas encore connecté</span> : null}
        <button type="button" className="link" aria-label={`Modifier ${u.displayName}`} onClick={() => open({ kind: "edit", user: u })}>Modifier</button></span></li>)}</ul>

    {dialog?.kind === "new" && <Modal title="Ajouter un utilisateur" onClose={() => setDialog(null)}>
      <form className="stack" onSubmit={onSubmit((f) => { void run(async () => {
        const r = await api<{ password: string }>("/users", "POST", { displayName: f.get("displayName"), username: f.get("username"), role: f.get("role") });
        await load(); setDialog({ kind: "password", name: String(f.get("displayName")), password: r.password });
      }); })}>
        <label>Nom<input name="displayName" required maxLength={80} autoComplete="off" autoFocus /></label>
        <label>Identifiant<input name="username" required pattern="[A-Za-z0-9_.\-]{3,40}" title="3 à 40 lettres, chiffres, points ou tirets" autoComplete="off" autoCapitalize="none" /></label>
        <RolePicker value="comptable" />{alert}<button type="submit" className="primary big" disabled={busy}>Créer le compte</button>
      </form></Modal>}

    {dialog?.kind === "edit" && <Modal title={dialog.user.displayName} sub={dialog.user.username} onClose={() => setDialog(null)}>
      <form className="stack" onSubmit={onSubmit((f) => { void update(dialog.user, { displayName: String(f.get("displayName")), role: (f.get("role") ?? dialog.user.role) as Role }, "Utilisateur enregistré."); })}>
        <label>Nom<input name="displayName" defaultValue={dialog.user.displayName} required maxLength={80} autoComplete="off" /></label>
        <RolePicker value={dialog.user.role} disabled={dialog.user.id === me.id} />
        {dialog.user.id === me.id && <p className="muted small">Seul un autre administrateur peut changer vos droits.</p>}{alert}
        <div className="row"><button type="submit" className="primary" disabled={busy}>Enregistrer</button><span className="spacer" />
          {dialog.user.id !== me.id && <>
            {dialog.user.isActive && <button type="button" disabled={busy} onClick={() => { void run(async () => { const r = await api<{ password: string }>(`/users/${dialog.user.id}/reset-password`, "POST"); await load(); setDialog({ kind: "password", name: dialog.user.displayName, password: r.password }); }); }}>Nouveau mot de passe</button>}
            <button type="button" className={dialog.user.isActive ? "danger" : ""} disabled={busy} onClick={() => { void update(dialog.user, { isActive: !dialog.user.isActive }, dialog.user.isActive ? "Compte désactivé et déconnecté." : "Compte réactivé."); }}>{dialog.user.isActive ? "Désactiver" : "Réactiver"}</button></>}</div>
      </form></Modal>}

    {dialog?.kind === "password" && <Modal title="Mot de passe temporaire" sub={dialog.name} onClose={() => setDialog(null)}>
      <p className="temp-password">{dialog.password}</p>
      <p>Donnez-le à cette personne. Elle choisira son propre mot de passe à la première connexion.</p>
      <p className="alert notice warn">Il ne sera plus affiché après la fermeture.</p>
      <button type="button" className="primary big" onClick={() => setDialog(null)}>C’est noté</button></Modal>}
  </section>;
}

/** One plain sentence per event. */
function sentence(r: LogRow, currency: string): ReactNode {
  const d = r.details, who = <b>{r.subject ?? "—"}</b>, money = (n: number) => formatMoney(Number(n), currency);
  const m = (v?: string | null) => (v ? monthLabel(v.slice(0, 7)).toLowerCase() : "");
  const t = (x?: { base: number; allowance: number; active: boolean }) => (!x ? "" : x.active ? money(x.base + x.allowance) : "hors paie");
  switch (r.action) {
    case "payment.recorded": return <>a payé {who} : {money(r.net ?? d.net)} pour {m(r.month)}</>;
    case "payment.signed": return <>a fait signer le reçu de {who} pour {m(r.month)}</>;
    case "payment.reversed": return <>a annulé le paiement de {who} pour {m(r.month)} ({money(r.net ?? d.net)}) : « {d.reason} »</>;
    case "adjustment.saved": return <>a modifié les retenues de {who} pour {m(d.month)} : avance {money(d.before.advance)} → {money(d.after.advance)}, autre {money(d.before.otherDeduction)} → {money(d.after.otherDeduction)}</>;
    case "period.closed": case "period.reopened": return r.action === "period.closed" ? <>a clôturé {m(r.month)}</> : <>a rouvert {m(r.month)} : « {d.reason} »</>;
    case "staff.created": return <>a ajouté {who} ({d.staffNo}), {t(d.terms)} dès {m(d.terms?.from)}</>;
    case "staff.updated": return <>a modifié la fiche de {who}</>;
    case "staff.terms_changed": return <>a changé le salaire ou la présence de {who} : {t(d.before)} → {t(d.after)} dès {m(d.after?.from)}</>;
    case "staff.terms_deleted": return <>a supprimé le changement de {m(d.before?.from)} pour {who} ({t(d.before)})</>;
    case "signature.deleted": return <>a supprimé la signature enregistrée de {who}</>;
    case "user.created": return <>a créé le compte de {who} ({ROLES[d.role as Role]})</>;
    case "user.updated": return <>a modifié le compte de {who} : {ROLES[d.before.role as Role]}{d.before.isActive ? "" : ", désactivé"} → {ROLES[d.after.role as Role]}{d.after.isActive ? "" : ", désactivé"}</>;
    case "user.password_reset": return <>a réinitialisé le mot de passe de {who}</>;
    case "password.changed": return <>a changé son mot de passe</>;
    case "school.updated": return <>a modifié les informations de l’école</>;
    case "rate.changed": return d.after === null ? <>a masqué les francs congolais</> : <>a réglé le taux : {d.before === null ? "" : `${formatFrancs(d.before)} → `}{formatFrancs(d.after)} pour 1 $, {d.cdfFirst ? "franc" : "dollar"} en premier</>;
    case "department.renamed": return <>a renommé le département {d.before} en {d.after}</>;
    case "department.deleted": return <>a supprimé le département {d.name}</>;
    case "backup.created": return <>a créé une sauvegarde</>;
    case "backup.downloaded": return <>a téléchargé une sauvegarde</>;
    case "backup.restored": return <>{d.by ? `: ${d.by} a restauré` : "a restauré"} la sauvegarde du {d.at ? formatDateTime(d.at) : "—"}</>;
    case "external.added": return <>a choisi le disque de sauvegarde {d.name}</>;
    case "external.removed": return <>a retiré le disque de sauvegarde {d.name}</>;
    case "external.password_changed": return <>a changé le mot de passe de récupération</>;
    case "legacy.imported": return <>a repris les données de l’ancien système : {d.staff} employés, {d.payments} paiements</>;
    default: return r.action;
  }
}

function LogTab({ fail }: Notify) {
  const [rows, setRows] = useState<LogRow[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [currency, setCurrency] = useState("USD");
  const load = useCallback((before?: number) => api<{ rows: LogRow[]; more: boolean }>(`/audit${before ? `?before=${before}` : ""}`).then((r) => { setRows((old) => (before ? [...old, ...r.rows] : r.rows)); setMore(r.more); }).catch(fail), [fail]);
  useEffect(() => { void api<SchoolSettings>("/school").then((s) => setCurrency(s.currency)).catch(fail).then(() => load()); }, [load, fail]);
  return <section className="card"><h2>Journal</h2><p className="muted">Qui a fait quoi. Le journal ne peut être ni modifié ni effacé depuis l’application.</p>
    {more === null ? <p className="muted">Chargement…</p> : <ol className="log">{rows.map((r) => <li key={r.id}><time dateTime={r.at}>{formatDateTime(r.at)}</time><span>{r.by ?? "ECO Paie"} {sentence(r, currency)}</span></li>)}</ol>}
    {more && <button type="button" onClick={() => { void load(rows.at(-1)!.id); }}>Voir la suite</button>}</section>;
}

const TABS = [["school", "École"], ["users", "Utilisateurs"], ["backups", "Sauvegardes"], ["log", "Journal"], ["me", "Mon compte"]] as const;

export function ParametresPage({ me, school, onSignedOut, onRefresh }: PageProps) {
  const admin = me.role === "admin";
  const [tab, setTab] = useState<(typeof TABS)[number][0]>(!admin ? "me" : location.hash === "#/parametres/backups" ? "backups" : "school");
  const [toast, show] = useToast();
  const fail = useCallback((e: unknown) => { if (e instanceof ApiError && e.status === 401) onSignedOut(); else show(message(e), true); }, [onSignedOut, show]);
  const notify = { show, fail };
  return <>
    {admin && <div className="segmented tabs" role="group" aria-label="Rubriques">{TABS.map(([k, label]) => <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}>{label}</button>)}</div>}
    {tab === "school" && <SchoolTab {...notify} onRefresh={onRefresh} />}
    {tab === "users" && <UsersTab {...notify} me={me} onRefresh={onRefresh} />}
    {tab === "backups" && <BackupsTab {...notify} school={school.name} onSignedOut={onSignedOut} />}
    {tab === "log" && <LogTab {...notify} />}
    {tab === "me" && <section className="card narrow"><h2>Mon compte</h2><p className="muted">{me.displayName} · {me.username} · {ROLES[me.role]}</p><PasswordForm onDone={() => show("Mot de passe changé.")} /></section>}
    {toast}
  </>;
}
