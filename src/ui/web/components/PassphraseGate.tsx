import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Trans, useTranslation } from "react-i18next";
import { BrandMark } from "@/components/BrandMark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Label } from "@/components/ui/label.tsx";
import { ApiError, getSession, login, logout } from "@/lib/api.ts";
import { announceLocked, onLocked } from "@/lib/session.ts";

/** Whether this dashboard has a passphrase; the rail and the palette offer "Lock" only then. */
const PassphraseContext = createContext(false);

export function usePassphraseOn(): boolean {
  return useContext(PassphraseContext);
}

/** Ends this browser's session and brings the login screen back, whether or not the server answered. */
export function lockDashboard(): Promise<void> {
  return logout()
    .catch(() => undefined)
    .then(() => announceLocked());
}

/**
 * Roadmap 9.2: the dashboard behind its passphrase. Asks `/auth/session` once;
 * with no passphrase set (or the server unreachable, which the shell's own
 * banner reports) it renders the dashboard as before. Locked, it renders the
 * login screen instead of the dashboard — not over it — so nothing behind it
 * keeps polling, and the live stream connects only once unlocked.
 *
 * A request refused later (cookie expired, passphrase changed, locked from
 * the rail) brings the screen back through `onLocked`, and the query cache is
 * dropped both ways: what one session read must not paint the next.
 */
export function PassphraseGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const [state, setState] = useState<"checking" | "open" | "locked">("checking");
  const [required, setRequired] = useState(false);

  useEffect(() => {
    let live = true;
    getSession()
      .then((session) => {
        if (!live) return;
        setRequired(session.required);
        setState(session.required && !session.authenticated ? "locked" : "open");
      })
      .catch(() => {
        if (live) setState("open");
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(
    () =>
      onLocked(() => {
        client.clear();
        setRequired(true);
        setState("locked");
      }),
    [client],
  );

  if (state === "checking") return <div className="min-h-svh bg-background" aria-busy="true" />;
  if (state === "locked") {
    return (
      <LoginScreen
        onUnlocked={() => {
          client.clear();
          setState("open");
        }}
      />
    );
  }
  return <PassphraseContext.Provider value={required}>{children}</PassphraseContext.Provider>;
}

/** Seconds the server asks a guesser to wait; the button stays off for as long. */
const LIMITED_FOR_MS = 60_000;

type Problem = "wrong" | "limited" | "failed" | null;

export function LoginScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const { t } = useTranslation();
  const inputId = useId();
  const messageId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState("");
  const [shown, setShown] = useState(false);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<Problem>(null);

  useEffect(() => {
    if (problem !== "limited") return;
    const timer = window.setTimeout(() => setProblem(null), LIMITED_FOR_MS);
    return () => window.clearTimeout(timer);
  }, [problem]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value === "" || pending || problem === "limited") return;
    setPending(true);
    login(value)
      .then(() => onUnlocked())
      .catch((error: unknown) => {
        const status = error instanceof ApiError ? error.status : 0;
        setProblem(status === 401 ? "wrong" : status === 429 ? "limited" : "failed");
        setPending(false);
        input.current?.select();
      });
  };

  const message =
    problem === "wrong"
      ? t("passphrase.wrong")
      : problem === "limited"
        ? t("passphrase.limited")
        : problem === "failed"
          ? t("passphrase.failed")
          : null;

  return (
    <main className="flex min-h-svh items-center justify-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-sm">
        <form onSubmit={submit} noValidate className="flex flex-col gap-6">
          <CardHeader className="gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <BrandMark className="size-5" />
              {/* i18n-ignore — the product's name */}
              <span>IsItDown</span>
            </div>
            <CardTitle>
              <h1 className="text-xl font-semibold">{t("passphrase.title")}</h1>
            </CardTitle>
            <CardDescription className="text-sm">{t("passphrase.lead")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <Label htmlFor={inputId}>{t("passphrase.label")}</Label>
              <div className="relative">
                <Input
                  id={inputId}
                  ref={input}
                  type={shown ? "text" : "password"}
                  autoComplete="current-password"
                  autoFocus
                  className="pr-16"
                  value={value}
                  aria-invalid={problem === "wrong"}
                  aria-describedby={messageId}
                  onChange={(event) => {
                    setValue(event.target.value);
                    if (problem === "wrong" || problem === "failed") setProblem(null);
                  }}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                  aria-pressed={shown}
                  onClick={() => setShown((now) => !now)}
                >
                  {shown ? t("passphrase.hide") : t("passphrase.show")}
                </Button>
              </div>
              <p
                id={messageId}
                // One region that is always there, so a message appearing in it is announced.
                aria-live="assertive"
                className={problem === "wrong" || problem === "failed" ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
              >
                {message ?? (
                  <Trans
                    i18nKey="passphrase.hint"
                    values={{ name: "DASHBOARD_PASSPHRASE" }}
                    components={[<code className="font-mono" />]}
                  />
                )}
              </p>
            </div>
            <Button type="submit" disabled={value === "" || pending || problem === "limited"}>
              {pending ? t("passphrase.checking") : t("passphrase.unlock")}
            </Button>
          </CardContent>
        </form>
      </Card>
    </main>
  );
}
