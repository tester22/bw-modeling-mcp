/**
 * Migration tools — classic SAP BW (7.3 / 7.4 / 7.5) → SAP Datasphere.
 *
 * These tools work on top of the existing read endpoints (bw_search, bw_xref) to produce
 * a migration-oriented view of a classic BW landscape: an inventory with per-object
 * Datasphere target recommendations, a per-object assessment with blockers and a
 * starter artifact skeleton, and a dependency-ordered wave plan.
 *
 * They are designed to feed the `bw-to-datasphere-migration` skill, which orchestrates
 * the target side (SAP Datasphere) via the separate `sap-datasphere` plugin / CLI.
 *
 * Output is human-readable text by default; pass format='json' for a machine-consumable
 * payload the skill can transform into Datasphere artifacts.
 */

import { BwClient } from '../bw-client.js';
import { bwSearchEntries, bwXrefEntries, SearchEntry } from './search.js';
import {
  classify,
  CLASSIC_INVENTORY_TYPES,
  ObjectMapping,
  Complexity,
  TransitionPath,
} from './migration-mapping.js';
import { getBwCapabilities, modelingApiWarning } from '../bw-release.js';

export interface InventoryItem {
  objectName: string;
  objectType: string;
  description: string;
  status: string;
  mapping: ObjectMapping;
}

function warnPrefix(): string {
  const w = modelingApiWarning();
  return w ? w + '\n\n' : '';
}

/**
 * Render a list of inventory items as text or json. Shared by the live (REST) inventory
 * and the RFC-based 7.3 inventory so both produce an identical, skill-consumable payload.
 */
export function renderInventory(
  items: InventoryItem[],
  errors: string[],
  opts: { scopeLabel: string; format: 'text' | 'json'; warn?: boolean },
): string {
  const byType: Record<string, number> = {};
  const byPath: Record<TransitionPath, number> = { bridge: 0, native: 0, manual: 0 };
  const byComplexity: Record<Complexity, number> = { low: 0, medium: 0, high: 0 };
  for (const it of items) {
    byType[it.objectType] = (byType[it.objectType] ?? 0) + 1;
    byPath[it.mapping.recommendedPath]++;
    byComplexity[it.mapping.complexity]++;
  }
  const blockers = items.filter(
    (it) => it.mapping.recommendedPath === 'manual' || it.mapping.era === '3x',
  );

  if (opts.format === 'json') {
    return JSON.stringify(
      {
        release: getBwCapabilities(),
        scope: opts.scopeLabel,
        totalObjects: items.length,
        summary: { byType, byPath, byComplexity, manualReviewCount: blockers.length },
        items: items.map((it) => ({
          objectName: it.objectName,
          objectType: it.objectType,
          description: it.description,
          status: it.status,
          classicName: it.mapping.classicName,
          era: it.mapping.era,
          recommendedPath: it.mapping.recommendedPath,
          complexity: it.mapping.complexity,
          bridgeSuccessor: it.mapping.bridgeSuccessor,
          datasphereTarget: it.mapping.datasphereTarget,
          notes: it.mapping.notes,
        })),
        errors,
      },
      null,
      2,
    );
  }

  const lines: string[] = [];
  lines.push((opts.warn ? warnPrefix() : '') + `BW → Datasphere migration inventory`);
  lines.push(`Release: ${getBwCapabilities().label}   Scope: ${opts.scopeLabel}`);
  lines.push(`Total objects: ${items.length}`);
  lines.push('');
  lines.push('By type:           ' + Object.entries(byType).map(([t, n]) => `${t}=${n}`).join('  '));
  lines.push(`By target path:    bridge=${byPath.bridge}  native=${byPath.native}  manual-review=${byPath.manual}`);
  lines.push(`By complexity:     low=${byComplexity.low}  medium=${byComplexity.medium}  high=${byComplexity.high}`);
  lines.push('');

  const typesPresent = Object.keys(byType).sort();
  for (const t of typesPresent) {
    const group = items.filter((it) => it.objectType === t);
    const m = group[0].mapping;
    lines.push(`── ${t} — ${m.classicName} (${group.length}) ──`);
    lines.push(`   → Datasphere: ${m.datasphereTarget}`);
    lines.push(`   → Path: ${m.recommendedPath}   Complexity: ${m.complexity}`);
    for (const it of group.slice(0, 50)) {
      lines.push(`   • ${it.objectName.padEnd(32)} ${it.description}`);
    }
    if (group.length > 50) lines.push(`   … and ${group.length - 50} more`);
    lines.push('');
  }

  if (blockers.length > 0) {
    lines.push(`⚠ ${blockers.length} object(s) need manual review (no automatic native mapping):`);
    for (const b of blockers.slice(0, 50)) {
      lines.push(`   • ${b.objectType} ${b.objectName} — ${b.mapping.notes.split('.')[0]}.`);
    }
    lines.push('');
  }

  if (errors.length > 0) {
    lines.push('Errors during inventory (some types may be unsupported on this release):');
    for (const e of errors) lines.push(`   • ${e}`);
  }

  return lines.join('\n');
}

// ── bw_migration_inventory ──────────────────────────────────────────────────

export async function bwMigrationInventory(
  client: BwClient,
  searchTerm: string,
  objectTypes: string[] | undefined,
  format: 'text' | 'json',
): Promise<string> {
  const types = (objectTypes && objectTypes.length > 0
    ? objectTypes.map((t) => t.toUpperCase())
    : CLASSIC_INVENTORY_TYPES);

  const items: InventoryItem[] = [];
  const errors: string[] = [];

  // Sequential to keep session/CSRF handling identical to the rest of the server.
  for (const type of types) {
    try {
      const entries = await bwSearchEntries(client, searchTerm, type);
      for (const e of entries) {
        items.push({
          objectName: e.objectName.trim(),
          objectType: e.objectType,
          description: e.title,
          status: e.objectStatus,
          mapping: classify(e.objectType),
        });
      }
    } catch (err) {
      errors.push(`${type}: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  return renderInventory(items, errors, {
    scopeLabel: `"${searchTerm}" (REST, types: ${types.join(',')})`,
    format,
    warn: true,
  });
}

// ── bw_migration_assess ─────────────────────────────────────────────────────

/** Build a minimal CSN-style entity skeleton for a persistence object (table). */
function csnTableSkeleton(objectName: string, mapping: ObjectMapping): object {
  return {
    definitions: {
      [objectName]: {
        kind: 'entity',
        '@EndUserText.label': mapping.classicName,
        '@migration.sourceObjectType': mapping.tlogo,
        '@migration.note': 'SKELETON — populate elements from bw_get_adso / bw_get_infoobject output.',
        elements: {
          // Placeholder; real keys/fields come from the BW object reader.
          PLACEHOLDER_KEY: { type: 'cds.String', length: 40, key: true },
        },
      },
    },
  };
}

export async function bwMigrationAssess(
  client: BwClient,
  objectType: string,
  objectName: string,
  sourceSystem: string | undefined,
  format: 'text' | 'json',
): Promise<string> {
  const typeUpper = objectType.toUpperCase();
  const mapping = classify(typeUpper);

  // Confirm existence + grab description/status (best-effort).
  let found: SearchEntry | undefined;
  try {
    const matches = await bwSearchEntries(client, objectName, typeUpper);
    found = matches.find((m) => m.objectName.trim().toUpperCase() === objectName.toUpperCase());
  } catch {
    /* search may fail on some types/releases — non-fatal */
  }

  // Where-used dependents.
  let dependents: SearchEntry[] = [];
  let xrefError: string | null = null;
  try {
    dependents = await bwXrefEntries(client, typeUpper, objectName, sourceSystem);
  } catch (err) {
    xrefError = (err as Error).message.split('\n')[0];
  }

  // Blockers heuristic.
  const blockers: string[] = [];
  if (mapping.recommendedPath === 'manual') {
    blockers.push(`No automatic native mapping — ${mapping.notes.split('.')[0]}.`);
  }
  if (mapping.era === '3x') {
    blockers.push('3.x dataflow object — modernise to the 7.x flow (Transformation/DTP) before migrating.');
  }
  if (typeUpper === 'TRFN') {
    blockers.push('Check for START/END/EXPERT and field routines — ABAP/AMDP code must be rewritten as SQL/Python; use bw_get_transformation to inspect.');
  }
  if (typeUpper === 'ELEM') {
    blockers.push('BEx query — remodel RKF/CKF/structures/variables in an analytic model + SAP Analytics Cloud.');
  }

  const recommendation =
    mapping.recommendedPath === 'bridge'
      ? 'Lift-and-shift via SAP BW bridge (auto-converted on import), or remodel natively for a clean target.'
      : mapping.recommendedPath === 'native'
        ? 'Remodel natively in SAP Datasphere (greenfield).'
        : 'Manual rework required before migration (see blockers).';

  if (format === 'json') {
    return JSON.stringify(
      {
        release: getBwCapabilities(),
        object: {
          objectType: typeUpper,
          objectName,
          sourceSystem: sourceSystem ?? null,
          description: found?.title ?? null,
          status: found?.objectStatus ?? 'unknown',
          existsInSearch: !!found,
        },
        mapping,
        recommendation,
        blockers,
        dependents: dependents.map((d) => ({ objectName: d.objectName.trim(), objectType: d.objectType, status: d.objectStatus })),
        dependentCount: dependents.length,
        artifactSkeleton:
          ['CUBE', 'ODSO', 'ADSO'].includes(typeUpper) ? csnTableSkeleton(objectName, mapping) : null,
        xrefError,
      },
      null,
      2,
    );
  }

  const lines: string[] = [];
  lines.push(warnPrefix() + `Migration assessment: ${typeUpper} ${objectName}`);
  if (found) lines.push(`Description: ${found.title}   Status: ${found.objectStatus}`);
  lines.push('');
  lines.push(`Classic object:    ${mapping.classicName} (era ${mapping.era})`);
  lines.push(`BW bridge:         ${mapping.bridgeSuccessor}`);
  lines.push(`Datasphere target: ${mapping.datasphereTarget}`);
  lines.push(`Recommended path:  ${mapping.recommendedPath}   Complexity: ${mapping.complexity}`);
  lines.push(`Recommendation:    ${recommendation}`);
  lines.push('');
  lines.push(`Notes: ${mapping.notes}`);
  lines.push('');
  if (blockers.length > 0) {
    lines.push('Blockers / manual steps:');
    for (const b of blockers) lines.push(`   ⚠ ${b}`);
    lines.push('');
  }
  if (xrefError) {
    lines.push(`Where-used: could not be read (${xrefError}).`);
  } else {
    lines.push(`Where-used (${dependents.length} dependent object(s)):`);
    for (const d of dependents.slice(0, 40)) {
      lines.push(`   • ${d.objectType.padEnd(6)} ${d.objectName.trim()}`);
    }
    if (dependents.length > 40) lines.push(`   … and ${dependents.length - 40} more`);
  }
  lines.push('');
  lines.push('Next: use the matching bw_get_* reader (bw_get_adso / bw_get_transformation / bw_get_query …) to');
  lines.push('extract field-level detail, then generate the Datasphere artifact and deploy it via the');
  lines.push('sap-datasphere plugin (datasphere objects create/import --definition-file).');

  return lines.join('\n');
}

// ── bw_migration_plan ───────────────────────────────────────────────────────

interface Wave {
  id: number;
  name: string;
  types: string[];
  rationale: string;
}

const WAVES: Wave[] = [
  { id: 1, name: 'Foundation (master data & sources)', types: ['IOBJ', 'RSDS'], rationale: 'Dimensions and source connections must exist before facts and flows reference them.' },
  { id: 2, name: 'Persistence (tables)', types: ['ODSO', 'CUBE', 'ADSO'], rationale: 'DSOs/InfoCubes/ADSOs become local tables that downstream views and flows read from.' },
  { id: 3, name: 'Combination (views)', types: ['MPRO', 'HCPR', 'ISET'], rationale: 'MultiProviders/CompositeProviders/InfoSets become union/join views over the tables.' },
  { id: 4, name: 'Movement (flows)', types: ['TRCS', 'ISTD', 'ISFS', 'TRFN', 'UPDR', 'ISMP', 'DTPA', 'ISIP'], rationale: 'Transformations/DTPs become data/replication/transformation flows; routines are rewritten here.' },
  { id: 5, name: 'Orchestration & consumption', types: ['RSPC', 'PRCH', 'ELEM'], rationale: 'Process chains become task chains; BEx queries become analytic models (+ SAC).' },
];

export async function bwMigrationPlan(
  client: BwClient,
  searchTerm: string,
  format: 'text' | 'json',
): Promise<string> {
  // Reuse the inventory engine in json mode and parse it back.
  const invJson = await bwMigrationInventory(client, searchTerm, CLASSIC_INVENTORY_TYPES, 'json');
  const inv = JSON.parse(invJson) as {
    items: Array<{ objectType: string; objectName: string; complexity: Complexity; recommendedPath: TransitionPath }>;
    summary: { byType: Record<string, number> };
  };

  const wavePlan = WAVES.map((w) => {
    const objs = inv.items.filter((it) => w.types.includes(it.objectType));
    const high = objs.filter((o) => o.complexity === 'high').length;
    const manual = objs.filter((o) => o.recommendedPath === 'manual').length;
    return { ...w, count: objs.length, highComplexity: high, manualReview: manual };
  });

  if (format === 'json') {
    return JSON.stringify({ release: getBwCapabilities(), searchTerm, waves: wavePlan }, null, 2);
  }

  const lines: string[] = [];
  lines.push(warnPrefix() + `BW → Datasphere migration wave plan   Search: "${searchTerm}"`);
  lines.push(`Release: ${getBwCapabilities().label}`);
  lines.push('');
  lines.push('Recommended dependency-ordered waves (migrate top to bottom):');
  lines.push('');
  for (const w of wavePlan) {
    lines.push(`Wave ${w.id} — ${w.name}: ${w.count} object(s)`);
    lines.push(`   Types: ${w.types.join(', ')}`);
    lines.push(`   Why:   ${w.rationale}`);
    if (w.highComplexity > 0 || w.manualReview > 0) {
      lines.push(`   Risk:  ${w.highComplexity} high-complexity, ${w.manualReview} need manual review`);
    }
    lines.push('');
  }
  lines.push('Per wave: run bw_migration_assess on each object, extract detail with the bw_get_* readers,');
  lines.push('generate Datasphere artifacts, then deploy via the sap-datasphere plugin and validate.');
  return lines.join('\n');
}
