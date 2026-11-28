export interface DelimitedTableData {
  headers: string[];
  rows: string[][];
  truncated: boolean;
  totalRows: number;
}

/**
 * Parse RFC-4180 CSV/TSV into header + body rows, capped at `maxRows` body rows
 * for snappy browser rendering.
 */
export function parseDelimitedTable(
  content: string,
  delimiter: "," | "\t" = ",",
  maxRows = 500,
): DelimitedTableData | null {
  if (!content || content.trim().length === 0) return null;

  const records: string[][] = [];
  let currentRow: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];

    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      if (field.length === 0) {
        inQuotes = true;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === delimiter) {
      currentRow.push(field);
      field = "";
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && content[i + 1] === "\n") i += 1;
      currentRow.push(field);
      field = "";
      if (currentRow.some((cell) => cell.length > 0) || currentRow.length > 1) {
        records.push(currentRow);
      }
      currentRow = [];
      continue;
    }

    field += ch;
  }

  if (field.length > 0 || currentRow.length > 0) {
    currentRow.push(field);
    if (currentRow.some((cell) => cell.length > 0) || currentRow.length > 1) {
      records.push(currentRow);
    }
  }

  if (records.length === 0) return null;

  const colCount = Math.max(...records.map((row) => row.length));
  if (colCount === 0) return null;

  const padRow = (row: string[]): string[] => {
    if (row.length === colCount) return row;
    return [...row, ...Array.from({ length: colCount - row.length }, () => "")];
  };

  const headers = padRow(records[0]);
  const allBody = records.slice(1).map(padRow);
  const safeMax = Math.max(1, maxRows);
  const truncated = allBody.length > safeMax;

  return {
    headers,
    rows: truncated ? allBody.slice(0, safeMax) : allBody,
    truncated,
    totalRows: allBody.length,
  };
}
