import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { z } from "zod";

const stored = z
  .object({ login: z.string(), password: z.string(), revision: z.number().int().positive() })
  .nullable();

export function CardAccess({
  project,
  readOnly,
  node,
  assignment,
  onConfirm,
  close,
}: {
  project: string;
  readOnly?: boolean;
  node: string;
  assignment?: { id: string; confirmed_at: string | null };
  onConfirm: (id: string) => Promise<void>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [revision, setRevision] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await supabase
          .rpc("dev_read_card_access", { target_project: project, target_node: node })
          .abortSignal(controller.signal);
        if (controller.signal.aborted) return;
        if (response.error) throw response.error;
        const record = stored.parse(response.data);
        setLogin(record?.login ?? "");
        setPassword(record?.password ?? "");
        setRevision(record?.revision ?? 0);
      } catch {
        if (!controller.signal.aborted)
          setError(
            "Não foi possível abrir o acesso. Confira se o cartão foi salvo e tente novamente.",
          );
      }
    })();
    return () => controller.abort();
  }, [project, node]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="card-access-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!saving) close();
      }}
      className="fixed inset-0 m-auto w-[min(24rem,94vw)] rounded-xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/35"
    >
      <h2 id="card-access-title" className="text-lg font-semibold">
        Login e senha
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Acesso compartilhado com a equipe desta aba Dev.
      </p>
      <form
        autoComplete="off"
        className="mt-4 space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (readOnly || revision === null || saving) return;
          setSaving(true);
          setError("");
          try {
            const { error } = await supabase.rpc("dev_save_card_access", {
              target_project: project,
              target_node: node,
              expected_revision: revision,
              login_name: login,
              login_password: password,
            });
            if (error) throw error;
            close();
          } catch {
            setError("Falha ao salvar. Se outra pessoa editou o acesso, feche e abra novamente.");
          } finally {
            setSaving(false);
          }
        }}
      >
        {revision === null ? (
          !error && <p role="status">Carregando…</p>
        ) : (
          <>
            <label className="block text-sm">
              Login
              <Input
                autoComplete="off"
                readOnly={readOnly}
                required
                maxLength={500}
                value={login}
                onChange={(e) => setLogin(e.target.value)}
              />
            </label>
            <label className="block text-sm">
              Senha
              <Input
                type={visible ? "text" : "password"}
                autoComplete="new-password"
                readOnly={readOnly}
                required
                maxLength={4096}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button
              type="button"
              aria-pressed={visible}
              className="text-sm underline"
              onClick={() => setVisible(!visible)}
            >
              {visible ? "Ocultar senha" : "Mostrar senha"}
            </button>
          </>
        )}
        {!readOnly &&
          Boolean(revision) &&
          assignment &&
          (assignment.confirmed_at ? (
            <p role="status" className="text-sm text-emerald-700">
              ✓ Você confirmou o acesso.
            </p>
          ) : (
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                setError("");
                try {
                  await onConfirm(assignment.id);
                } catch {
                  setError("Não foi possível confirmar o acesso. Tente novamente.");
                } finally {
                  setSaving(false);
                }
              }}
            >
              Confirmar acesso
            </Button>
          ))}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" type="button" disabled={saving} onClick={close}>
            Fechar
          </Button>
          {!readOnly && (
            <Button disabled={revision === null || saving || !login.trim() || !password}>
              {saving ? "Salvando…" : "Salvar acesso"}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}
