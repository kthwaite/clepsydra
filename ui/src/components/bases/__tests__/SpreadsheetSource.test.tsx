import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { assert, expect, it } from "vitest";
import { SpreadsheetSource } from "#/components/bases/SpreadsheetSource";

function Source() {
  const [csv, setCsv] = useState("Title\nPrevious");
  const [busy, setBusy] = useState(false);
  return (
    <>
      <SpreadsheetSource
        csv={csv}
        disabled={false}
        onChange={setCsv}
        onBusyChange={setBusy}
      />
      <output>{busy ? "Reading" : "Idle"}</output>
    </>
  );
}

it("keeps the sheet chooser after an uncached formula, then imports only the selected worksheet's typed values", async () => {
  const user = userEvent.setup();
  const { container } = render(<Source />);
  // Excel's 1904 calendar; B2 in Uncalculated is a typed boolean formula with no <v>.
  const bytes = Uint8Array.from(
    readFileSync("src/components/bases/__tests__/fixtures/import-1904.xlsx"),
  );
  const file = Object.assign(new File([bytes], "Workbook.xlsx"), {
    arrayBuffer: async () => bytes.buffer,
  });
  const input = container.querySelector<HTMLInputElement>("input[type=file]");
  assert(input);
  await user.upload(input, file);
  expect(await screen.findByRole("alert")).toHaveTextContent(/B2.*cached/i);
  const source = screen.getByRole("textbox", { name: "CSV content" });
  expect(source).toHaveValue("");
  await user.click(screen.getByRole("button", { name: /Worksheet/ }));
  await user.click(screen.getByRole("option", { name: "Reading" }));
  await screen.findByDisplayValue(/Stone, ""Lamp""/);
  expect(source).toHaveValue(
    'Title,Bought,Ready,Price,Subtotal,Note\n"Stone, ""Lamp""",2024-02-29,false,3.25,0,"line one\nline two"\nOther,,,,,Last\nWithout extras,,,,,',
  );
  await user.click(screen.getByRole("button", { name: /Worksheet/ }));
  await user.click(screen.getByRole("option", { name: "Sparse" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/256 columns/);
  expect(source).toHaveValue("");
});

it("does not restore a pending file's CSV after the user pastes a replacement", async () => {
  const { container } = render(<Source />);
  const input = container.querySelector<HTMLInputElement>("input[type=file]");
  assert(input);
  const source = screen.getByRole("textbox", { name: "CSV content" });
  const pending = Promise.resolve(
    new TextEncoder().encode("Title\nOld").buffer,
  );
  const file = Object.assign(new File([], "old.csv"), {
    arrayBuffer: () => pending,
  });
  fireEvent.change(input, { target: { files: [file] } });
  expect(source).toHaveValue("");
  fireEvent.change(source, { target: { value: "Title\nPasted" } });
  await act(async () => {
    await pending;
  });
  expect(screen.getByText("Idle")).toBeVisible();
  expect(source).toHaveValue("Title\nPasted");
});

it("reads UTF-8 CSV and clears it immediately when a replacement cannot be decoded", async () => {
  const { container } = render(<Source />);
  const input = container.querySelector<HTMLInputElement>("input[type=file]");
  assert(input);
  const source = screen.getByRole("textbox", { name: "CSV content" });
  const csv = 'Title,Note\r\nÉté,"a,b"';
  const chooseCsv = (bytes: Uint8Array<ArrayBuffer>) => {
    const file = Object.assign(new File([bytes], "Table.CSV"), {
      arrayBuffer: async () => bytes.buffer,
    });
    fireEvent.change(input, { target: { files: [file] } });
  };
  chooseCsv(new TextEncoder().encode(`\uFEFF${csv}`));
  await screen.findByDisplayValue(/Été/);
  expect(source).toHaveValue(csv.replace("\r\n", "\n"));
  chooseCsv(new Uint8Array([0xff]));
  expect(source).toHaveValue("");
  expect(await screen.findByRole("alert")).toHaveTextContent(/UTF-8/);
  expect(source).toHaveValue("");
});
