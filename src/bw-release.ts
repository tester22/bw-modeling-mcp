/**
 * BW release / flavor awareness.
 *
 * The BW Modeling REST API (`/sap/bw/modeling/...`) that this server speaks is only
 * available on systems running the BW Modeling Tools backend — i.e. SAP NetWeaver BW
 * 7.4 SP05+ (server AS ABAP 7.4 SP9+) and 7.5, plus SAP BW/4HANA.
 *
 * Classic BW 7.3 does NOT ship the modeling REST API. On 7.3 the only programmatic
 * metadata access is via RFC/BAPI (e.g. BAPI_CUBE_GETDETAIL, BAPI_IOBJ_GETDETAIL) or
 * direct reads of the RSD/RS metadata tables through RFC_READ_TABLE. The migration tools in
 * this server therefore surface a clear capability warning when configured for 7.3 so
 * the operator knows to fall back to an RFC/table-based extract for the inventory.
 *
 * Configure via the BW_RELEASE environment variable:
 *   730  → classic BW 7.3            (no modeling REST API)
 *   740  → classic BW 7.4 (SP05+)    (modeling REST API available)
 *   750  → classic BW 7.5            (modeling REST API available)
 *   bw4  → SAP BW/4HANA   (default)  (modeling REST API available)
 */

export type BwRelease = '730' | '740' | '750' | 'bw4';

export interface BwCapabilities {
  release: BwRelease;
  /** Human-readable product name. */
  label: string;
  /** Whether `/sap/bw/modeling/...` (BW Modeling Tools backend) is available. */
  modelingApi: boolean;
  /** Whether HANA-only classic objects (ADSO, HCPR, Open ODS View) can exist. */
  hanaObjects: boolean;
  /** Whether the server is a classic NetWeaver BW (vs BW/4HANA). */
  classic: boolean;
}

const KNOWN: Record<BwRelease, BwCapabilities> = {
  '730': { release: '730', label: 'SAP NetWeaver BW 7.3', modelingApi: false, hanaObjects: false, classic: true },
  '740': { release: '740', label: 'SAP NetWeaver BW 7.4', modelingApi: true, hanaObjects: true, classic: true },
  '750': { release: '750', label: 'SAP NetWeaver BW 7.5', modelingApi: true, hanaObjects: true, classic: true },
  'bw4': { release: 'bw4', label: 'SAP BW/4HANA', modelingApi: true, hanaObjects: true, classic: false },
};

function normalize(raw: string | undefined): BwRelease {
  if (!raw) return 'bw4';
  const v = raw.trim().toLowerCase().replace(/[.\s_-]/g, '');
  if (v === 'bw4' || v === 'bw4hana' || v.startsWith('bw4')) return 'bw4';
  if (v.startsWith('73')) return '730';
  if (v.startsWith('74')) return '740';
  if (v.startsWith('75')) return '750';
  // Unknown value → assume the most capable (BW/4HANA) to preserve prior behaviour.
  return 'bw4';
}

let cached: BwCapabilities | null = null;

/** Resolve the configured BW release/flavor (cached for the process lifetime). */
export function getBwCapabilities(): BwCapabilities {
  if (!cached) {
    cached = KNOWN[normalize(process.env.BW_RELEASE)];
  }
  return cached;
}

/**
 * Returns a warning string if the configured release cannot serve the modeling REST API
 * (i.e. BW 7.3), otherwise null. Migration read tools prepend this so callers understand
 * why a live extract may be empty and that an RFC/table-based fallback is required.
 */
export function modelingApiWarning(): string | null {
  const caps = getBwCapabilities();
  if (caps.modelingApi) return null;
  return (
    `[capability] BW_RELEASE=${caps.release} (${caps.label}) does not provide the BW Modeling ` +
    `REST API (/sap/bw/modeling). The BW Modeling Tools backend requires BW 7.4 SP05+ / 7.5 / BW4HANA. ` +
    `Live extraction is unavailable on 7.3 — supply the object inventory via an RFC/table extract ` +
    `(RSDCUBE / RSDODSO / RSDIOBJ / RSTRAN / RSBKDTP via RFC_READ_TABLE, or BAPIs such as ` +
    `BAPI_CUBE_GETDETAIL / BAPI_IOBJ_GETDETAIL) and pass it to the migration skill directly.`
  );
}
