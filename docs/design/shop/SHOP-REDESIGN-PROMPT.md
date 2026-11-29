# Antigravity prompt — rebuild /shop UI/UX

> Paste everything from **Role** downwards into Antigravity as one message.
> The numbers in it were measured off the live page, not estimated — leave them as they are.

---

## Role

You are working in the Octopus B2B repository. Rebuild the UI and UX of the authenticated shop home at route `/shop`. This is a redesign of an existing working page — the data layer, auth and routing already work and must keep working. Change presentation, information architecture and accessibility. Do not change business logic.

Work in small commits, one section at a time, and run the existing lint and type checks after each. If anything in this brief contradicts what you find in the codebase, follow the codebase and tell me what differed rather than guessing.

---

## Stack facts — do not re-derive these

- **Framework:** Next.js App Router, React, server components by default. The page already ships RSC payloads; keep it that way and do not convert the route to client-side rendering.
- **Styling:** Tailwind v4 with an in-house token layer called **ODS**. Tokens appear as CSS custom properties (`--ods-control-h`) and as Tailwind utilities (`rounded-ods-card`, `rounded-ods-control`, `h-ods-control`, `size-ods-control`, `text-ods-navy`, `text-ods-label`). **Use the existing ODS utilities. Do not introduce raw hex values where a token exists, and do not add a second token system.**
- **Logical properties are already in use** (`ms-2`, not `ml-2`). Keep that — it keeps the door open for an RTL locale.
- **Data:** Supabase. Live project is in `ap-south-1`; staging project is `octopus-b2b-staging` under the SANFORD org. **Develop against staging.**
- **Hosting:** Vercel, project `sanford1`.
- **Images:** `next/image` with Supabase storage as the remote source.
- **Route state:** the category filter is already a URL param (`/shop?category=<slug>`) and must stay one — it has to survive a refresh and be shareable.
- `/shop` is `noindex, nofollow` and sits behind auth. Do not add SEO work to this route.

---

## Design tokens — measured from production, do not invent new ones

```
Type      Rubik       body, headings   (--font-text, --font-display)
          Jost        labels, counts   (--font-label)

Surface   #F4F6F9     page background
          #FFFFFF     cards
          #E3E7EF     card border
          #C9D0DD     strong border, secondary button border

Ink       #1A174A     navy, headings and primary text on light
          #231F20     body copy
          #5A6478     muted  (5.95:1 on white  - safe)
          #646B7A     hint   (5.35:1 on white  - safe)

Action    #2A6FD1     primary button fill, white label = 4.89:1
          #F59E0B     amber, accents on NAVY ONLY - see the focus rule

Shape     14px        card radius    (rounded-ods-card)
          8px         control radius (rounded-ods-control)
          44px        control height (h-ods-control)
```

**Section accent colours** — each shelf keeps its own 6px left rail, a tinted panel and a matching icon chip:

| Section | Rail / ink | Panel tint |
| --- | --- | --- |
| Sourcing | `#1D4E9A` | `#EAF1FC` |
| MOQ pools | `#0B5F5B` | `#E3F5F3` |
| Dropshipping | `#5B3AA8` | `#F0EBFB` |
| Warehouse (3PL) | `#3B4687` | `#EDEFF8` |
| Turnkey | `#94420A` | `#FDF1E6` |
| Make My Brand | `#A11B5A` | `#FCE9F1` |

All six rails clear 4.5:1 on their own tint, so they can carry text as well as rules.

---

## Page structure for /shop, in this order

The current page opens with a greeting hero, a verification banner, a category row and a jump-nav before showing a single product. Measured on a 390×844 phone, the first product card starts at **y=948** — 104px below the fold. Fixing that is the point of the reorder.

1. **Utility header**, navy `#1A174A`, 64px. Logo, search, wallet balance, cart, My account. Sticky.
2. **Context bar**, white, one line, 56px. Company name, a quiet verified state, nothing else. This replaces a 224px hero plus a 183px banner. **Do not reinstate the greeting hero.**
3. **Page heading** — one `h1` plus one line of supporting copy, then a secondary button to the full catalogue.
4. **Category filter** — see the component spec.
5. **Sourcing products grid** — 16 cards, 4 across at desktop, 2 across at mobile. This is the first content on the page and must start above the fold on a 390×844 viewport.
6. **MOQ pools shelf** — 4 cards.
7. **Dropshipping shelf** — 4 cards.
8. **Turnkey shelf** — 4 cards.
9. **Make My Brand** — a service banner, *not* a product shelf. See the spec.
10. **Warehouse (3PL)** — a service banner, *not* a product shelf. See the spec.
11. **RFQ catch-all band** — navy gradient, "not in the catalogue? we will find it".
12. **Footer.**

The ordering rule to preserve: **everything a buyer can put in a cart comes first; the two things you apply to an order sit together at the bottom.** That gives the page one clean break instead of a service band interrupting the product shelves.

---

## Component specs

### Category filter

The live filter is the single worst thing on the page: **nine of its twelve chips return no products at all.** I fetched every one.

```
empty:     fasteners, power-tools, safety-ppe, packaging, hydraulics-pneumatics,
           material-handling, industrial-chemicals, kitchen-utensils, plastics
has stock: electrical, electronics, home-garden
```

Requirements:

- **Render only categories whose product count is greater than zero.** Query the count server-side and filter the list before render. A chip that leads to an empty state is a bug, not a state.
- Chips are **links**, not buttons — each one navigates to `/shop?category=<slug>` and must work with middle-click and keyboard.
- The active chip carries `aria-current="page"`.
- **Desktop: let the row wrap.** The current row overflows — "Home & Garden" sits at x=1726 in a 1440 viewport, 286px past the edge.
- **Mobile: horizontal scroll with a visible right-edge fade mask.** Today the row is `overflow-x:auto` with a hidden scrollbar, no mask, no arrows — 10 of 13 chips are unreachable with nothing on screen suggesting they exist.
- Chip height **44px**.
- The group label must read **"Filter products by category"**, not "Filter every section by category". The filter genuinely does not apply to Warehouse, Turnkey or Make My Brand, and the page currently contradicts itself about this within one scroll.

### Product card

Top to bottom: image, title, verified-supplier badge, a 3-row spec list, then actions.

- Image `3:2`, `rounded-ods-control`. **Source images are currently 1000×1000 square while cards declare `width=400 height=300`** — the declared ratio matches neither the source nor the rendered box. Pick one ratio and make the declaration, the CSS and the asset agree. If you cannot reshoot, use `1:1` and let the existing library drop in uncropped.
- Title is a link **inside an `h3`**. Product titles are currently plain anchors, which costs heading navigation across every shelf.
- Spec list as a real `<dl>`: From / MOQ / Lead time.
- Actions: a primary "Request quote" link and a 44×44 icon-only add-to-cart button with an `aria-label` naming the product.
- Card hover raises the border to `#C9D0DD` and adds a soft shadow. No transform, no scale.

### Service banner (Make My Brand, Warehouse)

These are **not** product shelves and must not be built from product cards. Each is a tinted panel with a 6px left rail containing:

- an eyebrow label ("Add-on service" / "Logistics service"), an `h2`, and a paragraph explaining how the service attaches to an order;
- a white CTA card on the right with one primary action and one secondary link;
- below a divider, the 4 methods or capabilities as plain icon-and-text items — **no prices, no minimums, no per-item CTA.**

The live Warehouse cards print **"Rates not set yet"** four times, and Make My Brand fills all twelve of its data cells with **"In your quote"** over four empty grey image boxes. Deleting those rows is the fix — the section note already says rates are confirmed on the quote, so nothing is lost.

### Empty states

Every empty state needs an action. The unfiltered MOQ pools and Dropshipping shelves currently render a heading and **nothing else** — I checked the containers, they hold zero links or buttons. The filtered versions of the same components do it correctly with a "Show all categories" link, so copy that pattern upward.

---

## Accessibility — these are acceptance criteria, not suggestions

Each one below is a measured failure on the live page. Treat the number as the test.

**1. Focus ring — WCAG 2.2 SC 1.4.11.** The ring is `3px solid #F59E0B` everywhere. On the navy header that is 7.73:1 and fine. On white it is **2.15:1** and on the page background **1.98:1**, against a 3:1 requirement — so keyboard focus is near-invisible across the whole light body of the page.

Make the ring context-aware: amber on dark surfaces, navy `#1A174A` on light ones (14.8:1 on white). Keep the 3px width and 2px offset, both already correct.

**2. Tap targets — SC 2.5.8.** Thirteen card-title links render **18px tall** against a 24×24 minimum: "Storage in our China warehouse" 227×18, "Bakery" 50×18, "Branded colour box" 139×18, and so on. These are standalone links inside an `h3`, so the inline-text exemption does not apply. Give the title link `min-height: 24px` and `padding-block: 3px`. The look does not change.

**3. Repeated link names — SC 2.4.4.** Eighteen links share four names while pointing at different destinations: "Request quote" ×6, "Get a quote" ×4, "View project" ×4, "Brand it" ×4. Append a visually-hidden subject to each: `Request quote<span class="sr-only"> for Smart Aroma Diffuser S7</span>`. Nothing changes visually.

Separately, "MOQ pools", "Dropshipping" and "Warehouse (3PL)" each appear twice on the page pointing at two different routes (`/shop/pools` and `/services/pools`). Rename the explainer links to "How MOQ pools work" and so on.

**4. Heading names.** Section headings concatenate their count with no separator, so the accessible name of the MOQ shelf is literally `MOQ pools0`. Others read `Sourcing products271`, `Warehouse (3PL)4 services`, `Make My Brand5`. The count sits in a child span with only a left margin, which the accessible-name computation does not see. Add a real separator, or give the span an `aria-label` that reads as a phrase. The jump-nav already does this correctly — copy its markup.

**5. Keep what already passes.** Do not regress these, all verified: zero contrast failures across 238 measured text nodes; exactly one `h1` and no skipped heading levels across 30 headings; `main`, `nav`, `header` and `footer` landmarks present; a working skip link as the first tab stop; `alt` text on all 11 images; and a search combobox correctly wired with `role="combobox"`, `aria-autocomplete="list"`, `aria-controls` and a live region announcing "5 suggestions. Use the up and down arrows to choose." **The search component is the best-built thing on the page. Do not touch it.**

---

## Content and copy rules

- **Never display a product count.** No "271 products", no per-category counts, no totals in headings, search placeholders or buttons. Counts for projects, services and methods are fine ("300 projects", "4 services").
- **Never show access-gating or verification prompts.** The account is verified and every service is open. No "verify to pay", no "request access" on dropshipping.
- **No "Delivered DDP" or "priced in US$" strip** in the context bar.
- **The warehouse is in Foshan**, not Shenzhen. Shenzhen is the sourcing team and the legal entity ("Shenzhen Octopus Trading Co., Ltd."). Check every string.
- **Octopus is the collection agent, not the seller.** The sale contract is factory-to-buyer. Any copy about payment must not imply Octopus sells the goods.
- **Listed prices are "starting from" only** — the final price is set on the RFQ, negotiated against the buyer's target. Never present a listed price as final.
- Suppliers are branded **"Octopus Verified Factory"**. No buyer reviews or star ratings — verification is an on-site audit, and inventing a review system would misrepresent it.
- British spelling, sentence case for headings, no exclamation marks.

---

## Out of scope — do not touch

- Auth, session handling, the Supabase schema, RLS policies or any migration.
- The search combobox implementation.
- Cart, checkout, wallet or RFQ submission logic.
- `robots.txt`, the sitemap, or the `noindex` on this route.
- The ODS token definitions themselves. Consume them; do not edit or extend them without telling me first.
- Anything under `/account`, `/staff` or the back office.
- Do not add an analytics, A/B testing, chat widget or cookie banner dependency.

---

## Definition of done

Verify each of these and report the measured value, not a yes.

```
[ ] At 390x844, the first product card's top is ABOVE 844px.
    Measure it: document.querySelector('[aria-label="Sourcing products items"] article')
                .getBoundingClientRect().top + scrollY
    Currently 948. Target: under 300.

[ ] Every rendered category chip returns at least one product.
    Fetch /shop?category=<slug> for each chip and assert the grid is non-empty.

[ ] Focus ring measures >= 3:1 against #FFFFFF and against #F4F6F9.
    Tab through 10 controls, read getComputedStyle(el).outlineColor each time.

[ ] No interactive element is under 24px in either dimension.
    [...document.querySelectorAll('a[href],button')]
      .filter(e => { const r = e.getBoundingClientRect();
                     return r.width && (r.width < 24 || r.height < 24); })

[ ] No h2 textContent contains a digit directly after a letter.
    Assert: !/[a-z]\d/i.test(h2.textContent)

[ ] No visible string matches /\d+\s*products?/i anywhere on the page.

[ ] No visible string contains "Rates not set yet" or "In your quote".

[ ] No visible string contains "Shenzhen warehouse".

[ ] Each empty state container holds at least one link or button.

[ ] Document still has: exactly 1 h1, 0 skipped heading levels,
    1 main, 1 header, 1 footer, a skip link as first tab stop,
    0 images without alt, 0 console errors.

[ ] Lighthouse accessibility >= 95 on /shop at both 390 and 1440 widths.
```

If any check fails, fix it before moving on rather than listing it as known.

---

## Follow-on prompts — run these only after /shop is merged

Same tokens, same accessibility criteria, same content rules. One route per session.

**`/shop/products`** — the full catalogue. Grid of 4, breadcrumb back to Shop, a sort control (lowest price, lowest MOQ, fastest lead time, recently added), and the category chips with the current one marked `aria-current="page"`. Paginate or infinite-scroll server-side; do not ship the whole catalogue to the client.

**`/shop?category=<slug>`** — the category view. Breadcrumb Shop › All products › Category, an `h1` that is the category name, and one line of copy explaining what is distinctive about sourcing in that category. Reuse the product grid component exactly.

**`/shop/pools`** — pool cards with a commitment fill bar, the pooled unit price, the buyer's minimum slice and a closing date. Sort by closing soonest.

**`/shop/dropship`** — your cost, landed cost and ship window per item, with "Add to my store". White-label throughout: the merchant's customer must never see Foshan, Octopus or raw carrier branding.

**`/shop/turnkey`** — project cards with scope, fit-out area and timeline. Paginates to 300 projects, so this one needs real pagination.

**`/services/brand`** and **`/services/warehouse`** — service pages, not catalogues. Make My Brand is a gated project: request → quote → artwork gate → sample gate → production gate → delivery choice, with approve / request-changes at each gate and an audit trail of who signed what and when. Warehouse is a standing service with two loops — inbound `booked → in transit → arrived → receiving → putaway done`, outbound `new → allocated → picking → packed → handed to carrier → in transit → delivered`, plus `on hold`. Neither page quotes prices.

**Still undecided, so do not build around it yet:** whether a 3PL customer must also be a Make My Brand customer, or can sign up for warehousing alone. If warehousing-only is allowed, 3PL needs its own onboarding, service agreement and rate card, and stops being a tab inside the buyer portal. Ask me before you assume either way.
