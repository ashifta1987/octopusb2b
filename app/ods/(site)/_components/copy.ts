import { formatUnits, type SiteSettings } from '@/lib/ods-site';

/* Copy shared by the home page and the info pages (plain English, sentence case — Part 2.6). No hard-coded numbers. */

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
          ? { big: String(s.deliveryCountries.length), small: s.deliveryCountries.length === 1 ? 'country delivered, duty in the shipping price' : 'countries delivered, duty in the shipping price' }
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
        ['The duty bill is a surprise', 'The quote was a factory-gate price. Freight and duty were never in it.', 'Duty and import tax are paid by our shipping partner and included in the shipping price'],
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
          takeaway: 'We classify the product for customs before it ships. Duty and import tax are paid by our shipping partner and included in the shipping price.',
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
      lede: 'Duty and import tax are paid by our shipping partner and included in the shipping price. Anywhere else, ask — we price it per shipment rather than refusing it.',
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

/* ── public site v2 · shared helpers ─────────────────────────────────────────────────────────────────────────── */
const replyWithin = (s: SiteSettings, fallback: string) => (s.replyTime ? `We reply within ${s.replyTime}.` : fallback);
const countriesLine = (s: SiteSettings, more: string) =>
  s.deliveryCountries.length ? `${s.deliveryCountries.join(', ')}. ${more}` : 'Delivery countries are being confirmed. Ask our team about yours.';
export const FINAL_CTA = {
  title: 'Start with one product.',
  body: 'A free account, no subscription, and no minimum to join. You can browse and get quoted before you share a single document.',
  primary: 'Create a free account',
  secondary: { label: 'Talk to our team', href: '/contact' },
};

/* ── public site v2 · How it works (design/site-v2/how-it-works.dc.html) ────────────────────────────────────── */
export function howV2(s: SiteSettings) {
  const pd = s.poolDepositPct ? `${s.poolDepositPct}%` : null;
  return {
    head: {
      title: 'How Octopus B2B works',
      lede: 'The whole process, stage by stage: who does what, what it costs, when money moves, and what happens if something is wrong.',
      primary: 'Create a free account',
      secondary: { label: 'Ask a question', href: '/contact' },
    },
    journey: {
      eyebrow: 'Stage by stage',
      title: 'From a photograph to goods on your shelf',
      lede: 'Six stages. You can stop after any of them — nothing binds you until you fund a deposit.',
      steps: [
        {
          img: '/images/site-v2/life/showroom.webp', alt: 'A buyer meeting an Octopus B2B sourcing manager',
          title: 'You tell us what you want',
          body: 'Browse the catalogue, or send a photograph, a quantity and a destination country. A competitor’s product photo is enough to start — you do not need drawings or a specification.',
          tags: ['Free', 'No account needed to browse', ...(s.replyTime ? [`Answered within ${s.replyTime}`] : [])],
        },
        {
          img: '/images/site-v2/life/materials.webp', alt: 'Material and finish samples being compared',
          title: 'We find who makes it',
          body: 'For catalogue items the factory is already audited. For anything new our China team identifies candidates, verifies the business licence and capability, and handles samples. You see the product; the supplier’s identity stays with us until a quote is released.',
          tags: ['Business licence verified', 'Samples on request', 'Identity protected'],
        },
        {
          img: '/images/site-v2/life/consulting.webp', alt: 'A quote being reviewed with a customer',
          title: 'You get one quote, delivered',
          body: 'Price by quantity against the factory’s ladder, shipping by sea or air (duty and import tax are paid by our shipping partner and included in the shipping price), and any service fee — on one document, as one figure. If you change quantity or specification we requote before anything is paid.',
          tags: ['Price ladder by quantity', 'Duty included in shipping', 'No line added later'],
        },
        {
          img: '/images/site-v2/life/qc.webp', alt: 'Production being checked on the line',
          title: 'You fund a deposit, production starts',
          body: `Paid from your wallet once you approve the quote. The factory begins and you follow the stages in My account. For an MOQ Pool the deposit is ${pd ?? 'a set percentage'} and is held rather than spent, so it returns in full if the pool does not fill.`,
          tags: ['Paid from your wallet', 'Held for pools', 'Visible in My account'],
        },
        {
          img: '/images/site-v2/life/inspect.webp', alt: 'An inspector measuring a finished component',
          title: 'We inspect before you pay the rest',
          body: 'An inspector checks the goods against the specification and photographs them. The report reaches you before the balance falls due. If something is wrong it is wrong while the goods are still in the factory, and still the factory’s problem.',
          tags: ['Photo report', 'Checked against spec', 'Rework before shipping'],
        },
        {
          img: '/images/site-v2/life/loading.webp', alt: 'A container being loaded for export',
          title: 'It ships, or it waits for you',
          body: 'To your door with duty settled, into our China warehouse until you want it, or straight to your customers as individual parcels under your brand. Tracking appears in My account and is pushed to your store for dropship orders.',
          tags: ['Sea or air', 'Storage available', 'Tracking on everything'],
        },
      ],
    },
    money: {
      eyebrow: 'Money',
      title: 'Three moments. Nothing outside them.',
      lede: 'Every movement appears in your wallet against an invoice. There is no subscription and no charge for a quote you decide not to take.',
      cards: [
        { label: 'Before you order', big: 'Nothing', body: 'Account, catalogue, quote requests, pool browsing and sample pricing. You can get fully quoted without spending anything.' },
        {
          label: 'To begin production', big: 'A deposit',
          body: pd
            ? `Percentage stated on the quote. For an MOQ Pool it is ${pd}, and it is held, not spent — the factory is not paid until the pool closes full.`
            : 'Percentage stated on the quote. For an MOQ Pool it is held, not spent — the factory is not paid until the pool closes full.',
        },
        { label: 'After inspection', big: 'The balance', body: 'Due once the report is in your hands and before the goods ship. With Payment protection it stays with us until you confirm delivery was right.' },
      ],
    },
    need: {
      eyebrow: 'Your side',
      title: 'What we need from you, and when',
      lede: 'Nothing is asked for before it is needed. You can browse, compare and get quoted before you share a single document.',
      head: ['At this point', 'We need', 'Which opens'] as const,
      rows: [
        ['Opening an account', 'A work email', 'Catalogue, quote requests, pool browsing, saved carts'],
        ['Before your first payment', 'Your company trade licence', 'Wallet top-ups, deposits, placing orders'],
        ['To be quoted', 'Product, quantity, destination country', s.replyTime ? `A delivered price by quantity, within ${s.replyTime}` : 'A delivered price by quantity'],
        ['To start production', 'Deposit funded, quote approved in writing', 'The factory begins; stages visible in My account'],
        ['To brand the goods', 'Vector artwork — AI, PDF or SVG', 'A proof for your approval before anything prints'],
        ['To dropship', 'Your Shopify store connected', 'Orders reach us automatically; tracking returns to the store'],
      ] as [string, string, string][],
      hint: 'Scroll the table sideways to see every column.',
    },
    family: {
      eyebrow: 'The Octopus family',
      title: 'Six services, one account',
      lede: 'Use one or combine them. Nothing has to be decided up front, and moving between them does not move your money twice.',
    },
    team: {
      label: 'Our China team',
      title: 'You are welcome to come and watch.',
      body: 'Customers running a turnkey project or a large first order often visit. We arrange the airport pickup, the driver, the hotel and the factory schedule — and we walk the floor with you.',
      alt: 'An Octopus B2B team member walking a factory floor with a customer',
    },
    faq: [
      { q: 'How long does an order take?', a: ['It depends on the product, the quantity and the mode of freight, so it is confirmed per order with the factory and stated on your quote.', 'We do not publish a catalogue-wide figure, because a number we cannot hold to is worse than no number.'] },
      { q: 'Can I change my mind after approving a quote?', a: ['Until production starts, yes — we requote and nothing is lost but a day. Once the line has run, the order exists and cannot be unwound.'] },
      { q: 'Do I need an import licence?', a: ['That depends on your country and the goods. Tell us the destination and the product and we will tell you what the import side needs before you order, not after it ships.'] },
      { q: 'What if I want to use my own freight forwarder?', a: ['That works. We quote the goods delivered to your forwarder instead, and import duty and tax at your end are arranged by your forwarder.'] },
    ],
  };
}

/* ── public site v2 · MOQ Pool (design/site-v2/moq-pools.dc.html) ───────────────────────────────────────────── */
export function poolsV2(s: SiteSettings) {
  const min = s.poolMinUnits ? formatUnits(s.poolMinUnits) : null;
  const pd = s.poolDepositPct ? `${s.poolDepositPct}%` : null;
  return {
    head: {
      title: 'MOQ Pool',
      lede: 'The factory wants thousands of pieces. You want a few hundred. A pool puts several buyers into one production run so each of you is priced as part of the whole.',
      primary: 'Create a free account',
      secondary: { label: 'What you pay', href: '#pay' },
    },
    facts: [
      min ? { big: min, small: 'smallest pledge, in units' } : null,
      pd ? { big: pd, small: 'deposit, held not spent' } : null,
      { big: 'Refunded', small: 'in full if the pool does not fill' },
      { big: 'Private', small: 'buyers never see each other' },
    ].filter((f): f is { big: string; small: string } => f !== null),
    why: {
      eyebrow: 'Start here',
      title: 'What a minimum order quantity actually is',
      lede: 'If you understand this one thing, the rest of the page is obvious.',
      blocks: [
        {
          img: '/images/site-v2/edu/pool1.webp', alt: 'A production line being changed over for a new run',
          label: 'The changeover', title: 'The minimum is a setup cost, spread',
          body: [
            'To run your product a factory stops the line, changes tooling, mixes your colour, sets up packaging and runs a test batch. That work costs roughly the same whether the line then produces 200 pieces or 5,000.',
            'Spread across 5,000 pieces it disappears into the unit price. Spread across 200 it doubles it. So the factory sets a floor — the quantity below which the changeover is not worth doing.',
          ],
          takeaway: 'The factory is not refusing you. It is refusing to absorb a setup cost that your order is too small to carry.',
        },
        {
          img: '/images/site-v2/edu/pool2.webp', alt: 'Cartons from one run tagged for several different buyers',
          label: 'The pool', title: 'Several buyers, one run',
          body: [
            'A pool advertises a product and gathers pledges until the total reaches the factory’s floor. The line runs once. The run is inspected once. Then it is split and labelled per buyer before it leaves.',
            min
              ? `Because the factory sees one order at full quantity, every buyer in the pool is priced as part of that quantity — including the one who took ${min} pieces.`
              : 'Because the factory sees one order at full quantity, every buyer in the pool is priced as part of that quantity — including the one who took the smallest share.',
          ],
          takeaway: min
            ? `You buy ${min} and are charged as part of the full run. That gap is the entire point of the service.`
            : 'You buy a small share and are charged as part of the full run. That gap is the entire point of the service.',
        },
      ],
    },
    how: {
      eyebrow: 'Step by step',
      title: 'How a pool runs',
      steps: [
        { img: '/images/site-v2/edu/pool3.webp', alt: 'An open pool showing its progress and closing date', title: 'Pick a pool', body: 'Every open pool shows two prices side by side — the pool price and the price for buying that quantity alone — plus how full it is and the date it closes. You compare before you commit to anything.', tags: ['Both prices shown', 'Progress visible', 'Fixed closing date'] },
        {
          img: '/images/site-v2/life/consulting.webp', alt: 'A buyer reserving units in a pool',
          title: pd ? `Pledge your units, fund ${pd}` : 'Pledge your units, fund the deposit',
          body: `Reserve the quantity you want${min ? `, from ${min} units` : ''}. The deposit leaves your wallet but is held — the factory is not paid and nothing is produced until the pool actually closes full.`,
          tags: [...(min ? [`From ${min} units`] : []), 'Held, not spent', 'Your name stays private'],
        },
        { img: '/images/site-v2/life/qc.webp', alt: 'A completed run being inspected', title: 'It fills, the line runs once', body: 'The factory produces the whole order. We inspect it, then split and label it per buyer. You pay your balance after you have seen the report, and choose delivery to your country or storage with us.', tags: ['Inspected before balance', 'Split per buyer', 'Ship or store'] },
        { img: '/images/site-v2/edu/escrow.webp', alt: 'A held deposit returning to a wallet', title: 'Or it does not, and you are made whole', body: 'If the pool has not reached the factory floor by its closing date it closes empty. Your deposit returns to your wallet on that date, automatically. There is nothing to claim and no fee for having tried.', tags: ['Automatic refund', 'No fee', 'On the stated date'] },
      ],
    },
    pay: {
      eyebrow: 'Money',
      title: 'What you pay',
      lede: 'The exact price of a given pool sits on that pool, because it depends on the quantity the pool reaches. Everything that does not depend on the pool is here.',
      rows: [
        ['Smallest pledge', min ? `${min} units` : 'Set per pool'],
        ['Deposit', pd ? `${pd}, held and refundable` : 'Held and refundable'],
        ['Balance', 'After the inspection report'],
        ['Shipping (duty included)', 'In the quote, before you order'],
        ['If it does not fill', 'Deposit returns automatically'],
        ['Who holds the stock', 'You, once it ships'],
      ] as [string, string][],
      notes: [
        { text: 'Each pool shows its pool price and the price for buying alone, side by side, before you pledge.' },
        { text: `${s.feeText} There is no fee for joining a pool that fails.` },
        { text: 'Paid from your wallet. Every movement appears in My account with an invoice against it.' },
        { text: 'Production and transit time is agreed with the factory once the pool closes, so it appears on the pool rather than being promised here.', warn: true },
      ],
    },
    faq: [
      { q: 'What if the pool does not fill?', a: ['It closes on its stated date and your deposit returns to your wallet automatically. Nothing else is charged, there is no fee for the attempt, and you do not need to claim anything.'] },
      { q: 'Do other buyers see my name?', a: ['No. Buyers in a pool never see each other’s names, companies or quantities. You see the pool total, how full it is and when it closes.'] },
      { q: 'Can I leave after pledging?', a: ['The rules are stated on each pool before you join, because they depend on how close it is to its floor. Once a pool has closed and the line has run, the order cannot be unwound.'] },
      { q: 'Why is the deposit held rather than spent?', a: ['Because until the pool reaches the floor there is no order to fund. Holding it is what makes the refund automatic rather than a negotiation.'] },
      { q: 'How is the pool price decided?', a: ['By the quantity the pool reaches. Factories price in tiers, so a pool that fills to the next tier earns that tier’s price for everyone in it — however much each buyer pledged.'] },
      { q: 'Can I put my brand on goods from a pool?', a: ['Often yes, but it depends on the item: branding has its own minimum and on a shared run it has to be applied per buyer. Ask before you pledge and we will confirm on that pool.'] },
    ],
  };
}

/* ── public site v2 · Shipping and duties (design/site-v2/shipping.dc.html) ─────────────────────────────────── */
export function shippingV2(s: SiteSettings) {
  return {
    head: {
      title: 'Shipping and duties',
      lede: 'The figure you approve is the figure you pay. This page shows every line inside it, who sets each one, and when you see it.',
    },
    cost: {
      eyebrow: 'The landed cost',
      title: 'Four lines, and no fifth',
      lede: 'Nothing is added after you confirm. If a freight or exchange rate moves before you approve, we requote rather than absorb it quietly or bill it later.',
      head: ['Line', 'What decides it', 'Who sets it', 'When you see it'] as const,
      rows: [
        ['Product price', 'The quantity you choose, against the factory’s price ladder', 'Factory', 'On the product'],
        ['Factory terms', 'Whether the price is EXW or FOB', 'Factory', 'On the product'],
        ['Shipping', 'Weight, volume, and sea or air. Duty and import tax are paid by our shipping partner and included in the shipping price', 'Shipping partner', 'In the quote'],
        ['Service fee', s.feeText, 'Octopus B2B', 'Before you confirm'],
      ] as [string, string, string, string][],
      hint: 'Scroll the table sideways to see every column.',
    },
    terms: {
      eyebrow: 'Incoterms',
      title: 'EXW and FOB, in plain words',
      lede: 'Every product carries one of these. It tells you how much of the journey the factory’s price covers — and therefore how much is still to come.',
      cards: [
        { badge: 'EXW', title: 'Ex Works', body: 'The price covers the goods sitting at the factory gate. Inland transport in China, export clearance, the main freight leg, import duty and final delivery are all still to be added. It is the lowest-looking number and the least complete one.', we: 'collect, consolidate, clear for export, and quote you the rest as one figure.' },
        { badge: 'FOB', title: 'Free On Board', body: 'The price covers the goods delivered to the Chinese port and loaded, with export clearance done. The main freight leg, import duty and delivery at your end remain.', we: 'book and manage the main leg, handle the import side for your country, and quote the delivered figure.' },
      ],
      weLabel: 'What we do:',
      note: 'Either way you receive one delivered price. The incoterm matters most when you are comparing our quote against a raw factory price quoted elsewhere — those are rarely the same thing.',
    },
    modes: {
      eyebrow: 'The main leg',
      title: 'Sea or air, your choice per shipment',
      lede: 'Both are quoted where both are offered, so you decide on cost against urgency rather than being told what you are getting.',
      cards: [
        { img: '/images/site-v2/life/loading.webp', alt: 'A container being loaded', title: 'Sea freight', body: 'Lowest cost per kilo by a wide margin, quoted by volume. The right default for bulk stock, heavy goods and restocking something that already sells.', points: ['Best cost per unit', 'Full or shared containers', 'Plan around the sailing'] },
        { img: '/images/site-v2/life/airport.webp', alt: 'Arrivals at the airport', title: 'Air freight', body: 'Fastest, quoted on chargeable weight. Worth it for samples, a first run you want to test in market, urgent restocks, and anything light with a high value per kilo.', points: ['Fastest to market', 'Samples and first runs', 'Priced on chargeable weight'] },
      ],
      noteLead: 'A third option.',
      note: 'Keep stock in our China warehouse and combine several orders into one shipment. If you order often in small quantities this usually beats both — one freight charge instead of six.',
    },
    duties: {
      eyebrow: 'Duty',
      title: 'Why two similar products attract different duty',
      block: {
        img: '/images/site-v2/edu/hs.webp', alt: 'An HS classification on a customs document',
        label: 'Harmonised System', title: 'Customs charges on the code, not the name',
        body: [
          'Every traded good is assigned a Harmonised System code, and the rate follows the code. Earbuds classify under 8518. A phone mount under 8302. A wireless charger under 8504. Each can carry a different rate in your country, and the difference is often larger than your margin.',
          'Classified wrongly, you either overpay quietly for years or underpay and receive a correction with penalties attached. Neither is visible at the time, which is exactly what makes it expensive.',
        ],
        takeaway: 'We classify the product for customs before it ships. Duty and import tax are paid by our shipping partner and included in the shipping price, so you never see a separate duty line.',
      },
    },
    countries: {
      eyebrow: 'Coverage',
      title: 'Where we deliver',
      lede: 'Duty and import tax are paid by our shipping partner and included in the shipping price. Anywhere else, ask — we price it per shipment rather than refusing it.',
      empty: 'Delivery countries are being confirmed. Ask our team about yours.',
      elsewhere: 'Somewhere else',
    },
  };
}

export function shippingFaq(s: SiteSettings) {
  return [
    { q: 'When do I see the shipping cost?', a: ['Before you order. Quotes show the cost delivered to your country, not a factory-gate price with freight to be worked out later.'] },
    { q: 'Are duties included?', a: ['Yes. Duty and import tax are paid by our shipping partner and included in the shipping price — Octopus does not calculate or charge them separately.'] },
    { q: 'Which countries do you deliver to?', a: [countriesLine(s, 'Others on request — tell us the destination and we will price it.')] },
    { q: 'Can I combine products in one shipment?', a: ['Yes, and if you order often it is usually the cheapest way to buy. Keep goods in our China warehouse and ship them together when you are ready, so you pay one freight charge instead of several.'] },
    { q: 'How do I track my order?', a: ['Every shipment carries tracking in My account. Dropship orders push tracking to your store, so your customer receives it without you doing anything.'] },
    { q: 'How long does shipping take?', a: ['It depends on mode, route and season, so it is confirmed per order with the carrier and stated on your quote.', 'As a rule of thumb air is days and sea is weeks — but plan around the quote, not the rule of thumb.'] },
    { q: 'What if a shipment is damaged or lost?', a: ['Tell us and we open it with the carrier. What you recover depends on the cover in place for that shipment, which is stated on the quote — ask before you ship if you want a different level.'] },
  ];
}

/* ── public site v2 · Help (design/site-v2/help.dc.html) ────────────────────────────────────────────────────── */
export function helpGroups(s: SiteSettings, legalName?: string | null) {
  const pd = s.poolDepositPct ? `${s.poolDepositPct}%` : null;
  return [
    {
      id: 'start',
      title: 'Getting started',
      items: [
        { q: 'Who can open an account?', a: ['Companies. Browsing, comparing and requesting quotes work as soon as you sign up. Payments open once you have uploaded a trade licence and we have verified the company.'] },
        { q: 'What does it cost?', a: [`Nothing to join and nothing monthly. You pay for what you order. ${s.feeText}`] },
        { q: 'Where is my account after I sign in?', a: ['The shop opens in one tab and My account in its own, so you can browse and manage orders side by side without losing your place.'] },
      ],
    },
    {
      id: 'buying',
      title: 'Quotes and orders',
      items: [
        { q: 'How do I get a quote?', a: [`Send the product, the quantity and the destination country. A photograph is enough. ${s.replyTime ? `We reply within ${s.replyTime} with a price by quantity, delivered.` : 'We reply with a price by quantity, delivered.'}`] },
        { q: 'How do I pay?', a: ['From your wallet. Top-up methods are listed in My account, and every payment out of it is itemised against an invoice.'] },
        { q: 'When do I pay the balance?', a: ['After the inspection, once you have seen the report with photographs. Not before.'] },
        { q: 'What is Payment protection?', a: ['An option at checkout that keeps your balance with us rather than releasing it, until you confirm the order arrived as specified. It is worth taking on a first order with a new product.'] },
        { q: 'Can I get an invoice?', a: [`Yes. Invoices and shipping documents sit in My account.${legalName ? ` You are invoiced by ${legalName}.` : ''}`] },
      ],
    },
    {
      id: 'pools',
      title: 'MOQ Pool',
      items: [
        { q: 'What if the pool does not fill?', a: ['Your deposit returns to your wallet automatically on the closing date. Nothing else is charged and there is nothing to claim.'] },
        { q: 'Do other buyers see my name?', a: ['No. Buyers in a pool never see each other’s names, companies or quantities.'] },
        { q: pd ? `Why is the deposit only ${pd}?` : 'Why is the deposit so small?', a: ['Because until the pool reaches the factory floor there is no order to fund. The deposit is a commitment, held rather than spent, which is what makes the refund automatic.'] },
      ],
    },
    {
      id: 'shipping',
      title: 'Shipping and duties',
      items: [
        { q: 'Are duties included?', a: ['Yes. Duty and import tax are paid by our shipping partner and included in the shipping price.'] },
        { q: 'Which countries do you deliver to?', a: [countriesLine(s, 'Others on request.')] },
        { q: 'What do EXW and FOB mean?', a: ['They describe how much of the journey the factory’s price covers. EXW is the goods at the factory gate; FOB is loaded at the Chinese port with export clearance done. Either way your quote converts it to a delivered price. The shipping page explains both in full.'] },
      ],
    },
    {
      id: 'brand',
      title: 'Branding and dropshipping',
      items: [
        { q: 'Will my customers see your name?', a: ['No. Parcels, inserts and tracking carry your brand only.'] },
        { q: 'What artwork do you need?', a: ['Vector files — AI, PDF or SVG. We prepare a proof and nothing prints until you approve it. If a file will not reproduce well at the size needed we tell you before production, not after.'] },
        { q: 'Which store platforms work?', a: ['Shopify today. Others are listed in the shop as they open.'] },
        { q: 'Can I keep goods in China and ship later?', a: ['Yes — that is the 3PL service. We receive, count and store your stock, then ship it in bulk or order by order whenever you ask.'] },
      ],
    },
  ];
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six'];
export function helpV2(s: SiteSettings, answers: number, ways: number) {
  const reach = ways > 0 ? `, and ${WORDS[ways] ?? ways} ${ways === 1 ? 'way' : 'ways'} to reach a person` : '';
  return {
    head: { title: 'Help', lede: `${answers} answers${reach}. ${replyWithin(s, 'Our team replies to every message.')}` },
    search: { label: 'Search the help answers', placeholder: 'Search — pool, duty, invoice, Shopify, EXW…', openAll: 'Open all', closeAll: 'Close all', empty: 'No answer matches that. Try another word, or', emptyLink: 'ask our team' },
    contact: {
      eyebrow: 'Talk to a person',
      title: 'Contact us',
      lede: `${replyWithin(s, 'Our team replies to every message.')} Verified customers can also raise a ticket in My account and keep it against the relevant order.`,
    },
  };
}
