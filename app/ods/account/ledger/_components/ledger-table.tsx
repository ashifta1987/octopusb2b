import { fmtDate, money, type Currency } from '@/lib/format';
import { CLOSING_LABEL, type LedgerGroup } from '@/components/account/ledger-data';

/**
 * ODS Ledger table grouped by account (Orders, Wallet, On hold).
 * Keeps `data-testid="ledger-${cur}"`, `data-account`, `data-row`, and `tabIndex={0}` horizontal scroll.
 */
export function OdsLedgerTable({
  groups,
  cur,
  from,
  totals,
}: {
  groups: LedgerGroup[];
  cur: Currency;
  from: string;
  totals: { debit: number; credit: number };
}) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`Ledger ${cur}, scrolls sideways`} data-testid={`ledger-${cur}`}>
      <table className="w-full min-w-[820px] border-collapse text-ods-table">
        <caption className="sr-only">Ledger entries in {cur}, grouped by account</caption>
        <thead>
          <tr className="bg-ods-canvas text-ods-small text-ods-slate">
            {['Date', 'Journal', 'Description', 'Debit', 'Credit', 'Balance'].map((h, i) => (
              <th key={h} scope="col" className={`px-4 py-2.5 font-semibold ${i >= 3 ? 'text-end' : 'text-start'}`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        {groups.map((g) => (
          <tbody key={g.kind} data-account={g.kind}>
            <tr>
              <th colSpan={6} scope="rowgroup" className="border-t-2 border-ods-navy px-4 pt-5 pb-2 text-start text-ods-body font-bold text-ods-navy">
                {g.label}
              </th>
            </tr>
            <tr className="bg-ods-canvas" data-row="opening">
              <td className="px-4 py-2.5 text-ods-small whitespace-nowrap">{fmtDate(from)}</td>
              <td className="px-4 py-2.5 font-semibold text-ods-navy" colSpan={2}>
                Opening balance
              </td>
              <td className="px-4 py-2.5" />
              <td className="px-4 py-2.5" />
              <td className="px-4 py-2.5 text-end font-mono text-ods-small font-semibold whitespace-nowrap tabular-nums">{money(g.opening, cur)}</td>
            </tr>
            {g.rows.map((r) => (
              <tr key={r.id} className="border-t border-ods-line" data-row="entry">
                <td className="px-4 py-2.5 text-ods-small whitespace-nowrap">{fmtDate(r.at)}</td>
                <td className="px-4 py-2.5 font-mono text-ods-small whitespace-nowrap">{r.journal}</td>
                <td className="min-w-[260px] px-4 py-2.5 text-ods-small">{r.memo}</td>
                <td className="px-4 py-2.5 text-end font-mono text-ods-small whitespace-nowrap tabular-nums">{r.debit ? money(r.debit, cur) : ''}</td>
                <td className="px-4 py-2.5 text-end font-mono text-ods-small font-medium whitespace-nowrap text-ods-success tabular-nums">
                  {r.credit ? money(r.credit, cur) : ''}
                </td>
                <td className="px-4 py-2.5 text-end font-mono text-ods-small font-semibold whitespace-nowrap tabular-nums">{money(r.balance, cur)}</td>
              </tr>
            ))}
            <tr className="border-t border-b border-ods-line" data-row="closing">
              <td className="px-4 py-2.5" />
              <td className="px-4 py-2.5 font-semibold text-ods-navy" colSpan={2}>
                Closing balance · {g.label}
              </td>
              <td className="px-4 py-2.5 text-end font-mono text-ods-small whitespace-nowrap tabular-nums">{money(g.totals.debit, cur)}</td>
              <td className="px-4 py-2.5 text-end font-mono text-ods-small whitespace-nowrap tabular-nums">{money(g.totals.credit, cur)}</td>
              <td className="px-4 py-2.5 text-end font-mono text-ods-small font-bold whitespace-nowrap text-ods-navy tabular-nums" data-closing={g.kind}>
                {money(g.closing, cur)}
              </td>
            </tr>
          </tbody>
        ))}
        <tfoot>
          <tr className="bg-ods-navy text-white" data-row="totals">
            <td className="px-4 py-3 font-semibold" colSpan={3}>
              Totals
            </td>
            <td className="px-4 py-3 text-end font-mono text-ods-small whitespace-nowrap tabular-nums">{money(totals.debit, cur)}</td>
            <td className="px-4 py-3 text-end font-mono text-ods-small whitespace-nowrap tabular-nums">{money(totals.credit, cur)}</td>
            <td className="px-4 py-3" />
          </tr>
          {groups.map((g) => (
            <tr key={g.kind} className="border-t border-white/15 bg-ods-navy text-white" data-row="closing-summary">
              <td className="px-4 py-2.5 text-ods-small" colSpan={5}>
                {CLOSING_LABEL[g.kind]}
              </td>
              <td className="px-4 py-2.5 text-end font-mono text-ods-small font-semibold whitespace-nowrap tabular-nums">{money(g.closing, cur)}</td>
            </tr>
          ))}
        </tfoot>
      </table>
    </div>
  );
}
