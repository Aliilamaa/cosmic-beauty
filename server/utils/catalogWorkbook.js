import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import ExcelJS from "exceljs";
import JSZip from "jszip";

const EXPECTED_HEADERS = [
  "Product Name",
  "Quantity",
  "Price USD",
  "Source Row",
  "Review Status",
  "Product Page URL",
  "Direct Image URL",
  "Image Source / Notes",
];
const EXPECTED_ROWS = 248;
const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;

export class CatalogWorkbookError extends Error {
  constructor(message) {
    super(message);
    this.name = "CatalogWorkbookError";
    this.code = "CATALOG_WORKBOOK_INVALID";
  }
}

function cellText(cell) {
  if (cell.value === null || cell.value === undefined) return "";
  if (typeof cell.value === "object" && "text" in cell.value)
    return String(cell.value.text).trim();
  return String(cell.value).trim();
}

function decimal(value, label, { allowBlank = false } = {}) {
  const text = String(value ?? "").trim();
  if (!text && allowBlank) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(text))
    throw new CatalogWorkbookError(
      `${label} must be a non-negative USD amount`
    );
  const number = Number(text);
  if (!Number.isSafeInteger(Math.round(number * 100)))
    throw new CatalogWorkbookError(`${label} is outside the supported range`);
  return number;
}

function quantity(value, label) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (!/^\d+$/.test(text) || Number(text) > 2_147_483_647)
    throw new CatalogWorkbookError(`${label} must be a non-negative integer`);
  return Number(text);
}

export async function readAuthoritativeCatalogWorkbook(file) {
  const details = await stat(file).catch(() => null);
  if (
    !details?.isFile() ||
    details.size === 0 ||
    details.size > MAX_WORKBOOK_BYTES
  )
    throw new CatalogWorkbookError(
      "Authoritative workbook is missing or too large"
    );

  const contents = await readFile(file);
  const zip = await JSZip.loadAsync(contents);
  const prefixedXmlEntries = Object.values(zip.files).filter(
    (entry) => !entry.dir && entry.name.endsWith(".xml")
  );
  for (const entry of prefixedXmlEntries) {
    const xml = await entry.async("string");
    if (!xml.includes("xmlns:x=")) continue;
    zip.file(
      entry.name,
      xml
        .replace(/<x:tableParts\b[\s\S]*?<\/x:tableParts>/g, "")
        .replace(/xmlns:x=/g, "xmlns=")
        .replace(/<x:/g, "<")
        .replace(/<\/x:/g, "</")
    );
  }
  const excelJsCompatibleContents = await zip.generateAsync({
    type: "nodebuffer",
  });
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(excelJsCompatibleContents);
  const catalog = workbook.getWorksheet("Catalog");
  if (!catalog) throw new CatalogWorkbookError("Catalog sheet is required");

  const headers = EXPECTED_HEADERS.map((_header, index) =>
    cellText(catalog.getRow(1).getCell(index + 1))
  );
  if (headers.some((header, index) => header !== EXPECTED_HEADERS[index]))
    throw new CatalogWorkbookError(
      `Catalog headers must begin exactly: ${EXPECTED_HEADERS.join(", ")}`
    );

  const rows = [];
  const sourceRows = new Set();
  catalog.eachRow((row, worksheetRow) => {
    if (worksheetRow === 1) return;
    const originalName = cellText(row.getCell(1));
    if (!originalName) return;
    const sourceText = cellText(row.getCell(4));
    if (!/^\d+$/.test(sourceText))
      throw new CatalogWorkbookError(
        `Catalog row ${worksheetRow} has an invalid source row`
      );
    const sourceRow = Number(sourceText);
    if (sourceRows.has(sourceRow))
      throw new CatalogWorkbookError(
        `Duplicate source row identity ${sourceRow}`
      );
    sourceRows.add(sourceRow);
    const price = decimal(
      cellText(row.getCell(3)),
      `Source row ${sourceRow} price`
    );
    const suppliedQuantity = quantity(
      cellText(row.getCell(2)),
      `Source row ${sourceRow} quantity`
    );
    rows.push({
      worksheetRow,
      sourceRow,
      originalName,
      suppliedQuantity,
      suppliedPriceUsd: price.toFixed(2),
      workbookReviewStatus: cellText(row.getCell(5)),
      workbookProductPageUrl: cellText(row.getCell(6)),
      workbookImageUrl: cellText(row.getCell(7)),
      workbookImageNotes: cellText(row.getCell(8)),
    });
  });
  if (rows.length !== EXPECTED_ROWS)
    throw new CatalogWorkbookError(
      `Expected ${EXPECTED_ROWS} retained rows; found ${rows.length}`
    );

  const summary = {
    retainedRows: rows.length,
    commerciallyValidRows: rows.filter(
      (row) => Number(row.suppliedPriceUsd) > 0 && row.suppliedQuantity !== null
    ).length,
    missingQuantityRows: rows.filter((row) => row.suppliedQuantity === null)
      .length,
    zeroPriceRows: rows.filter((row) => Number(row.suppliedPriceUsd) === 0)
      .length,
  };
  if (
    summary.commerciallyValidRows !== 245 ||
    summary.missingQuantityRows !== 2 ||
    summary.zeroPriceRows !== 1
  )
    throw new CatalogWorkbookError(
      `Unexpected commercial summary: ${JSON.stringify(summary)}`
    );

  return {
    filename: file.split(/[\\/]/).at(-1),
    sha256: createHash("sha256").update(contents).digest("hex"),
    sheetNames: workbook.worksheets.map((sheet) => sheet.name),
    rows,
    summary,
  };
}

export const CATALOG_WORKBOOK_CONTRACT = Object.freeze({
  expectedHeaders: EXPECTED_HEADERS,
  expectedRows: EXPECTED_ROWS,
  maxBytes: MAX_WORKBOOK_BYTES,
});
