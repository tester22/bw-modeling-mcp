/**
 * RFC-based migration inventory for classic SAP BW (primarily BW 7.3, which has no BW
 * Modeling REST API). Reads the BW metadata directory tables via RFC_READ_TABLE (native RFC,
 * node-rfc) and produces the same inventory payload as bw_migration_inventory, so the
 * bw-to-datasphere-migration skill consumes both identically.
 *
 * NOTE ON FIELD NAMES: BW metadata table/column names are release-sensitive. The specs
 * below target the common NetWeaver BW 7.x layout. If a table read fails on a particular
 * system, the error is reported per-table (the rest still run) so the operator can adjust.
 */

import { RfcClient } from '../rfc-client.js';
import { classify } from './migration-mapping.js';
import { renderInventory, InventoryItem } from './migration.js';

interface RfcTableSpec {
  /** Static TLOGO for all rows, unless tlogoField/tlogoMap derive it per-row. */
  tlogo: string;
  table: string;
  /** Column holding the technical object name. */
  nameField: string;
  /** Columns to SELECT (kept minimal for the 512-byte limit). */
  fields: string[];
  /** WHERE-clause lines (ANDed). */
  filter: string[];
  /** Optional column whose value selects the TLOGO via tlogoMap. */
  tlogoField?: string;
  tlogoMap?: Record<string, string>;
}

/**
 * One spec per inventory object type. Keyed by the logical type the operator may request.
 * RSDCUBE holds both InfoCubes and MultiProviders (distinguished by CUBETYPE), so a single
 * read yields CUBE + MPRO rows.
 */
const TABLE_SPECS: Record<string, RfcTableSpec> = {
  CUBE: {
    tlogo: 'CUBE',
    table: 'RSDCUBE',
    nameField: 'INFOCUBE',
    fields: ['INFOCUBE', 'CUBETYPE'],
    filter: ["OBJVERS = 'A'"],
    tlogoField: 'CUBETYPE',
    // CUBETYPE: B/C standard InfoCube, M MultiProvider, V VirtualProvider, others → CUBE
    tlogoMap: { M: 'MPRO', V: 'CUBE', B: 'CUBE', C: 'CUBE' },
  },
  ODSO: {
    tlogo: 'ODSO',
    table: 'RSDODSO',
    nameField: 'ODSOBJECT',
    fields: ['ODSOBJECT'],
    filter: ["OBJVERS = 'A'"],
  },
  IOBJ: {
    tlogo: 'IOBJ',
    table: 'RSDIOBJ',
    nameField: 'IOBJNM',
    fields: ['IOBJNM'],
    filter: ["OBJVERS = 'A'"],
  },
  ISET: {
    tlogo: 'ISET',
    table: 'RSQISET',
    nameField: 'INFOSET',
    fields: ['INFOSET'],
    filter: ["OBJVERS = 'A'"],
  },
  TRFN: {
    tlogo: 'TRFN',
    table: 'RSTRAN',
    nameField: 'TRANID',
    fields: ['TRANID'],
    filter: ["OBJVERS = 'A'"],
  },
  UPDR: {
    tlogo: 'UPDR',
    table: 'RSUPDINFO',
    nameField: 'UPDID',
    fields: ['UPDID'],
    filter: ["OBJVERS = 'A'"],
  },
  DTPA: {
    tlogo: 'DTPA',
    table: 'RSBKDTP',
    nameField: 'DTP',
    fields: ['DTP'],
    filter: ["OBJVERS = 'A'"],
  },
  RSDS: {
    tlogo: 'RSDS',
    table: 'RSDS',
    nameField: 'DATASOURCE',
    fields: ['DATASOURCE', 'LOGSYS'],
    filter: ["OBJVERS = 'A'"],
  },
  RSPC: {
    tlogo: 'RSPC',
    table: 'RSPCCHAIN',
    nameField: 'CHAIN_ID',
    fields: ['CHAIN_ID'],
    filter: ["OBJVERS = 'A'"],
  },
  ELEM: {
    tlogo: 'ELEM',
    table: 'RSZCOMPDIR',
    nameField: 'COMPID',
    fields: ['COMPID', 'DEFTP'],
    filter: ["OBJVERS = 'A'", "DEFTP = 'REP'"],
  },
};

/** Default set of types to inventory via RFC (the ones with reliable directory tables). */
const DEFAULT_RFC_TYPES = ['IOBJ', 'CUBE', 'ODSO', 'ISET', 'TRFN', 'UPDR', 'DTPA', 'RSDS', 'RSPC', 'ELEM'];

export async function bwRfcInventory(
  rfc: RfcClient,
  objectTypes: string[] | undefined,
  rowLimit: number,
  format: 'text' | 'json',
): Promise<string> {
  const requested = (objectTypes && objectTypes.length > 0
    ? objectTypes.map((t) => t.toUpperCase())
    : DEFAULT_RFC_TYPES
  ).filter((t) => TABLE_SPECS[t]);

  const items: InventoryItem[] = [];
  const errors: string[] = [];
  const seen = new Set<string>(); // de-dup CUBE/MPRO read sharing RSDCUBE

  for (const type of requested) {
    const spec = TABLE_SPECS[type];
    if (seen.has(spec.table)) continue;
    seen.add(spec.table);
    try {
      const rows = await rfc.readTable(spec.table, spec.fields, spec.filter, rowLimit);
      for (const row of rows) {
        const name = (row[spec.nameField] ?? '').trim();
        if (!name) continue;
        let tlogo = spec.tlogo;
        if (spec.tlogoField && spec.tlogoMap) {
          tlogo = spec.tlogoMap[(row[spec.tlogoField] ?? '').trim().toUpperCase()] ?? spec.tlogo;
        }
        items.push({
          objectName: name,
          objectType: tlogo,
          description: '', // texts require a separate *T table join; omitted to stay within limits
          status: 'A',
          mapping: classify(tlogo),
        });
      }
    } catch (err) {
      errors.push(`${spec.table}: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  return renderInventory(items, errors, {
    scopeLabel: `RFC extract via ${'RFC_READ_TABLE'} (tables: ${[...seen].join(',')})`,
    format,
    warn: false,
  });
}
