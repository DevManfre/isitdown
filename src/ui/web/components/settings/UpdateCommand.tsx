import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button.tsx";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select.tsx";
import { copyText } from "@/lib/clipboard.ts";
import type { InstallMethod } from "@/lib/types.ts";
import { likelyMethod, UPDATE_METHODS, updateCommand, type UpdateMethod } from "@/lib/updateCommand.ts";

const COPIED_MS = 2_000;

/**
 * The command that updates this instance, to copy — roadmap 10.14. It runs
 * nothing: updating from here would take the Docker socket, which is root on
 * the host (docs/security.md §11.5).
 */
export function UpdateCommand({ version, installMethod }: { version: string; installMethod: InstallMethod | undefined }) {
  const { t } = useTranslation();
  const [method, setMethod] = useState<UpdateMethod>(() => likelyMethod(installMethod));
  const [copy, setCopy] = useState<"idle" | "copied" | "refused">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const command = updateCommand(method, version);

  const onCopy = async (): Promise<void> => {
    clearTimeout(timer.current);
    if (!(await copyText(command))) {
      setCopy("refused");
      return;
    }
    setCopy("copied");
    timer.current = setTimeout(() => setCopy("idle"), COPIED_MS);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-base font-medium">{t("update-command.title")}</h3>
        <div className="flex items-center gap-2">
          <label htmlFor="update-method" className="text-sm text-muted-foreground">
            {t("update-command.method")}
          </label>
          <Select
            value={method}
            onValueChange={(value) => {
              setMethod(value as UpdateMethod);
              setCopy("idle");
            }}
          >
            <SelectTrigger id="update-method" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {UPDATE_METHODS.map((id) => (
                <SelectItem key={id} value={id}>
                  {t(`update-command.method.${id}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <code className="min-w-0 flex-1 basis-64 rounded-md bg-muted px-4 py-3 font-mono text-sm break-words whitespace-pre-wrap">
          {command}
        </code>
        <Button type="button" variant="outline" onClick={() => void onCopy()}>
          {copy === "copied" ? t("push.copied") : t("push.copy")}
        </Button>
      </div>
      <p role="status" className="text-sm empty:hidden">
        {copy === "refused" ? t("paste.no-clipboard") : null}
      </p>
      <p className="text-sm text-muted-foreground">{t(`update-command.hint.${method}`)}</p>
    </div>
  );
}
