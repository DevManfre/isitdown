import { afterEach, describe, expect, it } from "vitest";
import { cspNonce, stampStyleNonces } from "./cspNonce.ts";

function documentWith(nonce: string | null): Document {
  const doc = document.implementation.createHTMLDocument("t");
  if (nonce !== null) {
    const meta = doc.createElement("meta");
    meta.setAttribute("property", "csp-nonce");
    meta.setAttribute("nonce", nonce);
    doc.head.append(meta);
  }
  return doc;
}

describe("cspNonce", () => {
  afterEach(() => {
    document.head.innerHTML = "";
  });

  it("reads the nonce the server stamped on the meta tag", () => {
    expect(cspNonce(documentWith("abc123"))).toBe("abc123");
    expect(cspNonce(documentWith(null))).toBeUndefined();
    expect(cspNonce(documentWith(""))).toBeUndefined();
  });

  it("gives every <style> a script creates the nonce, and nothing else", () => {
    const doc = documentWith("abc123");
    stampStyleNonces(doc);
    expect(doc.createElement("style").nonce).toBe("abc123");
    expect(doc.createElement("div").nonce ?? "").toBe("");
  });

  it("leaves markup parsed from a string without one", () => {
    const doc = documentWith("abc123");
    stampStyleNonces(doc);
    const host = doc.createElement("div");
    host.innerHTML = "<style>body{}</style>";
    expect((host.firstElementChild as HTMLStyleElement).nonce ?? "").toBe("");
  });

  it("does nothing without a nonce, as under dev:ui", () => {
    const doc = documentWith(null);
    const before = doc.createElement;
    stampStyleNonces(doc);
    expect(doc.createElement).toBe(before);
  });
});
