/**
 * Pure-RFC client for classic SAP BW (especially BW 7.3, which has no BW Modeling REST API).
 *
 * Uses the official SAP NetWeaver RFC binding `node-rfc`, so we call RFC-enabled function
 * modules directly with structured parameters — `RFC_READ_TABLE`, and proper BAPIs such as
 * `BAPI_CUBE_GETDETAIL` / `BAPI_IOBJ_GETDETAIL` — over the native RFC protocol (no SOAP
 * envelopes, no `/sap/bc/soap/rfc` ICF node).
 *
 * Runtime requirements:
 *  - The SAP NW RFC SDK native libraries must be present on the host, and `node-rfc` must be
 *    installed (it builds against the SDK). `node-rfc` is an OPTIONAL dependency, so installs
 *    that only use the REST/HTTP tools are unaffected; it is loaded lazily and a clear error is
 *    raised if it is missing.
 *  - The connection user needs `RFC_READ_TABLE` authorisation (S_TABU_DIS / S_TABU_NAM) and
 *    `S_RFC` for the function group.
 *
 * `RFC_READ_TABLE` still has a 512-byte row-width limit across all selected fields — request
 * only the columns you need. Rows are parsed by field OFFSET/LENGTH (empty DELIMITER) so data
 * characters cannot corrupt parsing.
 */

import { createRequire } from 'module';

// Load node-rfc lazily via createRequire: this keeps it off the compile-time module graph
// (so the project builds without the native SDK) and lets the rest of the server start even
// when RFC is not configured.
const require = createRequire(import.meta.url);
let nodeRfc: any;
function loadNodeRfc(): any {
  if (!nodeRfc) {
    try {
      nodeRfc = require('node-rfc');
    } catch (err) {
      throw new Error(
        'The RFC tools require the optional dependency "node-rfc" and the SAP NW RFC SDK. ' +
        'Install the SAP NW RFC SDK on this host, then `npm install node-rfc`. ' +
        `Underlying error: ${(err as Error).message}`,
      );
    }
  }
  return nodeRfc;
}

/** node-rfc connection parameters (lowercase keys, per the SAP NW RFC SDK). */
export type RfcConnectionParams = Record<string, string>;

export class RfcClient {
  private client: any;

  constructor(private params: RfcConnectionParams) {}

  /** Open the connection if it is not already alive. */
  private async ensureOpen(): Promise<void> {
    const { Client } = loadNodeRfc();
    if (!this.client) {
      this.client = new Client(this.params);
    }
    if (!this.client.alive) {
      await this.client.open();
    }
  }

  /** Call any RFC-enabled function module with structured parameters. */
  async call(fm: string, params: Record<string, unknown> = {}): Promise<any> {
    await this.ensureOpen();
    try {
      return await this.client.call(fm, params);
    } catch (err) {
      // node-rfc errors carry useful SAP fields (key, message, abapMsgClass…)
      const e = err as any;
      const detail = e?.message ?? e?.key ?? String(err);
      throw new Error(`RFC ${fm} failed: ${detail}`);
    }
  }

  /** Close the underlying connection (best-effort). */
  async close(): Promise<void> {
    if (this.client && this.client.alive) {
      try {
        await this.client.close();
      } catch {
        /* ignore */
      }
    }
  }

  /**
   * Read a transparent table via RFC_READ_TABLE.
   * @param table      DDIC table name (e.g. "RSDCUBE")
   * @param fields     Columns to select (keep total width ≤ 512 bytes)
   * @param options    WHERE-clause lines (each ≤ ~72 chars), ANDed by the backend
   * @param rowCount   Max rows (0 = all)
   * @returns          One record per row, keyed by field name, values trimmed
   */
  async readTable(
    table: string,
    fields: string[],
    options: string[] = [],
    rowCount = 0,
  ): Promise<Record<string, string>[]> {
    const result = await this.call('RFC_READ_TABLE', {
      QUERY_TABLE: table,
      DELIMITER: '',
      ROWCOUNT: rowCount,
      FIELDS: fields.map((f) => ({ FIELDNAME: f })),
      OPTIONS: options.map((o) => ({ TEXT: o })),
    });

    const fieldDefs = (result.FIELDS ?? []).map((it: any) => ({
      name: String(it.FIELDNAME ?? '').trim(),
      offset: parseInt(String(it.OFFSET ?? '0'), 10),
      length: parseInt(String(it.LENGTH ?? '0'), 10),
    }));

    return (result.DATA ?? []).map((it: any) => {
      const wa = String(it.WA ?? '');
      const row: Record<string, string> = {};
      for (const f of fieldDefs) {
        row[f.name] = wa.slice(f.offset, f.offset + f.length).trim();
      }
      return row;
    });
  }
}

/**
 * Build an RfcClient from environment variables. Supports a direct application-server
 * connection or a load-balanced (message-server) connection.
 *
 *   Required: BW_USER, BW_PASSWORD
 *   Common:   BW_CLIENT (default "001"), BW_LANG (default "EN"), BW_SAPROUTER
 *   Direct:   BW_ASHOST (app server host), BW_SYSNR (instance no., e.g. "00")
 *   Balanced: BW_MSHOST, BW_R3NAME (system id) and BW_GROUP (logon group, default "PUBLIC"),
 *             optionally BW_MSSERV (message-server port/service)
 */
export function createRfcClientFromEnv(): RfcClient {
  const user = process.env.BW_USER;
  const password = process.env.BW_PASSWORD;
  if (!user || !password) {
    throw new Error('RFC tools require BW_USER and BW_PASSWORD.');
  }

  const params: RfcConnectionParams = {
    user,
    passwd: password,
    client: process.env.BW_CLIENT ?? '001',
    lang: process.env.BW_LANG ?? 'EN',
  };
  if (process.env.BW_SAPROUTER) params.saprouter = process.env.BW_SAPROUTER;

  if (process.env.BW_MSHOST) {
    // Load-balanced connection via message server
    params.mshost = process.env.BW_MSHOST;
    if (!process.env.BW_R3NAME) {
      throw new Error('Load-balanced RFC connection (BW_MSHOST) also requires BW_R3NAME (system id).');
    }
    params.r3name = process.env.BW_R3NAME;
    params.group = process.env.BW_GROUP ?? 'PUBLIC';
    if (process.env.BW_MSSERV) params.msserv = process.env.BW_MSSERV;
  } else if (process.env.BW_ASHOST) {
    // Direct application-server connection
    params.ashost = process.env.BW_ASHOST;
    params.sysnr = process.env.BW_SYSNR ?? '00';
  } else {
    throw new Error(
      'RFC tools require a connection target: set BW_ASHOST (+ BW_SYSNR) for a direct ' +
      'application-server connection, or BW_MSHOST (+ BW_R3NAME, BW_GROUP) for a load-balanced one.',
    );
  }

  return new RfcClient(params);
}
