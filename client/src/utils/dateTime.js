const lebanonFormatter = new Intl.DateTimeFormat("en-LB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Beirut",
});

const localDateFormatter = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
});

const localTimeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function formatLebanonDate(value) {
  return value ? lebanonFormatter.format(new Date(value)) : "Not yet";
}

export function formatLocalDateTime(value) {
  if (!value) return "Not yet";
  const date = new Date(value);
  return `${localDateFormatter.format(date)} · ${localTimeFormatter.format(date)}`;
}
