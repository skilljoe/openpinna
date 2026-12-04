// Recomputes custody-chain hashes in the browser exactly as the database does
// (private.custody_hash_input in supabase/migrations/20261204010000_custody_hash_canonical.sql).

export type HashableEntry = {
  evidence_id: string;
  actor_id: string | null;
  action: string;
  note: string | null;
  prev_hash: string | null;
  hash_signature: string;
  created_at: string;
};

// Turns any Postgres/PostgREST timestamptz text into the fixed form the database hashes:
// UTC, microsecond precision, e.g. 2026-12-04T15:04:05.123456Z.
export function canonicalTimestamp(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/.exec(value.trim());
  if (!m) throw new Error(`Unrecognized timestamp: ${value}`);
  const [, y, mo, d, h, mi, s, frac = "", zone] = m;
  let offsetMinutes = 0;
  if (zone !== "Z") {
    const sign = zone[0] === "-" ? -1 : 1;
    const digits = zone.slice(1).replace(":", "");
    offsetMinutes = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2, 4) || "0"));
  }
  const utcMs = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s) - offsetMinutes * 60_000;
  return `${new Date(utcMs).toISOString().slice(0, 19)}.${frac.padEnd(6, "0")}Z`;
}

export function hashInput(e: HashableEntry): string {
  return [e.prev_hash ?? "", e.evidence_id, e.actor_id ?? "", e.action, e.note ?? "", canonicalTimestamp(e.created_at)].join("|");
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export type LinkCheck = { linked: boolean; hashMatches: boolean };

// For each entry, in sequence order: does it point at the previous entry, and does its
// stored hash equal the hash recomputed from its own fields? A change to any field, or a
// removed or reordered event, makes one of these false.
export async function verifyEntries(entries: HashableEntry[]): Promise<LinkCheck[]> {
  return Promise.all(entries.map(async (e, i) => ({
    linked: i === 0 ? e.prev_hash === null : e.prev_hash === entries[i - 1].hash_signature,
    hashMatches: (await sha256Hex(hashInput(e))) === e.hash_signature,
  })));
}
