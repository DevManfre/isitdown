/**
 * Puts text on the clipboard; false when the browser will not. The async
 * clipboard exists only on https and localhost, and this dashboard is usually
 * opened on a plain http address of the local network — so the older command is
 * the fallback, run from inside the open dialog when there is one, since a
 * dialog takes focus back from anything outside it.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const host = document.activeElement?.closest('[role="dialog"]') ?? document.body;
    const box = document.createElement("textarea");
    box.value = text;
    box.className = "sr-only";
    const before = document.activeElement;
    host.append(box);
    try {
      box.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      box.remove();
      if (before instanceof HTMLElement) before.focus();
    }
  }
}
