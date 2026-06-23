/**
 * RFC-over-SOAP client for classic SAP BW (especially BW 7.3, which has no BW Modeling
 * REST API).
 *
 * Rather than depend on the native SAP NW RFC SDK (node-rfc — a heavy, license-gated
 * binary), this client calls RFC-enabled function modules over HTTP via the SOAP RFC
 * service `/sap/bc/soap/rfc`. That keeps the dependency surface identical to the rest of
 * the server (axios + Basic Auth) and works against on-premise NetWeaver BW.
 *
 * The primary use is `readTable()` (RFC_READ_TABLE) to read BW metadata tables
 * (RSDCUBE, RSDODSO, RSDIOBJ, RSTRAN, RSBKDTP, RSDS, RSZCOMPDIR) for the 7.3 migration
 * inventory. Rows are parsed by field OFFSET/LENGTH (DELIMITER empty) for robustness, so
 * delimiter characters appearing in data cannot corrupt parsing.
 *
 * Caveats:
 *  - The `/sap/bc/soap/rfc` ICF node must be active (SICF) and the user authorised for
 *    RFC_READ_TABLE (S_TABU_DIS / S_TABU_NAM). The service is deprecated by SAP but widely
 *    available; override the path with BW_RFC_PATH if your system uses a different node.
 *  - RFC_READ_TABLE has a 512-byte row-width limit across all selected fields — request
 *    only the columns you need.
 */

import axios, { AxiosInstance } from 'axios';
import https from 'https';
import { XMLParser } from 'fast-xml-parser';

function toArray<T>(x: T | T[] | undefined | null): T[] {
  if (x === undefined || x === null) return [];
  return Array.isArray(x) ? x : [x];
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export class RfcClient {
  private http: AxiosInstance;
  private parser: XMLParser;

  constructor(
    url: string,
    user: string,
    password: string,
    private client: string,
    private path: string,
  ) {
    this.http = axios.create({
      baseURL: url,
      auth: { username: user, password },
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
      validateStatus: () => true,
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    });
    // removeNSPrefix lets us navigate Envelope/Body/... regardless of the SOAP namespace
    // prefix the server uses. trimValues:false preserves the fixed-width WA spacing that
    // offset-based parsing relies on.
    this.parser = new XMLParser({
      removeNSPrefix: true,
      ignoreAttributes: true,
      parseTagValue: false,
      trimValues: false,
    });
  }

  /** Call an RFC-enabled function module. `innerXml` is the parameter payload. */
  async callRfc(fm: string, innerXml: string): Promise<any> {
    const envelope =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" ` +
      `xmlns:urn="urn:sap-com:document:sap:rfc:functions">` +
      `<soap:Body><urn:${fm}>${innerXml}</urn:${fm}></soap:Body></soap:Envelope>`;

    const sep = this.path.includes('?') ? '&' : '?';
    const resp = await this.http.post(
      `${this.path}${sep}sap-client=${encodeURIComponent(this.client)}`,
      envelope,
      {
        headers: { SOAPAction: '"urn:sap-com:document:sap:rfc:functions"' },
        responseType: 'text',
        transformResponse: [(d) => d],
      },
    );

    if (resp.status >= 400) {
      throw new Error(
        `RFC ${fm} → HTTP ${resp.status}. Check that /sap/bc/soap/rfc (or BW_RFC_PATH) is ` +
        `active in SICF and the user is authorised.\n${String(resp.data).slice(0, 600)}`,
      );
    }

    const parsed = this.parser.parse(resp.data as string);
    const body = parsed?.Envelope?.Body;
    if (!body) throw new Error(`RFC ${fm}: no SOAP Body in response.\n${String(resp.data).slice(0, 400)}`);
    if (body.Fault) {
      const fault = body.Fault.faultstring ?? JSON.stringify(body.Fault);
      throw new Error(`RFC ${fm} SOAP Fault: ${String(fault).slice(0, 400)}`);
    }
    // Response element is typically "<FM>.Response"; fall back to the body itself.
    const respKey = Object.keys(body).find((k) => k.toUpperCase().startsWith(fm.toUpperCase()));
    return respKey ? body[respKey] : body;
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
    const fieldsXml = fields.map((f) => `<item><FIELDNAME>${xmlEscape(f)}</FIELDNAME></item>`).join('');
    const optsXml = options.map((o) => `<item><TEXT>${xmlEscape(o)}</TEXT></item>`).join('');
    const inner =
      `<QUERY_TABLE>${xmlEscape(table)}</QUERY_TABLE>` +
      `<DELIMITER></DELIMITER>` +
      (rowCount > 0 ? `<ROWCOUNT>${rowCount}</ROWCOUNT>` : '') +
      `<FIELDS>${fieldsXml}</FIELDS>` +
      `<OPTIONS>${optsXml}</OPTIONS>`;

    const r = await this.callRfc('RFC_READ_TABLE', inner);

    const fieldDefs = toArray<any>(r?.FIELDS?.item).map((it) => ({
      name: String(it.FIELDNAME ?? '').trim(),
      offset: parseInt(String(it.OFFSET ?? '0'), 10),
      length: parseInt(String(it.LENGTH ?? '0'), 10),
    }));

    return toArray<any>(r?.DATA?.item).map((it) => {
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
 * Build an RfcClient from environment variables. RFC over SOAP requires Basic Auth
 * (BW_USER / BW_PASSWORD); cookie-only configurations are not supported for this path.
 *   BW_URL, BW_USER, BW_PASSWORD, BW_CLIENT (default "001"), BW_RFC_PATH (default
 *   "/sap/bc/soap/rfc").
 */
export function createRfcClientFromEnv(): RfcClient {
  const url = process.env.BW_URL;
  const user = process.env.BW_USER;
  const password = process.env.BW_PASSWORD;
  const client = process.env.BW_CLIENT ?? '001';
  const path = process.env.BW_RFC_PATH ?? '/sap/bc/soap/rfc';

  if (!url) throw new Error('RFC inventory requires BW_URL.');
  if (!user || !password) {
    throw new Error(
      'RFC inventory requires Basic Auth (BW_USER and BW_PASSWORD). The SOAP RFC path does ' +
      'not support cookie-only authentication.',
    );
  }
  return new RfcClient(url, user, password, client, path);
}
