// Handle -> display name map from the local AddressBook databases, opened read-only.
// Needs the same Full Disk Access as chat.db. Cached on disk and rebuilt about daily.
import { Database } from "bun:sqlite";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MAX_AGE_MS = 24 * 60 * 60_000;

// Phones to E.164, emails lowercased.
// ponytail: bare 10-digit numbers assume +1; add a region setting if non-US contacts lack a country code.
export function normalizeHandle(handle: string): string {
  const h = handle.trim();
  if (h.includes("@")) return h.toLowerCase();
  const digits = h.replace(/\D/g, "");
  if (h.startsWith("+")) return `+${digits}`;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return digits || h.toLowerCase();
}

function addressBookFiles(home: string): string[] {
  const root = join(home, "Library/Application Support/AddressBook");
  if (!existsSync(root)) return [];
  const sources = [...new Bun.Glob("Sources/*/AddressBook-v22.abcddb").scanSync(root)].map((p) =>
    join(root, p),
  );
  return [join(root, "AddressBook-v22.abcddb"), ...sources].filter(existsSync);
}

function readAddressBooks(home: string): Record<string, string> {
  const map: Record<string, string> = {};
  for (const file of addressBookFiles(home)) {
    const db = new Database(file, { readonly: true });
    try {
      const rows = db
        .query<{ handle: string; name: string }, []>(
          `SELECT h.handle, COALESCE(NULLIF(TRIM(COALESCE(r.ZFIRSTNAME, '') || ' ' || COALESCE(r.ZLASTNAME, '')), ''),
                    r.ZNICKNAME, r.ZORGANIZATION) AS name
             FROM (SELECT ZOWNER AS owner, ZFULLNUMBER AS handle FROM ZABCDPHONENUMBER
                   UNION ALL SELECT ZOWNER, ZADDRESS FROM ZABCDEMAILADDRESS) h
             JOIN ZABCDRECORD r ON r.Z_PK = h.owner
            WHERE h.handle IS NOT NULL`,
        )
        .all();
      for (const { handle, name } of rows) {
        const key = normalizeHandle(handle);
        if (name && key && !map[key]) map[key] = name;
      }
    } finally {
      db.close();
    }
  }
  return map;
}

export function loadContacts(
  home: string,
  cachePath: string,
): { names: Map<string, string>; hash: string } {
  const cached = existsSync(cachePath)
    ? (JSON.parse(readFileSync(cachePath, "utf8")) as {
        built_at: number;
        hash: string;
        names: Record<string, string>;
      })
    : null;
  if (cached && Date.now() - cached.built_at < MAX_AGE_MS)
    return { names: new Map(Object.entries(cached.names)), hash: cached.hash };
  const names = readAddressBooks(home);
  const hash = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify(Object.entries(names).sort()))
    .digest("hex");
  writeFileSync(cachePath, JSON.stringify({ built_at: Date.now(), hash, names }), { mode: 0o600 });
  return { names: new Map(Object.entries(names)), hash };
}
