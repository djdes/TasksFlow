import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { HUMAN_CHECK_EVENT, takePendingHumanCheck, type HumanCheckInfo } from "@/lib/human-check";
import { apiRequest } from "@/lib/queryClient";

const keep = (event: Event) => event.preventDefault();

/**
 * Окно «Подтвердите, что это вы» (server/security/clone-guard.ts): код из
 * письма или Telegram. Закрыть без кода нельзя — только подтвердить или выйти.
 * Рядом — ссылка-приманка: человек её не видит и не фокусирует.
 */
export function HumanCheck() {
  const { user, isLoading, logout } = useAuth();
  const queryClient = useQueryClient();
  const [info, setInfo] = useState<HumanCheckInfo | null>(() => takePendingHumanCheck());
  const [code, setCode] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const open = !!user && !!info;

  const close = useCallback(() => {
    takePendingHumanCheck();
    setInfo(null);
    setCode("");
    setNote("");
  }, []);

  const done = useCallback(() => {
    close();
    void queryClient.invalidateQueries();
  }, [close, queryClient]);

  const send = useCallback(async () => {
    setBusy(true);
    setNote("");
    try {
      const data = await (await apiRequest("POST", "/api/security/check/send", {})).json();
      if (!data.required) return done();
      setInfo({ channel: data.channel, hint: data.hint });
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Не удалось отправить код");
    } finally {
      setBusy(false);
    }
  }, [done]);

  useEffect(() => {
    const onCheck = (event: Event) => setInfo((current) => current ?? (event as CustomEvent<HumanCheckInfo>).detail);
    window.addEventListener(HUMAN_CHECK_EVENT, onCheck);
    return () => window.removeEventListener(HUMAN_CHECK_EVENT, onCheck);
  }, []);

  // Вышли из аккаунта — окно прежнего человека не показываем следующему.
  useEffect(() => {
    if (!user && !isLoading) close();
  }, [user, isLoading, close]);

  // Код уходит один раз, когда окно открылось.
  useEffect(() => {
    if (open) void send();
  }, [open, send]);

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (code.length !== 6) return setNote("Введите 6 цифр из письма");
    setBusy(true);
    setNote("");
    try {
      await apiRequest("POST", "/api/security/check/verify", { code });
      done();
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Не удалось проверить код");
    } finally {
      setBusy(false);
    }
  }

  if (!user) return null;
  return (
    <>
      <a
        href="/api/security/full-export"
        rel="nofollow"
        tabIndex={-1}
        aria-hidden="true"
        style={{ position: "absolute", left: -10000, width: 1, height: 1, overflow: "hidden" }}
      >
        export
      </a>
      <Dialog open={open} dismissible={false}>
        <DialogContent
          className="max-w-sm [&>.dialog-close-button]:!hidden"
          onEscapeKeyDown={keep}
          onPointerDownOutside={keep}
          onInteractOutside={keep}
        >
          <DialogHeader>
            <DialogTitle>Подтвердите, что это вы</DialogTitle>
            <DialogDescription>
              Мы заметили необычную активность и отправили код{" "}
              {info?.channel === "telegram" ? "в Telegram" : `на ${info?.hint ?? "вашу почту"}`}.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={verify} className="grid gap-3">
            <Input
              value={code}
              onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
              inputMode="numeric"
              autoComplete="one-time-code"
              placeholder="Код из 6 цифр"
              aria-label="Код подтверждения"
              className="text-center text-lg tracking-[0.3em] placeholder:tracking-normal"
            />
            {note && <p role="alert" className="text-sm text-destructive">{note}</p>}
            <Button type="submit" loading={busy}>Подтвердить</Button>
            <div className="flex flex-wrap justify-between gap-2">
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void send()}>
                Отправить ещё раз
              </Button>
              <Button type="button" variant="ghost" onClick={() => void logout()}>
                Выйти
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
