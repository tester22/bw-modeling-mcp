# SAP Datasphere artifacts & deployment

SAP Datasphere modeling objects are stored as **CSN/JSON** (Core Schema Notation — a
JSON model format derived from the CAP CSN / CSN Interop specification). The same CSN you
export from the UI is what the `datasphere objects` CLI reads and writes, so CSN is the
automation artifact this skill generates.

## CSN structure

Top level is a `definitions` map keyed by the object's technical name.

- A **table/entity**: `kind: "entity"` + an `elements` map. Each element has a `type`
  (e.g. `cds.String` with `length`, `cds.Decimal` with `precision`/`scale`, `cds.Integer`,
  `cds.Date`), key fields carry `key: true`.
- A **view**: same shape **plus a `query`** property holding the projection/join/union (CQN).
  The presence of `query` is what distinguishes a view from a table.
- **Associations** to Dimension/Text entities appear as relationship elements (target +
  on-condition) — this is how master-data attributes/texts are surfaced.
- **Annotations** are `@`-prefixed properties on definitions/elements:
  `@EndUserText.label` (display label, ≤60 chars), `@ObjectModel.dataCategory` (`#TEXT`,
  `#HIERARCHY`), `@ObjectModel.representativeKey`, `@Semantics.*`, and the semantic-usage
  markers (Fact / Dimension / Text / Hierarchy).

### Local table (Dimension from a BW characteristic)
```json
{
  "definitions": {
    "DIM_MATERIAL": {
      "kind": "entity",
      "@EndUserText.label": "Material",
      "@ObjectModel.representativeKey": "MATERIAL",
      "elements": {
        "MATERIAL":     { "type": "cds.String", "length": 40, "key": true,
                          "@EndUserText.label": "Material Number" },
        "MATL_GROUP":   { "type": "cds.String", "length": 9,
                          "@EndUserText.label": "Material Group" },
        "MATL_TYPE":    { "type": "cds.String", "length": 4 }
      }
    }
  }
}
```

### Local table (Fact from an InfoCube/DSO)
```json
{
  "definitions": {
    "FACT_SALES": {
      "kind": "entity",
      "@EndUserText.label": "Sales",
      "elements": {
        "CALDAY":     { "type": "cds.Date",    "key": true },
        "MATERIAL":   { "type": "cds.String",  "length": 40, "key": true },
        "CUSTOMER":   { "type": "cds.String",  "length": 10, "key": true },
        "REVENUE":    { "type": "cds.Decimal", "precision": 17, "scale": 2,
                        "@Semantics.amount.currencyCode": "CURRENCY" },
        "CURRENCY":   { "type": "cds.String",  "length": 5,
                        "@Semantics.currencyCode": true },
        "QUANTITY":   { "type": "cds.Decimal", "precision": 17, "scale": 3,
                        "@Semantics.quantity.unitOfMeasure": "UNIT" },
        "UNIT":       { "type": "cds.String",  "length": 3,
                        "@Semantics.unitOfMeasure": true }
      }
    }
  }
}
```

### SQL view (MultiProvider/CompositeProvider union, or InfoSet join)
Model the union/join in the `query`. For a UNION, project each part-provider to a common
field list and combine; for an InfoSet, express the joins. Keep field names aligned with the
target. Carry over `@EndUserText.label` and semantic annotations.

## Mapping BW data types → CSN

| BW / ABAP | CSN |
|---|---|
| CHAR, NUMC (n) | `cds.String` length n |
| DATS | `cds.Date` |
| TIMS | `cds.Time` |
| DEC / CURR / QUAN (p,s) | `cds.Decimal` precision p, scale s (+ `@Semantics.amount`/`quantity`) |
| FLTP | `cds.Double` |
| INT4 / INT8 | `cds.Integer` / `cds.Integer64` |
| RAW / RAWSTRING | `cds.Binary` / `cds.LargeBinary` |
| STRING | `cds.LargeString` |

Pull exact lengths/precision from the BW reader output (`bw_get_adso`, `bw_get_infoobject`),
never guess. For key figures, set the currency/unit reference via `@Semantics.*` and model the
aggregation in the **Analytic Model**, not the table.

## Deployment via the sap-datasphere plugin

Write each artifact to `./migration/<SPACE>/<object>.json`, then deploy with the CLI:

```bash
# Single object
datasphere objects create --space <SPACE> --definition-file ./migration/<SPACE>/FACT_SALES.json

# Update an existing object
datasphere objects update --space <SPACE> --technical-name FACT_SALES \
  --definition-file ./migration/<SPACE>/FACT_SALES.json

# Package of objects (zip with multiple definitions)
datasphere objects import --space <SPACE> --input-file ./migration/<SPACE>/package.zip --overwrite
```

Key behaviours:
- **CSN holds structure only — no data.** Load data separately (replication/transformation
  flow, then a task chain).
- **Import does NOT auto-deploy** — deploy afterwards (CLI/UI).
- **Dependencies travel with the object** — a view's CSN includes its sources' definitions.
- Existing objects prompt to overwrite/keep; **storage type must match** (disk vs file space).
- Requires the **DW Modeler** role on the space.
- The exact create/update flag name (`--definition-file` vs `--file-path`) can vary by CLI
  version — confirm with the plugin's `/datasphere-cli` command or `datasphere objects --help`.

## Validation (sap-datasphere MCP read tools)

After deploy, confirm with the plugin's MCP tools:
`get_table_metadata`, `get_view_metadata`, `get_asset_metadata`, `describe_entity`,
`preview_data`, `list_space_objects`. Compare column names/types/keys against the BW source.

> Terminology / version caveats: CSN element type spellings and analytical annotations follow
> the current CSN Interop spec (https://sap.github.io/csn-interop-specification/); validate
> against a real CSN export from the target tenant before bulk generation.
