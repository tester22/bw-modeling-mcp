/**
 * RFC-based field-level object detail for classic SAP BW (primarily BW 7.3, no modeling
 * REST API). Companion to bw_rfc_inventory: given one object, reads its association/detail
 * tables via RFC_READ_TABLE (native RFC, node-rfc) to return the contained InfoObjects,
 * key/data fields, source/target wiring, etc.
 *
 * Table reads (rather than BAPI_CUBE_GETDETAIL / BAPI_IOBJ_GETDETAIL) keep the output flat
 * and uniform across object types and reuse the same OFFSET/LENGTH parsing as the inventory.
 * Now that the client speaks native RFC, those BAPIs are also viable — call them directly via
 * RfcClient.call(fm, params) when you need their richer, structured detail.
 *
 * NOTE ON FIELD NAMES: BW metadata column names are release-sensitive. Each section is read
 * independently and its error isolated, so an unknown column on one section never sinks the
 * rest. Adjust DETAIL_SPECS for a given system if a section reports an error.
 */

import { RfcClient } from '../rfc-client.js';
import { classify } from './migration-mapping.js';

interface DetailSection {
  /** Human label for the section. */
  label: string;
  table: string;
  /** Column used to filter on the object name. */
  keyField: string;
  /** Columns to SELECT (keep total width ≤ 512 bytes). */
  fields: string[];
  /** Extra WHERE-clause lines beyond the name filter. */
  filter?: string[];
}

/**
 * Detail reads per TLOGO. Highest-confidence tables first. RSDCUBEIOBJ / RSDODSOIOBJ
 * (object → InfoObject assignment) and the RSTRAN / RSBKDTP self-rows are stable across
 * 7.x; RSDCHABAS / RSDKYF are best-effort and may need per-release tuning.
 */
const DETAIL_SPECS: Record<string, DetailSection[]> = {
  CUBE: [
    {
      label: 'InfoObjects (characteristics & key figures)',
      table: 'RSDCUBEIOBJ',
      keyField: 'INFOCUBE',
      fields: ['IOBJNM', 'IOBJTP'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  MPRO: [
    {
      label: 'InfoObjects (from MultiProvider)',
      table: 'RSDCUBEIOBJ',
      keyField: 'INFOCUBE',
      fields: ['IOBJNM', 'IOBJTP'],
      filter: ["OBJVERS = 'A'"],
    },
    {
      label: 'PartProviders',
      table: 'RSDICMULTIIOBJ',
      keyField: 'INFOCUBE',
      fields: ['PARTCUBE', 'IOBJNM'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  ODSO: [
    {
      label: 'Fields (key & data)',
      table: 'RSDODSOIOBJ',
      keyField: 'ODSOBJECT',
      fields: ['IOBJNM', 'KEYFLAG'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  IOBJ: [
    {
      label: 'Base',
      table: 'RSDIOBJ',
      keyField: 'IOBJNM',
      fields: ['IOBJNM', 'IOBJTP', 'TXTLG'],
      filter: ["OBJVERS = 'A'"],
    },
    {
      label: 'Characteristic detail (data type / length)',
      table: 'RSDCHA',
      keyField: 'CHANM',
      fields: ['CHANM', 'CHABASNM', 'TXTTABFL', 'ATTRIBFL'],
      filter: ["OBJVERS = 'A'"],
    },
    {
      label: 'Key-figure detail (data type / aggregation)',
      table: 'RSDKYF',
      keyField: 'KYFNM',
      fields: ['KYFNM', 'KYFTYPE', 'AGGRGEN'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  TRFN: [
    {
      label: 'Source / target',
      table: 'RSTRAN',
      keyField: 'TRANID',
      fields: ['TRANID', 'SOURCENAME', 'SOURCETYPE', 'TARGETNAME', 'TARGETTYPE'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  DTPA: [
    {
      label: 'Source / target',
      table: 'RSBKDTP',
      keyField: 'DTP',
      fields: ['DTP', 'SRC', 'SRCTP', 'TGT', 'TGTTP'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  RSDS: [
    {
      label: 'DataSource header',
      table: 'RSDS',
      keyField: 'DATASOURCE',
      fields: ['DATASOURCE', 'LOGSYS', 'RSDS_TYPE', 'DELTA'],
      filter: ["OBJVERS = 'A'"],
    },
    {
      label: 'Fields / segments',
      table: 'RSDSSEGFD',
      keyField: 'DATASOURCE',
      fields: ['FIELDNM', 'DATATYPE', 'LENG'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
  RSPC: [
    {
      label: 'Process steps',
      table: 'RSPCCHAIN',
      keyField: 'CHAIN_ID',
      fields: ['TYPE', 'VARIANTE', 'NEXT', 'OBJVERS'],
      filter: ["OBJVERS = 'A'"],
    },
  ],
};

function quote(v: string): string {
  // single-quote literal for the RFC_READ_TABLE OPTIONS WHERE clause
  return `'${v.replace(/'/g, "''")}'`;
}

export async function bwRfcObjectDetail(
  rfc: RfcClient,
  objectType: string,
  objectName: string,
  rowLimit: number,
  format: 'text' | 'json',
): Promise<string> {
  const type = objectType.toUpperCase();
  const name = objectName.trim();
  const specs = DETAIL_SPECS[type];
  const mapping = classify(type);

  if (!specs) {
    const supported = Object.keys(DETAIL_SPECS).join(', ');
    const msg = `No RFC detail spec for object type "${type}". Supported: ${supported}.`;
    return format === 'json'
      ? JSON.stringify({ objectName: name, objectType: type, error: msg }, null, 2)
      : msg;
  }

  const sections: { label: string; table: string; rows: Record<string, string>[] }[] = [];
  const errors: string[] = [];

  for (const spec of specs) {
    try {
      const options = [`${spec.keyField} = ${quote(name)}`, ...(spec.filter ?? [])];
      const rows = await rfc.readTable(spec.table, spec.fields, options, rowLimit);
      sections.push({ label: spec.label, table: spec.table, rows });
    } catch (err) {
      errors.push(`${spec.table}: ${(err as Error).message.split('\n')[0]}`);
    }
  }

  if (format === 'json') {
    return JSON.stringify(
      {
        objectName: name,
        objectType: type,
        mapping: {
          classicName: mapping.classicName,
          datasphereTarget: mapping.datasphereTarget,
          recommendedPath: mapping.recommendedPath,
          complexity: mapping.complexity,
          notes: mapping.notes,
        },
        sections: sections.map((s) => ({
          label: s.label,
          table: s.table,
          rowCount: s.rows.length,
          rows: s.rows,
        })),
        errors,
      },
      null,
      2,
    );
  }

  const lines: string[] = [];
  lines.push(`BW object detail — ${type} ${name}`);
  lines.push(`Datasphere target: ${mapping.datasphereTarget}  (path: ${mapping.recommendedPath}, complexity: ${mapping.complexity})`);
  lines.push('');
  for (const s of sections) {
    lines.push(`── ${s.label}  [${s.table}] (${s.rows.length}) ──`);
    if (s.rows.length === 0) {
      lines.push('   (none)');
    } else {
      const cols = Object.keys(s.rows[0]);
      for (const row of s.rows.slice(0, 100)) {
        lines.push('   • ' + cols.map((c) => `${c}=${row[c]}`).filter((p) => !p.endsWith('=')).join('  '));
      }
      if (s.rows.length > 100) lines.push(`   … and ${s.rows.length - 100} more`);
    }
    lines.push('');
  }
  if (errors.length > 0) {
    lines.push('Section errors (column names are release-sensitive — adjust DETAIL_SPECS if needed):');
    for (const e of errors) lines.push(`   • ${e}`);
  }
  return lines.join('\n');
}
