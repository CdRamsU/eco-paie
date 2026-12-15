import { type FormEvent, type ReactNode, StrictMode, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, type Me, type School, type Status, ROLES, api, message } from "./api.ts";
import { PaiePage } from "./paie.tsx";
import { ParametresPage, PasswordForm } from "./parametres.tsx";
import { PersonnelPage } from "./personnel.tsx";
import { RapportsPage } from "./rapports.tsx";
import { RestoreDialog } from "./sauvegardes.tsx";
import { StatistiquesPage } from "./statistiques.tsx";
import { TableauPage } from "./tableau.tsx";
import { CurrencyContext, Icon, type IconName, type PageProps } from "./ui.tsx";
import "./base.css";
import "./paie.css";

const THEME_KEY = "eco_paie_theme";
const applyTheme = (t: string) => document.documentElement.setAttribute("data-theme", t);
const storedTheme = () => { try { return localStorage.getItem(THEME_KEY) === "dark" ? "dark" : "light"; } catch { return "light"; } };
applyTheme(storedTheme());

const PAGES: { hash: string; icon: IconName; label: string; short?: string; Page: (p: PageProps) => ReactNode }[] = [
  { hash: "#/", icon: "home", label: "Tableau de bord", short: "Accueil", Page: TableauPage },
  { hash: "#/paie", icon: "pay", label: "Paie", Page: PaiePage },
  { hash: "#/personnel", icon: "users", label: "Personnel", Page: PersonnelPage },
  { hash: "#/rapports", icon: "file", label: "Rapports", Page: RapportsPage },
  { hash: "#/statistiques", icon: "stats", label: "Statistiques", short: "Stats", Page: StatistiquesPage },
];
const SETTINGS: (typeof PAGES)[number] = { hash: "#/parametres", icon: "settings", label: "Paramètres", short: "Réglages", Page: ParametresPage };
const ALL = [...PAGES, SETTINGS];

function Logo({ school }: { school: School | null }) {
  return school?.logo ? <img className="logo school" src={school.logo} alt="" /> : <span className="logo">EP</span>;
}

/** Sign in, or on the very first run, name the school and create the administrator. */
function Entry({ status, onDone }: { status: Status; onDone: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const setup = status.needsSetup;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.currentTarget));
    if (setup && body.password !== body.confirm) return setError("Les deux mots de passe ne correspondent pas.");
    setBusy(true); setError("");
    try { await api(setup ? "/setup" : "/login", "POST", body); onDone(); } catch (err) { setError(message(err)); setBusy(false); }
  }
  return (
    <main className="center">
      <form className="card login" onSubmit={submit}>
        <div className="entry-head"><Logo school={status.school} /><div><h1>ECO Paie</h1><p className="muted">{setup ? "Première utilisation" : status.school?.name}</p></div></div>
        {setup && <>
          <label>Nom de l’école<input name="schoolName" defaultValue={status.school?.name ?? ""} required maxLength={120} /></label>
          <label>Ville<input name="location" defaultValue={status.school?.location ?? ""} maxLength={120} /></label>
          <label>Votre nom<input name="displayName" autoComplete="name" required maxLength={80} /></label>
        </>}
        <label>Identifiant<input name="username" autoComplete="username" autoCapitalize="none" required /></label>
        <label>Mot de passe<input name="password" type="password" autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 12 : undefined} /></label>
        {setup && <label>Répétez le mot de passe<input name="confirm" type="password" autoComplete="new-password" required /></label>}
        {setup && <p className="muted small">Au moins 12 caractères. Vous serez l’administrateur.</p>}
        {error && <p className="alert error" role="alert">{error}</p>}
        <button type="submit" className="primary" disabled={busy}>{setup ? "Créer et commencer" : "Se connecter"}</button>
        {setup && <div className="or"><span>ou, si vous avez déjà utilisé ECO Paie</span><button type="button" onClick={() => setRestoring(true)}>Restaurer mes données</button></div>}
      </form>
      {restoring && <RestoreDialog onClose={() => setRestoring(false)} onDone={onDone} />}
    </main>
  );
}

function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState("");
  const [theme, setTheme] = useState(storedTheme);
  const [hash, setHash] = useState(location.hash);
  useEffect(() => { const on = () => setHash(location.hash); addEventListener("hashchange", on); return () => removeEventListener("hashchange", on); }, []);
  const refresh = useCallback(async () => {
    try {
      setError("");
      const s = await api<Status>("/status");
      const user = s.needsSetup ? null : await api<Me>("/me").catch((e) => { if (e instanceof ApiError && e.status === 401) return null; throw e; });
      setStatus(s); setMe(user);
    } catch (e) { setError(message(e)); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const signedOut = useCallback(() => setMe(null), []);

  if (error) return <main className="center"><p className="alert error" role="alert">{error}</p><button type="button" onClick={refresh}>Réessayer</button></main>;
  if (!status) return null;
  if (!me || !status.school) return <Entry status={status} onDone={refresh} />;
  if (me.mustChangePassword) return (
    <main className="center"><div className="card login">
      <div className="entry-head"><Logo school={status.school} /><div><h1>Choisissez votre mot de passe</h1><p className="muted">{me.displayName}</p></div></div>
      <PasswordForm label="Mot de passe temporaire" onDone={refresh} />
      <button type="button" className="link" onClick={async () => { await api("/logout", "POST").catch(() => {}); setMe(null); }}>Se déconnecter</button>
    </div></main>
  );
  const toggle = () => { const next = theme === "dark" ? "light" : "dark"; setTheme(next); applyTheme(next); try { localStorage.setItem(THEME_KEY, next); } catch { /* private mode */ } };
  const current = ALL.find((p) => p.hash !== "#/" && (hash === p.hash || hash.startsWith(`${p.hash}/`))) ?? ALL[0]!;
  const link = (p: (typeof ALL)[number]) => <a key={p.hash} className={p === current ? "navbtn active" : "navbtn"} href={p.hash} aria-current={p === current ? "page" : undefined}><Icon name={p.icon} /><span className={p.short && "long"}>{p.label}</span>{p.short && <span className="short" aria-hidden="true">{p.short}</span>}</a>;
  return (
    <CurrencyContext value={status.school}>
    <div className="term">
      <aside className="sidebar">
        <div className="brand"><Logo school={status.school} /><span className="brand-text"><span>ECO Paie</span><small>{status.school.name}</small></span></div>
        <nav className="mainnav" aria-label="Menu principal">
          {PAGES.map(link)}
          {link(SETTINGS)}
        </nav>
        <div className="sidebar-foot">
          <div className="whoami">{me.displayName}<small>{ROLES[me.role]}</small></div>
          <button type="button" className="sidebar-back" onClick={async () => { await api("/logout", "POST").catch(() => {}); setMe(null); }}><Icon name="logout" /><span>Se déconnecter</span></button>
        </div>
      </aside>
      <div className="content">
        <header className="tbar slim"><h1>{current.label}</h1><button type="button" className="tb-icon-button" aria-label="Mode sombre" aria-pressed={theme === "dark"} onClick={toggle}><Icon name={theme === "dark" ? "sun" : "moon"} /></button></header>
        <main className="body"><current.Page key={hash} me={me} school={status.school} onSignedOut={signedOut} onRefresh={refresh} /></main>
      </div>
    </div>
    </CurrencyContext>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
