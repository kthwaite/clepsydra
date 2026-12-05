import { type CellObject, encodeCell, read } from "xlsx-format";

const MiB = 1024 * 1024;
const MAX_COLUMNS = 256;
const limits = {
  maxZipEntries: 1024,
  maxEntryUncompressedBytes: 16 * MiB,
  maxTotalUncompressedBytes: 32 * MiB,
  maxXmlPartBytes: 16 * MiB,
  maxXmlTags: 500_000,
  maxSharedStringItems: 100_000,
  maxWorksheetCells: 100_000,
  maxWorksheetRows: 10_000,
};

export interface SpreadsheetWorkbook {
  sheets: string[];
  csv: (index: number) => Promise<string>;
}

function csvField(cell: CellObject, r: number, c: number) {
  if ((cell.f !== undefined || cell.F !== undefined) && cell.v == null) {
    throw new Error(
      `Formula at ${encodeCell({ r, c })} has no cached value. Recalculate and save the workbook, then choose the file again.`,
    );
  }
  if (cell.t === "e") {
    throw new Error(
      `Cell ${encodeCell({ r, c })} contains the spreadsheet error ${cell.w || "#ERROR"}. Correct it before importing.`,
    );
  }
  if (cell.v == null) return "";
  if (typeof cell.v === "number" && !Number.isFinite(cell.v)) {
    throw new Error(`Cell ${encodeCell({ r, c })} is not a finite number.`);
  }
  let value: string;
  if (cell.v instanceof Date) {
    const iso = cell.v.toISOString();
    value = iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso;
  } else {
    value = String(cell.v);
  }
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Read names first. An unusable worksheet must not prevent opening a different one. */
export async function openWorkbook(
  bytes: ArrayBuffer,
): Promise<SpreadsheetWorkbook> {
  const { SheetNames: sheets } = await read(bytes, {
    ...limits,
    bookSheets: true,
  });
  if (!sheets.length) throw new Error("This workbook contains no worksheets.");
  return {
    sheets,
    async csv(index: number) {
      const book = await read(bytes, {
        ...limits,
        sheets: index,
        dense: true,
        cellDates: true,
        cellFormula: true,
        WTF: true, // Report malformed sheet content rather than recovering a partial table.
        cellText: false,
        cellHTML: false,
      });
      const data = book.Sheets[sheets[index]]?.["!data"];
      const lines: string[] = [];
      let characters = 0;
      let totalCells = 0;
      // Only visit physically present rows and cells: a declared used range can span the Excel grid.
      let headerColumns = 0;
      for (const rowIndex in data) {
        const row = data[Number(rowIndex)];
        if (!row) continue;
        const fields: string[] = [];
        let hasValue = false;
        for (const key in row) {
          const column = Number(key);
          const cell = row[column];
          if (!cell) continue;
          const value = csvField(cell, Number(rowIndex), column);
          if (!value) continue;
          if (column >= MAX_COLUMNS) {
            throw new Error(
              `A worksheet can contain at most ${MAX_COLUMNS} columns.`,
            );
          }
          characters += value.length;
          if (characters > 8 * MiB) {
            throw new Error(
              "The worksheet is too large to preview as CSV (8 MiB limit).",
            );
          }
          fields[column] = value;
          if (typeof cell.v !== "string" || cell.v.trim()) hasValue = true;
        }
        if (!hasValue) continue;
        // XLSX omits trailing empty cells. The CSV preview expects the header's width.
        headerColumns ||= fields.length;
        if (fields.length < headerColumns) fields.length = headerColumns;
        totalCells += fields.length;
        if (totalCells > limits.maxWorksheetCells) {
          throw new Error("A worksheet can contain at most 100,000 cells.");
        }
        characters += fields.length; // commas and newline
        lines.push(fields.join(","));
      }
      if (!lines.length) {
        throw new Error("This worksheet contains no header row.");
      }
      return lines.join("\n");
    },
  };
}
