/**
 * Parse `results.csv` from simruns (same columns as backend `batch.py`).
 * Also tolerates client-exported CSV column name aliases.
 */

/** Single CSV row as flexible key → value (trimmed). */
export type CsvRow = Record<string, string>;

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
      continue;
    }
    if (!inQ && c === ",") {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

/**
 * Parse full CSV text into an array of row objects (header row required).
 */
export function parseBatchResultsCsv(text: string): CsvRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length < 2) return [];
  const header = parseCsvLine(lines[0]!);
  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]!);
    const row: CsvRow = {};
    for (let j = 0; j < header.length; j++) {
      const key = header[j]!;
      row[key] = cols[j] ?? "";
    }
    rows.push(row);
  }
  return rows;
}

/** First non-empty value among candidate column names. */
export function csvField(row: CsvRow, ...keys: string[]): string {
  for (const k of keys) {
    const v = row[k];
    if (v !== undefined && v !== "") return v;
  }
  return "";
}
