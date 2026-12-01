// @vitest-environment jsdom

import { useMemo, useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ColumnDef } from "@tanstack/react-table";
import { getCoreRowModel, getSortedRowModel, useReactTable } from "@tanstack/react-table";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChainEditDialog } from "../../app/admin/chains/components/chains-edit-dialog";
import { CountryEditDialog } from "../../app/admin/countries/components/countries-edit-dialog";
import { CryptoEditDialog } from "../../app/admin/cryptos/components/cryptos-edit-dialog";
import { CurrencyEditDialog } from "../../app/admin/currencies/components/currencies-edit-dialog";
import { ListingEditDialog } from "../../app/admin/listings/components/listing-edit-dialog";
import type { CountryRow } from "../../app/admin/countries/components/types";
import { MarketHoursTable } from "../../app/admin/market-hours/components/market-hours-table";
import type { MarketHourRow } from "../../app/admin/market-hours/components/types";
import { EditDialogFooter } from "../../components/edit-dialog";
import { DataTable } from "../../components/tables/data-table";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

type FixtureRow = { id: string; name: string };

function DataTableFixture({
  data,
  isLoading = false,
  loadError = null,
}: {
  data: FixtureRow[];
  isLoading?: boolean;
  loadError?: string | null;
}) {
  const columns = useMemo<ColumnDef<FixtureRow>[]>(
    () => [
      { accessorKey: "name", header: "Name", size: 240 },
    ],
    [],
  );
  // TanStack Table intentionally returns non-memoizable functions; this fixture exercises them directly.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data,
    columns,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  return (
    <div className="flex h-80 flex-col">
      <DataTable
        table={table}
        isLoading={isLoading}
        loadError={loadError}
        loadingMessage="Loading records…"
        emptyMessage="No records found."
      />
    </div>
  );
}

const nyseListing = {
  id: "TG_LSTG_A1B2C3", base: "IBM", name: "International Business Machines", quote: "USD",
  primaryMicCode: "XNYS", assetClass: "stock", iconUrl: "/api/files/serve/icons/listings/TG_LSTG_A1B2C3.svg"
};

const marketHour: MarketHourRow = {
  id: "hours_1",
  storedMarketId: null,
  exchId: null,
  exchangeMic: null,
  exchangeName: null,
  hours: {
    sessions: { sunday: [], monday: [{ start: "00:00:00", end: "24:00:00", state: "market" }], tuesday: [], wednesday: [], thursday: [], friday: [], saturday: [] },
    holidays: ["12/25/2026"],
    earlyCloses: { "12/24/2026": "13:00" }
  },
  countryId: "country_1",
  countryCode: "US",
  countryName: "United States",
  cityId: "city_1",
  cityName: "New York",
  marketId: "market_1",
  marketCode: "XNYS",
  marketName: "New York Stock Exchange",
  assetClass: "stock",
  listingId: nyseListing.id,
  listingBase: nyseListing.base,
  listingName: nyseListing.name,
  listingQuote: nyseListing.quote,
  listingPrimaryMicCode: nyseListing.primaryMicCode,
  listingAssetClass: nyseListing.assetClass,
  listingIconUrl: nyseListing.iconUrl,
  timeZoneId: "timezone_1",
  timeZoneName: "America/New_York",
  timeZoneOffset: "-05:00",
  timeZoneOffsetDst: "-04:00",
  sessionsCount: 1,
  holidaysCount: 1,
  updatedAt: "2026-07-19T12:00:00.000Z",
};

function mockMarketHoursApi(saved: MarketHourRow, initialRows: MarketHourRow[] = [], searchListings?: (query: string) => typeof nyseListing[]) {
  let rows = initialRows;
  const writes = vi.fn();
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = () => null;
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (init?.method === "POST" || init?.method === "PATCH") {
      writes(init.method, path, JSON.parse(String(init.body)));
      rows = [saved];
      return Response.json({ data: saved }, { status: init.method === "POST" ? 201 : 200 });
    }
    switch (path.split("?")[0]) {
      case "/api/market-hours": return Response.json({ data: rows, total: rows.length });
      case "/api/listings": return Response.json({ data: searchListings?.(new URL(path, "http://localhost").searchParams.get("id") ?? "") ?? [] });
      case "/api/markets": return Response.json({ data: [{ id: "market_1", code: "XNYS", name: "New York Stock Exchange" }] });
      case "/api/time-zones": return Response.json({ data: [{ id: "timezone_1", name: "America/New_York", offset: "-05:00" }] });
      default: return Response.json({ data: [] });
    }
  });
  return writes;
}

async function openMarketHoursEditor(interaction: ReturnType<typeof userEvent.setup>) {
  await interaction.click(await screen.findByRole("button", { name: "Market hour actions" }));
  await interaction.click(await screen.findByRole("menuitem", { name: "Edit" }));
  return within(await screen.findByRole("dialog", { name: "Edit Market Hours" }));
}

const country: CountryRow = {
  id: "country_1",
  code: "US",
  name: "United States",
  iconUrl: null,
  updatedAt: "2026-07-19T12:00:00.000Z",
};

function CountryDialogFixture() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open country editor
      </button>
      <CountryEditDialog
        country={country}
        open={open}
        onOpenChange={setOpen}
        onSave={() => undefined}
      />
    </>
  );
}

describe("Studio-shaped admin table and dialog behavior", () => {
  it("renders bounded loading, error, empty, and keyboard-sortable table states", async () => {
    const interaction = userEvent.setup();
    const view = render(<DataTableFixture data={[]} isLoading />);

    expect(screen.getByRole("status").textContent).toContain("Loading records…");

    view.rerender(<DataTableFixture data={[]} loadError="Records are unavailable." />);
    expect(screen.getByRole("alert").textContent).toContain("Records are unavailable.");

    view.rerender(<DataTableFixture data={[]} />);
    expect(screen.getByRole("status").textContent).toContain("No records found.");

    view.rerender(
      <DataTableFixture
        data={[
          { id: "row_z", name: "Zulu" },
          { id: "row_a", name: "Alpha" },
        ]}
      />,
    );

    const sortButton = screen.getByRole("button", { name: "Sort by Name" });
    sortButton.focus();
    await interaction.keyboard("{Enter}");

    expect(screen.getByRole("columnheader", { name: /Name/ }).getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getAllByRole("cell").map((cell) => cell.textContent)).toEqual(["Alpha", "Zulu"]);
  });

  it("keeps shared edit actions disabled during a save and restores cancel behavior afterward", async () => {
    const interaction = userEvent.setup();
    const onCancel = vi.fn();
    const view = render(<EditDialogFooter onCancel={onCancel} loading />);

    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);

    view.rerender(<EditDialogFooter onCancel={onCancel} />);
    await interaction.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("keeps a failed entity save in its shadcn dialog with actionable feedback", async () => {
    const interaction = userEvent.setup();
    const onOpenChange = vi.fn();
    const onSave = vi.fn();
    const request = vi.fn(async () => new Response(JSON.stringify({ error: "Country code already exists." }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    }));
    vi.stubGlobal("fetch", request);

    render(
      <CountryEditDialog
        country={null}
        mode="create"
        open
        onOpenChange={onOpenChange}
        onSave={onSave}
      />,
    );

    expect((screen.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    await interaction.type(screen.getByLabelText(/Code/), "us");
    await interaction.type(screen.getByLabelText(/Name/), "United States");
    await interaction.click(screen.getByRole("button", { name: "Save changes" }));

    expect((await screen.findByRole("alert")).textContent).toContain("Country code already exists.");
    expect(request).toHaveBeenCalledWith("/api/countries", expect.objectContaining({ method: "POST" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("starts a fresh, auto-focused edit session on reopen", async () => {
    const interaction = userEvent.setup();
    render(<CountryDialogFixture />);

    const opener = screen.getByRole("button", { name: "Open country editor" });
    await interaction.click(opener);

    const codeInput = screen.getByLabelText(/Code/) as HTMLInputElement;
    const nameInput = screen.getByLabelText(/Name/) as HTMLInputElement;
    expect(codeInput.value).toBe("US");
    expect(nameInput.value).toBe("United States");
    expect(document.activeElement).toBe(codeInput);

    await interaction.clear(nameInput);
    await interaction.type(nameInput, "Unsaved draft");
    await interaction.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await interaction.click(opener);
    expect((screen.getByLabelText(/Code/) as HTMLInputElement).value).toBe("US");
    expect((screen.getByLabelText(/Name/) as HTMLInputElement).value).toBe("United States");
  });

  it("creates market hours with a POST and displays the row returned by the server", async () => {
    const interaction = userEvent.setup();
    const hours = {
      sessions: { sunday: [{ start: "09:00:00", end: "24:00:00", state: "market" as const }], monday: [], tuesday: [],
        wednesday: [], thursday: [], friday: [], saturday: [] },
      holidays: [], earlyCloses: {}
    };
    const writes = mockMarketHoursApi({
      ...marketHour, id: "hours_created", storedMarketId: "market_1", listingId: null, listingBase: null,
      listingName: null, listingQuote: null, listingPrimaryMicCode: null, listingAssetClass: null, listingIconUrl: null,
      countryId: null, assetClass: null, hours, holidaysCount: 0, cityName: "Server-assigned city"
    });
    render(<MarketHoursTable data={[]} totalCount={0} />);
    await interaction.click(screen.getByRole("button", { name: "Add Market Hours" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Add Market Hours" }));
    await interaction.click(dialog.getByLabelText("Market"));
    await interaction.click(await screen.findByRole("option", { name: /XNYS — New York Stock Exchange/ }));
    await interaction.keyboard("{Escape}");
    await interaction.click(dialog.getByLabelText(/Time zone/));
    await interaction.click(await screen.findByRole("option", { name: /America\/New_York/ }));
    await interaction.keyboard("{Escape}");
    await interaction.click(dialog.getByRole("button", { name: "Add Session" }));
    const session = within(await screen.findByRole("dialog", { name: "Edit session" }));
    await interaction.clear(session.getByLabelText("End"));
    await interaction.type(session.getByLabelText("End"), "24:00:00");
    await interaction.click(session.getByRole("button", { name: "Done" }));
    await interaction.click(dialog.getByRole("button", { name: "Create market hours" }));

    expect(await screen.findByRole("cell", { name: "Server-assigned city" })).toBeTruthy();
    expect(writes).toHaveBeenCalledExactlyOnceWith("POST", "/api/market-hours", {
      countryId: null, marketId: "market_1", exchId: null, listingId: null, assetClass: null, timeZoneId: "timezone_1", hours
    });
  });

  it("edits a saved session with PATCH and refreshes the table with the server's result", async () => {
    const interaction = userEvent.setup();
    const original = marketHour.hours!;
    const hours = { ...original, sessions: { ...original.sessions,
      monday: [{ start: "02:00", end: "24:00:00", state: "market" as const }]
    } };
    const writes = mockMarketHoursApi({ ...marketHour, hours, cityName: "Updated server city" }, [marketHour]);
    render(<MarketHoursTable />);
    const dialog = await openMarketHoursEditor(interaction);
    await interaction.click(dialog.getByText("market", { selector: "button" }));
    const session = within(await screen.findByRole("dialog", { name: "Edit session" }));
    await interaction.clear(session.getByLabelText("Start"));
    await interaction.type(session.getByLabelText("Start"), "02:00");
    await interaction.click(session.getByRole("button", { name: "Done" }));
    await interaction.click(dialog.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("cell", { name: "Updated server city" })).toBeTruthy();
    expect(writes).toHaveBeenCalledExactlyOnceWith("PATCH", "/api/market-hours/hours_1", {
      countryId: "country_1", marketId: null, exchId: null, listingId: nyseListing.id, assetClass: "stock", timeZoneId: "timezone_1", hours
    });
  });

  it("shows the resolved listing for a saved target and distinguishes matching symbols and names in search", async () => {
    const interaction = userEvent.setup();
    vi.stubGlobal("Image", class extends EventTarget { complete = true; naturalWidth = 24; src = ""; });
    const arca = { ...nyseListing, id: "TG_LSTG_D4E5F6", primaryMicCode: "ARCX",
      iconUrl: "/api/files/serve/icons/listings/TG_LSTG_D4E5F6.svg" };
    const searchListings = vi.fn((query: string) => query === "IBM" ? [nyseListing, arca] : []);
    const initial = { ...marketHour, assetClass: null };
    const saved = { ...initial, listingId: arca.id, listingPrimaryMicCode: arca.primaryMicCode, listingIconUrl: arca.iconUrl };
    const writes = mockMarketHoursApi(saved, [initial], searchListings);
    render(<MarketHoursTable />);
    const dialog = await openMarketHoursEditor(interaction);
    const trigger = dialog.getByRole("button", { name: "Listing", description: /IBM.*USD.*XNYS/ });
    expect(within(trigger).getByText(nyseListing.name)).toBeTruthy();
    expect(within(trigger).getByText("Stock")).toBeTruthy();
    expect((await within(trigger).findByAltText("")).getAttribute("src")).toBe(nyseListing.iconUrl);
    expect(trigger.textContent).not.toContain(nyseListing.id);
    await interaction.click(trigger);
    await waitFor(() => expect(searchListings).toHaveBeenCalledWith(""));
    await interaction.type(screen.getByPlaceholderText("Search..."), "IBM");
    const nyseOption = await screen.findByRole("option", { name: /IBM.*USD.*XNYS/ });
    const arcaOption = screen.getByRole("option", { name: /IBM.*USD.*ARCX/ });
    for (const option of [nyseOption, arcaOption]) {
      expect(within(option).getByText(nyseListing.name)).toBeTruthy();
      expect(within(option).getByText("Stock")).toBeTruthy();
      expect(option.textContent).not.toContain("TG_LSTG_");
    }
    expect((await within(arcaOption).findByAltText("")).getAttribute("src")).toBe(arca.iconUrl);
    await interaction.click(arcaOption);
    await interaction.keyboard("{Escape}");
    await waitFor(() => expect(searchListings).toHaveBeenLastCalledWith(""));
    expect(dialog.getByRole("button", { name: "Listing", description: /IBM.*USD.*ARCX/ }).textContent).not.toContain(arca.id);
    await interaction.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes).toHaveBeenCalledExactlyOnceWith("PATCH", "/api/market-hours/hours_1",
      expect.objectContaining({ listingId: arca.id })));
    const reopened = await openMarketHoursEditor(interaction);
    const savedTarget = reopened.getByRole("button", { name: "Listing", description: /IBM.*USD.*ARCX/ });
    expect((await within(savedTarget).findByAltText("")).getAttribute("src")).toBe(arca.iconUrl);
  });

  it("confirms market-hours deletion before changing the list", async () => {
    const interaction = userEvent.setup();
    const request = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", request);

    render(<MarketHoursTable data={[marketHour]} totalCount={1} />);

    expect(screen.getByRole("button", { name: "Export JSON" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /add market hours/i })).toBeTruthy();
    const actions = screen.getByRole("button", { name: "Market hour actions" });
    await interaction.click(actions);
    expect(await screen.findByRole("menuitem", { name: "Edit" })).toBeTruthy();
    await interaction.click(await screen.findByRole("menuitem", { name: "Delete" }));

    const confirmation = await screen.findByRole("alertdialog");
    expect(within(confirmation).getByText("Delete market hours?")).toBeTruthy();
    await interaction.click(within(confirmation).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByText(nyseListing.base)).toBeTruthy();
    expect(request).not.toHaveBeenCalled();

    await interaction.click(screen.getByRole("button", { name: "Market hour actions" }));
    await interaction.click(await screen.findByRole("menuitem", { name: "Delete" }));
    const secondConfirmation = await screen.findByRole("alertdialog");
    await interaction.click(within(secondConfirmation).getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(request).toHaveBeenCalledWith("/api/market-hours/hours_1", { method: "DELETE" }));
    expect(await screen.findByText("No market hours found.")).toBeTruthy();
  });

  it("repairs an invalid saved interval and enters an overnight schedule as two weekday sessions", async () => {
    const interaction = userEvent.setup();
    const sunday = { start: "22:00", end: "02:00", state: "market" as const };
    const original = marketHour.hours!;
    const broken = { ...original, sessions: { ...original.sessions, sunday: [sunday], monday: [] } };
    const repaired = { ...broken, sessions: { ...broken.sessions, sunday: [{ ...sunday, end: "24:00" }],
      monday: [{ ...sunday, start: "00:00", end: "02:00" }] } };
    const writes = mockMarketHoursApi({ ...marketHour, hours: repaired }, [{ ...marketHour, hours: broken }]);
    render(<MarketHoursTable />);
    const dialog = await openMarketHoursEditor(interaction);
    expect((dialog.getByRole("button", { name: "Save changes" }) as HTMLButtonElement).disabled).toBe(true);
    await interaction.click(dialog.getByRole("button", { name: /Fix sunday session/ }));
    let session = within(await screen.findByRole("dialog", { name: "Edit session" }));
    const end = session.getByLabelText("End");
    for (const invalid of ["02:00", "22:00"]) {
      await interaction.clear(end);
      await interaction.type(end, invalid);
      expect(session.getByText(/end one session at 24:00 and start another at 00:00/i)).toBeTruthy();
      expect((session.getByRole("button", { name: "Done" }) as HTMLButtonElement).disabled).toBe(true);
    }
    expect(writes).not.toHaveBeenCalled();
    await interaction.clear(end);
    await interaction.type(end, "24:00");
    await interaction.click(session.getByRole("button", { name: "Done" }));
    await interaction.click(dialog.getByRole("button", { name: "Add Session" }));
    session = within(await screen.findByRole("dialog", { name: "Edit session" }));
    await interaction.click(session.getByLabelText("Weekday"));
    await interaction.click(await screen.findByRole("option", { name: /monday/i }));
    await interaction.keyboard("{Escape}");
    for (const [field, clock] of [["Start", "00:00"], ["End", "02:00"]]) {
      await interaction.clear(session.getByLabelText(field));
      await interaction.type(session.getByLabelText(field), clock);
    }
    await interaction.click(session.getByRole("button", { name: "Done" }));
    await interaction.click(dialog.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes).toHaveBeenCalledExactlyOnceWith("PATCH", "/api/market-hours/hours_1",
      expect.objectContaining({ hours: repaired })));
  });
});

const iconRow = {
  id: "record", code: "AA", base: "AA", name: "Original", updatedAt: null, active: true,
  assetClass: "stock", assetType: null, marketId: null, marketName: null, marketCode: null,
  quote: null, quoteName: null, primaryExchId: null, primaryMicCode: null, countryId: null, countryCode: null,
  countryName: null, secondaryExchIds: [], secondaryExchDetails: [],
  contractAddresses: [{ chainId: "network", chainCode: "NET", chainName: "Network", contractType: "", address: "" }]
};
type EditorRow = typeof iconRow & { iconUrl: string | null };
type EditorProps = { open: boolean; onOpenChange: () => void; onSave: () => void };
const iconEditors = [
  { entity: "chain", folder: "chains", render: (row: EditorRow, props: EditorProps) => <ChainEditDialog chain={row} {...props} /> },
  { entity: "country", folder: "countries", render: (row: EditorRow, props: EditorProps) => <CountryEditDialog country={row} {...props} /> },
  { entity: "crypto", folder: "cryptos", render: (row: EditorRow, props: EditorProps) => <CryptoEditDialog crypto={row} {...props} /> },
  { entity: "currency", folder: "currencies", render: (row: EditorRow, props: EditorProps) => <CurrencyEditDialog currency={row} {...props} /> },
  { entity: "listing", folder: "listings", render: (row: EditorRow, props: EditorProps) => <ListingEditDialog listing={row} {...props} /> }
];

describe.each(iconEditors)("$entity editor icon intent", editor => {
  const old = `/api/files/serve/icons/${editor.folder}/record.png`;
  const replacement = `/api/files/serve/icons/${editor.folder}/record.webp`;
  const uploadPath = `/api/uploads/${editor.entity}-icon`;
  function open(iconUrl: string | null, uploadResponse?: Promise<void>) {
    const row = { ...iconRow, iconUrl };
    let stored = { ...row };
    const patches = vi.fn();
    const onSave = vi.fn();
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:preview");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
      if (path === uploadPath && init?.method === "POST") {
        const form = init.body as FormData;
        expect(form.get(editor.entity === "listing" ? "listing_id" : `${editor.entity}Id`)).toBe(row.id);
        expect(form.get("file")).toBeInstanceOf(File);
        await uploadResponse;
        stored.iconUrl = replacement;
        return Response.json({ data: { url: replacement } });
      }
      if (path === `/api/${editor.folder}/record` && init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        patches(payload);
        stored = { ...stored, ...payload };
        return Response.json({ data: stored });
      }
      return Response.json({ data: [] });
    });
    render(editor.render(row, { open: true, onOpenChange: () => {}, onSave }));
    return { dialog: within(screen.getByRole("dialog")), patches, onSave };
  }
  function uploadForm() {
    const form = new FormData();
    form.set(editor.entity === "listing" ? "listing_id" : `${editor.entity}Id`, "record");
    form.set("file", new File(["icon"], "icon.webp", { type: "image/webp" }));
    return form;
  }

  it.each([null, old])("preserves a concurrent upload when saving metadata from %s", async initial => {
    const interaction = userEvent.setup();
    const { dialog, patches, onSave } = open(initial);
    await fetch(uploadPath, { method: "POST", body: uploadForm() });
    const name = dialog.getByLabelText(/Name/i);
    await interaction.clear(name);
    await interaction.type(name, "Renamed");
    await interaction.click(dialog.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: "Renamed", iconUrl: replacement })));
    expect(patches).toHaveBeenCalledOnce();
    expect(patches.mock.calls[0][0]).not.toHaveProperty("iconUrl");
  });

  it("keeps the selected preview after a same-format replacement returns the stored URL", async () => {
    const interaction = userEvent.setup();
    let finishUpload!: () => void;
    const uploadResponse = new Promise<void>(resolve => { finishUpload = resolve; });
    const { dialog, patches, onSave } = open(replacement, uploadResponse);
    expect(dialog.getByAltText("Avatar").getAttribute("src")).toBe(replacement);

    const file = new File(["new icon"], "replacement.webp", { type: "image/webp" });
    const input = screen.getByRole("dialog").querySelector<HTMLInputElement>('input[type="file"]')!;
    await interaction.upload(input, file);
    expect(dialog.getByText("Uploading icon…")).toBeTruthy();
    finishUpload();
    await waitFor(() => expect(dialog.queryByText("Uploading icon…")).toBeNull());
    expect(dialog.queryByRole("alert")).toBeNull();
    expect(URL.createObjectURL).toHaveBeenCalledWith(file);
    expect(dialog.getByAltText("Avatar").getAttribute("src")).toBe("blob:preview");

    await interaction.click(dialog.getByRole("button", { name: /save changes/i }));
    expect(patches).toHaveBeenCalledOnce();
    expect(patches.mock.calls[0][0]).not.toHaveProperty("iconUrl");
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ iconUrl: replacement })));
  });

  it.each([false, true])("saves an explicit removal or a subsequent upload (reupload=%s)", async reupload => {
    const interaction = userEvent.setup();
    const { dialog, patches, onSave } = open(old);
    await interaction.click(dialog.getByRole("button", { name: "Remove avatar" }));
    expect(dialog.queryByAltText("Avatar")).toBeNull();
    expect(patches).not.toHaveBeenCalled();
    if (reupload) {
      const fileInput = screen.getByRole("dialog").querySelector<HTMLInputElement>('input[type="file"]')!;
      await interaction.upload(fileInput, new File(["new icon"], "replacement.webp", { type: "image/webp" }));
      expect(dialog.getByAltText("Avatar").getAttribute("src")).toBe("blob:preview");
    }
    await interaction.click(dialog.getByRole("button", { name: /save changes/i }));
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ iconUrl: reupload ? replacement : null })));
    expect(patches).toHaveBeenCalledOnce();
    if (reupload) expect(patches.mock.calls[0][0]).not.toHaveProperty("iconUrl");
    else expect(patches.mock.calls[0][0]).toHaveProperty("iconUrl", null);
  });
});
