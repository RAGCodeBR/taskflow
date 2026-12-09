import { useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";

type Member = { user_id: string; display_name: string };
type Task = Tables<"dev_roadmap_tasks"> & { dev_roadmap_projects: { name: string } };
type Props = {
  workspace: string;
  userId: string;
  readOnly?: boolean;
  card?: { project: string; node: string };
  onBusy?: (busy: boolean) => void;
};

export function DevTasks({ workspace, userId, card, onBusy, readOnly }: Props) {
  const cache = useQueryClient();
  const [person, setPerson] = useState(userId);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const working = useRef(false);
  // A retry after a lost response must refer to the same task.
  const draft = useRef<{ key: string; id: string } | null>(null);
  const base = ["dev_roadmaps", userId, workspace];
  const team = useQuery<Member[]>({
    queryKey: [...base, "team"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("dev_roadmap_team", {
        target_workspace: workspace,
      });
      if (error) throw error;
      return data;
    },
  });
  const list = useQuery({
    queryKey: [...base, "tasks", card?.project, card?.node, card ? null : person],
    refetchInterval: 30_000,
    queryFn: async () => {
      const tasks: Task[] = [];
      for (let offset = 0; ; offset += 200) {
        let query = supabase
          .from("dev_roadmap_tasks")
          .select("*,dev_roadmap_projects!inner(name,workspace_id)")
          .eq("dev_roadmap_projects.workspace_id", workspace);
        if (card) query = query.eq("project_id", card.project).eq("node_id", card.node);
        else query = query.eq("assigned_to", person);
        const { data, error } = await query
          .order("done")
          .order("created_at", { ascending: false })
          .order("id")
          .range(offset, offset + 199);
        if (error) throw error;
        tasks.push(...data);
        if (data.length < 200) return tasks;
      }
    },
  });
  function lock(value: boolean) {
    working.current = value;
    setBusy(value);
    onBusy?.(value);
  }
  const refresh = () => cache.invalidateQueries({ queryKey: [...base, "tasks"] });
  async function create(event: FormEvent) {
    event.preventDefault();
    const name = title.trim();
    if (readOnly || !card || !name || !assignee || working.current) return;
    lock(true);
    setMessage("");
    const key = JSON.stringify([card.project, card.node, name, assignee]);
    if (draft.current?.key !== key) draft.current = { key, id: crypto.randomUUID() };
    try {
      const record = {
        id: draft.current.id,
        project_id: card.project,
        node_id: card.node,
        title: name,
        assigned_to: assignee,
      };
      const { error } = await supabase.from("dev_roadmap_tasks").insert(record);
      if (error) {
        if (error.code !== "23505") throw error;
        const existing = await supabase
          .from("dev_roadmap_tasks")
          .select("id")
          .match(record)
          .maybeSingle();
        if (!existing.data) throw error;
      }
      draft.current = null;
      setTitle("");
      setMessage("Tarefa delegada.");
      await refresh();
    } catch {
      setMessage("Não foi possível confirmar a tarefa. Confira o acesso e tente novamente.");
    } finally {
      lock(false);
    }
  }
  async function toggle(task: Task) {
    if (readOnly || working.current) return;
    lock(true);
    setMessage("");
    try {
      const { data, error } = await supabase
        .from("dev_roadmap_tasks")
        .update({ done: !task.done })
        .eq("id", task.id)
        .select("id")
        .single();
      if (error || !data) throw error;
      await refresh();
    } catch {
      setMessage("Não foi possível atualizar a tarefa. Tente novamente.");
    } finally {
      lock(false);
    }
  }
  return (
    <div className="space-y-4">
      {team.isError && (
        <Button variant="outline" onClick={() => void team.refetch()}>
          Tentar carregar a equipe
        </Button>
      )}
      {card && readOnly ? null : card ? (
        <form className="space-y-3" onSubmit={create}>
          <label className="block space-y-1 text-sm">
            <span>Tarefa</span>
            <Input
              value={title}
              required
              maxLength={500}
              placeholder="O que precisa ser feito?"
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span>Responsável</span>
            <select
              className="h-10 w-full rounded-md border bg-background px-3"
              value={assignee}
              required
              onChange={(e) => setAssignee(e.target.value)}
            >
              <option value="">Selecione uma pessoa</option>
              {team.data?.map((p) => (
                <option key={p.user_id} value={p.user_id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy || !title.trim() || !assignee} type="submit">
            Delegar tarefa
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Tarefas por responsável">
          {[
            { user_id: userId, display_name: "Minhas tarefas" },
            ...(team.data ?? []).filter((p) => p.user_id !== userId),
          ].map((p) => (
            <Button
              key={p.user_id}
              size="sm"
              aria-pressed={person === p.user_id}
              variant={person === p.user_id ? "default" : "outline"}
              onClick={() => setPerson(p.user_id)}
            >
              {p.display_name}
            </Button>
          ))}
        </div>
      )}
      {list.isPending ? (
        <p role="status">Carregando tarefas…</p>
      ) : list.isError ? (
        <Button variant="outline" onClick={() => void list.refetch()}>
          Tentar carregar tarefas
        </Button>
      ) : !list.data.length ? (
        <p className="text-sm text-muted-foreground">
          {card ? "Nenhuma tarefa delegada neste balão." : "Nenhuma tarefa para esta pessoa."}
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {list.data.map((t) => (
            <li key={t.id} className="flex items-start gap-3 p-3">
              <input
                type="checkbox"
                checked={t.done}
                disabled={busy || readOnly}
                aria-label={(t.done ? "Reabrir " : "Concluir ") + t.title}
                onChange={() => void toggle(t)}
                className="mt-1 size-4"
              />
              <div className="min-w-0">
                <p
                  className={
                    t.done
                      ? "break-words text-muted-foreground line-through"
                      : "break-words font-medium"
                  }
                >
                  {t.title}
                </p>
                {card ? (
                  <small>
                    {team.data?.find((p) => p.user_id === t.assigned_to)?.display_name ??
                      "Membro da equipe"}
                  </small>
                ) : (
                  <Link
                    className="text-sm text-primary underline"
                    to="/dev"
                    search={{ projeto: t.project_id, cartao: t.node_id ?? undefined }}
                  >
                    {t.dev_roadmap_projects.name} · {t.node_id ? "Abrir balão" : "Abrir projeto"}
                  </Link>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
