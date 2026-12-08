import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { Transform } from "node:stream";
import { constants, createBrotliCompress, createGzip } from "node:zlib";

/**
 * Roadmap 8.3: brotli or gzip on what the server sends, with `node:zlib`
 * alone. Below this many bytes the encoding's own framing eats most of what
 * it would save.
 */
const THRESHOLD_BYTES = 1024;

/**
 * Text compresses; images, fonts and archives already are. The event
 * stream is text too, but a compressor holds a frame back until it has
 * enough to emit, and an event that arrives late is the bug.
 */
const COMPRESSIBLE = /^(text\/(?!event-stream)|application\/(json|javascript|xml|rss\+xml|atom\+xml|manifest\+json|geo\+json)|image\/svg\+xml)/i;

type Encoding = "br" | "gzip";

/**
 * Which encoding to answer in, from `Accept-Encoding`: brotli before gzip
 * at equal weight, nothing for a weight of zero, and `*` standing for any
 * encoding the header does not name itself.
 */
export function negotiateEncoding(header: string | undefined): Encoding | null {
  if (header === undefined) return null;
  const weights = new Map<string, number>();
  for (const part of header.split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (name === undefined || name === "") continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    weights.set(name, Number.isNaN(weight) ? 0 : weight);
  }
  const wildcard = weights.get("*") ?? 0;
  let best: Encoding | null = null;
  let bestWeight = 0;
  for (const encoding of ["br", "gzip"] as const) {
    const weight = weights.get(encoding) ?? wildcard;
    if (weight > bestWeight) {
      best = encoding;
      bestWeight = weight;
    }
  }
  return best;
}

function worthCompressing(res: Response): boolean {
  if (res.statusCode === 204 || res.statusCode === 304) return false;
  if (res.getHeader("content-encoding") !== undefined) return false;
  if (/no-transform/i.test(String(res.getHeader("cache-control") ?? ""))) return false;
  const length = res.getHeader("content-length");
  return length === undefined || Number(length) >= THRESHOLD_BYTES;
}

function appendVary(res: Response): void {
  const vary = String(res.getHeader("vary") ?? "");
  if (/(^|,)\s*(accept-encoding|\*)\s*(,|$)/i.test(vary)) return;
  res.setHeader("vary", vary === "" ? "Accept-Encoding" : `${vary}, Accept-Encoding`);
}

function compressor(encoding: Encoding, length: number | undefined): Transform {
  if (encoding === "gzip") return createGzip();
  // Quality 4, not the default 11: this runs per request, and 11 costs
  // tens of times the CPU for a few percent fewer bytes.
  return createBrotliCompress({
    params: {
      [constants.BROTLI_PARAM_QUALITY]: 4,
      ...(length === undefined ? {} : { [constants.BROTLI_PARAM_SIZE_HINT]: length }),
    },
  });
}

/**
 * Compresses GET answers only. A write's answer can echo what the caller
 * sent beside something secret (a freshly minted token), and that pairing is
 * what BREACH reads through the compressed length.
 *
 * The decision waits until the headers go out, the one moment the
 * response's type, status and length are all known — `res.json`, the static
 * file sender and a hand-rolled `writeHead` all pass through it.
 */
export function compression(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET") return next();
    const encoding = negotiateEncoding(req.get("accept-encoding"));

    let stream: Transform | null = null;
    const write = res.write.bind(res) as (chunk: unknown, ...rest: unknown[]) => boolean;
    const end = res.end.bind(res) as (...args: unknown[]) => Response;
    const writeHead = res.writeHead.bind(res) as (...args: unknown[]) => Response;
    const on = res.on.bind(res);

    res.writeHead = function (this: Response, statusCode: number, ...rest: unknown[]) {
      // `writeHead(status, [message], headers)`: fold the headers in first,
      // so the decision below sees the type an event stream sets here.
      const headers = rest.find((arg) => typeof arg === "object" && arg !== null);
      if (headers !== undefined && !Array.isArray(headers)) {
        for (const [name, value] of Object.entries(headers as Record<string, string>)) res.setHeader(name, value);
      }
      res.statusCode = statusCode;
      const type = String(res.getHeader("content-type") ?? "");
      if (COMPRESSIBLE.test(type) && res.statusCode !== 304) appendVary(res);
      if (encoding !== null && COMPRESSIBLE.test(type) && worthCompressing(res)) {
        const length = res.getHeader("content-length");
        res.setHeader("content-encoding", encoding);
        res.removeHeader("content-length");
        stream = compressor(encoding, length === undefined ? undefined : Number(length));
        const piped = stream;
        piped.on("data", (chunk: Buffer) => {
          if (!write(chunk)) piped.pause();
        });
        piped.on("end", () => end());
        on("drain", () => piped.resume());
      }
      const message = rest.find((arg) => typeof arg === "string");
      return message === undefined ? writeHead(statusCode) : writeHead(statusCode, message);
    } as Response["writeHead"];

    res.write = function (this: Response, chunk: unknown, ...rest: unknown[]) {
      if (!res.headersSent) res.writeHead(res.statusCode);
      if (stream === null) return write(chunk, ...rest);
      const encodingArg = typeof rest[0] === "string" ? (rest[0] as BufferEncoding) : undefined;
      return stream.write(typeof chunk === "string" ? Buffer.from(chunk, encodingArg) : chunk);
    } as Response["write"];

    res.end = function (this: Response, ...args: unknown[]) {
      if (!res.headersSent) res.writeHead(res.statusCode);
      if (stream === null) return end(...args);
      const [chunk, encodingArg] = args;
      if (chunk !== undefined && typeof chunk !== "function" && chunk !== null) {
        stream.end(typeof chunk === "string" ? Buffer.from(chunk, typeof encodingArg === "string" ? (encodingArg as BufferEncoding) : undefined) : chunk);
      } else {
        stream.end();
      }
      return res;
    } as Response["end"];

    // A source piping into the response waits for `drain` before writing
    // again; while compressing, the compressor is the buffer that fills.
    res.on = function (this: Response, event: string | symbol, listener: (...args: unknown[]) => void) {
      if (event === "drain" && stream !== null) {
        stream.on("drain", listener);
        return res;
      }
      return on(event, listener);
    } as Response["on"];

    next();
  };
}
