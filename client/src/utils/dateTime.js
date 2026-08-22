const lebanonFormatter = new Intl.DateTimeFormat("en-LB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Beirut",
});

export function formatLebanonDate(value) {
  return value ? lebanonFormatter.format(new Date(value)) : "Not yet";
}
