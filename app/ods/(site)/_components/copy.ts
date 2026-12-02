import { formatUnits, type SiteSettings } from '@/lib/ods-site';

/* Copy shared by the home page and the info pages (plain English, sentence case — Part 2.6). No hard-coded numbers. */

export const HOW_IT_WORKS_STEPS = [
  { title: 'Create a free account', body: 'Continue with Google and tell us about your company. Verify it before your first payment.' },
  { title: 'Browse or ask', body: 'Open the shop, or tell our team what you need. Get prices and quotes.' },
  { title: 'Pay and we produce', body: 'Pay a deposit from your wallet. We check quality and send you the report.' },
  { title: 'We ship or store', body: 'Ship to your door, keep stock in our warehouse, or dropship to your customers.' },
];

export function homeFaq(s: SiteSettings) {
  return [
    { q: 'Who can join?', a: 'Companies only. You verify your company after sign-up; browsing and requests work right away, payments open after verification.' },
    { q: 'What does it cost to join?', a: `Nothing. You pay for what you order. ${s.feeText}` },
    { q: 'Can I order samples?', a: 'Yes. Most sourcing products have samples you can order from the product page.' },
    { q: 'What if a pool doesn’t fill?', a: 'Your deposit goes back to your wallet on the closing date. Nothing else is charged.' },
    { q: 'Can I keep my goods in China and ship later?', a: 'Yes. Use our Warehouse (3PL): we store, check and ship when you’re ready, in bulk or order by order.' },
    { q: 'Will my customers see your name?', a: 'No. With dropshipping and Make My Brand, your customers only see your brand.' },
  ];
}

export function shippingFaq(s: SiteSettings) {
  return [
    { q: 'When do I see the shipping cost?', a: 'Before you order. Product pages and quotes show the cost delivered to your country.' },
    { q: 'Are duties included?', a: 'Duties and taxes for your country are shown before you pay, so there are no surprises at the door.' },
    {
      q: 'Which countries do you deliver to?',
      a: s.deliveryCountries.length
        ? `${s.deliveryCountries.join(', ')}. More countries on request: ask our team.`
        : 'Delivery countries are being confirmed. Ask our team about your country.',
    },
    { q: 'Can I combine products in one shipment?', a: 'Yes. Keep goods in our warehouse and ship them together when you are ready.' },
    { q: 'How do I track my order?', a: 'Every shipment has tracking in My account › Orders. Dropship orders send tracking to your store.' },
  ];
}

export function helpGroups(s: SiteSettings) {
  return [
    {
      id: 'getting-started',
      title: 'Getting started',
      items: [
        homeFaq(s)[0],
        homeFaq(s)[1],
        { q: 'Why do I sign in with Google?', a: 'It is quick and safe: no new password. You can also sign in with your work email.' },
        { q: 'Where is my account after I sign in?', a: 'The shop opens in one tab. My account opens in its own tab from “My account ↗” in the shop.' },
      ],
    },
    {
      id: 'orders-payments',
      title: 'Orders and payments',
      items: [
        { q: 'How do I pay?', a: 'From your wallet. The ways to top it up are shown in My account › Wallet, and every payment is listed there.' },
        { q: 'When do I pay the balance?', a: 'After the quality check, when you have seen the report with photos.' },
        { q: 'Can I get an invoice?', a: 'Yes. Invoices and documents are in My account › Invoices.' },
      ],
    },
    { id: 'pools', title: 'MOQ pools', items: [homeFaq(s)[3], { q: 'Do other buyers see my name?', a: 'No. Buyers in a pool never see each other’s names or companies.' }] },
    { id: 'shipping', title: 'Shipping and duties', items: shippingFaq(s).slice(0, 3) },
    { id: 'brand-dropship', title: 'Dropshipping and branding', items: [homeFaq(s)[5], homeFaq(s)[4]] },
  ];
}

/* ── public site v2 chrome (design/site-v2) ─────────────────────────────────────────────────────────────────── */
export const ANNOUNCEMENT = {
  tagline: 'Global Sourcing, Simplified · Offices in China, Dubai and Hong Kong',
  link: { label: 'Talk to a sourcing manager', href: '/contact' },
};
export const FOOTER_SUMMARY =
  'One company between you and the factory. Sourcing, pooling, dropshipping, warehousing, turnkey projects and branding, from China.';

/* ── public site v2 · home (design/site-v2/index.html) ─────────────────────────────────────────────────────────
   Business figures (reply time, smallest pool quantity, deposit %, delivery countries, per-service facts) come from
   settings. When a key is absent the line is left out or worded without a number, never invented. The quantities
   inside the explanations (a factory's 3,000-piece floor, the HS code examples) illustrate how importing works;
   they are not Octopus terms. */
export function homeV2(s: SiteSettings) {
  const min = s.poolMinUnits ? formatUnits(s.poolMinUnits) : null;
  return {
    hero: {
      eyebrow: 'Buying from China',
      title: 'Your sourcing office in China.',
      lede: 'You will never meet the factory. We will. We find who makes it, check the business is real, inspect the goods before you pay the balance, and put our name on the invoice instead of theirs.',
      primary: 'Create a free account',
      secondary: { label: 'See how it works', href: '/how-it-works' },
      note: 'Free. No subscription. Company accounts only.',
      facts: [
        { big: 'Every order', small: 'inspected before you pay the balance' },
        s.replyTime ? { big: s.replyTime, small: 'to answer a quote request' } : null,
        min ? { big: min, small: 'smallest quantity in an MOQ Pool' } : null,
        s.deliveryCountries.length
          ? { big: String(s.deliveryCountries.length), small: s.deliveryCountries.length === 1 ? 'country delivered, duty settled' : 'countries delivered, duty settled' }
          : null,
      ].filter((f): f is { big: string; small: string } => f !== null),
    },
    problem: {
      eyebrow: 'Why this exists',
      title: 'Importing goes wrong in six predictable ways.',
      lede: 'None of them are bad luck. Each one is a job somebody has to do, and if you are buying direct, that somebody is you.',
      head: ['What goes wrong', 'Why it happens', 'Who handles it here'] as const,
      rows: [
        ['The supplier is not a factory', 'Trading companies list as manufacturers. You pay a markup and never know.', 'We verify the business licence before a supplier can sell'],
        ['The goods are not the sample', 'Nobody checks the run. You find out when the container opens.', 'We inspect and photograph before your balance falls due'],
        ['The money goes and nothing comes', 'You wired a company you cannot sue in a country you have never visited.', 'You pay us. We are a UAE company. We hold the risk'],
        ['The minimum is 3,000 pieces', 'Changeover costs the factory the same at 200 or 5,000, so they set a floor.', 'An MOQ Pool reaches the floor between several buyers'],
        ['The duty bill is a surprise', 'The quote was a factory-gate price. Freight and duty were never in it.', 'You approve one delivered figure with duty inside it'],
        ['The factory goes around you', 'Once they have your customer’s details, they do not need you.', 'Supplier identity stays ours until a quote is released'],
      ] as [string, string, string][],
      hint: 'Scroll the table sideways to see every column.',
    },
    family: {
      eyebrow: 'The Octopus family',
      title: 'One company. One account. Six jobs.',
      lede: 'These are not six products you subscribe to. They are six things a sourcing office does, and you use whichever ones your order needs. Most customers start with one and add a second within a quarter.',
      lines: {
        sourcing: 'You know the product. We find who makes it well, and stand between you and them.',
        pools: 'The factory wants thousands of pieces. You want a few hundred. Several buyers share one order.',
        dropship: 'Your Shopify customer orders. We pack and post it, under your brand, same day.',
        warehouse: 'Your stock sits in our China warehouse until you want it. We count it and ship it.',
        turnkey: 'A whole café, bakery or vending site specified, sourced, branded and shipped as one project.',
        brand: 'Your logo, box, labels and inserts on whatever you buy. Proofed before anything prints.',
      },
      rowLabels: { minimum: 'Minimum', you_pay: 'You pay', stock: 'Stock', good_for: 'Good for' },
      more: 'How it works',
      note: 'They share one wallet, one cart, one invoice trail and one account manager. Stock bought through Sourcing can be branded through Make My Brand, stored through 3PL and sold through Dropship without leaving the account or moving money twice.',
    },
    band: {
      title: 'The inspection is the product.',
      body: 'Everything else — the catalogue, the wallet, the dashboards — exists to get you to the moment where somebody who works for us is holding your goods and checking them against a list, while you still hold the balance.',
      alt: 'An Octopus B2B inspector measuring a component against the specification',
    },
    learn: {
      eyebrow: 'Three things worth understanding',
      title: 'The parts that cost people money.',
      lede: 'You do not need to become an importer. You do need to know these three, because they decide what you pay and what happens when something goes wrong.',
      blocks: [
        {
          img: '/images/site-v2/edu/moq.webp',
          alt: 'Cartons from a single factory run being split between buyers',
          label: '01 · Minimum order quantity',
          title: 'Why the factory wants 3,000 pieces',
          body: [
            'Changing a production line over — tooling, colour, packaging, a test run — costs a factory the same whether it then makes 200 pieces or 5,000. The minimum is how they make the changeover worth doing. It is arithmetic, not greed, which is why arguing rarely moves it.',
            'That floor is the main reason small importers end up buying from a middleman at a markup instead of from the factory. You are not too small to be worth making for. You are too small to be worth switching the line for, alone.',
          ],
          takeaway: min
            ? `An MOQ Pool reaches the factory floor between several buyers, so you can order from ${min} and still be charged as part of the full run.`
            : 'An MOQ Pool reaches the factory floor between several buyers, so a small order is still charged as part of the full run.',
        },
        {
          img: '/images/site-v2/edu/escrow.webp',
          alt: 'A payment being held before release to a supplier',
          label: '02 · Where your money sits',
          title: 'Paid is not the same as released',
          body: [
            'When you fund a deposit it leaves your wallet, but it does not go to the factory that afternoon. It is held against the order, and released as the order reaches the stages you agreed. Choose Payment protection and the balance stays with us until you confirm the goods arrived as specified.',
            'This matters most in the gap between inspection and delivery — the period where, buying direct, you have paid in full and have nothing but a tracking number and a hope.',
          ],
          takeaway: 'You are never in a position where the money has gone and the goods have not been checked.',
        },
        {
          img: '/images/site-v2/edu/hs.webp',
          alt: 'An HS classification on an import document',
          label: '03 · Duty and HS codes',
          title: 'Two similar products, two different duty bills',
          body: [
            'Customs does not charge on what a product is called. It charges on how it is classified — a Harmonised System code every traded good is assigned. Earbuds classify under 8518, a phone mount under 8302, a wireless charger under 8504. Each can carry a different rate in your country.',
            'Classified wrongly you either overpay quietly for years, or underpay and receive a correction with penalties attached. Neither is visible at the time, which is what makes it expensive.',
          ],
          takeaway: 'We classify before quoting and show duty as its own line, so the figure you approve already contains it.',
        },
      ],
    },
    people: {
      eyebrow: 'Who actually does this',
      title: 'A trading company first. A platform second.',
      lede: 'The software is how you watch the work. The work is done by people in China.',
      cards: [
        { img: '/images/site-v2/life/team.webp', alt: 'The Octopus B2B team in China', title: 'In the factory', body: 'Sourcing, audits, inspection and packing are done by our own staff, not a partner network. When a line stops, somebody we employ is standing next to it.' },
        {
          img: '/images/site-v2/life/manager.webp',
          alt: 'An Octopus B2B account manager on a call',
          title: 'On the phone',
          body: s.replyTime
            ? `Every verified company gets a named account manager. Not a ticket queue — a person who knows your products and answers within ${s.replyTime}.`
            : 'Every verified company gets a named account manager. Not a ticket queue — a person who knows your products.',
        },
        { img: '/images/site-v2/life/handover.webp', alt: 'A completed turnkey café being handed over to its owner', title: 'At the handover', body: 'Offices in China, Dubai and Hong Kong. You invoice with a UAE company, in a jurisdiction where a contract means something.' },
      ],
      cta: { label: 'See the whole process', href: '/how-it-works' },
    },
    countries: {
      eyebrow: 'Where it lands',
      title: 'Delivered, with duty already settled.',
      lede: 'Duty and tax for these countries are calculated at quote time and shown as their own line. Anywhere else, ask — we price it per shipment rather than refusing it.',
      empty: 'Delivery countries are being confirmed. Ask our team about yours.',
      elsewhere: 'Somewhere else',
    },
    faq: {
      eyebrow: 'Common questions',
      title: 'Questions',
      lede: s.replyTime ? `If yours is not here, ask. We reply within ${s.replyTime}.` : 'If yours is not here, ask our team.',
      all: 'See all help',
      items: [
        { q: 'Who can open an account?', a: ['Companies. You can browse, compare and request quotes as soon as you sign up. Payments open once you have uploaded a trade licence and we have verified the company — usually the same working day.'] },
        { q: 'What does it cost?', a: [`Nothing to join and nothing monthly. You pay for what you order. ${s.feeText}`] },
        {
          q: 'Why can I not see the factory’s name?',
          a: [
            'Because that is what you are paying us for. Supplier identity stays private until a quote is released, which is what stops a factory quoting your customer directly next season and keeps your price where it is.',
            'You still see everything about the goods: inspection photographs, test reports, certificates. What you do not get is the contact details.',
          ],
        },
        { q: 'Can I order a sample first?', a: ['Yes, and you should on anything new. Most catalogue products can be sampled; we quote the sample and its freight separately so you can see both before committing to a run.'] },
        { q: 'What happens if the goods are wrong?', a: ['You see the inspection report before the balance is due, so the leverage is still yours. We put the rework to the factory and the goods do not ship until they meet the specification.'] },
        { q: 'Will my customers see your name?', a: ['No. With Dropship and Make My Brand the parcel, the inserts and the tracking carry your brand only. Nothing in the box mentions us.'] },
      ],
    },
    cta: {
      title: 'Start with one product.',
      body: 'A free account, no subscription, and no minimum to join. You can browse and get quoted before you share a single document.',
      primary: 'Create a free account',
      secondary: { label: 'Talk to our team', href: '/contact' },
    },
  };
}
