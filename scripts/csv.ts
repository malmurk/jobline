const quote = (value: string, delimiter: string) =>
  /["\r\n]/.test(value) || value.includes(delimiter) ? `"${value.replaceAll('"', '""')}"` : value;

export const stringifyCsv = (rows: (string | number | null)[][], delimiter: string): string =>
  rows.map((r) => r.map((c) => quote(c === null ? "" : String(c), delimiter)).join(delimiter)).join("\r\n") + "\r\n";
