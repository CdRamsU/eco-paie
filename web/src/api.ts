export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}
export async function api<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method, headers: { "x-eco-paie": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new ApiError(0, "ECO Paie ne répond pas. Vérifiez que l’application est démarrée."); }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "ECO Paie ne répond pas correctement.");
  return data as T;
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Amounts are in `currency`. cdfRate: francs for 1 dollar, null when francs are not shown. */
export interface Currencies { currency: string; cdfRate: number | null; cdfFirst: boolean }
export interface School extends Currencies { name: string; location: string; logo: string | null }
export interface Status { needsSetup: boolean; school: School | null }
export type Role = "admin" | "comptable" | "lecteur";
export const ROLES: Record<Role, string> = { admin: "Administrateur", comptable: "Comptable", lecteur: "Lecture seule" };
export interface Me { id: string; username: string; displayName: string; role: Role; mustChangePassword: boolean }
export type SignatureMethod = "pad" | "reused" | "imported" | null;
interface Amounts { gross: number; advance: number; otherDeduction: number; schoolFeeDeduction: number; totalDeductions: number; net: number; note: string }
export interface Line extends Amounts {
  staffId: string; staffNo: string; fullName: string; jobTitle: string; department: string;
  paymentId: string | null; paidAt: string | null; signatureMethod: SignatureMethod; hasSavedSignature: boolean; cdfRate: number | null;
}
/** Totals in francs, added up by the database. */
export type Francs<K extends string> = { [P in `${K}Cdf`]: number | null };
export interface Month {
  month: string; closedAt: string | null; closedBy: string | null; currency: string; signatory: string; lines: Line[];
  totals: { staff: number; paid: number; unsigned: number; unbalanced: number; gross: number; deductions: number; net: number; netPaid: number; netRemaining: number } & Francs<"gross" | "deductions" | "net" | "netPaid" | "netRemaining">;
}
export interface Payment extends Amounts {
  id: string; month: string; staffNo: string; fullName: string; jobTitle: string; department: string;
  source: "app" | "import" | "import_paper"; paidAt: string; paidBy: string | null;
  signatureMethod: SignatureMethod; signatureImage: string | null; signedAt: string | null; hasSavedSignature: boolean; cdfRate: number | null;
}

export interface Terms { base: number; allowance: number; schoolFeeDeduction: number; active: boolean }
export interface Identity { fullName: string; jobTitle: string; subject: string; contractType: string; department: string }
export interface Staff extends Identity, Terms { id: string; staffNo: string; nextFrom: string | null; nextActive: boolean | null }
export interface StaffList { currency: string; departments: string[]; staff: Staff[] }
export interface StaffFile extends Staff {
  history: (Terms & { from: string })[]; savedSignature: string | null;
  payments: { id: string; month: string; net: number; cdfRate: number | null; signatureMethod: SignatureMethod }[];
}

export interface Account { id: string; username: string; displayName: string; role: Role; isActive: boolean; mustChangePassword: boolean; locked: boolean | null }
export interface SchoolSettings extends Currencies { name: string; location: string; signatory: string; staffPrefix: string; logo: string | null; yearStartMonth: number; reportFooter: string; hasPayments: boolean; departments: { id: string; name: string; staff: number }[] }
export interface Backup { name: string; at: string; size: number; auto: boolean }
export interface LogRow { id: number; at: string; by: string | null; action: string; subject: string | null; month: string | null; net: number | null; details: Record<string, any> }

/** Accepts « 1 250,50 ». NaN when it is not an amount. */
export const parseAmount = (raw: string) => Number(raw.replace(/\s/g, "").replace(",", ".") || 0);
export const searchable = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
export const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
export const formatMoney = (n: number, currency: string) => n.toLocaleString("fr-FR", { style: "currency", currency, currencyDisplay: "narrowSymbol" });
export const formatFrancs = (n: number) => `${Math.round(n).toLocaleString("fr-FR")}\u00a0Fc`;
export const formatDate = (v: string) => new Date(v).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
export const formatDateTime = (v: string) => new Date(v).toLocaleString("fr-FR", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export function monthLabel(m: string) {
  const s = new Date(`${m}-15T12:00`).toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
  return s[0]!.toUpperCase() + s.slice(1);
}
export function shiftMonth(m: string, by: number) {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const i = y * 12 + mo - 1 + by;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
}
