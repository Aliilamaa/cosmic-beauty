import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const GENERATED = path.join(ROOT, "catalog-import", "generated");
const evidence = JSON.parse(
  await readFile(
    path.join(GENERATED, "instagram-catalog-recovery", "evidence.json"),
    "utf8"
  )
);
const catalog = JSON.parse(
  await readFile(path.join(GENERATED, "catalog-normalized.json"), "utf8")
);
const matches = {
  DcngqnIIA5Q: { rows: [42], group: "Sephora Favorites", outcome: "RESOLVED" },
  Dca3G8BuZKo: { rows: [], group: "Gisou", outcome: "NO_WORKBOOK_MATCH" },
  DcRSvF9u4ll: { rows: [106], group: "Huda Beauty", outcome: "RESOLVED" },
  DcBLiNPO_O7: { rows: [185], group: "Supplements", outcome: "RESOLVED" },
  DblEpZDoFWN: {
    rows: [],
    group: "Victoria's Secret",
    outcome: "NO_WORKBOOK_MATCH",
  },
  DbajRyiodU3: { rows: [282], group: "IT Cosmetics", outcome: "RESOLVED" },
};
// Correct the punctuation-preserving Instagram shortcode key.
matches["DcBLiNPO-O7"] = matches.DcBLiNPO_O7;
delete matches.DcBLiNPO_O7;
const report = {
  schemaVersion: 1,
  profile: evidence.profile,
  profileReportedPostCount: evidence.profileReportedPostCount,
  postsInspected: evidence.posts.length,
  accessLimitations: evidence.accessLimitations,
  posts: evidence.posts.map((post) => ({
    ...post,
    ...matches[post.shortcode],
  })),
  newlyResolvedRows: [42, 106, 185, 282],
  readiness: Object.fromEntries(
    Object.entries(
      Object.groupBy(catalog.rows, (row) => row.catalogStatus)
    ).map(([status, rows]) => [status, rows.length])
  ),
  remainingDirectClientInputRows: catalog.rows
    .filter((row) => row.catalogStatus !== "IMPORT_READY")
    .map((row) => row.sourceRow),
};
await writeFile(
  path.join(GENERATED, "instagram-catalog-recovery", "remediation-report.json"),
  `${JSON.stringify(report, null, 2)}\n`
);
console.log(JSON.stringify(report.readiness));
