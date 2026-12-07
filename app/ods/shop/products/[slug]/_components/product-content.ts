import { formatMoney } from '@octopus/ui/format';
import type { ProductQuestion } from '../../_lib/types';

export type IncotermCode = 'EXW' | 'FOB' | 'CIF' | 'DDP';

export type IncotermCardData = {
  code: IncotermCode;
  name: string;
  summary: string;
  factoryLine: string;
  covered: { label: string; included: boolean }[];
};

export const INCOTERM_CARDS: readonly IncotermCardData[] = [
  {
    code: 'EXW',
    name: 'Ex Works (Factory Gate)',
    summary: 'Goods packed and ready for collection at the manufacturer facility in China. You or your forwarder handle export clearance, port drayage, and international freight.',
    factoryLine: 'Lowest unit quote at the factory floor',
    covered: [
      { label: 'Manufacturing & export carton packing', included: true },
      { label: 'China domestic haulage & export customs', included: false },
      { label: 'Ocean / air main freight & cargo insurance', included: false },
      { label: 'Destination import duty & final delivery', included: false },
    ],
  },
  {
    code: 'FOB',
    name: 'Free On Board (China Port)',
    summary: 'Our default contract term for bulk sourcing. The factory clears Chinese export customs and loads your cartons onto the vessel or aircraft at the nominated China port.',
    factoryLine: 'Recommended default · clear handover at port',
    covered: [
      { label: 'Manufacturing & export carton packing', included: true },
      { label: 'China domestic haulage & export customs', included: true },
      { label: 'Ocean / air main freight & cargo insurance', included: false },
      { label: 'Destination import duty & final delivery', included: false },
    ],
  },
  {
    code: 'CIF',
    name: 'Cost, Insurance & Freight',
    summary: 'Includes China export clearance plus ocean or air freight and marine cargo insurance to your named destination port. You arrange local port clearance and inland trucking.',
    factoryLine: 'Port-to-port landed freight included',
    covered: [
      { label: 'Manufacturing & export carton packing', included: true },
      { label: 'China domestic haulage & export customs', included: true },
      { label: 'Ocean / air main freight & cargo insurance', included: true },
      { label: 'Destination import duty & final delivery', included: false },
    ],
  },
  {
    code: 'DDP',
    name: 'Delivered Duty Paid',
    summary: 'Door-to-door delivery to your warehouse, office, or FBA fulfilment centre. Duty and import tax are paid by our shipping partner and included in the shipping price.',
    factoryLine: 'All-in door delivery quote on request',
    covered: [
      { label: 'Manufacturing & export carton packing', included: true },
      { label: 'China domestic haulage & export customs', included: true },
      { label: 'Ocean / air main freight & cargo insurance', included: true },
      { label: 'Destination import duty & final delivery', included: true },
    ],
  },
];

export const INCOTERM_EXPLAINERS: Record<IncotermCode, string> = {
  EXW: 'EXW China: quote covers goods packed at the factory; you or Octopus arrange export haulage and freight.',
  FOB: 'FOB China (Incoterms 2020 default): factory covers production, inland China transport and export clearance to port.',
  CIF: 'CIF Destination Port: includes factory production, export clearance, freight and cargo insurance to your destination port.',
  DDP: 'DDP Door-to-Door: delivered to your destination warehouse; duty and import tax are paid by our shipping partner and included in the shipping price.',
};

/** Generate visible FAQs dynamically from real product properties + CMS overrides so FAQPage JSON-LD matches 1:1. */
export function buildProductQuestions(opts: {
  title: string;
  moq: number;
  unit: string;
  unitPlural: string;
  incoterm: string;
  leadDays: number | null;
  hsCode: string | null;
  samplesAvailable: boolean;
  sampleCents: number | null;
  currency: string;
  cmsQuestions: readonly ProductQuestion[];
}): ProductQuestion[] {
  const n = (x: number) => x.toLocaleString('en-US');
  const sampleNote = !opts.samplesAvailable
    ? 'Samples are not listed as off-the-shelf for this SKU. Mention sample inspection inside your bulk RFQ and your sourcing manager will confirm availability with the factory.'
    : opts.sampleCents && opts.sampleCents > 0
      ? `Yes — order 1 to 5 units via Order a sample (starting at ${formatMoney(opts.sampleCents / 100, { currency: opts.currency })} handling plus courier). Sample cost is credited in full against your first production bulk order.`
      : 'Yes — request 1 to 5 evaluation samples and pay only the courier estimate confirmed before dispatch.';

  const leadAnswer =
    opts.leadDays && opts.leadDays > 0
      ? `Estimated factory production lead time is ${opts.leadDays} days after deposit and final specification sign-off. Exact dispatch dates depend on order volume and customisation.`
      : 'Production lead time is confirmed directly with the factory in your binding quote (usually within 24 working hours of submitting your RFQ).';

  const hsLine = opts.hsCode
    ? `Listed HS code ${opts.hsCode} is indicative only; your customs broker confirms the exact tariff code at clearance in your destination country.`
    : 'Our team confirms HS classification for your destination country during quoting; your customs broker always verifies the final tariff code at import clearance.';

  const defaults: ProductQuestion[] = [
    {
      q: `Why is the listed price shown as a starting price ("from US$")?`,
      a: `Catalog prices reflect the factory's baseline tier under ${opts.incoterm} China terms. When you submit an RFQ with your quantity, target price, destination, and packaging notes, Octopus negotiates with the manufacturer and often beats the starting band on larger runs.`,
    },
    {
      q: `What if I need fewer than ${n(opts.moq)} ${opts.moq === 1 ? opts.unit : opts.unitPlural}?`,
      a: `You can join or open an MOQ pool to reserve only the quantity you need while sharing the factory run with other verified buyers, or use Octopus Dropshipping with no minimum order quantity and single-unit white-label fulfilment from Foshan.`,
    },
    {
      q: `Can I order a sample of ${opts.title} before committing to bulk?`,
      a: sampleNote,
    },
    {
      q: 'When do I learn the manufacturer name and address?',
      a: 'To protect white-label sourcing, you reference this listing using its Octopus Factory number on the Verified Factory panel. Your formal quote and contract are issued by Octopus as principal under Hong Kong law with HKIAC arbitration, and approved factory details are released with your quote paperwork.',
    },
    {
      q: 'How does payment, Wallet prepayment, and contract law work?',
      a: 'Octopus is the seller on every order: we buy from the verified factory and sell to your company under a contract with Octopus, governed by Hong Kong law with HKIAC arbitration. Your invoice, payment, risk, and any claim run through Octopus. Wallet credit is prepayment only (refundable, never withdrawable as cash), held until order milestones lock, with no withdrawal fees or card surcharges.',
    },
    {
      q: 'How long are quotes, samples, and custom branding lead times?',
      a: `Bulk RFQs receive a response from your dedicated sourcing manager within 24 working hours. Make My Brand provides a digital proof in 3 working days. ${leadAnswer}`,
    },
    {
      q: 'Can you add my logo, custom colourway, retail box, and manuals?',
      a: 'Yes — open Make My Brand or tick customisation options in the RFQ form to specify product printing, Pantone colourway, retail gift box, barcode/EAN labels, and local-language manuals. Branding carries its own minimum quantity, confirmed in your formal quote.',
    },
    {
      q: 'How are HS codes, Incoterms, and import duties handled?',
      a: `You choose EXW, FOB (default), CIF, or DDP right inside your RFQ. On DDP, duty and import tax are paid by our shipping partner and included in the shipping price. ${hsLine}`,
    },
  ];

  const seen = new Set(opts.cmsQuestions.map((q) => q.q.toLowerCase()));
  return [...opts.cmsQuestions, ...defaults.filter((d) => !seen.has(d.q.toLowerCase()))].slice(0, 8);
}

/** 600+ word buyer sourcing guide sections structured into a clean 2x2 editorial grid + lead (§4.6 & §9.1). */
export function buildBuyerGuideSections(opts: {
  title: string;
  moq: number;
  unitPlural: string;
  incoterm: string;
  factoryCode: string | null;
}) {
  const n = opts.moq.toLocaleString('en-US');
  const codeRef = opts.factoryCode ? ` (${opts.factoryCode})` : '';
  return {
    lead: `Sourcing ${opts.title} at factory-direct wholesale economics starts with matching the right order path to your cash flow, timeline, and branding goals. Use the five workflows above to negotiate bulk unit pricing above the ${n}-${opts.unitPlural} minimum, pool demand below MOQ, test physical build quality first, commission custom OEM packaging, or test demand via white-label dropshipping from Foshan.`,
    cards: [
      {
        title: 'How bulk RFQ negotiation and target pricing work',
        body: `Catalog tiers represent a starting factory baseline on ${opts.incoterm} China terms rather than a fixed retail checkout price. When you submit an RFQ with your target unit price, our China sourcing team negotiates directly with Verified Factory${codeRef} on component grade, carton optimisation, and volume breaks. Keeping direct commercial negotiation behind Octopus means the supplier hears consolidated buyer volume and commercial seriousness — returning a binding quotation with confirmed lead time within 24 working hours before any bulk commitment is due.`,
      },
      {
        title: 'Using MOQ pools and samples to de-risk inventory capital',
        body: `If tying up capital across ${n} ${opts.unitPlural} right away exceeds your launch budget, an MOQ pool lets multiple buyers combine commitments into one verified factory production slot while sharing bulk tier pricing. Wallet credit covering the deposit percentage is placed strictly as a refundable hold when joining, charged only once total pledges hit the factory threshold and unit price locks, and released automatically back to your Wallet if the closing deadline expires without filling. Before locking bulk volume, ordering a physical evaluation sample verifies finish, tolerances, power specs, and packaging — and your sample handling cost is credited against your first bulk order.`,
      },
      {
        title: 'Private label manufacturing with Make My Brand',
        body: `Moving from generic stock into branded retail SKU ownership requires repeatable artwork control across the housing, inner colour box, user manual, EAN/UPC barcodes, and master shipping cartons. Submitting a Make My Brand job pairs your specifications with Verified Factory${codeRef} engineering teams so you receive a print-ready digital proof within 3 working days, followed by a physical pre-production branded sample for approval before mass assembly. Pre-shipment quality inspection photographs verify finished goods right at the factory floor prior to port handover.`,
      },
      {
        title: 'Incoterm selection, HS classification, and contract protection',
        body: `Selecting the right Incoterm 2020 rule avoids unexpected port storage and customs surprises. Choose FOB China when your freight forwarder picks up at the departure port, CIF when you want Octopus-arranged main ocean or air freight insured to destination port, or DDP for all-in landed delivery directly to your door or 3PL warehouse. Every transaction runs under a commercial contract with Octopus as principal seller, governed by Hong Kong law and HKIAC arbitration, with invoices, payment, risk, and claims handled through Octopus via prepaid Wallet escrow.`,
      },
    ],
  };
}
