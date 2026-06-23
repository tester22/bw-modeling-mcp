/**
 * Classic SAP BW (7.3 / 7.4 / 7.5) → SAP Datasphere migration mapping registry.
 *
 * This is the single source of truth used by the migration tools (and mirrored in the
 * `bw-to-datasphere-migration` skill docs) to classify a BW object and recommend a
 * target.  Two transition paths are modelled per SAP's official guidance:
 *
 *   • bridge  — SAP BW bridge conversion (remote = metadata + data, shell = metadata
 *               only).  On import into SAP BW bridge, classic objects are auto-converted
 *               into successor objects (CUBE/ODSO → ADSO, MPRO/ISET → HCPR).  This is a
 *               lift-and-shift; the BW model keeps running inside SAP Datasphere.
 *   • native  — Greenfield remodel into native SAP Datasphere objects (local tables,
 *               graphical/SQL views, analytic models, data/replication/transformation
 *               flows, task chains).  This is where automation adds the most value.
 *
 * Era:
 *   '3x'  — 3.x dataflow objects (Update Rules, Transfer Rules, 3.x InfoSources).
 *           Must be migrated to the 7.x flow (Transformation/DTP) before either path.
 *   '7x'  — 7.x flow objects, available on all classic releases.
 *   'hana'— Objects that only exist on BW-on-HANA / 7.5 SP04+ (ADSO, HCPR, Open ODS View).
 */

export type TransitionPath = 'bridge' | 'native' | 'manual';
export type Complexity = 'low' | 'medium' | 'high';
export type Era = '3x' | '7x' | 'hana';

export interface ObjectMapping {
  /** TLOGO / object type code as returned by bw_search. */
  tlogo: string;
  /** Human-readable classic BW object name. */
  classicName: string;
  era: Era;
  /** Successor object after SAP BW bridge auto-conversion (or note if not auto-converted). */
  bridgeSuccessor: string;
  /** Recommended native SAP Datasphere target object. */
  datasphereTarget: string;
  /** Default recommended transition path. */
  recommendedPath: TransitionPath;
  /** Baseline migration complexity for this object class. */
  complexity: Complexity;
  /** Migration notes, caveats, and known blockers. */
  notes: string;
}

/**
 * Keyed by upper-case TLOGO.  Covers the object types bw_search / bw_xref return for
 * classic BW landscapes.
 */
export const OBJECT_MAPPINGS: Record<string, ObjectMapping> = {
  IOBJ: {
    tlogo: 'IOBJ',
    classicName: 'InfoObject (Characteristic / Key Figure)',
    era: '7x',
    bridgeSuccessor: 'InfoObject (kept as-is)',
    datasphereTarget: 'Characteristic → Dimension (local table + view); Key Figure → measure in Analytic Model',
    recommendedPath: 'native',
    complexity: 'low',
    notes:
      'Characteristics map to dimensions; attributes → dimension attributes, text tables → text/label, ' +
      'hierarchies → external hierarchies. Compounding and time-dependent master data need explicit modelling. ' +
      'Key figures become measures (mind unit/currency reference fields).',
  },
  CUBE: {
    tlogo: 'CUBE',
    classicName: 'InfoCube',
    era: '7x',
    bridgeSuccessor: 'ADSO (auto-converted)',
    datasphereTarget: 'Local table (fact) + Analytic Model; star-schema dimensions denormalised onto the fact/view',
    recommendedPath: 'bridge',
    complexity: 'medium',
    notes:
      'Classic star schema (dimension tables, SIDs) is flattened. Line-item / high-cardinality dimensions and ' +
      'non-cumulative key figures (inventory) need special handling. Aggregates/BWA indexes are obsolete.',
  },
  ODSO: {
    tlogo: 'ODSO',
    classicName: 'DataStore Object (classic / standard DSO)',
    era: '7x',
    bridgeSuccessor: 'ADSO (auto-converted)',
    datasphereTarget: 'Local table + view (graphical/SQL)',
    recommendedPath: 'bridge',
    complexity: 'low',
    notes:
      'Active table maps directly to a local table. The change log / activation queue concept is not reproduced ' +
      'natively — model delta handling via replication/transformation flows. Write-optimised DSOs → staging table.',
  },
  ADSO: {
    tlogo: 'ADSO',
    classicName: 'Advanced DataStore Object',
    era: 'hana',
    bridgeSuccessor: 'ADSO (kept as-is)',
    datasphereTarget: 'Local table + view',
    recommendedPath: 'native',
    complexity: 'low',
    notes: 'Present only on BW 7.5 SP04+ on HANA. Maps cleanly to a local table; inbound/active model becomes load logic.',
  },
  MPRO: {
    tlogo: 'MPRO',
    classicName: 'MultiProvider',
    era: '7x',
    bridgeSuccessor: 'HCPR / CompositeProvider (auto-converted)',
    datasphereTarget: 'SQL/Graphical view (UNION of part-providers)',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Union semantics + identification (which part-provider supplies which field) must be reproduced as a UNION view.',
  },
  HCPR: {
    tlogo: 'HCPR',
    classicName: 'CompositeProvider',
    era: 'hana',
    bridgeSuccessor: 'HCPR (kept as-is)',
    datasphereTarget: 'Graphical/SQL view (Union and/or Join)',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Union and join nodes map to view operators. Cardinality and field mapping per source node must be preserved.',
  },
  ISET: {
    tlogo: 'ISET',
    classicName: 'InfoSet',
    era: '7x',
    bridgeSuccessor: 'HCPR / CompositeProvider (auto-converted)',
    datasphereTarget: 'Graphical/SQL view (Join)',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Join definitions (inner/left outer, temporal joins) become view join nodes.',
  },
  FBPA: {
    tlogo: 'FBPA',
    classicName: 'Open ODS View',
    era: 'hana',
    bridgeSuccessor: 'Open ODS View (kept as-is)',
    datasphereTarget: 'Remote table + view (or replication flow + local table)',
    recommendedPath: 'native',
    complexity: 'low',
    notes: 'Virtual access pattern maps to remote tables / federated views.',
  },
  TRCS: {
    tlogo: 'TRCS',
    classicName: 'InfoSource (7.x)',
    era: '7x',
    bridgeSuccessor: 'InfoSource (kept as-is)',
    datasphereTarget: 'Intermediate/staging view (often dissolved into a flow)',
    recommendedPath: 'native',
    complexity: 'low',
    notes: 'Used as an intermediate harmonisation layer; in native modelling it is frequently collapsed into the flow.',
  },
  ISTD: {
    tlogo: 'ISTD',
    classicName: 'InfoSource (3.x)',
    era: '3x',
    bridgeSuccessor: 'Migrate to 7.x InfoSource (TRCS) / Transformation first',
    datasphereTarget: 'Staging view / data flow',
    recommendedPath: 'manual',
    complexity: 'high',
    notes: '3.x object. Modernise to the 7.x flow (Transformation + DTP) before migrating.',
  },
  ISFS: {
    tlogo: 'ISFS',
    classicName: 'DataSource (3.x)',
    era: '3x',
    bridgeSuccessor: 'Migrate to 7.x DataSource (RSDS) first',
    datasphereTarget: 'Replication flow source / remote table (after RSDS migration)',
    recommendedPath: 'manual',
    complexity: 'high',
    notes:
      '3.x DataSource. A DataSource exists as EITHER 3.x (ISFS) OR 7.x (RSDS), never both. Migrate ISFS→RSDS ' +
      '(generates the RSDS and deletes the ISFS plus dependent ISMP/ISTS) before either transition path.',
  },
  TRFN: {
    tlogo: 'TRFN',
    classicName: 'Transformation (7.x)',
    era: '7x',
    bridgeSuccessor: 'Transformation (kept as-is)',
    datasphereTarget: 'Transformation flow / view (field mappings, formulas) — ABAP/AMDP routines rewritten in SQL or Python',
    recommendedPath: 'native',
    complexity: 'high',
    notes:
      'Direct/formula mappings convert mechanically. START/END/EXPERT routines and field routines (ABAP/AMDP) are NOT ' +
      'auto-migrated — they must be rewritten as SQL/SQLScript or Python in a transformation flow/script view. Lookups → joins.',
  },
  UPDR: {
    tlogo: 'UPDR',
    classicName: 'Update Rules (3.x)',
    era: '3x',
    bridgeSuccessor: 'Migrate to Transformation (TRFN) first',
    datasphereTarget: 'Transformation flow',
    recommendedPath: 'manual',
    complexity: 'high',
    notes: '3.x dataflow. Convert to a 7.x Transformation before either transition path. ABAP routines must be rewritten.',
  },
  ISMP: {
    tlogo: 'ISMP',
    classicName: 'Transfer Rules / Transfer Structure (3.x)',
    era: '3x',
    bridgeSuccessor: 'Migrate to Transformation (TRFN) first',
    datasphereTarget: 'View / transformation flow',
    recommendedPath: 'manual',
    complexity: 'high',
    notes: '3.x object. Modernise to the 7.x flow first.',
  },
  DTPA: {
    tlogo: 'DTPA',
    classicName: 'Data Transfer Process (DTP)',
    era: '7x',
    bridgeSuccessor: 'DTP (kept as-is)',
    datasphereTarget: 'Data flow / replication flow / task',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Full/delta semantics and filters map to flow settings. 1:1 loads → replication flow; with logic → transformation flow.',
  },
  ISIP: {
    tlogo: 'ISIP',
    classicName: 'InfoPackage',
    era: '7x',
    bridgeSuccessor: 'InfoPackage (kept for staging)',
    datasphereTarget: 'Replication flow (source extraction)',
    recommendedPath: 'native',
    complexity: 'low',
    notes: 'Extraction-to-PSA step; in Datasphere the source extraction is a replication flow / connection.',
  },
  RSDS: {
    tlogo: 'RSDS',
    classicName: 'DataSource (7.x)',
    era: '7x',
    bridgeSuccessor: 'DataSource (kept as-is; ODP extractors run via SAP BW bridge)',
    datasphereTarget: 'Replication flow source / remote table (via ABAP/ODP connection)',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'SAP extractors (ODP-RSDS) are consumed via the ABAP/ODP connection. Flat-file DataSources → file/CSV upload or object store.',
  },
  RSPC: {
    tlogo: 'RSPC',
    classicName: 'Process Chain',
    era: '7x',
    bridgeSuccessor: 'Process Chain (kept as-is)',
    datasphereTarget: 'Task chain',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Orchestration maps to task chains. Non-load steps (ABAP program, drop index, decision) need redesign.',
  },
  PRCH: {
    tlogo: 'PRCH',
    classicName: 'Process Chain',
    era: '7x',
    bridgeSuccessor: 'Process Chain (kept as-is)',
    datasphereTarget: 'Task chain',
    recommendedPath: 'native',
    complexity: 'medium',
    notes: 'Alias TLOGO for process chains in some search results — see RSPC.',
  },
  ELEM: {
    tlogo: 'ELEM',
    classicName: 'BEx Query',
    era: '7x',
    bridgeSuccessor: 'BEx Query (kept; runs on BW bridge)',
    datasphereTarget: 'Analytic Model (+ SAP Analytics Cloud story for the report)',
    recommendedPath: 'manual',
    complexity: 'high',
    notes:
      'BEx queries are NOT auto-converted to native Datasphere artifacts. Restricted/calculated key figures, structures, ' +
      'exceptions, conditions and variables must be remodelled in an analytic model + SAC. Query-as-InfoProvider patterns need rework.',
  },
  ROUT: {
    tlogo: 'ROUT',
    classicName: 'Routine (ABAP)',
    era: '7x',
    bridgeSuccessor: 'Routine (kept in ABAP on BW bridge)',
    datasphereTarget: 'Rewrite as SQL/SQLScript or Python in a transformation flow / script view',
    recommendedPath: 'manual',
    complexity: 'high',
    notes: 'Custom ABAP cannot run in native Datasphere — a hard blocker requiring a manual rewrite.',
  },
};

/** TLOGO types that constitute a classic BW migration inventory (used by bw_migration_inventory). */
export const CLASSIC_INVENTORY_TYPES: string[] = [
  'IOBJ', 'CUBE', 'ODSO', 'ADSO', 'MPRO', 'HCPR', 'ISET', 'FBPA',
  'TRCS', 'ISTD', 'TRFN', 'UPDR', 'ISMP', 'DTPA', 'RSDS', 'ISFS', 'RSPC', 'ELEM',
];

/** Look up the mapping for a TLOGO, returning a generic fallback for unknown types. */
export function classify(tlogo: string): ObjectMapping {
  const key = (tlogo || '').toUpperCase();
  return (
    OBJECT_MAPPINGS[key] ?? {
      tlogo: key,
      classicName: `Unknown / unmapped object type (${key})`,
      era: '7x',
      bridgeSuccessor: 'Review manually',
      datasphereTarget: 'Review manually — no standard mapping',
      recommendedPath: 'manual',
      complexity: 'high',
      notes: 'No standard mapping in the registry. Inspect the object and classify manually.',
    }
  );
}
