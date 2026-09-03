import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { createHash } from "node:crypto";

export const REMOTE_IMAGE_LIMITS = Object.freeze({
  bytes: 3 * 1024 * 1024,
  redirects: 3,
  connectTimeoutMs: 5_000,
  totalTimeoutMs: 20_000,
});

export class RemoteImageError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RemoteImageError";
    this.code = code;
  }
}

function ipv4Number(address) {
  return (
    address
      .split(".")
      .reduce((number, part) => (number << 8) + Number(part), 0) >>> 0
  );
}

function inV4Range(address, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4Number(address) & mask) === (ipv4Number(base) & mask);
}

export function isForbiddenAddress(rawAddress) {
  let address = String(rawAddress).toLowerCase().split("%")[0];
  if (address.startsWith("::ffff:")) address = address.slice(7);
  if (net.isIP(address) === 4) {
    return [
      ["0.0.0.0", 8],
      ["10.0.0.0", 8],
      ["100.64.0.0", 10],
      ["127.0.0.0", 8],
      ["169.254.0.0", 16],
      ["172.16.0.0", 12],
      ["192.0.0.0", 24],
      ["192.0.2.0", 24],
      ["192.168.0.0", 16],
      ["198.18.0.0", 15],
      ["198.51.100.0", 24],
      ["203.0.113.0", 24],
      ["224.0.0.0", 4],
      ["240.0.0.0", 4],
    ].some(([base, bits]) => inV4Range(address, base, bits));
  }
  if (net.isIP(address) === 6) {
    return (
      address === "::" ||
      address === "::1" ||
      /^f[cd]/.test(address) ||
      /^fe[89ab]/.test(address) ||
      address.startsWith("ff") ||
      address.startsWith("2001:db8:")
    );
  }
  return true;
}

export function validateRemoteImageUrl(value, previous = null) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new RemoteImageError("IMAGE_URL_INVALID", "Image URL is invalid");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new RemoteImageError(
      "IMAGE_URL_SCHEME",
      "Only credential-free HTTP(S) URLs are allowed"
    );
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    (net.isIP(hostname) && isForbiddenAddress(hostname))
  )
    throw new RemoteImageError(
      "IMAGE_URL_PRIVATE",
      "Private image destinations are forbidden"
    );
  if (previous?.protocol === "https:" && url.protocol !== "https:")
    throw new RemoteImageError(
      "IMAGE_REDIRECT_DOWNGRADE",
      "HTTPS redirects may not downgrade to HTTP"
    );
  url.hash = "";
  return url;
}

async function publicAddresses(hostname, resolver) {
  const answers = await resolver(hostname, { all: true, verbatim: true });
  if (
    !answers.length ||
    answers.some(({ address }) => isForbiddenAddress(address))
  )
    throw new RemoteImageError(
      "IMAGE_DNS_PRIVATE",
      "Image hostname did not resolve exclusively to public addresses"
    );
  return answers;
}

function signatureMime(buffer) {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  )
    return "image/jpeg";
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  )
    return "image/png";
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return null;
}

function requestOnce(url, addresses, limits, transports) {
  return new Promise((resolve, reject) => {
    const selected = addresses[0];
    const transport =
      url.protocol === "https:" ? transports.https : transports.http;
    const request = transport.request(url, {
      headers: {
        Accept: "image/jpeg,image/png,image/webp",
        "Accept-Encoding": "identity",
        "User-Agent": "CosmicBeautyCatalogIngestion/1.0",
      },
      lookup(_hostname, lookupOptions, callback) {
        if (lookupOptions?.all) callback(null, [selected]);
        else callback(null, selected.address, selected.family);
      },
    });
    const totalTimer = setTimeout(
      () =>
        request.destroy(
          new RemoteImageError("IMAGE_TIMEOUT", "Image request timed out")
        ),
      limits.totalTimeoutMs
    );
    request.setTimeout(limits.connectTimeoutMs, () =>
      request.destroy(
        new RemoteImageError("IMAGE_TIMEOUT", "Image connection timed out")
      )
    );
    request.on("response", (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > limits.bytes)
          request.destroy(
            new RemoteImageError("IMAGE_TOO_LARGE", "Image exceeds 3 MiB")
          );
        else chunks.push(chunk);
      });
      response.on("end", () => {
        clearTimeout(totalTimer);
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: Buffer.concat(chunks),
        });
      });
    });
    request.on("error", (error) => {
      clearTimeout(totalTimer);
      reject(error);
    });
    request.end();
  });
}

export async function downloadRemoteImage(value, options = {}) {
  const limits = { ...REMOTE_IMAGE_LIMITS, ...options.limits };
  const resolver = options.resolver ?? dns.lookup;
  const transports = options.transports ?? { http, https };
  let url = validateRemoteImageUrl(value);
  for (let redirect = 0; redirect <= limits.redirects; redirect += 1) {
    const addresses = await publicAddresses(url.hostname, resolver);
    const response = await requestOnce(url, addresses, limits, transports);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      if (redirect === limits.redirects || !response.headers.location)
        throw new RemoteImageError(
          "IMAGE_REDIRECT_LIMIT",
          "Image redirect limit exceeded"
        );
      url = validateRemoteImageUrl(
        new URL(response.headers.location, url).href,
        url
      );
      continue;
    }
    if (response.status < 200 || response.status >= 300)
      throw new RemoteImageError(
        "IMAGE_HTTP_STATUS",
        `Image request returned HTTP ${response.status}`
      );
    if (
      response.headers["content-encoding"] &&
      response.headers["content-encoding"] !== "identity"
    )
      throw new RemoteImageError(
        "IMAGE_CONTENT_ENCODING",
        "Encoded image responses are not accepted"
      );
    const declared = String(response.headers["content-type"] ?? "")
      .split(";", 1)[0]
      .toLowerCase();
    const actual = signatureMime(response.body);
    if (
      !actual ||
      !["image/jpeg", "image/png", "image/webp"].includes(declared) ||
      actual !== declared
    )
      throw new RemoteImageError(
        "IMAGE_TYPE_MISMATCH",
        "Response is not a supported image or its type does not match"
      );
    return {
      buffer: response.body,
      finalUrl: url.href,
      contentType: actual,
      byteSize: response.body.byteLength,
      sha256: createHash("sha256").update(response.body).digest("hex"),
    };
  }
  throw new RemoteImageError(
    "IMAGE_REDIRECT_LIMIT",
    "Image redirect limit exceeded"
  );
}
