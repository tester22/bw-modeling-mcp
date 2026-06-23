# Classic SAP BW → SAP Datasphere object mapping

TLOGO = "Transport LOGical Object" type (the BW transport object-type key, e.g.
`R3TR CUBE ...`). The authoritative per-system list lives in domain `RSTLOGO` and table
`RSTLOGOPROP`.

Two transition targets are shown per object:
- **BW bridge successor** — what the object auto-converts to when imported into SAP BW
  bridge (lift-and-shift).
- **Datasphere native target** — what to model when remodelling natively (greenfield).

| TLOGO | Classic object | Era | BW bridge successor | Datasphere native target | Path | Cplx |
|---|---|---|---|---|---|---|
| **IOBJ** | InfoObject (characteristic / key figure) | 7.x | InfoObject (kept) | Characteristic → **Dimension** (local table/view, semantic usage *Dimension*, key required); Key figure → **measure** in an Analytic Model | native | low |
| **CUBE** | InfoCube | 7.x | **ADSO** (auto) | **Local table** (Fact) + **Analytic Model**; star-schema dimensions denormalised | bridge | med |
| **ODSO** | DataStore Object (classic/standard) | 7.x | **ADSO** (auto) | **Local table** + view | bridge | low |
| **ADSO** | Advanced DataStore Object | hana | ADSO (kept) | **Local table** + view | native | low |
| **MPRO** | MultiProvider | 7.x | **HCPR** (auto) | **View** (UNION of part-providers) | native | med |
| **HCPR** | CompositeProvider | hana | HCPR (kept) | **View** (Union and/or Join) | native | med |
| **ISET** | InfoSet | 7.x | **HCPR** (auto) | **View** (Join) | native | med |
| **FBPA** | Open ODS View | hana | Open ODS View (kept) | **Remote table** + view (or replication flow + local table) | native | low |
| **TRCS** | InfoSource (7.x) | 7.x | InfoSource (kept) | staging **view** (often dissolved into a flow) | native | low |
| **ISTD** | InfoSource (3.x) | 3.x | migrate to TRCS first | staging view / data flow | manual | high |
| **TRFN** | Transformation (7.x) | 7.x | Transformation (kept) | **Transformation flow** / view; routines rewritten | native | high |
| **UPDR** | Update Rules (3.x) | 3.x | migrate to TRFN first | transformation flow | manual | high |
| **ISMP** | Transfer Rules / Transfer Structure (3.x) | 3.x | migrate to TRFN first | view / transformation flow | manual | high |
| **DTPA** | Data Transfer Process (DTP) | 7.x | DTP (kept) | **Data flow / replication flow / task** | native | med |
| **ISIP** | InfoPackage | 7.x | InfoPackage (kept) | **Replication flow** (source extraction) | native | low |
| **RSDS** | DataSource (7.x) | 7.x | DataSource (kept; ODP via BW bridge) | **Replication flow** source / **remote table** | native | med |
| **ISFS** | DataSource (3.x) | 3.x | migrate to RSDS first | replication flow / remote table (after RSDS migration) | manual | high |
| **RSPC** | Process Chain | 7.x | Process Chain (kept) | **Task chain** | native | med |
| **ELEM** | BEx Query | 7.x | BEx Query (kept on bridge) | **Analytic Model** (+ SAP Analytics Cloud story) | manual | high |
| **ROUT** | Routine (ABAP) | 7.x | Routine (kept in ABAP) | rewrite as **SQL/SQLScript or Python** in a transformation flow / script view | manual | high |

Era key: `3x` = legacy 3.x dataflow (modernise first); `7x` = 7.x flow, all classic
releases; `hana` = BW-on-HANA / 7.5 SP04+ only (ADSO, HCPR, Open ODS View).

## Release availability (classic objects)

- **7.3 and 7.5 (no HANA needed):** CUBE, ODSO, MPRO, ISET, IOBJ, TRCS/ISTD, TRFN, UPDR,
  ISMP, DTPA, ISIP, RSDS, ISFS, ELEM.
- **7.5 on HANA only (not 7.3):** ADSO, HCPR, FBPA (Open ODS View).
- **Legacy 3.x (present in 7.5 but deprecated):** UPDR, ISMP, ISTD, ISFS, COPR.

## Datasphere semantic usage types (set these on generated entities)

- **Fact** — transactional data; at least one measure. (Successor to InfoCube/DSO fact role.)
- **Dimension** — master-data attributes; key required. (InfoObject characteristic.)
- **Text** — language-dependent texts; key must include exactly one *language*-typed column
  plus a non-key *text* column. (InfoObject texts.)
- **Hierarchy** — parent-child among dimension members. (InfoObject hierarchies.)
- **Relational Dataset** — staging / no analytical purpose. (Staging DSO, flow targets.)
- **Analytical Dataset** — *deprecated since 2023.13*; use Fact + Analytic Model instead.

## Conversion notes & gotchas

- **InfoCube star schema** is flattened — dimension tables/SIDs disappear; line-item /
  high-cardinality dimensions and **non-cumulative** key figures (inventory) need special
  handling.
- **Classic DSO change log / activation queue** has no native equivalent — model delta via
  replication/transformation flows.
- **MultiProvider identification** (which part-provider supplies which field) must be
  reproduced explicitly in the UNION view.
- **Transformation routines** (START/END/EXPERT and field routines, ABAP/AMDP) are **not**
  auto-migrated — rewrite as SQL/SQLScript or Python. Lookups → joins.
- **BEx queries** are not converted to native artifacts: RKFs/CKFs/structures/exceptions/
  variables must be remodelled in an Analytic Model; input/exit variables are dropped on the
  bridge path and constant selection is unsupported.
- **SAP HANA native calculation views**, **APDs** (→ Transformation→ADSO), legacy **Open Hub**
  (InfoSpokes / 3rd-party) and certain **InfoSet** temporal-join setups are unsupported by
  the bridge transfer tool — plan a rebuild.
