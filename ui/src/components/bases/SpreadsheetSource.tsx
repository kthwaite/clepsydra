import { useEffect, useRef, useState } from "react";
import { FileTrigger, Label, TextArea, TextField } from "react-aria-components";
import type { SpreadsheetWorkbook } from "#/components/bases/spreadsheet-workbook";
import { Button } from "#/components/ui/button";
import { Select, SelectItem } from "#/components/ui/select";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

interface SpreadsheetSourceProps {
  csv: string;
  disabled: boolean;
  onChange: (csv: string, suggestedName?: string) => void;
  onBusyChange: (busy: boolean) => void;
}

const MAX_BYTES = 8 * 1024 * 1024;
function checkCsvSize(value: string) {
  // Most edits are small enough that we don't need to measure UTF-8 at all.
  if (
    value.length > MAX_BYTES / 3 &&
    (value.length > MAX_BYTES || new Blob([value]).size > MAX_BYTES)
  ) {
    throw new Error("CSV content exceeds the 8 MiB import limit.");
  }
}

function decodeCsv(bytes: ArrayBuffer) {
  const encodingError = "Save this CSV as UTF-8 or paste its content below.";
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error(encodingError);
  }
  if (text.includes("\0")) throw new Error(encodingError);
  return text;
}

export function SpreadsheetSource({
  csv,
  disabled,
  onChange,
  onBusyChange,
}: SpreadsheetSourceProps) {
  const [workbook, setWorkbook] = useState<SpreadsheetWorkbook>();
  const [fileName, setFileName] = useState("");
  const [sheet, setSheet] = useState(0);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  useEffect(() => {
    return () => {
      generation.current++;
    };
  }, []);

  async function readSource(action: (id: number) => Promise<void>) {
    const id = ++generation.current;
    setError(undefined);
    onChange("");
    onBusyChange(true);
    try {
      await action(id);
    } catch (cause) {
      if (id === generation.current) showError(cause);
    } finally {
      if (id === generation.current) onBusyChange(false);
    }
  }

  function showError(cause: unknown) {
    setError(
      cause instanceof Error ? cause.message : "Could not read this file.",
    );
  }

  async function readSheet(
    book: SpreadsheetWorkbook,
    index: number,
    name: string,
    id: number,
  ) {
    setSheet(index);
    const value = await book.csv(index);
    if (id !== generation.current) return;
    checkCsvSize(value);
    onChange(value, book.sheets.length > 1 ? book.sheets[index] : name);
  }

  function readFile(file: File | undefined) {
    if (!file || disabled) return;
    setWorkbook(undefined);
    setFileName(file.name);
    return readSource(async (id) => {
      const suffix = /\.(csv|xlsx)$/i.exec(file.name);
      if (!suffix) throw new Error("Choose a .csv or .xlsx file.");
      if (file.size > MAX_BYTES) {
        throw new Error("This file exceeds the 8 MiB import limit.");
      }
      const name = file.name.slice(0, suffix.index);
      const bytes = await file.arrayBuffer();
      if (id !== generation.current) return;
      if (suffix[1].toLowerCase() === "csv") {
        onChange(decodeCsv(bytes), name);
      } else {
        // CSV and paste do not need to download the workbook parser.
        const { openWorkbook } = await import(
          "#/components/bases/spreadsheet-workbook"
        );
        if (id !== generation.current) return;
        const book = await openWorkbook(bytes);
        if (id !== generation.current) return;
        setWorkbook(book);
        await readSheet(book, 0, name, id);
      }
    });
  }

  function chooseSheet(index: number) {
    if (!workbook || disabled) return;
    return readSource((id) =>
      readSheet(workbook, index, fileName.replace(/\.xlsx$/i, ""), id),
    );
  }

  function paste(value: string) {
    ++generation.current;
    onBusyChange(false);
    setWorkbook(undefined);
    setFileName("");
    setError(undefined);
    try {
      checkCsvSize(value);
      onChange(value);
    } catch (cause) {
      onChange("");
      showError(cause);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FileTrigger
          acceptedFileTypes={[".csv", ".xlsx"]}
          onSelect={(files) => void readFile(files?.[0])}
        >
          <Button variant="secondary" isDisabled={disabled}>
            Choose CSV or XLSX file
          </Button>
        </FileTrigger>
        {fileName && (
          <span className="break-all text-sm text-mute">{fileName}</span>
        )}
      </div>
      {workbook && (
        <Select
          label="Worksheet"
          value={sheet}
          onChange={(key) => {
            if (key != null) void chooseSheet(Number(key));
          }}
          isDisabled={disabled}
        >
          {workbook.sheets.map((name, index) => (
            <SelectItem key={name} id={index}>
              {name}
            </SelectItem>
          ))}
        </Select>
      )}
      <TextField
        value={csv}
        onChange={paste}
        isDisabled={disabled}
        className="flex flex-col gap-2"
      >
        <Label className="text-sm text-mute">CSV content</Label>
        <TextArea
          rows={6}
          placeholder="Paste CSV content here"
          className={cn(
            "w-full resize-y rounded-xl bg-sink p-3 text-sm text-ink disabled:opacity-60",
            FOCUS_RING,
          )}
        />
      </TextField>
      {error && (
        <p role="alert" className="text-sm text-hot">
          {error}
        </p>
      )}
    </div>
  );
}
