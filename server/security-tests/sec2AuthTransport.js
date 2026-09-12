/* SEC2-C2A socket-free in-process HTTP transport.
 *
 * Drives a real Express app via genuine node:http IncomingMessage/ServerResponse
 * objects sitting on a fake node:stream Duplex. The networking module is never
 * imported and no socket, file descriptor, or listener is ever created. Guards
 * installed by testEnvironment.js patch outbound client APIs (fetch, http
 * request/get, outbound connect); this transport only uses inbound server
 * classes, so it needs no guard change and stays usable even when
 * installNoOutboundGuards() is active.
 */
import { IncomingMessage, ServerResponse } from "node:http";
import { Duplex } from "node:stream";

const DEFAULT_TIMEOUT_MS = 5000;

function createFakeSocket(remoteAddress) {
  const socket = new Duplex({
    read() {},
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  socket.remoteAddress = remoteAddress;
  socket.remotePort = 0;
  socket.encrypted = false;
  return socket;
}

function normalizeHeaders(headers) {
  const normalized = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    normalized[key.toLowerCase()] = value;
  }
  return normalized;
}

function serializeBody(body) {
  if (body === null || body === undefined) return null;
  return typeof body === "string" ? body : JSON.stringify(body);
}

function buildRequest({ method, path, headers, remoteAddress }) {
  const socket = createFakeSocket(remoteAddress);
  const req = new IncomingMessage(socket);
  req.method = method;
  req.url = path;
  req.httpVersion = "1.1";
  req.httpVersionMajor = 1;
  req.httpVersionMinor = 1;
  req.headers = normalizeHeaders(headers);
  req.connection = socket;
  return { req, socket };
}

function captureChunk(chunks, args) {
  const [chunk, encodingOrCallback] = args;
  if (chunk == null || typeof chunk === "function") return;
  const encoding =
    typeof encodingOrCallback === "string" ? encodingOrCallback : "utf8";
  chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding));
}

function buildResponse(req, socket, onEnded) {
  const res = new ServerResponse(req);
  res.assignSocket(socket);
  const chunks = [];
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  res.write = function patchedWrite(...args) {
    captureChunk(chunks, args);
    return originalWrite(...args);
  };
  res.end = function patchedEnd(...args) {
    captureChunk(chunks, args);
    const result = originalEnd(...args);
    // A hand-assembled ServerResponse over a fake socket does not reliably emit
    // 'finish' (that event depends on internal socket-flush bookkeeping a real
    // TCP socket provides). end() itself is synchronous and authoritative for
    // status/headers, so resolve directly from here instead of waiting on an
    // event that may never come.
    onEnded();
    return result;
  };
  return { res, chunks };
}

function collectSetCookie(res) {
  const raw = res.getHeader("set-cookie");
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

export function createInProcessTransport(app) {
  async function request({
    method,
    path,
    headers = {},
    body = null,
    remoteAddress = "127.0.0.1",
    timeoutMs = DEFAULT_TIMEOUT_MS,
    jar = null,
  }) {
    const outgoingHeaders = { ...headers };
    if (jar) {
      const cookieHeader = jar.header();
      if (cookieHeader) outgoingHeaders.cookie = cookieHeader;
    }
    const serialized = serializeBody(body);
    const bodyBuffer =
      serialized === null ? Buffer.alloc(0) : Buffer.from(serialized, "utf8");
    if (serialized !== null) {
      outgoingHeaders["content-type"] ??= "application/json";
      outgoingHeaders["content-length"] = String(bodyBuffer.length);
    }

    const { req, socket } = buildRequest({
      method,
      path,
      headers: outgoingHeaders,
      remoteAddress,
    });
    const start = Date.now();

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };

      const timer = setTimeout(() => {
        finish(() => {
          req.destroy(new Error("SEC2 runner: request destroyed at timeout"));
          socket.destroy();
          reject(
            new Error(`SEC2 runner: request to ${path} exceeded ${timeoutMs}ms`)
          );
        });
      }, timeoutMs);

      const { res, chunks } = buildResponse(req, socket, () => {
        finish(() => {
          const setCookie = collectSetCookie(res);
          if (jar) jar.absorb(setCookie);
          resolve({
            status: res.statusCode,
            headers: { ...res.getHeaders() },
            setCookie,
            body: Buffer.concat(chunks).toString("utf8"),
            durationMs: Date.now() - start,
          });
        });
      });
      res.once("error", (error) => finish(() => reject(error)));
      req.once("error", () => {});

      try {
        app(req, res);
      } catch (error) {
        finish(() => reject(error));
        return;
      }
      if (bodyBuffer.length) req.push(bodyBuffer);
      req.push(null);
    });
  }

  return Object.freeze({ request });
}

export function createCookieJar() {
  const store = new Map();
  return Object.freeze({
    absorb(setCookieHeaders) {
      for (const entry of setCookieHeaders) {
        const [pair] = entry.split(";");
        const separator = pair.indexOf("=");
        if (separator < 1) continue;
        store.set(
          pair.slice(0, separator).trim(),
          pair.slice(separator + 1).trim()
        );
      }
    },
    header() {
      if (store.size === 0) return "";
      return [...store.entries()]
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");
    },
    get(name) {
      return store.get(name);
    },
    set(name, value) {
      store.set(name, value);
    },
  });
}
