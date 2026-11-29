# Octopus B2B — Product Sourcing Page
## Antigravity build prompt & UI/UX specification

As of 29 November 2026
Reference design canvas: https://claude.ai/artifact/EmJqfs1zLq1TSpoZfMLJQm

---

## 1. The prompt

Paste this block into Antigravity, then give it the rest of this document as the spec.

```
Build the product sourcing page and two back-office screens for Octopus B2B
(hostoctopus.com), a China sourcing and logistics agent.

CONTEXT
Octopus B2B is not the seller. The sale contract is factory to buyer; Octopus
collects payment as the supplier's collection agent. Wallet credit is prepayment
only - refundable, never withdrawable. Default terms: FOB China, Incoterms 2020,
Hong Kong law, HKIAC arbitration.

WHAT TO BUILD
1. /shop/products/[slug]            buyer-facing product sourcing page
2. /staff/catalogue/new             add-product form with three assistants:
                                    SEO correction, HS code finder, poster generation
3. /staff/catalogue/[id]/posters    poster studio, five placements from one photo

THE FIVE REQUEST PATHS
Every product offers five actions. Each has its own colour and its own form:
- Request RFQ for bulk order (blue)   buyer names a target price; Octopus
                                      negotiates with the factory on their behalf;
                                      answer within 24 working hours
- Request MOQ pool (teal)             buyer commits a quantity below the factory
                                      minimum; buyers share one production run and
                                      the pooled price
- Request a sample (green)            sample price plus courier, credited against
                                      the first production order
- Request Make My Brand (magenta)     logo, colourway, retail box and manual
                                      produced with the run
- Request dropshipping (violet)       no MOQ, no stock, single units shipped from
                                      the Foshan warehouse, white-label
All five write to one requests table and surface in one staff queue.

PRICING RULE
The listed price is a starting price, never a fixed one. Render it as
"from US$ X.XX" everywhere. The binding price comes back on the RFQ after
negotiation and may be lower than the listed tier.

SUPPLIER PRIVACY
Never show the factory name or address. Show an Octopus factory number
(format OCT-F-0000) as the buyer's reference. The name is released with the quote.

DO NOT BUILD
No customer reviews or star ratings. Trust comes from the Octopus Verified
Factory block, not from buyer feedback.
```

---

## 2. Stack, routes and conventions

Keep the stack already running the shop.

| Concern | Choice |
| --- | --- |
| Framework | Next.js App Router, server components by default |
| Data | Supabase Postgres, row-level security on every table |
| Auth | Supabase auth, Google work accounts; the shop requires sign-in |
| Media | Supabase storage bucket `product-media` |
| Hosting | Vercel |
| Styling | CSS custom properties; no utility framework required |

### Routes

| Route | Who | Purpose |
| --- | --- | --- |
| `/shop/products/[slug]` | Buyer | Product sourcing page |
| `/shop/products/[slug]#request` | Buyer | Deep link opening a request form |
| `/staff/catalogue/new` | Staff | Add product with the three assistants |
| `/staff/catalogue/[id]/posters` | Staff | Poster studio |
| `/api/hs-lookup` | Staff | HS code candidates for a description |
| `/api/seo-check` | Staff | SEO score and fixes for a draft product |
| `/api/posters/generate` | Staff | Render the five placements |

### Conventions

- Prices are stored in **minor units** with an explicit currency code. Never floats.
- Quantities are integers.
- Every request row records the **Incoterm and destination** it was quoted against. A price without a term is meaningless.
- Dates are stored UTC, displayed in the buyer's locale.

---

## 3. Design tokens

### Colour — brand

Sampled from the Octopus B2B logo file and the live site CSS.

| Token | Hex | Use |
| --- | --- | --- |
| `--ink` | `#1A174A` | Headers, footers, headings, dark surfaces |
| `--ink-logo` | `#0D124C` | The wordmark only — do not use for surfaces |
| `--ink-2` | `#2C2870` | Secondary navy, nav strip |
| `--white` | `#FFFFFF` | Page ground |
| `--tint` | `#F5F8FC` | Panel tint |
| `--line` | `#DCE4EF` | Borders |
| `--line-strong` | `#C3D0E2` | Input borders |
| `--fill` | `#E9EFF7` | Media placeholders |
| `--text` | `#231F20` | Body copy |
| `--muted` | `#5A6475` | Secondary copy |

> **Known inconsistency.** Three navies are in circulation: the logo wordmark `#0D124C`, the app icon `#1A174A`, and the site token `--ink: #1A174A`. Two blues: the logo chip `#337BE1` and the CSS `--coral: #4977BC` — which holds a blue value despite its name. Decide on one navy and one blue, then correct the tokens.

### Colour — per service

Each feature keeps its own ink and tint, sampled from the Octopus B2B hero.

| Service / path | Ink | Tint | Border |
| --- | --- | --- | --- |
| Sourcing · RFQ bulk order | `#2A4D95` | `#EBF1FB` | `#C9D9F2` |
| MOQ pools | `#2A5E5B` | `#E6F4F3` | `#A9D5D1` |
| Sample | `#15803D` | `#DCFCE7` | `#86EFAC` |
| Make My Brand | `#942959` | `#F9EAF1` | `#E8BFD2` |
| Dropshipping | `#563BA2` | `#EFEBFA` | `#CBBEEC` |
| Warehouse (3PL) | `#3D4683` | `#EDEFF7` | `#C7CDE6` |
| Turnkey projects | `#8A471C` | `#FBF1E7` | `#E3B261` |

### Type

| Role | Font | Size / weight |
| --- | --- | --- |
| Body | Rubik | 14–15px / 400 |
| Headings | Inter | 600, letter-spacing −0.015em |
| H1 product title | Inter | 27px desktop, 21px mobile |
| Section H2 | Inter | 27px |
| Micro-labels | Inter | 11px, uppercase, 0.06em tracking |
| Monospace | ui-monospace | Factory number, HS code |

### Spacing, radius, targets

- Content max width **1240px**, page gutter 40px desktop / 16px mobile.
- Radius: **10px** controls, **16px** cards, 4–6px chips.
- Minimum touch target **44px**.
- Section vertical padding 42px desktop, 22px mobile.

### Logo rules

- Navy surfaces take the **white wordmark**; the B2B chip keeps its blue `#337BE1` with white letters.
- White surfaces take the **navy lockup**.
- The footer carries the **full lockup including the tagline** "Global Sourcing, Simplified" — do not typeset the tagline separately beside it.
- Never rebuild the wordmark from live text.

---

## 4. Product sourcing page — layout

Single column of full-width bands. Content centred at 1240px.

### 4.1 Header

1. **Utility bar** — navy. "One account for all six · Factory-direct sourcing · Verified suppliers only". Right: currency, language, "Talk to a sourcing manager".
2. **Main header** — navy, 74px. White wordmark, search field (white, full-width, placeholder "Search all products, MOQ pools and turnkey projects"), Cart, Notifications, My account.
3. **Service strip** — `--ink-2`, 46px. **Shows "Sourcing" only.** A product page sits inside Sourcing; listing sibling services here pulls attention away from the request buttons. The other services live in the footer.
4. **Breadcrumb** — Home / Category / Sub-category.

### 4.2 Hero — two columns, 44px gap

**Left column** (grows to 660px max):

- **Product image**, 1:1, radius 16px. One image per product — no gallery, no thumbnails. Badges top-left: "Verified supplier" (navy), "Samples available" (green). Hover to zoom.
- **Octopus Verified Factory** panel — tint `#EBF1FB`, border `#C9D9F2`. Shield icon, heading, and the **factory number as a navy monospace chip**: `OCT-F-0000`, with the line "Quote this number · name released with your quote". Right: "Factory video" button. Below: six verification lines in two columns.
- **Three fill cards** — In the box · Certifications held · Carton and logistics.

**Right column** (fixed ~456px):

- Product H1.
- Numbered feature list, six lines, from the supplier description.
- **Price panel** (see 4.3).
- **Five request cards** (see section 5).
- Link: "Need fewer than 3,000 pieces? See open MOQ pools →".
- **How the order is structured** — the agent/collection-agent explanation plus term chips: FOB INCOTERMS 2020, HONG KONG LAW, HKIAC ARBITRATION, WALLET PREPAYMENT.

### 4.3 Price panel

| Element | Behaviour |
| --- | --- |
| Header | "Price by quantity" · "Starting price · FOB China" |
| Price | "From **US$ 3.08** per piece · 3,000+ tier" |
| Quantity input | Number, step 100, default = MOQ |
| Product total | `quantity × unit price`, live |
| Band note | Green when at or above MOQ; amber below, reading "Below the 3,000-piece minimum. Join an MOQ pool, or ask about dropshipping with no minimum." |
| Facts grid | Minimum order · Sample · Incoterm · Delivery · HS code · Packing · Ships from · Factory No. |

The quantity input drives the total, the band note and the sticky bar together.

### 4.4 Tabs

Details · Specifications · Customise · Shipping and duties · Similar products.
Panels hold a **320px minimum height** so short tabs do not collapse the section and open a gap.

### 4.5 Incoterms explainer

Four cards — EXW, FOB, CIF, DDP — each with a plain-English line and a tick/dash list of what the quote covers. FOB is badged "THIS PRODUCT". This section also earns the "FOB vs CIF vs DDP" search traffic.

### 4.6 Buyer guide, similar products, FAQ

- **Buyer guide** — H2, lead, then four H3 sections in a 2×2 grid, then a three-up row: At a glance · Sourcing guides · Not sure which path.
- **Similar products** — six cards, name, price, MOQ.
- **FAQ** — full width, **two columns**, accordion. Not a narrow centred column; that wastes ~270px each side.

### 4.7 Sticky bar

Appears on scroll: thumbnail, product name, quantity, from-price, total, and the five request buttons in their colours with RFQ filled.

### 4.8 Mobile (390px)

Same order. Image 450px tall, request cards stacked full width, tabs become an accordion with a "FOB, CIF and DDP explained" panel, sticky bar reduced to from-price + Sample + Apply for RFQ.

---

## 5. The five request paths

All five open from the buy panel and from the sticky bar, and all five write to one `requests` table.

| Path | Colour | Who it is for | Headline promise |
| --- | --- | --- | --- |
| RFQ for bulk order | Blue `#2A4D95` | At or above MOQ | Target price negotiated with the factory, answer in 24 h |
| MOQ pool | Teal `#2A5E5B` | Below MOQ | Factory price by sharing a run with other buyers |
| Sample | Green `#15803D` | Evaluating | Ships in 3 days, cost credited against the first order |
| Make My Brand | Magenta `#942959` | Private label | Logo, box and manual produced with the run |
| Dropshipping | Violet `#563BA2` | Resellers | No MOQ, no stock, white-label from Foshan |

Each card: 5px colour spine on the left, icon tile in the solid colour, title, one-line promise, chevron.

### 5.1 RFQ for bulk order

Fields: quantity (required, default MOQ) · **your target unit price** (the field that drives the flow — placeholder "Name your number") · delivery term (FOB / CIF / DDP / EXW, with a one-line explainer beneath) · destination (required) · certifications required · customisation checkboxes (logo, retail box, custom colour, manual, market certification) · spec notes · file attach.

Show a panel titled **"How we negotiate on your behalf"**:
- Your target price goes to the factory as our ask — we hold the price conversation, you stay out of it.
- The listed price is the starting price, not the ceiling of what we can reach on the right quantity.
- You see the best price with lead time and Incoterm before you commit.

Submit: "Apply for RFQ". No payment. Confirmation states 24 working hours and names the manager.

### 5.2 MOQ pool

Fields: open pools for this product as selectable cards, each showing a **fill bar**, committed/target quantity, buyer count, days left and the pooled tier price · your commitment (required) · variant · maximum unit price you accept · checkbox to roll into the next pool if this one misses its deadline. Include a "Start a new pool" option where the buyer becomes the anchor.

Show a panel titled **"What happens to your money"**: Wallet credit equal to the commitment is **reserved** on joining, charged only when the pool reaches target and the price locks, and released in full if the deadline passes.

Submit: "Reserve my quantity".

### 5.3 Sample

Fields: sample type (standard, or branded with artwork) · pieces · courier · courier charged to Wallet or the buyer's own account · delivery address (required). Show a cost table: sample cost, courier estimate, credit against first order, payable now.

Submit: "Order a sample".

### 5.4 Make My Brand

Fields: brand name (required) · quantity · needed-by date · what carries the brand (product print, retail box, manual, master carton marks, barcode/EAN) · product colourway · artwork route (send print-ready / design it for me / logo only) · file attach.

Show **"What you get back"**: digital proof in 3 working days → pre-production sample in your branding → branded run produced, QC photographed, shipped on your Incoterm.

Submit: "Start a brand job". State that branding carries its own MOQ, confirmed in the quote.

### 5.5 Dropshipping

Fields: sales channel (Shopify, WooCommerce, Wix, Amazon, eBay, TikTok Shop, other) · store URL (required) · orders per month · branding on the parcel (neutral / my brand on label and insert / full private label via Make My Brand) · retail price rule · carrier preference (cheapest, YunExpress, 4PX, express).

Show **"White-label by default"**: the customer never sees the factory, the warehouse or Octopus; stock and prices sync back to the store.

Submit: "Apply for dropship access".

### 5.6 Validation and states

- Required fields block submit and show the error beneath the field, never only at the top.
- Quantity below MOQ on the RFQ form offers the MOQ pool inline rather than rejecting.
- Every form has loading, success and failure states. Success shows the request reference and the expected reply time.
- Submitting requires sign-in; an anonymous visitor gets the sign-in sheet and returns to the filled form.

---

## 6. Back office — add product

`/staff/catalogue/new`. Form on the left, three assistants in a right rail. Five steps: Basics · Media · Pricing · Logistics · Publish.

### 6.1 SEO correction

A score out of 100 with seven checks, each pass / warn / fail:

| Check | Rule |
| --- | --- |
| Title length | 50–80 characters |
| Keyword in title and H1 | Present once in each |
| Alt text on product image | Present, keyword-led |
| Slug | Clean, hyphenated, three levels, no IDs |
| Meta description | Present, 140–155 characters |
| Body copy | 600+ original words; flag supplier copy |
| FAQ block | Present, or the FAQPage rich result is lost |

Generate a suggested title tag and meta description from the product record. One button applies every fix.

### 6.2 HS code finder

Input: title, material and function, plus a destination selector. Output: three ranked candidates, each with code, description, confidence percentage and the duty rate for the selected destination. A button saves the chosen code to the product.

Always print: *indicative only; the customs broker confirms the code at clearance.*

### 6.3 Poster generation

Thumbnails of the five placements and a link into the poster studio.

### 6.4 Inline data quality flags

The form flags problems where they occur, not at submit:
- Only one price tier → "Buyers cannot see a volume saving — add at least two more bands."
- Non-English text in a buyer-visible field → flag it. *The live S10 listing shows `210个/箱` in Shipping and duties.*
- Empty lead time.
- Supplier copy detected in the description, with word count.

---

## 7. Poster studio

`/staff/catalogue/[id]/posters`. One product photo in, five placements out.

| Placement | Size | Use |
| --- | --- | --- |
| Instagram post | 1080 × 1080 | Feed and catalogue carousels |
| Story / Reel | 1080 × 1920 | Stories, Reels, TikTok covers |
| Retail flyer | A4 print | Trade shows and buyer packs |
| Web banner | 1200 × 628 | LinkedIn, email header, ads |
| WhatsApp card | 800 × 800 | Sales team broadcasts |

Controls: template style (Minimal, Bold price, Spec callout, Festival) · what appears on the poster (starting price, MOQ, factory number, verified badge, key spec line, RFQ call to action) · language (English, English + Arabic, English + Chinese) · file format (PNG + PDF, PNG, PDF).

Each poster composes: brand mark, verified badge, product photo, product name, "from US$ X.XX", MOQ, and an RFQ call to action, on the navy ground.

**Batch:** select products in the catalogue list and generate all five for each. **Posters regenerate automatically when price or MOQ changes**, so nothing on social contradicts the shop.

---

## 8. Data model

```sql
products
  id, slug, title, category_id, factory_id,
  description, features[], specs jsonb,
  hs_code, incoterm, moq, sample_price_minor, currency,
  carton_qty, image_path, status, created_at

price_tiers
  id, product_id, from_qty, to_qty, unit_price_minor, currency

factories
  id, octopus_no,            -- OCT-F-0000, the only identifier buyers see
  name, address,             -- staff-only
  country, audit_date, audit_score, verified, video_path

requests
  id, product_id, buyer_id, kind,   -- rfq | pool | sample | brand | dropship
  quantity, target_price_minor, incoterm, destination,
  payload jsonb,                     -- the path-specific fields
  status, assigned_to, created_at

moq_pools
  id, product_id, target_qty, committed_qty, unit_price_minor,
  closes_at, status                  -- open | locked | shipped | expired

pool_commitments
  id, pool_id, buyer_id, quantity, wallet_hold_minor, status

seo_meta
  product_id, title_tag, meta_description, score, checks jsonb

posters
  id, product_id, placement, file_path, generated_at, source_hash
```

Rules worth enforcing in the schema:

- `factories.name` and `address` are never exposed through a buyer-facing view. Serve buyers a view that selects `octopus_no` only.
- `pool_commitments.wallet_hold_minor` is a hold, not a charge. Charge only on pool lock; release on expiry.
- `posters.source_hash` covers price, MOQ and image path — when it changes, regenerate.
- One request table for all five paths keeps the staff queue single; the path-specific fields live in `payload`.

---

## 9. SEO, accessibility and acceptance

### 9.1 SEO

**Headings** — one H1 (product title with model number). H2s: Choose how you want to order · FOB, CIF and DDP · Buyer guide · Octopus Verified Factory · Specifications · Questions buyers ask.

**Structured data** — emit as JSON-LD:

| Type | Why |
| --- | --- |
| `Product` | Name, image, SKU, brand, material |
| `Offer` | One offer per price band using `priceSpecification` + `eligibleQuantity`, so a range shows instead of one figure |
| `BreadcrumbList` | Category path in the result instead of a bare URL |
| `FAQPage` | Cheapest rich result on the page; mark up the visible FAQ only |

**Keyword map** — one intent per page, one request path per query shape:

| Query shape | Intent | Primary CTA |
| --- | --- | --- |
| `[product] wholesale / bulk / factory price` | Buy | Apply for RFQ |
| `[product] MOQ / minimum order quantity` | Qualify | Request MOQ pool |
| `[product] sample` | Evaluate | Request a sample |
| `private label [product] / OEM [product]` | Brand it | Request Make My Brand |
| `[product] dropshipping supplier` | Resell | Request dropshipping |
| `FOB vs CIF vs DDP from China` | Learn | Link to matching products |

**Internal linking** — every product page links three ways: up to its category, across to five siblings, out to the guide cluster. Guides link back to five products.

**Publish checklist** — keyword in H1/title/first sentence/one H3 and nowhere else · image filename describes the product · alt text keyword-led · specs as a real table · 600+ original words · MOQ, Incoterm and starting price above the fold · price shown as a starting band, never one fixed figure · FAQ marked up and matching visible text · canonical set · breadcrumb matches the URL · single image under 150 KB, WebP with JPG fallback · added to the sitemap.

### 9.2 Accessibility

- Real `<button>`, `<a href>`, `<input>` + `<label>`. Never `role` plus `onClick` on a div.
- Minimum touch target 44px.
- `aria-label` on every icon-only button; decorative SVG gets `aria-hidden="true"`.
- Text contrast 4.5:1, including 11px grey micro-labels.
- Colours that must be told apart differ in lightness, not hue alone — the five request paths already do.
- Accordions and tabs expose `aria-expanded` / `aria-selected` and are keyboard operable.
- The sticky bar must not cover body copy at 390px.

### 9.3 Acceptance checks

1. Quantity input drives total, band note and sticky bar together, and below MOQ offers the pool.
2. All five request paths submit, write one `requests` row with the correct `kind`, and return a reference.
3. A pool commitment places a Wallet hold, charges on lock, releases on expiry.
4. The factory name never appears in any buyer-facing response payload — check the network response, not just the page.
5. Price renders as "from" in every location: panel, sticky bar, similar products, posters, meta description.
6. Lighthouse SEO ≥ 95; the single product image is the LCP element and loads under 2.5s on 4G.
7. Rich Results Test validates Product, Offer, BreadcrumbList and FAQPage.
8. Keyboard-only run completes an RFQ submission end to end.
9. Changing price or MOQ marks the product's posters stale and regenerates them.
10. No review or rating markup anywhere in the output.

---

## 10. Open questions

- Which navy is canonical: the logo's `#0D124C` or the site's `#1A174A`?
- Is the hero's mint `#7ED0C9` the universal primary button, or is Sourcing blue?
- What is the real Octopus factory numbering format? The spec assumes `OCT-F-0000`.
- Commission model: should the RFQ copy state how Octopus is paid? Buyers ask "whose side are you on" when an agent negotiates.
