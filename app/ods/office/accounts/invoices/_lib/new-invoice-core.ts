// ODS T9 · Back Office › Accounts › Invoices — "New invoice" (a manual service proforma).
// Pure helpers only (no I/O), so the drawer and the server action apply exactly the same rules. The RPC
// issue_service_proforma checks again server-side: it allows only Finance (can('finance','create')) and only the four
// services below, and it raises INVALID_AMOUNT when the lines do not add up to more than zero.

/** The services issue_service_proforma accepts (migration 272). Turnkey has its own RPC and is deliberately absent. */
export const INVOICE_SERVICES = [
  ['sourcing', 'Sourcing'],
  ['dropship', 'Dropshipping'],
  ['warehouse', 'Warehouse (3PL)'],
  ['brand', 'Make My Brand'],
] as const;
export type InvoiceService = (typeof INVOICE_SERVICES)[number][0];
export const isInvoiceService = (v: string): v is InvoiceService => INVOICE_SERVICES.some(([id]) => id === v);

/** Octopus trades in USD; CNY and HKD are here because documents already carry them. */
export const INVOICE_CURRENCIES = ['USD', 'CNY', 'HKD'] as const;
export const isInvoiceCurrency = (v: string) => (INVOICE_CURRENCIES as readonly string[]).includes(v);

export const MAX_LINES = 20;

export type NewInvoiceLine = { description: string; qty: string; unitPrice: string };
export type NewInvoiceInput = { orgId: string; service: string; title: string; reference: string; currency: string; lines: NewInvoiceLine[] };
export type NewInvoiceErrors = { orgId?: string; service?: string; title?: string; currency?: string; form?: string; lines: Record<number, string> };

export type NewInvoiceOutcome =
  | { kind: 'saved'; id: string; number: string | null; message: string }
  | { kind: 'error'; message: string };

export const EMPTY_LINE: NewInvoiceLine = { description: '', qty: '1', unitPrice: '' };
export const emptyInvoice = (): NewInvoiceInput => ({ orgId: '', service: 'sourcing', title: '', reference: '', currency: 'USD', lines: [{ ...EMPTY_LINE }] });

/** A row counts once it has a description or a price; a wholly blank row is ignored rather than failing the form. */
export const lineUsed = (l: NewInvoiceLine) => Boolean(l.description.trim() || l.unitPrice.trim());

const num = (raw: string) => Number(String(raw ?? '').replace(/,/g, '').trim());

/** Minor units (cents) for one line, rounded once at the end. NaN when the figures are not numbers. */
export function lineMinor(l: NewInvoiceLine): number {
  const qty = l.qty.trim() === '' ? 1 : num(l.qty);
  const unit = num(l.unitPrice);
  if (!Number.isFinite(qty) || !Number.isFinite(unit)) return NaN;
  return Math.round(qty * unit * 100);
}

/** Subtotal of the rows in use. VAT (if the legal entity charges it) is added by the RPC, not here. */
export function subtotalMinor(lines: NewInvoiceLine[]): number {
  let total = 0;
  for (const l of lines) {
    if (!lineUsed(l)) continue;
    const m = lineMinor(l);
    if (!Number.isFinite(m)) return NaN;
    total += m;
  }
  return total;
}

/** Form checks before anything is issued. */
export function validateInvoice(input: NewInvoiceInput): NewInvoiceErrors {
  const e: NewInvoiceErrors = { lines: {} };
  if (!/^[0-9a-f-]{36}$/i.test(input.orgId.trim())) e.orgId = 'Choose the customer this invoice is for.';
  if (!isInvoiceService(input.service)) e.service = 'Choose the service.';
  const title = input.title.trim();
  if (title.length < 3) e.title = 'Give the invoice a title (3 characters or more).';
  else if (title.length > 120) e.title = 'Use 120 characters or fewer.';
  if (input.reference.trim().length > 80) e.form = 'Use 80 characters or fewer for the reference.';
  if (!isInvoiceCurrency(input.currency)) e.currency = 'Choose the currency.';

  const used = input.lines.filter(lineUsed);
  if (used.length === 0) e.form = 'Add at least one line with a description and a price.';
  if (input.lines.length > MAX_LINES) e.form = `Use ${MAX_LINES} lines or fewer.`;
  input.lines.forEach((l, i) => {
    if (!lineUsed(l)) return;
    if (!l.description.trim()) e.lines[i] = 'Describe this line.';
    else if (l.description.trim().length > 200) e.lines[i] = 'Use 200 characters or fewer.';
    else {
      const qty = l.qty.trim() === '' ? 1 : num(l.qty);
      if (!Number.isFinite(qty) || qty <= 0) e.lines[i] = 'Enter a quantity above zero.';
      else if (!Number.isFinite(num(l.unitPrice))) e.lines[i] = 'Enter the unit price.';
      else if (!Number.isFinite(lineMinor(l))) e.lines[i] = 'Enter the unit price.';
    }
  });
  if (!e.form && Object.keys(e.lines).length === 0) {
    const sub = subtotalMinor(input.lines);
    if (!Number.isFinite(sub) || sub <= 0) e.form = 'The invoice must come to more than zero.';
  }
  return e;
}

export const hasErrors = (e: NewInvoiceErrors) => Boolean(e.orgId || e.service || e.title || e.currency || e.form || Object.keys(e.lines).length);

/** The p_lines payload: one object per row in use, in the shape issue_service_proforma reads. */
export function linesPayload(lines: NewInvoiceLine[]) {
  return lines.filter(lineUsed).map((l) => {
    const qty = l.qty.trim() === '' ? 1 : num(l.qty);
    return { description: l.description.trim(), qty, unit_cents: Math.round(num(l.unitPrice) * 100), amount_cents: lineMinor(l) };
  });
}

/** data.ref on the document. Blank falls back to the title so the ledger memo still names the job. */
export const invoiceRef = (input: NewInvoiceInput) => input.reference.trim() || input.title.trim().slice(0, 60);
