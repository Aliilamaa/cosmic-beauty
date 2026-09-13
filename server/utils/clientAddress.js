import { isIP } from "node:net";

/* The deployed path is Client -> Cloudflare -> NGINX -> Express.
 *
 * NGINX owns validation of external client-address evidence. On the only path
 * that reaches this process it unconditionally overwrites:
 *
 *   X-Forwarded-For            the client address NGINX resolved
 *   X-Cosmic-Client-Evidence   cf-validated
 *   X-Cosmic-Forwarded-Client  the raw Cloudflare address that passed validation
 *   X-Real-IP                  cleared, never relied upon
 *
 * Neither internal header is a secret. They cannot be supplied from outside
 * because NGINX overwrites them and because Express trusts only the local
 * loopback hop. The remaining protections are the origin firewall and the
 * localhost-only Node listener (still outstanding, tracked for INFRA-1e).
 *
 * Header shape is never treated as proof that the NGINX real_ip module replaced
 * the address: a value can look like an address and still fail to parse, which
 * leaves the Cloudflare edge address in place. Proof comes from positive
 * agreement instead -- the evidence header and the forwarded address travel by
 * independent paths and can only match when replacement actually succeeded.
 */
export const CLIENT_EVIDENCE_HEADER = "X-Cosmic-Client-Evidence";
export const CLIENT_EVIDENCE_VALUE = "cf-validated";
export const FORWARDED_CLIENT_HEADER = "X-Cosmic-Forwarded-Client";

function canonicalizeAddress(value) {
  if (typeof value !== "string") return null;
  let address = value.trim();
  if (address.length === 0) return null;

  // A zone index names a local interface rather than a peer, so it must never
  // reach a rate-limit identity.
  const zoneIndex = address.indexOf("%");
  if (zoneIndex !== -1) address = address.slice(0, zoneIndex);

  // Dual-stack peers arrive as ::ffff:a.b.c.d. Collapse before any IPv6
  // handling so one client never occupies two limiter keys, and so the URL
  // parser below never re-renders the address as ::ffff:cb00:7105.
  if (address.toLowerCase().startsWith("::ffff:")) {
    const mapped = address.slice(7);
    if (isIP(mapped) === 4) return mapped;
  }

  const version = isIP(address);
  if (version === 0) return null;
  if (version === 4) return address;

  /* NGINX forwards its own re-serialised address while the Cloudflare header
     keeps the raw spelling, so 2001:0DB8:0:0:0:0:0:1 and 2001:db8::1 have to
     compare equal or every IPv6 customer would be falsely rejected. The WHATWG
     parser compresses and lowercases without a hand-written IPv6 parser. */
  try {
    const { hostname } = new URL(`http://[${address}]`);
    const normalized =
      hostname.startsWith("[") && hostname.endsWith("]")
        ? hostname.slice(1, -1)
        : hostname;
    return isIP(normalized) === 6 ? normalized : null;
  } catch {
    return null;
  }
}

function isLoopbackAddress(address) {
  // isIP already established the family, so the 127. prefix is exactly 127/8.
  return address === "::1" || address.startsWith("127.");
}

/* Required collaborator, never defaulted: a controller that silently fell back
   to socket-peer addressing would resolve every deployed request to the reverse
   proxy and collapse all customers onto one rate-limit key. Failing at
   construction turns a wiring mistake into a startup error instead. */
export function assertClientAddressResolver(getClientAddress) {
  if (typeof getClientAddress !== "function") {
    throw new TypeError("A client address resolver is required");
  }
  return getClientAddress;
}

export function createGetClientAddress({ trustProxyMode }) {
  const proxyExpected = trustProxyMode === "loopback";

  return function getClientAddress(request) {
    if (!proxyExpected) {
      // No proxy is configured, so forwarded and internal headers carry no
      // meaning and are ignored entirely.
      const peer = canonicalizeAddress(
        request.ip ?? request.socket?.remoteAddress
      );
      if (!peer) throw new Error("Client address is unavailable");
      return peer;
    }

    if (request.get?.(CLIENT_EVIDENCE_HEADER) !== CLIENT_EVIDENCE_VALUE) {
      throw new Error("Client address evidence is missing");
    }
    // A shape check, never proof on its own: zero means nothing was forwarded,
    // more than one means NGINX appended instead of overwriting.
    if (request.ips?.length !== 1) {
      throw new Error("Client address evidence is ambiguous");
    }
    const forwarded = canonicalizeAddress(request.get(FORWARDED_CLIENT_HEADER));
    if (!forwarded) throw new Error("Client address evidence is invalid");
    const resolved = canonicalizeAddress(request.ip);
    if (!resolved) throw new Error("Client address is unavailable");
    /* Disagreement means real_ip replacement did not happen and request.ip is
       the Cloudflare edge address, which would collapse every customer into one
       rate-limit key. */
    if (forwarded !== resolved) {
      throw new Error("Client address evidence does not match");
    }
    if (isLoopbackAddress(resolved)) {
      throw new Error("Client address evidence was not forwarded");
    }
    return resolved;
  };
}
