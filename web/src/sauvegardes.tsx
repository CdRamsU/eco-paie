import { type FormEvent, useCallback, useEffect, useState } from "react";
import { type Backup, api, formatDate, formatDateTime } from "./api.ts";
import { Modal, useSubmit } from "./ui.tsx";

interface Drive { path: string; name: string; writable: boolean; id: string | null }
interface External { configured: boolean; lastCopy: string | null; drives: { id: string; name: string; copiedAt: string | null; error: string | null; connected: boolean }[] }
interface Copy { drive: string; driveName: string; file: string; at: string; size: number }
interface Summary { school: string | null; staff: number; payments: number; lastPayment: string | null; at: string | null }
interface Opened { token: string; backup: Summary; current: Summary | null }
type From = { drive: string; file: string } | { upload: string } | { local: string };
type Notify = { show: (text: string, bad?: boolean) => void; fail: (e: unknown) => void };

const DAY = 86_400_000;
export const isOld = (at: string | null | undefined, days: number) => !at || Date.now() - Date.parse(at) > days * DAY;
const submit = (run: (f: FormData) => void) => (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); run(new FormData(e.currentTarget)); };
const KINDS: [string, string][] = [["-auto-", "automatique"], ["-manuel-", "manuelle"], ["-avant-restauration-", "avant une restauration"], ["-avant-mise-a-jour-", "avant une mise à jour"]];
const kindOf = (b: Backup) => KINDS.find(([k]) => b.name.includes(k))?.[1] ?? "autre";

function NewPassword() {
  return <>
    <label>Mot de passe de récupération<input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={200} /></label>
    <label>Répétez le mot de passe<input name="confirm" type="password" autoComplete="new-password" required /></label>
    <p className="alert notice warn">Au moins 12 caractères. Écrivez-le sur papier et gardez-le dans un coffre, loin du disque. Sans ce mot de passe, personne ne peut ouvrir les copies.</p>
  </>;
}
const chosen = (f: FormData) => { if (f.get("password") !== f.get("confirm")) throw new Error("Les deux mots de passe ne correspondent pas."); return f.get("password") as string; };

function DriveDialog({ configured, onClose, onDone }: { configured: boolean; onClose: () => void; onDone: (x: External) => void }) {
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [path, setPath] = useState("");
  const { busy, run, alert } = useSubmit();
  const look = () => run(async () => { const d = await api<Drive[]>("/external/drives"), ok = d.filter((x) => x.writable); setDrives(d); setPath((p) => (ok.some((x) => x.path === p) ? p : ok.length === 1 ? ok[0]!.path : "")); });
  useEffect(() => { void look(); }, []); // eslint-disable-line
  return <Modal title={configured ? "Ajouter un disque" : "Choisir un disque"} sub="Prenez un disque ou une clé que vous pouvez débrancher. Une copie chiffrée y sera faite chaque jour où il est branché." onClose={onClose}>
    <form className="stack" onSubmit={submit((f) => { void run(async () => { onDone(await api<External>("/external/drives", "POST", { path, password: configured ? undefined : chosen(f) })); }); })}>
      {drives && !drives.length && <p className="alert notice warn">Aucun disque trouvé. Branchez le disque ou la clé USB, attendez quelques secondes, puis cherchez de nouveau.</p>}
      {!!drives?.length && <fieldset className="roles"><legend>Disques branchés</legend>{drives.map((d) => <label key={d.path}><input type="radio" name="drive" checked={path === d.path} disabled={!d.writable} onChange={() => setPath(d.path)} />
        <span><b>{d.name}</b>{!d.writable ? "Lecture seule sur cet ordinateur : impossible d’y faire une copie." : d.id ? "Contient déjà des copies ECO Paie." : "Ses autres fichiers ne seront pas touchés."}</span></label>)}</fieldset>}
      <button type="button" disabled={busy} onClick={() => void look()}>Chercher de nouveau</button>
      {!configured && path && <NewPassword />}
      {alert}<button type="submit" className="primary big" disabled={busy || !path}>{busy ? "Veuillez patienter…" : "Utiliser ce disque"}</button>
    </form>
  </Modal>;
}

/** Printed and kept in a safe. The password is written by hand: it never goes through the printer. */
function SheetDialog({ school, onClose }: { school: string; onClose: () => void }) {
  return <Modal title="Fiche de récupération" sub="À imprimer et à garder loin du disque." onClose={onClose}>
    <article className="recovery">
      <h3>ECO Paie : retrouver les données de la paie</h3>
      <p><b>{school}</b><br />Fiche imprimée le {formatDate(new Date().toISOString())}</p>
      <p>Mot de passe de récupération, à écrire à la main :</p><div className="write" />
      <p>Où se trouve le disque :</p><div className="write" />
      <ol><li>Installez ECO Paie sur le nouvel ordinateur, puis ouvrez-le.</li><li>Branchez le disque de sauvegarde.</li><li>Cliquez sur « Restaurer mes données ».</li><li>Choisissez la copie la plus récente, en haut de la liste.</li><li>Tapez le mot de passe de récupération.</li><li>Vérifiez le résumé, puis cliquez sur « Restaurer ».</li><li>Connectez-vous avec votre identifiant et votre mot de passe habituels.</li></ol>
      <p>N’utilisez ensuite qu’un seul ordinateur pour la paie. Sans le mot de passe de récupération, les copies ne peuvent pas être ouvertes.</p>
    </article>
    <button type="button" className="primary big no-print" onClick={() => window.print()}>Imprimer</button>
  </Modal>;
}

/** Choose a copy, give its password, see what it contains, confirm. Also used on a new computer, before any account exists. */
export function RestoreDialog({ local, onClose, onDone }: { local?: Backup; onClose: () => void; onDone: () => void }) {
  const [copies, setCopies] = useState<Copy[] | null>(null);
  const [from, setFrom] = useState<{ source: From; label: string } | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [done, setDone] = useState(false);
  const { busy, run, reset, alert } = useSubmit();
  const look = () => run(async () => setCopies(await api<Copy[]>("/restore/copies")));
  const open = (source: From, password?: string) => run(async () => setOpened(await api<Opened>("/restore/open", "POST", { from: source, password })));
  useEffect(() => { void (local ? open({ local: local.name }) : look()); }, []); // eslint-disable-line
  const upload = (file?: File) => { if (file) void run(async () => {
    const res = await fetch("/api/restore/upload", { method: "POST", headers: { "x-eco-paie": "1", "content-type": "application/octet-stream" }, body: file }), body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error ?? "Le fichier n’a pas pu être lu.");
    setFrom({ source: { upload: body.upload }, label: file.name });
  }); };
  const back = () => { reset(); setOpened(null); setFrom(null); if (local) onClose(); };
  const finish = () => { onClose(); onDone(); };

  if (done) return <Modal title="Données restaurées" onClose={finish}><p className="alert notice ok">La restauration est terminée. Connectez-vous avec l’identifiant et le mot de passe que vous utilisiez avec ces données.</p><button type="button" className="primary big" onClick={finish}>Se connecter</button></Modal>;
  if (opened) {
    const { backup: b, current: c } = opened, newer = c && (c.lastPayment ?? "") > (b.lastPayment ?? "");
    const row = (label: string, value: (s: Summary) => string | number) => <tr><th>{label}</th><td>{value(b)}</td>{c && <td>{value(c)}</td>}</tr>;
    return <Modal title="Vérifiez avant de restaurer" onClose={() => { if (!busy) onClose(); }}>
      <table className="compare"><thead><tr><th /><th>Sauvegarde</th>{c && <th>Maintenant</th>}</tr></thead><tbody>
        {row("École", (s) => s.school ?? "—")}{row("Date", (s) => (s.at ? formatDateTime(s.at) : "aujourd’hui"))}{row("Employés", (s) => s.staff)}{row("Paiements", (s) => s.payments)}{row("Dernier paiement", (s) => (s.lastPayment ? formatDateTime(s.lastPayment) : "aucun"))}</tbody></table>
      {newer && <p className="alert notice warn">Vos données actuelles sont plus récentes que cette sauvegarde. Les paiements faits depuis disparaîtront de l’application.</p>}
      {c && <p className="muted">Toutes les données actuelles seront remplacées. Elles sont d’abord sauvegardées, et vous pourrez revenir en arrière.</p>}
      <form className="stack" onSubmit={submit((f) => { void run(async () => { await api("/restore/run", "POST", { token: opened.token, password: f.get("password") ?? undefined }); setDone(true); }); })}>
        {c && <label>Votre mot de passe ECO Paie<input name="password" type="password" autoComplete="current-password" required autoFocus /></label>}
        {alert}<div className="row"><button type="button" disabled={busy} onClick={back}>Retour</button><button type="submit" className={c ? "danger" : "primary"} disabled={busy}>{busy ? "Restauration… ne fermez pas" : "Restaurer"}</button></div>
      </form></Modal>;
  }
  if (from) return <Modal title="Mot de passe de récupération" sub={from.label} onClose={onClose}>
    <form className="stack" onSubmit={submit((f) => void open(from.source, f.get("password") as string))}>
      <label>Mot de passe de récupération<input name="password" type="password" autoComplete="off" required autoFocus /></label>
      <p className="muted small">Celui écrit sur la fiche de récupération au moment de cette copie. Ce n’est pas votre mot de passe de connexion.</p>
      {alert}<div className="row"><button type="button" disabled={busy} onClick={back}>Retour</button><button type="submit" className="primary" disabled={busy}>{busy ? "Vérification…" : "Continuer"}</button></div>
    </form></Modal>;
  if (local) return <Modal title="Restaurer une sauvegarde" onClose={onClose}>{alert || <p className="muted" role="status">Lecture de la sauvegarde…</p>}</Modal>;
  return <Modal title="Restaurer mes données" sub="Branchez le disque, puis choisissez une copie. La plus récente est en haut." onClose={onClose}>
    {copies && !copies.length && <p className="alert notice warn">Aucune copie trouvée. Branchez le disque de sauvegarde, attendez quelques secondes, puis cherchez de nouveau.</p>}
    {!!copies?.length && <ul className="tasks copies">{copies.map((c) => <li key={c.drive + c.file}><button type="button" disabled={busy} onClick={() => { reset(); setFrom({ source: { drive: c.drive, file: c.file }, label: `${c.driveName}, ${formatDateTime(c.at)}` }); }}><span><b>{formatDateTime(c.at)}</b><small>{c.driveName}</small></span></button></li>)}</ul>}
    {alert}
    <div className="row"><button type="button" disabled={busy} onClick={() => void look()}>Chercher de nouveau</button>
      <label className="filebtn">Choisir un fichier…<input type="file" accept=".ecopaie" disabled={busy} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ""; }} /></label></div>
  </Modal>;
}

type Dialog = "drive" | "sheet" | "password" | "restore" | { local: Backup } | { remove: External["drives"][number] } | null;
export function BackupsTab({ school, show, fail, onSignedOut }: Notify & { school: string; onSignedOut: () => void }) {
  const [data, setData] = useState<{ folder: string; backups: Backup[] } | null>(null);
  const [ext, setExt] = useState<External | null>(null);
  const [remote, setRemote] = useState(""); // opened from a phone: this part stays on the computer
  const [dialog, setDialog] = useState<Dialog>(null);
  const { busy, run, alert } = useSubmit();
  const load = useCallback(async () => {
    await api<{ folder: string; backups: Backup[] }>("/backups").then(setData).catch(fail);
    await api<External>("/external").then(setExt).catch((e) => { if (e.status === 403) setRemote(e.message); else fail(e); });
  }, [fail]);
  useEffect(() => { void load(); const t = setInterval(() => void load(), 30_000); return () => clearInterval(t); }, [load]);
  if (!data || (!ext && !remote)) return <p className="muted">Chargement…</p>;
  const last = data.backups[0], undo = data.backups.find((b) => b.name.includes("-avant-restauration-") && !isOld(b.at, 7)), connected = ext?.drives.some((d) => d.connected);
  const saved = (text: string) => (x: External) => { setExt(x); setDialog(null); show(text); void load(); };
  return <>
    <section className="card"><div className="card-top"><h2>Copies sur un disque externe</h2>{ext && !!ext.drives.length && <button type="button" className="primary" disabled={busy || !connected} onClick={() => { void run(async () => {
      const x = await api<External>("/external/copy", "POST"), bad = x.drives.find((d) => d.connected && d.error); setExt(x); void load(); show(bad ? `${bad.name} : ${bad.error}` : "Copie faite et vérifiée. Vous pouvez éjecter le disque.", !!bad); }); }}>{busy ? "Copie…" : "Copier maintenant"}</button>}</div>
      {remote ? <p className="alert notice info">{remote}</p> : ext && (!ext.drives.length ? <>
        <p className="alert notice warn">Vos données ne sont que sur cet ordinateur. S’il est volé ou tombe en panne, elles sont perdues.</p>
        <p className="muted">Choisissez un disque ou une clé USB. ECO Paie y fera chaque jour une copie chiffrée : sans le mot de passe de récupération, un voleur ne peut pas lire les salaires.</p>
        <button type="button" className="primary" onClick={() => setDialog("drive")}>Choisir un disque</button>
      </> : <>
        <p className={`alert notice ${isOld(ext.lastCopy, 3) ? "warn" : "ok"}`}>{isOld(ext.lastCopy, 3) ? `${ext.lastCopy ? `Aucune copie depuis le ${formatDate(ext.lastCopy)}` : "Aucune copie pour le moment"}. Branchez le disque : la copie se fera seule.` : `Vos données sont protégées. Dernière copie : ${formatDateTime(ext.lastCopy!)}.`}</p>
        <ul className="list">{ext.drives.map((d) => <li key={d.id}><span>{d.name}<small> · {d.connected ? "branché" : "non branché"} · {d.copiedAt ? `dernière copie le ${formatDateTime(d.copiedAt)}` : "aucune copie"}</small>{d.error && <small className="bad">{d.error}</small>}</span><button type="button" className="link" aria-label={`Retirer ${d.name}`} onClick={() => setDialog({ remove: d })}>Retirer</button></li>)}</ul>
        <p className="muted small">Le mieux : deux disques échangés chaque semaine, dont un gardé hors de l’école. Les 30 dernières copies sont conservées sur chacun.</p>
        {alert}
        <div className="row wrap"><button type="button" onClick={() => setDialog("drive")}>Ajouter un disque</button><button type="button" onClick={() => setDialog("sheet")}>Fiche de récupération</button><button type="button" onClick={() => setDialog("password")}>Changer le mot de passe</button></div>
      </>)}</section>

    {!remote && <section className="card"><div className="card-top"><h2>Restaurer</h2><button type="button" onClick={() => setDialog("restore")}>Restaurer mes données</button></div>
      <p className="muted">Remet les données d’une copie à la place de celles d’aujourd’hui. Vous verrez ce qu’elle contient avant de confirmer.</p>
      {undo && <p className="alert notice info">Les données d’avant la restauration du {formatDateTime(undo.at)} sont gardées. <button type="button" className="link" onClick={() => setDialog({ local: undo })}>Annuler la restauration</button></p>}</section>}

    <section className="card"><div className="card-top"><h2>Sur cet ordinateur</h2><button type="button" disabled={busy} onClick={() => { void run(async () => { await api("/backups", "POST"); await load(); show("Sauvegarde créée et vérifiée."); }); }}>Sauvegarder maintenant</button></div>
      <p className={`alert notice ${isOld(last?.at, 2) ? "warn" : "ok"}`}>{last ? `Dernière sauvegarde : ${formatDateTime(last.at)}.` : "Aucune sauvegarde pour le moment."}</p>
      <p className="muted">Une par jour où l’application est ouverte. Les 30 dernières sont gardées.{ext?.configured ? " Un fichier téléchargé est chiffré avec le mot de passe de récupération." : " Un fichier téléchargé n’est pas chiffré tant que vous n’avez pas choisi un disque et un mot de passe de récupération."}</p>
      {!ext?.drives.length && alert}
      <ul className="list">{data.backups.map((b) => <li key={b.name}><span>{formatDateTime(b.at)}<small> · {kindOf(b)} · {Math.max(0.1, b.size / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} Mo</small></span>
        <span className="end">{!remote && <button type="button" className="link" aria-label={`Restaurer la sauvegarde du ${formatDateTime(b.at)}`} onClick={() => setDialog({ local: b })}>Restaurer</button>}<a href={`/api/backups/${b.name}`} download aria-label={`Télécharger la sauvegarde du ${formatDateTime(b.at)}`}>Télécharger</a></span></li>)}</ul>
      <p className="muted small">Dossier : {data.folder}</p></section>

    {dialog === "drive" && ext && <DriveDialog configured={ext.configured} onClose={() => setDialog(null)} onDone={(x) => { const first = !ext.configured; saved("Première copie faite et vérifiée.")(x); if (first) setDialog("sheet"); }} />}
    {dialog === "sheet" && <SheetDialog school={school} onClose={() => setDialog(null)} />}
    {dialog === "password" && <PasswordDialog onClose={() => setDialog(null)} onDone={(x) => { saved("Mot de passe de récupération changé.")(x); setDialog("sheet"); }} />}
    {(dialog === "restore" || (dialog && typeof dialog === "object" && "local" in dialog)) && <RestoreDialog local={typeof dialog === "object" ? dialog.local : undefined} onClose={() => setDialog(null)} onDone={onSignedOut} />}
    {dialog && typeof dialog === "object" && "remove" in dialog && <RemoveDialog drive={dialog.remove} onClose={() => setDialog(null)} onDone={saved("Disque retiré.")} />}
  </>;
}
function PasswordDialog({ onClose, onDone }: { onClose: () => void; onDone: (x: External) => void }) {
  const { busy, run, alert } = useSubmit();
  return <Modal title="Changer le mot de passe de récupération" onClose={onClose}>
    <form className="stack" onSubmit={submit((f) => { void run(async () => onDone(await api<External>("/external/password", "PUT", { password: chosen(f) }))); })}>
      <NewPassword /><p className="muted">Les copies déjà faites gardent l’ancien mot de passe : conservez l’ancienne fiche avec la nouvelle.</p>
      {alert}<button type="submit" className="primary big" disabled={busy}>Changer le mot de passe</button></form></Modal>;
}
function RemoveDialog({ drive, onClose, onDone }: { drive: External["drives"][number]; onClose: () => void; onDone: (x: External) => void }) {
  const { busy, run, alert } = useSubmit();
  return <Modal title={`Retirer ${drive.name} ?`} onClose={onClose}><p>ECO Paie n’y fera plus de copie. Les copies déjà présentes sur le disque ne sont pas effacées.</p>
    {alert}<div className="row"><button type="button" onClick={onClose}>Garder</button><button type="button" className="danger" disabled={busy} onClick={() => { void run(async () => onDone(await api<External>(`/external/drives/${drive.id}`, "DELETE"))); }}>Retirer le disque</button></div></Modal>;
}
