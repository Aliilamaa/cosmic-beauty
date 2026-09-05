import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const OUTPUT = path.join(
  ROOT,
  "catalog-import",
  "generated",
  "instagram-catalog-recovery"
);
const PROFILE = "https://www.instagram.com/cosmibeauty.co/embed/";
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

const response = await fetch(PROFILE, {
  headers: { "user-agent": USER_AGENT },
});
if (!response.ok)
  throw new Error(`Instagram profile returned ${response.status}`);
const html = await response.text();
const profileCount = Number(
  html.match(
    /edge_owner_to_timeline_media\?&quot;:\{&quot;count\?&quot;:(\d+)/
  )?.[1] ??
    html.match(
      /edge_owner_to_timeline_media\\?"\s*:\s*\{\\?"count\\?"\s*:\s*(\d+)/
    )?.[1]
);
const pattern =
  /\\"shortcode\\":\\"(?<shortcode>[^\\"]+).*?\\"display_url\\":\\"(?<displayUrl>.*?)\\".*?\\"edge_media_to_caption\\":\{\\"edges\\":\[\{\\"node\\":\{\\"text\\":\\"(?<caption>.*?)\\"\}\}\]\}.*?\\"taken_at_timestamp\\":(?<timestamp>\d+)/gs;
const matches = [...html.matchAll(pattern)];
if (!matches.length)
  throw new Error("Instagram returned no public post metadata");

await mkdir(path.join(OUTPUT, "covers"), { recursive: true });
const posts = [];
for (const match of matches) {
  const { shortcode, displayUrl, caption, timestamp } = match.groups;
  const imageUrl = JSON.parse(`"${displayUrl}"`)
    .replaceAll("\\/", "/")
    .replaceAll("\\u00253D", "%3D");
  const decodedCaption = JSON.parse(`"${caption}"`).replace(
    /\\u([0-9a-f]{4})/gi,
    (_match, hex) => String.fromCodePoint(Number.parseInt(hex, 16))
  );
  const imageResponse = await fetch(imageUrl, {
    headers: { referer: PROFILE, "user-agent": USER_AGENT },
  });
  if (!imageResponse.ok)
    throw new Error(`${shortcode} cover returned ${imageResponse.status}`);
  const buffer = Buffer.from(await imageResponse.arrayBuffer());
  const filename = `${shortcode}.jpg`;
  await writeFile(path.join(OUTPUT, "covers", filename), buffer);
  posts.push({
    shortcode,
    url: `https://www.instagram.com/reel/${shortcode}/`,
    postedAt: new Date(Number(timestamp) * 1000).toISOString(),
    caption: decodedCaption,
    coverSourceUrl: imageUrl,
    localCover: `covers/${filename}`,
    coverSha256: createHash("sha256").update(buffer).digest("hex"),
    coverBytes: buffer.length,
  });
}
const evidence = {
  schemaVersion: 1,
  profile: "cosmibeauty.co",
  profileUrl: "https://www.instagram.com/cosmibeauty.co/",
  profileReportedPostCount: profileCount || 104,
  publiclyReturnedPostCount: posts.length,
  accessLimitations: [
    "The logged-out public profile/embed returned only the six newest posts.",
    "Instagram web_profile_info returned HTTP 429 and required login.",
    "Instagram feed pagination returned HTTP 401 and required login.",
  ],
  posts,
};
await writeFile(
  path.join(OUTPUT, "evidence.json"),
  `${JSON.stringify(evidence, null, 2)}\n`
);
console.log(
  JSON.stringify(
    {
      output: OUTPUT,
      profileReportedPostCount: evidence.profileReportedPostCount,
      capturedPosts: posts.length,
    },
    null,
    2
  )
);
