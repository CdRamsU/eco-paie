import { type ReactNode, createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Currencies, type Me, type School, formatFrancs, formatMoney, message } from "./api.ts";

export interface PageProps { me: Me; school: School; onSignedOut: () => void; onRefresh: () => void }

export const CurrencyContext = createContext<Currencies>({ currency: "USD", cdfRate: null, cdfFirst: false });
/** rate: the rate of that payment (null: none). cdf: a total already added up in francs. Neither: today's rate. */
interface InFrancs { rate?: number | null; cdf?: number | null }
export function moneyParts(c: Currencies, n: number, { rate = c.cdfRate, cdf }: InFrancs = {}): [string, string | null] {
  const francs = cdf !== undefined ? cdf ?? (n === 0 && c.cdfRate !== null ? 0 : null) : rate === null ? null : (Math.round(n * 100) * rate) / 100;
  const book = formatMoney(n, c.currency);
  if (francs === null) return [book, null];
  return c.cdfFirst ? [formatFrancs(francs), book] : [book, formatFrancs(francs)];
}
/** Main currency in dark bold, the other one below in gray. */
export function Money({ n, minus, ...francs }: { n: number; minus?: boolean } & InFrancs) {
  const [main, other] = moneyParts(useContext(CurrencyContext), n, francs), sign = minus ? "− " : "";
  return <span className={other ? "money dual" : "money"}><span>{sign}{main}</span>{other && <small>{sign}{other}</small>}</span>;
}
/** For sentences and buttons: the main currency, or both. */
export function useMoneyText() {
  const c = useContext(CurrencyContext);
  return { main: (n: number, f?: InFrancs) => moneyParts(c, n, f)[0], both: (n: number, f?: InFrancs) => { const [a, b] = moneyParts(c, n, f); return b ? `${a} (${b})` : a; } };
}

const PATHS = {
  home: <><path d="m3 11 9-8 9 8" /><path d="M5 9.5V20a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9.5M10 21v-6h4v6" /></>,
  pay: <><rect x="2" y="6" width="20" height="13" rx="2" /><circle cx="12" cy="12.5" r="2.6" /><path d="M6 10v.01M18 15v.01" /></>,
  users: <><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8" /></>,
  file: <><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z" /><path d="M14 3v6h6M9 14l2 2 4-4" /></>,
  stats: <><path d="M21.21 15.89A10 10 0 1 1 8 2.83" /><path d="M22 12A10 10 0 0 0 12 2v10z" /></>,
  settings: <><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5M21 12H9" /></>,
  moon: <path d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z" />,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  left: <path d="m15 5-7 7 7 7" />, right: <path d="m9 5 7 7-7 7" />, close: <path d="M18 6 6 18M6 6l12 12" />,
  lock: <><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
} as const;
export type IconName = keyof typeof PATHS;
export const Icon = ({ name }: { name: IconName }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{PATHS[name]}</svg>
);

/** Short confirmation at the bottom of the screen. Errors stay longer. */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), toast.bad ? 8000 : 4000); return () => clearTimeout(t); }, [toast]);
  const show = useCallback((text: string, bad = false) => setToast({ text, bad }), []);
  return [toast && <div className={`toast${toast.bad ? " bad" : ""}`} role={toast.bad ? "alert" : "status"}>{toast.text}</div>, show] as const;
}

/** Runs the request, shows its error in the form, and blocks double clicks. */
export function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = async (action: () => Promise<void>) => { setBusy(true); setError(""); try { await action(); } catch (e) { setError(message(e)); } finally { setBusy(false); } };
  return { busy, run, reset: () => setError(""), alert: error && <p className="alert error" role="alert">{error}</p> };
}

/** Native modal dialog (focus trap, Escape). Rendered outside #root so a receipt can be printed on its own. */
export function Modal({ title, sub, onClose, children }: { title: string; sub?: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close(); }, []);
  return createPortal(
    <dialog ref={ref} className="modal" aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header className="modal-head">
        <div><h2>{title}</h2>{sub && <p className="muted">{sub}</p>}</div>
        <button type="button" className="tb-icon-button" aria-label="Fermer" onClick={onClose}><Icon name="close" /></button>
      </header>
      <div className="modal-body">{children}</div>
    </dialog>, document.body);
}
