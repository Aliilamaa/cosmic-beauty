const DEFAULT_LIMITS = Object.freeze({
  maxBytes: 5 * 1024 * 1024,
  maxRows: 10_000,
  maxColumns: 64,
  maxFieldLength: 20_000,
});

function csvError(message, line) {
  const error = new Error(`CSV line ${line}: ${message}`);
  error.code = "CATALOG_IMPORT_CSV_INVALID";
  return error;
}

export function parseCatalogCsv(input, limits = {}) {
  const options = { ...DEFAULT_LIMITS, ...limits };
  const bytes = Buffer.isBuffer(input)
    ? input
    : Buffer.from(typeof input === "string" ? input : "", "utf8");
  if (bytes.length > options.maxBytes)
    throw csvError(`file exceeds ${options.maxBytes} bytes`, 1);
  let source = bytes.toString("utf8");
  if (source.charCodeAt(0) === 0xfeff) source = source.slice(1);
  if (source.includes("\0")) throw csvError("NUL bytes are not allowed", 1);

  const records = [];
  let record = [],
    field = "",
    quoted = false,
    afterQuote = false,
    line = 1,
    recordLine = 1;
  const pushField = () => {
    if (field.length > options.maxFieldLength)
      throw csvError(
        `field exceeds ${options.maxFieldLength} characters`,
        line
      );
    record.push(field);
    field = "";
    afterQuote = false;
    if (record.length > options.maxColumns)
      throw csvError(`record exceeds ${options.maxColumns} columns`, line);
  };
  const pushRecord = () => {
    pushField();
    if (!(record.length === 1 && record[0].trim() === ""))
      records.push({ line: recordLine, fields: record });
    record = [];
    if (records.length > options.maxRows + 1)
      throw csvError(`file exceeds ${options.maxRows} data rows`, line);
  };

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
          afterQuote = true;
        }
      } else {
        field += character;
        if (character === "\n") line += 1;
      }
      continue;
    }
    if (afterQuote && ![",", "\r", "\n"].includes(character))
      throw csvError("unexpected character after closing quote", line);
    if (character === '"') {
      if (field.length) throw csvError("quote inside an unquoted field", line);
      quoted = true;
    } else if (character === ",") {
      pushField();
    } else if (character === "\r" || character === "\n") {
      pushRecord();
      if (character === "\r" && source[index + 1] === "\n") index += 1;
      line += 1;
      recordLine = line;
    } else {
      field += character;
    }
  }
  if (quoted) throw csvError("unterminated quoted field", line);
  if (field.length || record.length) pushRecord();
  if (!records.length) throw csvError("header row is required", 1);

  const headers = records[0].fields.map((value) => value.trim());
  if (headers.some((value) => !value))
    throw csvError("headers cannot be blank", 1);
  if (new Set(headers).size !== headers.length)
    throw csvError("headers must be unique", 1);
  return {
    headers,
    rows: records.slice(1).map(({ line: rowNumber, fields }) => {
      if (fields.length !== headers.length)
        throw csvError(
          `expected ${headers.length} columns, received ${fields.length}`,
          rowNumber
        );
      return {
        rowNumber,
        values: Object.fromEntries(
          headers.map((header, index) => [header, fields[index]])
        ),
      };
    }),
  };
}
