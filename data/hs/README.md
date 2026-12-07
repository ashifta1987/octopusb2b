# HS nomenclature reference (HS 2022)

`hs-nomenclature.csv` — chapters (2), headings (4) and subheadings (6 digits) of the Harmonized System, 2022 edition,
from the UN Comtrade reference file `https://comtradeapi.un.org/files/v1/app/reference/H6.json` (downloaded 5 Dec 2026).
Descriptions are Comtrade's wording of the HS texts. Loaded into `hs_nomenclature` by `scripts/load-hs-nomenclature.mjs`.

Used by the AI HS suggestion on the dropship product form: every suggested code must exist here at 6 digits, and the
tariff text shown is taken from this table — never from the model. National 8/10-digit extensions are NOT in this file.
