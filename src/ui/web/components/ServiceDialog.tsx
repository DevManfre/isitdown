import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.tsx";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog.tsx";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { Label } from "@/components/ui/label.tsx";
import { StepPanel, Stepper } from "@/components/ui/stepper.tsx";
import {
  ComponentPicker,
  type ComponentPickerEntry,
  type ComponentPickerSelection,
} from "@/components/ComponentPicker.tsx";
import {
  AdapterOptions,
  AUTH_ADAPTERS,
  DNS_ADAPTER,
  IMAP_ADAPTER,
  hasAdapterOptions,
  PROBE_ADAPTER,
  REGISTRY_ADAPTER,
  SEQUENCE_ADAPTER,
  TCP_ADAPTER,
} from "@/components/service-dialog/AdapterOptions.tsx";
import {
  DEFAULT_ADAPTER,
  SourceStep,
  type ServiceSource,
} from "@/components/service-dialog/SourceStep.tsx";
import { ServiceIdentity } from "@/components/service-dialog/ServiceIdentity.tsx";
import { draftOf, PublicPageFields, settingOf } from "@/components/service-dialog/PublicPageFields.tsx";
import { useSettingsToastReport } from "@/components/settings/SettingsToasts.tsx";
import { useCatalog, useConfig, useServiceMutations } from "@/hooks/queries.ts";
import { useBusyControls, useFieldProps } from "@/hooks/useBusy.tsx";
import { detectAdapter, previewComponents, previewRead } from "@/lib/api.ts";
import { ProbeResultView } from "@/components/settings/AdapterDebugDialog.tsx";
import { DependsOnField } from "@/components/DependsOnField.tsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.tsx";
import { slugify } from "@/lib/slugify.ts";
import type { AdapterProbeResult, CatalogProvider, ServiceDefinition } from "@/lib/types.ts";

/** The stored interval as a form value; empty when the provider follows the global cadence. */
const intervalValue = (service: ServiceDefinition | undefined): string =>
  service?.intervalSeconds != null
    ? String(service.intervalSeconds)
    : service?.intervalMinutes == null
      ? ""
      : String(service.intervalMinutes);

/** What the interval field counts in: seconds only for a probe (roadmap 1.6). */
type IntervalUnit = "minutes" | "seconds";

const intervalUnitOf = (service: ServiceDefinition | undefined): IntervalUnit =>
  service?.intervalSeconds != null ? "seconds" : "minutes";

/** The prefix an option carrying a request header is stored under. */
const HEADER_PREFIX = "header.";

/** Drops the fields the operator left empty, so a blank never travels as a mapping. */
const usedOptions = (options: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(options).filter(([, value]) => value.trim() !== ""),
  );

/**
 * The probe's stored header, read back into the two fields that edit it. The
 * option key carries the header's own name (`header.Authorization`), so a
 * half-typed name would otherwise keep renaming the key it is stored under.
 */
const storedHeader = (
  options: Record<string, string> | undefined,
): { name: string; value: string } => {
  const entry = Object.entries(options ?? {}).find(([key]) =>
    key.startsWith(HEADER_PREFIX),
  );
  return entry === undefined
    ? { name: "", value: "" }
    : { name: entry[0].slice(HEADER_PREFIX.length), value: entry[1] };
};

/**
 * Add/edit dialog for a monitored service, on shadcn's Radix `Dialog`. Port of
 * `openAddServiceDialog`/`editButton` (src/ui/public/js/views/providers.js)
 * riding modal.js's keyboard contract — Escape closes, Tab stays trapped,
 * focus returns to the trigger — which Radix already provides, proven here
 * rather than merely assumed (ServiceDialog.test.tsx).
 *
 * `trigger` renders inside this same `Dialog`, as a real `DialogTrigger` —
 * not as a button elsewhere calling into an externally-lifted open state.
 * Radix's own "return focus on close" behaviour is wired to the trigger *it*
 * renders (`context.triggerRef`, set only by an actual `DialogTrigger`), so a
 * button that merely toggles an external prop rather than sitting inside this
 * `Dialog` never gets focus back — Radix silently no-ops instead.
 *
 * **Add is two steps; edit is one.** They were one form for both, and the form
 * asked everything at once: a chip row of catalog names, name, id, sixteen
 * adapter ids, base URL, then whatever that adapter needed, all at the same
 * volume in one scroll. But adding is one decision (where does the status come
 * from?) followed by paperwork that the decision mostly fills in — so step one
 * asks only that, and step two is the paperwork with the answer carried in at
 * the top. Editing is neither of those: the service exists, its adapter is
 * fixed, and what is left is tuning, so it stays the single page it was.
 *
 * `id` is never typed by hand: in add mode it is derived from the name
 * (`slugify`), in edit mode it is immutable. Either way the field is shown
 * read-only — vanilla's own edit dialog does not even offer it, but the brief
 * for the port asks that it stay visible so an operator can always see the id
 * they are adding or editing.
 */
export function ServiceDialog({
  mode,
  service,
  trigger,
}: {
  /**
   * `clone` (roadmap 5.6) is an add that starts from an existing provider: the
   * second step, every field filled in from `service`, a new name to derive a
   * new id from. Ten HTTP probes that differ only in their path are ten clones.
   */
  mode: "add" | "edit" | "clone";
  service?: ServiceDefinition;
  trigger: ReactNode;
}) {
  const { t } = useTranslation();
  const { setDialogOpen, setEditing } = useBusyControls();
  const fieldProps = useFieldProps();
  const { add, patch, test } = useServiceMutations();
  const toast = useSettingsToastReport();

  const [open, setOpen] = useState(false);
  // Which half of an add is on screen, and which way it last travelled — the
  // direction is what tells the entry animation whether to arrive from the
  // right (going on) or from the left (going back).
  const [step, setStep] = useState<1 | 2>(1);
  const [stepBack, setStepBack] = useState(false);
  const [source, setSource] = useState<ServiceSource>("catalog");
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [name, setName] = useState(service?.name ?? "");
  const [adapter, setAdapter] = useState<string>(DEFAULT_ADAPTER);
  const [baseUrl, setBaseUrl] = useState(service?.baseUrl ?? "");
  const [selection, setSelection] = useState<ComponentPickerSelection[]>(
    service?.components ?? [],
  );
  const [scopeToComponents, setScopeToComponents] = useState(
    service?.scopeToComponents ?? false,
  );
  // Kept as the typed string, not a number: an empty field is what "follow the
  // global cadence" looks like, and 0/NaN cannot express it.
  const [intervalMinutes, setIntervalMinutes] = useState(
    intervalValue(service),
  );
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>(
    intervalUnitOf(service),
  );
  // "My stack" (roadmap 2.6). A free-text slug rather than a picker: the first
  // group has to be creatable, and a select with nothing in it cannot do that.
  const [group, setGroup] = useState(service?.group ?? "");
  // Roadmap 4.13. A string rather than a number, like the interval above: a
  // half-typed "99." is a state the input has to be allowed to be in.
  const [slaTarget, setSlaTarget] = useState(
    service?.slaTarget == null ? "" : String(service.slaTarget),
  );
  const [outageCost, setOutageCost] = useState(
    service?.outageCostPerHour == null ? "" : String(service.outageCostPerHour),
  );
  // Roadmap 9.1. Empty string is "from the adapter", which is what nearly every
  // provider is left on: it keeps the rule a rule instead of freezing today's
  // answer onto this row.
  const [authority, setAuthority] = useState<string>(service?.authority ?? "");
  // Roadmap 2.9. Declared by the operator, never inferred.
  const [dependsOn, setDependsOn] = useState<string[]>(service?.dependsOn ?? []);
  // Roadmap 3.7. Free text the operator writes for the 3 a.m. reader.
  const [impact, setImpact] = useState(service?.impact ?? "");
  const [owner, setOwner] = useState(service?.owner ?? "");
  // Roadmap 5.4. Typed as one comma-separated line and slugified on the way
  // out, the way the group is: "Team Backend" is a legal tag, not a refusal.
  const [tags, setTags] = useState((service?.tags ?? []).join(", "));
  // Roadmap 5.1. Markdown, shown on the provider's page.
  const [runbook, setRunbook] = useState(service?.runbook ?? "");
  // Roadmap 9.12: what the public page shows of it. Edited only on an
  // existing provider; a new one starts as the page always showed providers.
  const [publicPage, setPublicPage] = useState(draftOf(service?.publicPage));
  // Adapter-specific extras, of which the scrape adapter is so far the only
  // user. Kept as the raw record the service definition carries, rather than as
  // named fields, so an adapter that grows an option later needs no new state.
  const [options, setOptions] = useState<Record<string, string>>(
    service?.options ?? {},
  );
  // The probe's single header, held apart from `options` and folded back in on
  // save: see `storedHeader`.
  const [header, setHeader] = useState(storedHeader(service?.options));
  const [advanced, setAdvanced] = useState(false);
  const [preview, setPreview] = useState<
    { supported: boolean; components: ComponentPickerEntry[] } | undefined
  >(undefined);
  const [previewLoading, setPreviewLoading] = useState(false);
  // Roadmap 5.10: what the form's own values would read right now.
  const [reading, setReading] = useState(false);
  const [reads, setReads] = useState<AdapterProbeResult | undefined>(undefined);
  const [detecting, setDetecting] = useState(false);
  const [message, setMessage] = useState<
    { text: string; tone: "error" | "info" } | undefined
  >(undefined);
  const [saving, setSaving] = useState(false);
  // Everything the operator can type or pick, as one comparable value. The
  // dialog holds a two-step form, and an Escape or a stray outside click used
  // to throw it away without a word; `pristine` is this value as the dialog
  // opened, so a close with anything changed asks first.
  const formState = JSON.stringify([
    picked, name, adapter, baseUrl, selection, scopeToComponents, intervalMinutes,
    intervalUnit, group, slaTarget, outageCost, authority, dependsOn, impact, owner, tags, runbook, options, header,
    publicPage,
  ]);
  const [pristine, setPristine] = useState(formState);
  const [capturePristine, setCapturePristine] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  useEffect(() => {
    // One render after `resetForm`, so the snapshot is of the reset values.
    if (capturePristine) {
      setPristine(formState);
      setCapturePristine(false);
    }
  }, [capturePristine, formState]);
  // Only while adding, and only while the dialog is open: an edit already has
  // every answer the catalog would offer.
  const { data: catalog } = useCatalog(open && mode !== "edit");
  const { data: config } = useConfig();
  const existingGroups = [
    ...new Set(
      (config?.services ?? [])
        .map((entry) => entry.group)
        .filter(
          (entry): entry is string => typeof entry === "string" && entry !== "",
        ),
    ),
  ].sort();

  // Hand-typing the id was busywork with a failure mode: the schema only
  // accepts `/^[a-z0-9][a-z0-9-]*$/`, so anything an operator typed naturally
  // ("Google Cloud") came back as a rejected write. Derive it from the name
  // instead — one field to fill, and the value is valid by construction.
  const id = mode === "edit" ? (service?.id ?? "") : slugify(name);
  // The adapter is only choosable while adding; an edit shows the fields of the
  // adapter the service already has.
  const activeAdapter = mode === "edit" ? (service?.adapter ?? "") : adapter;
  const probing = activeAdapter === PROBE_ADAPTER;
  const tcpProbing = activeAdapter === TCP_ADAPTER;
  const sequenceProbing = activeAdapter === SEQUENCE_ADAPTER;
  const dnsProbing = activeAdapter === DNS_ADAPTER;
  const registryProbing = activeAdapter === REGISTRY_ADAPTER;
  const mailReading = activeAdapter === IMAP_ADAPTER;
  // A status page is never read faster than once a minute (roadmap 1.6), so
  // the unit picker only exists for a probe, and a seconds value left over from
  // switching away from one is read as minutes rather than sent and refused.
  const anyProbe = probing || sequenceProbing || tcpProbing || dnsProbing || registryProbing;
  const unit: IntervalUnit = anyProbe ? intervalUnit : "minutes";
  const interval =
    intervalMinutes.trim() === "" ? null : Number(intervalMinutes);
  const setOption = (key: string, value: string): void => {
    setOptions((current) => ({ ...current, [key]: value }));
  };

  /**
   * What a probe or a page source with credentials saves: the plain fields,
   * plus the header pair put back under the key the adapter reads. A header
   * with no name is dropped rather than stored under an empty one, which the
   * adapter rejects on the next poll.
   */
  const headerOptions = (): Record<string, string> => {
    const base = Object.fromEntries(
      Object.entries(usedOptions(options)).filter(
        ([key]) => !key.startsWith(HEADER_PREFIX),
      ),
    );
    const headerName = header.name.trim();
    return headerName === "" || header.value.trim() === ""
      ? base
      : { ...base, [`${HEADER_PREFIX}${headerName}`]: header.value.trim() };
  };

  /**
   * The options block a save carries, or nothing for the adapters that take
   * none. A page source with nothing filled in and nothing stored sends no
   * block either: a Statuspage edit should not start writing an empty record
   * onto a row that never had one.
   */
  const savedOptions = (): { options?: Record<string, string> } => {
    if (probing) return { options: headerOptions() };
    if (AUTH_ADAPTERS.has(activeAdapter)) {
      const next = headerOptions();
      return Object.keys(next).length > 0 || service?.options !== undefined
        ? { options: next }
        : {};
    }
    return sequenceProbing || tcpProbing || dnsProbing || registryProbing || mailReading
      ? { options: usedOptions(options) }
      : {};
  };

  // Claim-it-release-it: every close path below releases the busy state this
  // dialog claimed on open, but an unmount is not a close path — it runs no
  // click handler and fires neither `onOpenChange` nor a mutation callback.
  // An operator who opens this dialog and then navigates away via the Rail
  // without closing it first would otherwise strand `dialogOpen`/`editing`
  // `true` in the global `BusyContext` for the rest of the session, with
  // nothing on screen to say why the poll has gone stale. React always runs
  // an unmount's cleanup regardless of why the component is going away, so
  // this covers that path (and any other future one) that the close paths
  // below cannot.
  useEffect(() => {
    return () => {
      setDialogOpen(false);
      setEditing(false);
    };
  }, [setDialogOpen, setEditing]);

  // The dialog stays mounted between opens (its own trigger lives inside it
  // now), so a fresh open needs its own reset — otherwise a cancelled edit's
  // half-typed field would still be sitting there next time.
  const resetForm = (): void => {
    setReads(undefined);
    const cloning = mode === "clone" && service !== undefined;
    // A clone opens on the second step: where its status comes from is the
    // one thing it already knows.
    setStep(cloning ? 2 : 1);
    setStepBack(false);
    setSource("catalog");
    setPicked(undefined);
    setAdvanced(false);
    setCatalogQuery("");
    setName(cloning ? t("clone.name", { name: service.name }) : (service?.name ?? ""));
    setAdapter(cloning ? service.adapter : DEFAULT_ADAPTER);
    setBaseUrl(service?.baseUrl ?? "");
    setSelection(service?.components ?? []);
    setScopeToComponents(service?.scopeToComponents ?? false);
    setIntervalMinutes(intervalValue(service));
    setIntervalUnit(intervalUnitOf(service));
    setGroup(service?.group ?? "");
    setSlaTarget(service?.slaTarget == null ? "" : String(service.slaTarget));
    setOutageCost(service?.outageCostPerHour == null ? "" : String(service.outageCostPerHour));
    setAuthority(service?.authority ?? "");
    setDependsOn(service?.dependsOn ?? []);
    setImpact(service?.impact ?? "");
    setOwner(service?.owner ?? "");
    setTags((service?.tags ?? []).join(", "));
    setRunbook(service?.runbook ?? "");
    setPublicPage(draftOf(service?.publicPage));
    setOptions(service?.options ?? {});
    setHeader(storedHeader(service?.options));
    setPreview(undefined);
    setMessage(undefined);
    setSaving(false);
    setDetecting(false);
  };

  // Radix's own `onOpenChange` only fires from its wrapped setter — Escape,
  // outside-click, `DialogClose`/`Trigger` — never merely because the `open`
  // prop changed on a re-render. Every other close (Cancel, a successful
  // save, this dialog also closing itself after add+test) calls `setOpen`
  // directly, bypassing that setter. That split is exactly what let
  // `dialogOpen`/`editing` strand `true` forever through the paths
  // `onOpenChange` never saw. One `close()`, used by every path (including
  // `onOpenChange`'s own close branch), makes that structurally impossible
  // rather than relying on each call site to remember both flags.
  const close = (): void => {
    setOpen(false);
    setDialogOpen(false);
    setEditing(false);
  };

  const openDialog = (): void => {
    setOpen(true);
    setDialogOpen(true);
    resetForm();
    setCapturePristine(true);
  };

  // Every close the operator asks for (Escape, outside click, ✕, Cancel) goes
  // through here; a save's own close still calls `close()` straight away.
  const requestClose = (): void => {
    if (formState !== pristine && !saving) setConfirmDiscard(true);
    else close();
  };

  /**
   * "Here is what I would read right now", before saving: the same single read
   * as the provider's Diagnose panel, run on the form's current values, so a
   * wrong selector or base URL shows here and not at the first cycle.
   */
  const readNow = async (): Promise<void> => {
    setReading(true);
    setReads(undefined);
    try {
      setReads(
        await previewRead({
          adapter: activeAdapter,
          baseUrl: baseUrl.trim(),
          components: selection,
          scopeToComponents,
          ...savedOptions(),
        }),
      );
    } catch (error) {
      // A refused form (400) is not a read outcome: say it where the rest of
      // this dialog says its failures.
      setMessage({ text: error instanceof Error ? error.message : String(error), tone: "error" });
    } finally {
      setReading(false);
    }
  };

  const loadPreview = async (): Promise<void> => {
    setPreviewLoading(true);
    try {
      const result = await previewComponents({
        adapter: activeAdapter,
        baseUrl: baseUrl.trim(),
      });
      // Keep `supported` alongside the (possibly empty) component list —
      // ComponentPicker needs both to tell "this adapter can't list
      // components at all" apart from "it can, and there are just none".
      setPreview({
        supported: result.supported,
        components: result.components,
      });
    } catch (error) {
      // Reaching step two is not a request the operator made, so a failed
      // preload says so where every other failure in this dialog says it,
      // and leaves the button below to retry rather than blocking the save.
      setMessage({
        text: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setPreviewLoading(false);
    }
  };

  /**
   * A catalog pick fills in the three fields an operator cannot be expected to
   * know (roadmap 5.11): the adapter, the base url that adapter wants, and the
   * name the id is derived from. Nothing is saved by picking — the form is the
   * same form, filled in, so an operator can still change any of it before
   * adding.
   */
  const pick = (entry: CatalogProvider): void => {
    setPicked(entry.id);
    setName(entry.name);
    setAdapter(entry.adapter);
    setBaseUrl(entry.baseUrl);
    // The component list belongs to the adapter it was loaded for, the way a
    // detection invalidates it.
    setPreview(undefined);
    setMessage(undefined);
  };

  /**
   * Asks the pasted url which adapter reads it, and fills in both fields from
   * the answer (roadmap 1.14). Nine adapters and nine base-url conventions are
   * only obvious to whoever wrote them; the page itself knows.
   *
   * A page nothing recognised leaves the form exactly as it was: the operator
   * was going to pick by hand anyway, and clearing their typing would be the
   * one outcome worse than not helping.
   */
  const runDetect = async (): Promise<void> => {
    setDetecting(true);
    setMessage(undefined);
    try {
      const result = await detectAdapter(baseUrl.trim());
      if (result.adapter === null || result.baseUrl === null) {
        setMessage({ text: t("add.detect-none"), tone: "error" });
        return;
      }
      setAdapter(result.adapter);
      setBaseUrl(result.baseUrl);
      // The component list belongs to the adapter that was selected when it was
      // loaded, so a detection that changes the adapter invalidates it.
      setPreview(undefined);
      setMessage({
        text: t("add.detect-ok", { adapter: result.adapter }),
        tone: "info",
      });
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
    } finally {
      setDetecting(false);
    }
  };

  const runConnectionTest = async (): Promise<void> => {
    if (service === undefined) return;
    // The wait is a second or two of a silent button otherwise, which reads as
    // a button that did nothing — and a test that never reaches the route at
    // all still owes the operator a sentence.
    setMessage({ text: t("add.test-running"), tone: "info" });
    try {
      const result = await test.mutateAsync(service.id);
      setMessage(
        result.ok
          ? {
              text: t("add.test-ok", { status: result.overallStatus }),
              tone: "info",
            }
          : {
              text: t("add.test-failed", { error: result.error }),
              tone: "error",
            },
      );
    } catch (error) {
      setMessage({
        text: t("add.test-failed", {
          error: error instanceof Error ? error.message : String(error),
        }),
        tone: "error",
      });
    }
  };

  /**
   * Stepping forward also fetches the component list, which used to wait
   * behind a button an operator had to know to press: arriving at the fields
   * is the moment the list is wanted, and asking for it then is the difference
   * between a picker that is there and one that has to be summoned.
   */
  const goToDetails = (): void => {
    setStepBack(false);
    setStep(2);
    setMessage(undefined);
    if (preview === undefined && baseUrl.trim() !== "") void loadPreview();
  };

  const goToSource = (): void => {
    setStepBack(true);
    setStep(1);
    setMessage(undefined);
  };

  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    // Step one has no submit button, but a form with a text field in it still
    // submits on Enter — which posted a service with no name at all and came
    // back with the schema's own complaint about the id and the name. Worse
    // than noise: the rejection landed *after* the operator had stepped on,
    // so step two opened carrying an error about fields it had not yet been
    // given. The form is only submittable from the step that can fill it in.
    if (mode !== "edit" && step === 1) return;
    setSaving(true);
    setMessage(undefined);
    const tagList = parseTags(tags);
    try {
      if (mode !== "edit") {
        await add.mutateAsync({
          id,
          name,
          adapter,
          baseUrl,
          enabled: true,
          components: selection,
          scopeToComponents,
          // Omitted rather than empty: "in no group" is the field being absent,
          // and an empty string is not a slug the schema would take.
          ...(slugify(group) === "" ? {} : { group: slugify(group) }),
          // Omitted entirely for the adapters that take none: an empty record
          // would be stored as one, and `undefined` is what "this adapter has
          // no extras" looks like everywhere else.
          ...savedOptions(),
          // Omitted rather than null on an add: the schema behind the POST takes
          // the field as optional, and absent already means the global cadence.
          ...(interval === null
            ? {}
            : unit === "seconds"
              ? { intervalSeconds: interval }
              : { intervalMinutes: interval }),
          // Omitted rather than null, like the interval: absent means nobody
          // promised anything about this provider (roadmap 4.13).
          ...(slaTarget.trim() === "" ? {} : { slaTarget: Number(slaTarget) }),
          ...(outageCost.trim() === "" ? {} : { outageCostPerHour: Number(outageCost) }),
          ...(authority === ""
            ? {}
            : { authority: authority as "declared" | "observed" }),
          ...(dependsOn.length === 0 ? {} : { dependsOn }),
          ...(impact.trim() === "" ? {} : { impact: impact.trim() }),
          ...(owner.trim() === "" ? {} : { owner: owner.trim() }),
          ...(tagList.length === 0 ? {} : { tags: tagList }),
          ...(runbook.trim() === "" ? {} : { runbook: runbook.trim() }),
          // A clone keeps its source's planned mutes and declared windows: a
          // probe copied for a sibling path shares the deploy it is silenced for.
          ...(mode === "clone" && service?.muteSchedules ? { muteSchedules: service.muteSchedules } : {}),
          ...(mode === "clone" && service?.maintenanceWindows
            ? { maintenanceWindows: service.maintenanceWindows }
            : {}),
        });
        const result = await test.mutateAsync(id);
        if (!result.ok) {
          // The service was added; it simply did not answer. Say so rather
          // than closing as if the whole action had failed — and, unlike
          // vanilla's near-invisible flash before an unconditional auto-close,
          // stay open so the message is actually readable.
          setMessage({
            text: t("add.test-failed", { error: result.error }),
            tone: "error",
          });
          // Saved already: closing now loses nothing, so it must not ask.
          setPristine(formState);
          setSaving(false);
          return;
        }
        toast("services", {
          text: t("toast.service.added", { name }),
          tone: "ok",
        });
      } else if (service !== undefined) {
        await patch.mutateAsync({
          id: service.id,
          patch: {
            name,
            baseUrl,
            components: selection,
            scopeToComponents,
            // Null, not omitted: a cleared field has to travel as an instruction
            // to forget the interval, or the row keeps the one it had.
            // Both, always: the one not in use travels as null so a probe
            // moved between seconds and minutes never keeps the old one.
            intervalMinutes: unit === "minutes" ? interval : null,
            intervalSeconds: unit === "seconds" ? interval : null,
            // Same rule for the group: cleared means "out of the group", which
            // only null can say (roadmap 2.6).
            group: slugify(group) === "" ? null : slugify(group),
            // And null again for the target: cleared means the promise is off,
            // which only null can say.
            slaTarget: slaTarget.trim() === "" ? null : Number(slaTarget),
            outageCostPerHour: outageCost.trim() === "" ? null : Number(outageCost),
            authority:
              authority === "" ? null : (authority as "declared" | "observed"),
          // Null, not omitted, like the rest: an emptied list must travel.
          dependsOn: dependsOn.length === 0 ? null : dependsOn,
            impact: impact.trim() === "" ? null : impact.trim(),
            owner: owner.trim() === "" ? null : owner.trim(),
            tags: tagList.length === 0 ? null : tagList,
            runbook: runbook.trim() === "" ? null : runbook.trim(),
            // Null when nothing differs from the default, which clears it.
            publicPage: settingOf(publicPage),
            ...savedOptions(),
          },
        });
        toast("services", {
          text: t("toast.service.saved", { name }),
          tone: "ok",
        });
      }
      close();
    } catch (error) {
      setMessage({
        text: error instanceof Error ? error.message : String(error),
        tone: "error",
      });
      setSaving(false);
    }
  };

  const adding = mode !== "edit";
  const onSource = adding && step === 1;
  // Nothing downstream of step one works without a base URL — the catalog
  // fills one in, detection answers with one, and a hand-picked adapter needs
  // one typed — so it is the single condition on going on.
  const ready = baseUrl.trim() !== "";

  /**
   * The fields both an add's second step and an edit put on screen.
   *
   * Grouped rather than stacked. Run flat they were eight labels of the same
   * weight in one scroll, and the component picker — which brings its own
   * search box, its own select-all and its own group headings — read as more
   * of the same list rather than as a block with a job. Each block says what
   * it is for, so the eye can skip the two it does not need.
   */
  const details = (
    <>
      <Section title={t("add.section-identity")}>
        <div className="grid grid-cols-2 gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="service-name">{t("field.name")}</Label>
            <Input
              id="service-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              {...fieldProps}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="service-id">{t("field.id")}</Label>
            <Input id="service-id" className="font-mono" value={id} readOnly />
          </div>
        </div>
        {mode !== "add" && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="service-base-url">{t("field.base-url")}</Label>
            <Input
              id="service-base-url"
              className="font-mono"
              value={baseUrl}
              onChange={(event) => setBaseUrl(event.target.value)}
              {...fieldProps}
            />
          </div>
        )}
      </Section>

      <Section title={t("add.section-watching")}>
        {/* Roadmap 2.6. Typed, not picked: the first group has to be
            creatable, and a select with nothing in it cannot create one.
            Slugified on the way out, the way the id is, so "Deploy path"
            is a legal group rather than a rejected write. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-group">{t("field.group")}</Label>
          <Input
            id="service-group"
            list="service-group-options"
            placeholder={t("field.group-placeholder")}
            value={group}
            onChange={(event) => setGroup(event.target.value)}
            {...fieldProps}
          />
          {/* The groups that already exist, offered rather than imposed:
              an operator adding the fifth provider to a stack should not
              have to remember how they spelled it. */}
          <datalist id="service-group-options">
            {existingGroups.map((option) => (
              <option key={option} value={option} />
            ))}
          </datalist>
          <span className="text-xs text-muted-foreground">
            {t("field.group-hint")}
          </span>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-interval">
            {t("field.provider-interval")}
          </Label>
          <div className="flex gap-2">
            <Input
              id="service-interval"
              type="number"
              min={unit === "seconds" ? 10 : 1}
              max={unit === "seconds" ? 3600 : 1440}
              placeholder={t("field.provider-interval-placeholder")}
              value={intervalMinutes}
              onChange={(event) => setIntervalMinutes(event.target.value)}
              {...fieldProps}
            />
            {anyProbe && (
              <Select
                value={intervalUnit}
                onValueChange={(value) => setIntervalUnit(value as IntervalUnit)}
              >
                <SelectTrigger
                  className="w-36 shrink-0"
                  aria-label={t("field.provider-interval-unit")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="minutes">
                    {t("field.provider-interval-minutes")}
                  </SelectItem>
                  <SelectItem value="seconds">
                    {t("field.provider-interval-seconds")}
                  </SelectItem>
                </SelectContent>
              </Select>
            )}
          </div>
          <span className="text-xs text-muted-foreground">
            {t(
              unit === "seconds"
                ? "field.provider-interval-hint-seconds"
                : "field.provider-interval-hint",
            )}
          </span>
        </div>

        {/* Roadmap 4.13. Empty is the normal state: most providers are watched
            without anybody having promised anything, and a default would invent
            a promise and then report against it. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-sla">{t("field.sla-target")}</Label>
          <Input
            id="service-sla"
            type="number"
            min={50}
            max={100}
            step={0.01}
            placeholder={t("field.sla-target-placeholder")}
            value={slaTarget}
            onChange={(event) => setSlaTarget(event.target.value)}
            {...fieldProps}
          />
          <span className="text-xs text-muted-foreground">
            {t("field.sla-target-hint")}
          </span>
        </div>

        {/* Roadmap 6.3. Empty is the normal state, for the same reason as the target above: a default would invent a price and print it beside every incident. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-outage-cost">{t("field.outage-cost")}</Label>
          <Input
            id="service-outage-cost"
            type="number"
            min={0}
            step="any"
            placeholder={t("field.outage-cost-placeholder")}
            value={outageCost}
            onChange={(event) => setOutageCost(event.target.value)}
            {...fieldProps}
          />
          <span className="text-xs text-muted-foreground">
            {t("field.outage-cost-hint")}
          </span>
        </div>

        {/* Roadmap 9.1. IsItDown is an aggregator and a monitor at once, and
            the two disagree about what a provider's status *is*; this is where
            a provider says which of them answers for it. The default is not a
            value but the absence of one, so the adapter's own rule keeps
            applying. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-authority">{t("field.authority")}</Label>
          <Select
            value={authority === "" ? "auto" : authority}
            onValueChange={(value) =>
              setAuthority(value === "auto" ? "" : value)
            }
          >
            <SelectTrigger id="service-authority">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="auto">{t("field.authority-auto")}</SelectItem>
              <SelectItem value="declared">
                {t("field.authority-declared")}
              </SelectItem>
              <SelectItem value="observed">
                {t("field.authority-observed")}
              </SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            {t("field.authority-hint")}
          </span>
        </div>

          {/* Roadmap 2.9. After the record-truth choice it sits beside: both say
              how this provider relates to the others. */}
          <DependsOnField
            value={dependsOn}
            onChange={setDependsOn}
            options={(config?.services ?? []).map((entry) => ({ id: entry.id, name: entry.name }))}
            selfId={id}
          />

        {/* Roadmap 3.7. Both end up in every message about this provider and on
            its page: what an alert at 3 a.m. needs to be a handover note. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-impact">{t("field.impact")}</Label>
          <Input
            id="service-impact"
            maxLength={200}
            placeholder={t("field.impact-placeholder")}
            value={impact}
            onChange={(event) => setImpact(event.target.value)}
            {...fieldProps}
          />
          <span className="text-xs text-muted-foreground">{t("field.impact-hint")}</span>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-owner">{t("field.owner")}</Label>
          <Input
            id="service-owner"
            maxLength={80}
            placeholder={t("field.owner-placeholder")}
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
            {...fieldProps}
          />
        </div>
        {/* Roadmap 5.4. Beside the group, not instead of it: one group, any
            number of tags, each one a target a routing rule can name. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-tags">{t("field.tags")}</Label>
          <Input
            id="service-tags"
            placeholder={t("field.tags-placeholder")}
            value={tags}
            onChange={(event) => setTags(event.target.value)}
            aria-describedby="service-tags-hint"
            {...fieldProps}
          />
          <span id="service-tags-hint" className="text-xs text-muted-foreground">
            {t("field.tags-hint")}
          </span>
        </div>
        {/* Roadmap 5.1. What to do when it is down: the provider's page shows
            it, and every message quotes its first link or line. */}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="service-runbook">{t("field.runbook")}</Label>
          <Textarea
            id="service-runbook"
            rows={4}
            maxLength={4000}
            className="font-mono text-xs"
            placeholder={t("field.runbook-placeholder")}
            value={runbook}
            onChange={(event) => setRunbook(event.target.value)}
            aria-describedby="service-runbook-hint"
            {...fieldProps}
          />
          <span id="service-runbook-hint" className="text-xs text-muted-foreground">
            {t("field.runbook-hint")}
          </span>
        </div>
      </Section>

      <Section
        title={t("components.field")}
        action={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={previewLoading}
            onClick={() => void loadPreview()}
          >
            {t("components.load")}
          </Button>
        }
      >
        {preview === undefined ? (
          <span className="text-xs text-muted-foreground">
            {t("components.hint")}
          </span>
        ) : (
          <ComponentPicker
            available={preview.components}
            supported={preview.supported}
            value={selection}
            onChange={setSelection}
            loading={previewLoading}
            scopeToComponents={scopeToComponents}
            onScopeChange={setScopeToComponents}
          />
        )}
      </Section>
    </>
  );

  const adapterFields = (
    <AdapterOptions
      adapter={activeAdapter}
      options={options}
      setOption={setOption}
      header={header}
      setHeader={setHeader}
      fieldProps={fieldProps}
    />
  );

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? openDialog() : requestClose())}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className={adding ? "sm:max-w-2xl" : undefined}>
        <form
          className="flex min-h-0 flex-1 flex-col gap-4"
          onSubmit={(event) => void save(event)}
          // And Enter in a step-one field does what pressing it there means:
          // goes on. Only from a field — on a catalog tile or a source button
          // Enter is that control's own click, which must keep working.
          onKeyDown={(event) => {
            if (!onSource || event.key !== "Enter") return;
            if (!(event.target instanceof HTMLInputElement)) return;
            event.preventDefault();
            if (ready) goToDetails();
          }}
        >
          <DialogHeader>
            {adding ? (
              <>
                <DialogTitle>{t(mode === "clone" ? "clone.title" : "add.title")}</DialogTitle>
                <DialogDescription>
                  {t(onSource ? "add.subtitle-source" : "add.subtitle-details")}
                </DialogDescription>
                <StepRail step={step} onBack={goToSource} />
              </>
            ) : (
              <>
                <DialogTitle>{name}</DialogTitle>
                <DialogDescription className="font-mono">
                  {`${id} · ${activeAdapter}`}
                </DialogDescription>
              </>
            )}
          </DialogHeader>

          <DialogBody>
            {/* Every height change in here is animated rather than jumped:
                the step swap, the advanced disclosure opening, a message
                arriving. The panel is centred, so a jump moves the whole
                dialog under the pointer. */}
            {/* The panel carries an animated pixel height; as a flex child of
                the scrolling body it would otherwise be shrunk below that
                height, clipping its tail instead of scrolling to it. */}
            <StepPanel className="shrink-0">
              <div className="flex flex-col gap-4">
                {adding ? (
                  <div
                    key={step}
                    className={stepBack ? "anim-step-back" : "anim-step"}
                  >
                    <div className="flex flex-col gap-4">
                      {onSource ? (
                        <SourceStep
                          source={source}
                          onSourceChange={setSource}
                          catalog={catalog?.providers}
                          query={catalogQuery}
                          onQueryChange={setCatalogQuery}
                          onPick={pick}
                          picked={picked}
                          baseUrl={baseUrl}
                          onBaseUrlChange={setBaseUrl}
                          onDetect={() => void runDetect()}
                          detecting={detecting}
                          adapter={adapter}
                          onAdapterChange={(next) => {
                            setAdapter(next);
                            // Choosing an adapter by hand is choosing something
                            // other than the catalog entry, so the grid stops
                            // claiming one is still picked.
                            setPicked(undefined);
                            setPreview(undefined);
                          }}
                          fieldProps={fieldProps}
                        />
                      ) : (
                        <>
                          <ServiceIdentity
                            name={name}
                            adapter={adapter}
                            baseUrl={baseUrl}
                            onChange={goToSource}
                          />
                          {details}
                          {/* Everything only one adapter can use, folded away. For
                              a Statuspage site it is only the credentials a
                              private page needs, and stays shut; for the http
                              probe it is where ten extra fields live instead of in
                              the middle of the form. */}
                          {hasAdapterOptions(activeAdapter) && (
                            <Collapsible
                              className="panel-advanced rounded-md border border-border"
                              open={advanced}
                              onOpenChange={setAdvanced}
                            >
                              <CollapsibleTrigger className="flex w-full items-center justify-between gap-2 rounded-md px-3.5 py-3 text-left">
                                <span className="flex flex-col gap-1">
                                  <span className="text-sm font-medium text-muted-foreground">
                                    {t("add.advanced")}
                                  </span>
                                  <span className="text-xs text-muted-foreground">
                                    {t("add.advanced-hint")}
                                  </span>
                                </span>
                                <ChevronDown
                                  className={
                                    advanced
                                      ? "size-4 rotate-180 text-muted-foreground transition-transform"
                                      : "size-4 text-muted-foreground transition-transform"
                                  }
                                />
                              </CollapsibleTrigger>
                              <CollapsibleContent>
                                <div className="border-t border-border p-3">
                                  {adapterFields}
                                </div>
                              </CollapsibleContent>
                            </Collapsible>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    {details}
                    {/* No disclosure while editing: tuning these is most of why an
                        operator opens an existing service at all. */}
                    {hasAdapterOptions(activeAdapter) && (
                      <Section title={t("add.advanced")}>
                        {adapterFields}
                      </Section>
                    )}
                    <Section title={t("field.public-page")}>
                      <PublicPageFields
                        draft={publicPage}
                        onChange={setPublicPage}
                        enabled={config?.publicPage?.enabled}
                        realName={name}
                        fieldProps={fieldProps}
                      />
                    </Section>
                  </>
                )}
              </div>
            </StepPanel>
          </DialogBody>

          {/* Outside the scrolling body on purpose: an answer rendered at the end
              of a long form is an answer the operator has to go looking for, and
              the button that asks for it sits in the footer. */}
          {message !== undefined && (
            <p
              // Announced when it appears: it is the answer to the button the
              // operator just pressed, and it lands outside their focus.
              role={message.tone === "error" ? "alert" : "status"}
              className={
                message.tone === "error"
                  ? "px-1 pt-3 text-sm text-destructive"
                  : "px-1 pt-3 text-sm text-muted-foreground"
              }
            >
              {message.text}
            </p>
          )}

          {/* Inside the content rather than beside it, so Radix stacks it as a
              nested layer and the outer dialog's focus trap lets it through. */}
          <ConfirmDialog
            open={confirmDiscard}
            onOpenChange={setConfirmDiscard}
            title={t("dialog.discard.title")}
            description={t("dialog.discard.body")}
            confirmLabel={t("action.discard")}
            cancelLabel={t("action.keep-editing")}
            onConfirm={close}
          />

          {/* Above the footer, where the operator is already looking after
              pressing the button; cleared on the next read. */}
          {reads !== undefined && !onSource && (
            <div className="px-1 pt-3" aria-live="polite">
              <ProbeResultView result={reads} />
            </div>
          )}

          <DialogFooter className="sm:justify-between">
            <div className="flex items-center gap-2">
              {mode === "edit" && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={test.isPending}
                  onClick={() => void runConnectionTest()}
                >
                  {t("action.test-connection")}
                </Button>
              )}
              {!onSource && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={reading || baseUrl.trim() === ""}
                  onClick={() => void readNow()}
                >
                  {t(reading ? "adapter.debug.probing" : "adapter.debug.probe")}
                </Button>
              )}
              {adding && (
                <span className="text-xs text-muted-foreground">
                  {t(
                    onSource
                      ? ready
                        ? "add.foot-ready"
                        : "add.foot-pick"
                      : "add.foot-tested",
                  )}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {adding && !onSource && (
                <Button
                  type="button"
                  variant="ghost"
                  className="back-link"
                  onClick={goToSource}
                >
                  {t("action.previous-step")}
                </Button>
              )}
              <Button type="button" variant="ghost" onClick={requestClose}>
                {t("action.cancel")}
              </Button>
              {onSource ? (
                <Button type="button" disabled={!ready} onClick={goToDetails}>
                  {t("action.continue")}
                </Button>
              ) : (
                <Button type="submit" disabled={saving}>
                  {adding ? t("action.add") : t("action.save")}
                </Button>
              )}
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One named block of the form. The dialog's second step is four of these, and
 * the naming is the point: an operator who only came to change the poll
 * interval should be able to find it without reading the component picker.
 */
function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3 rounded-md border border-border p-3.5">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <span className="text-sm font-medium text-muted-foreground">
          {title}
        </span>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Two steps, and which one you are on — the whole of the wizard's chrome. */
function StepRail({ step, onBack }: { step: 1 | 2; onBack: () => void }) {
  const { t } = useTranslation();

  return (
    <Stepper
      className="pt-1"
      currentStep={step}
      // Backwards only: step two is reached by answering step one, never by
      // clicking its circle, which would skip the form it is built out of.
      onStepClick={step === 2 ? onBack : undefined}
      steps={[
        { label: t("add.step-source") },
        { label: t("add.step-details") },
      ]}
    />
  );
}

/**
 * The tags field as the list it stores (roadmap 5.4): split on commas or
 * spaces, each one slugified the way a group is, duplicates dropped.
 */
export function parseTags(value: string): string[] {
  return [...new Set(value.split(/[,\s]+/).map(slugify).filter((tag) => tag !== ""))];
}
