import { beforeAll, describe, expect, it } from "vitest";
import i18n, { localeName, lowerCase, switchLocale } from "./i18n.ts";

beforeAll(async () => {
  await i18n.init();
});

describe("dashboard i18n", () => {
  it("treats a dotted key as one flat key", () => {
    expect(i18n.t("nav.overview")).not.toBe("nav.overview");
  });

  it("interpolates single-brace placeholders", () => {
    expect(i18n.t("overview.uptime-window", { uptime: "99.90%" })).toContain("99.90%");
  });

  it("selects the plural form by count", () => {
    const one = i18n.t("overview.title.down", { count: 1 });
    const many = i18n.t("overview.title.down", { count: 3 });
    expect(one).not.toBe(many);
    expect(many).toContain("3");
  });

  it("clamps an unsupported language to en before i18next sees it", async () => {
    // This tests switchLocale's own resolve() guard, NOT fallbackLng — the
    // guard rewrites "xx" to "en", so i18next is never asked for "xx".
    await switchLocale("xx");
    expect(i18n.language).toBe("en");
  });

  it("falls back to the english catalog when i18next IS given an unknown language", async () => {
    // Bypasses switchLocale deliberately: this is the assertion that actually
    // exercises fallbackLng, which is what keeps a missing catalog from
    // rendering raw keys.
    await i18n.changeLanguage("xx");
    expect(i18n.t("nav.overview")).toBe(i18n.getFixedT("en")("nav.overview"));
    expect(i18n.t("nav.overview")).not.toBe("nav.overview");
    await i18n.changeLanguage("en");
  });

  it("switches to the it catalog when it exists", async () => {
    await switchLocale("it");
    expect(i18n.language).toBe("it");
    expect(i18n.t("nav.overview")).not.toBe(i18n.getFixedT("en")("nav.overview"));
  });

  it("gives a Polish count the form it asks for, never the English sentence", async () => {
    await switchLocale("pl");
    const polish = i18n.getResourceBundle("pl", "translation") as Record<string, string>;
    const forms: [number, string][] = [[1, "one"], [2, "few"], [5, "many"], [12, "many"], [22, "few"]];
    for (const [count, form] of forms) {
      expect(i18n.t("incidents.total", { count })).toBe(
        polish[`incidents.total_${form}`]?.replace("{count}", String(count)),
      );
    }
    await switchLocale("en");
  });

  it("gives a Russian 21 the form of 1, with its count", async () => {
    await switchLocale("ru");
    const russian = i18n.getResourceBundle("ru", "translation") as Record<string, string>;
    const forms: [number, string][] = [[1, "one"], [21, "one"], [3, "few"], [11, "many"]];
    for (const [count, form] of forms) {
      expect(i18n.t("overview.title.unreadable", { count })).toBe(
        russian[`overview.title.unreadable_${form}`]?.replace("{count}", String(count)),
      );
    }
    await switchLocale("en");
  });

  it("gives a Japanese count of one its only form, never the English sentence", async () => {
    await switchLocale("ja");
    const japanese = i18n.getResourceBundle("ja", "translation") as Record<string, string>;
    expect(i18n.t("incidents.total", { count: 1 })).toBe(japanese["incidents.total_other"]?.replace("{count}", "1"));
    await switchLocale("en");
  });

  it("lower-cases a Turkish label by Turkish rules", async () => {
    await switchLocale("tr");
    expect(lowerCase("İZLENİYOR IŞIK")).toBe("izleniyor ışık");
    await switchLocale("en");
  });

  it("stamps the chosen language on <html> for the pre-paint script", async () => {
    await switchLocale("it");
    expect(document.documentElement.getAttribute("lang")).toBe("it");
    expect(localStorage.getItem("isitdown.uiLocale")).toBe("it");
  });

  it("does not escape interpolated values into html entities", async () => {
    await switchLocale("en");
    expect(i18n.t("overview.body.down", { count: 1, providers: "A & B" })).toContain("A & B");
  });

  // Roadmap SEM-228: the English wording for these three keys happens to read
  // the same for one and many, which would hide a regression that drops the
  // "_one"/"_other" split back to a single fixed-plural key. Italian conjugates
  // the verb/adjective, so asserting against it is what actually catches that.
  describe("agrees the verb/adjective with the count, not just picking a key", () => {
    beforeAll(async () => {
      await switchLocale("it");
    });

    it("overview.body.down", () => {
      const one = i18n.t("overview.body.down", { count: 1, providers: "GitHub" });
      const many = i18n.t("overview.body.down", { count: 2, providers: "GitHub e Cloudflare" });
      expect(one).toContain("non è operativo");
      expect(many).toContain("non sono operativi");
    });

    it("overview.body.unreadable", () => {
      const one = i18n.t("overview.body.unreadable", { count: 1, providers: "GitHub" });
      const many = i18n.t("overview.body.unreadable", { count: 2, providers: "GitHub e Cloudflare" });
      expect(one).toContain("è giù");
      expect(many).toContain("sono giù");
    });

    it("stack.affected", () => {
      const one = i18n.t("stack.affected", { count: 1, names: "GitHub", total: 2 });
      const many = i18n.t("stack.affected", { count: 2, names: "GitHub e Cloudflare", total: 2 });
      expect(one).toContain("non operativo");
      expect(many).toContain("non operativi");
    });

    it("channel.summary.count", () => {
      const one = i18n.t("channel.summary.count", { count: 1, total: 3 });
      const many = i18n.t("channel.summary.count", { count: 2, total: 3 });
      expect(one).toBe("1 attivo su 3");
      expect(many).toBe("2 attivi su 3");
    });
  });
});

describe("localeName", () => {
  it("names a language in its own words, capitalised", () => {
    expect(localeName("it")).toBe("Italiano");
    expect(localeName("fr")).toBe("Français");
  });

  it("falls back to the upper-cased code when the browser has no name for it", () => {
    expect(localeName("zz-not-a-locale")).toBe("ZZ-NOT-A-LOCALE");
    expect(localeName("xx")).toBe("XX");
  });
});
