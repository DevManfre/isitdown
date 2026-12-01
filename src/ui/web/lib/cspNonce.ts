/**
 * Roadmap 9.10. The dashboard's Content-Security-Policy allows a `<style>`
 * only with the per-response nonce, and four things in this bundle write one at
 * runtime: React (the chart colour block, hoisted styles), Radix's scroll lock,
 * Motion's `popLayout`, and the globe. Rather than wire each library's own
 * option — and miss the next one — every `<style>` this page's *scripts* create
 * is handed the nonce as it is made.
 *
 * That gives nothing to an injected payload: markup parsed from a string
 * (`innerHTML`, an HTML response) never goes through `createElement`, so a
 * `<style>` smuggled in that way still has no nonce and is still refused.
 *
 * The server stamps the nonce on `<meta property="csp-nonce">` (Vite writes the
 * tag, see vite.config.ts). Browsers hide a nonce from `getAttribute`, so it is
 * read through the `nonce` property. In `dev:ui` the placeholder is never
 * replaced and no policy is sent, so this changes nothing there.
 */
export function cspNonce(doc: Document = document): string | undefined {
  const meta = doc.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]');
  const nonce = meta?.nonce || meta?.getAttribute("nonce") || "";
  return nonce === "" ? undefined : nonce;
}

export function stampStyleNonces(doc: Document = document): void {
  const nonce = cspNonce(doc);
  if (nonce === undefined) return;
  const create = doc.createElement.bind(doc) as (tagName: string, options?: ElementCreationOptions) => HTMLElement;
  doc.createElement = ((tagName: string, options?: ElementCreationOptions) => {
    const element = create(tagName, options);
    if (element instanceof HTMLStyleElement) element.nonce = nonce;
    return element;
  }) as Document["createElement"];
}
