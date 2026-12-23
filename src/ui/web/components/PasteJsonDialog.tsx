import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Textarea } from "@/components/ui/textarea.tsx";
import { ConfirmDialog } from "@/components/ConfirmDialog.tsx";

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * JSON copied from another install, checked as it is typed, previewed, then
 * applied — roadmap 14.11, for a dashboard's layout and for the routing rules.
 * What was there before is the caller's to keep: both offer it back afterwards.
 * Mounted only while open, so it always starts empty.
 */
export function PasteJsonDialog<T>({
  title,
  description,
  label,
  confirmLabel,
  parse,
  preview,
  onApply,
  onClose,
}: {
  title: string;
  description: string;
  label: string;
  confirmLabel: string;
  parse: (text: string) => Parsed<T>;
  preview: (value: T) => ReactNode;
  /** Rejects with the server's reason, shown here with the text still in place. */
  onApply: (value: T) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const [text, setText] = useState("");
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [discarding, setDiscarding] = useState(false);

  const parsed = text.trim() === "" ? undefined : parse(text);
  const error = parsed?.ok === false ? parsed.error : refused;

  const leave = (): void => (text.trim() === "" ? onClose() : setDiscarding(true));
  const apply = async (): Promise<void> => {
    if (parsed?.ok !== true) return;
    setPending(true);
    try {
      await onApply(parsed.value);
    } catch (cause) {
      setRefused(cause instanceof Error ? cause.message : String(cause));
      setPending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && leave()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={id}>{label}</Label>
              <Textarea
                id={id}
                value={text}
                spellCheck={false}
                className="field-sizing-fixed h-44 resize-none font-mono text-xs md:text-xs"
                aria-invalid={error !== undefined}
                aria-describedby={error === undefined ? undefined : `${id}-error`}
                onChange={(event) => {
                  setText(event.target.value);
                  setRefused(undefined);
                }}
              />
            </div>
            {error !== undefined && (
              <div id={`${id}-error`} role="alert" className="flex flex-col gap-1 rounded-md border border-destructive px-3.5 py-3 text-sm">
                <span>{t("paste.nothing-changed")}</span>
                <span className="text-xs break-words text-destructive">{error}</span>
              </div>
            )}
            {parsed?.ok === true && preview(parsed.value)}
          </div>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={leave}>
            {t("action.cancel")}
          </Button>
          <Button type="button" disabled={parsed?.ok !== true || pending} onClick={() => void apply()}>
            {confirmLabel}
          </Button>
        </DialogFooter>
        <ConfirmDialog
          open={discarding}
          onOpenChange={setDiscarding}
          title={t("dialog.discard.title")}
          description={t("dialog.discard.body")}
          confirmLabel={t("action.discard")}
          cancelLabel={t("action.keep-editing")}
          onConfirm={onClose}
        />
      </DialogContent>
    </Dialog>
  );
}
