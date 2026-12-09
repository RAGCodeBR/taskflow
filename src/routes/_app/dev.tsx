import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Folder, FolderOpen, LoaderCircle, Plus } from "lucide-react";
import { lazy, Suspense, useCallback, useRef, useState, type FormEvent } from "react";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDevRoadmapAccess } from "@/hooks/use-dev-roadmap-access";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { DevTasks } from "@/components/dev-roadmap/DevTasks";
import { RoadmapColorFields } from "@/components/dev-roadmap/RoadmapColorFields";
import { emptyRoadmap, neutralRoadmapColors, roadmapSchema, type Roadmap } from "@/lib/dev-roadmap";

type DevSearch = {
  aba?: "tarefas";
  projeto?: string;
  cartao?: string;
  item?: string;
  mencao?: string;
};
const targetId = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{1,100}$/)
  .catch("");
const Canvas = lazy(() =>
  import("@/components/dev-roadmap/RoadmapCanvas").then((m) => ({ default: m.RoadmapCanvas })),
);
export const Route = createFileRoute("/_app/dev")({
  validateSearch: (input: Record<string, unknown>): DevSearch => ({
    aba: input.aba === "tarefas" ? "tarefas" : undefined,
    cartao: targetId.parse(input.cartao) || undefined,
    item: targetId.parse(input.item) || undefined,
    mencao: z.string().uuid().catch("").parse(input.mencao) || undefined,
    projeto: z.string().uuid().catch("").parse(input.projeto) || undefined,
  }),
  component: DevPage,
});

function DevPage() {
  const { activeWorkspace, user } = useAuth();
  const { allowed, checking, error, retry } = useDevRoadmapAccess();
  if (checking)
    return (
      <p className="p-6" role="status">
        Verificando acesso…
      </p>
    );
  if (error)
    return (
      <div className="space-y-2 p-6" role="alert">
        <p>Não foi possível verificar seu acesso.</p>
        <Button variant="outline" onClick={() => void retry()}>
          Tentar novamente
        </Button>
      </div>
    );
  if (!allowed || !activeWorkspace || !user) {
    return (
      <p role="alert" className="p-6">
        Você não tem acesso aos projetos de desenvolvimento neste ambiente.
      </p>
    );
  }
  return (
    <Projects key={user.id + activeWorkspace.id} userId={user.id} workspace={activeWorkspace.id} />
  );
}

async function localRoadmapRequest(id: string, options?: RequestInit) {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Entre no TaskFlow para acessar o rascunho local.");
  const response = await fetch("/api/local-roadmaps/" + id, {
    ...options,
    cache: "no-store",
    headers: { ...options?.headers, Authorization: "Bearer " + data.session.access_token },
  });
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? "O rascunho mudou em outra aba. Reabra o projeto."
        : "Falha ao acessar o rascunho neste Mac.",
    );
  return response;
}

function Projects({ userId, workspace }: { userId: string; workspace: string }) {
  const { projeto, aba } = Route.useSearch();
  const showTasks = !projeto && aba === "tarefas";
  const navigate = useNavigate({ from: "/dev" });
  const cache = useQueryClient();
  const listKey = ["dev_roadmaps", userId, workspace];
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState("");
  const [colors, setColors] = useState(neutralRoadmapColors);
  const [error, setError] = useState("");
  const list = useQuery({
    queryKey: [...listKey, "list"],
    enabled: !projeto && !showTasks,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("dev_roadmap_projects")
        .select("id,name,updated_at")
        .eq("workspace_id", workspace)
        .order("name");
      if (error) throw error;
      return (data ?? []) as Pick<Tables<"dev_roadmap_projects">, "id" | "name" | "updated_at">[];
    },
  });
  const project = useQuery({
    queryKey: [...listKey, "project", projeto],
    enabled: !!projeto,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("dev_roadmap_projects")
        .select("id,name,roadmap,revision")
        .eq("workspace_id", workspace)
        .eq("id", projeto!)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      if (import.meta.env.DEV && ["127.0.0.1", "localhost"].includes(window.location.hostname)) {
        const local = await localRoadmapRequest(data.id);
        if (local.status !== 204) {
          const tag = local.headers.get("ETag");
          if (!tag) throw new Error("Rascunho local indisponível.");
          return { ...data, roadmap: roadmapSchema.parse(await local.json()), localTag: tag };
        }
      }
      return { ...data, roadmap: roadmapSchema.parse(data.roadmap), localTag: undefined };
    },
  });
  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setError("");
    try {
      const title = name.trim();
      const { data, error } = await supabase
        .from("dev_roadmap_projects")
        .insert({ workspace_id: workspace, name: title, roadmap: emptyRoadmap(title, colors) })
        .select("id")
        .single();
      if (error) {
        setError(
          error.code === "23505"
            ? "Já existe um projeto com esse nome."
            : "Não foi possível criar o projeto. Tente novamente.",
        );
        return;
      }
      setCreating(false);
      setName("");
      setColors(neutralRoadmapColors);
      void cache.invalidateQueries({ queryKey: [...listKey, "list"] });
      await navigate({ search: { projeto: data.id } });
    } catch {
      setError("Conexão indisponível. Tente novamente.");
    } finally {
      setSaving(false);
    }
  };
  const query = projeto ? project : list;
  const day = new Intl.DateTimeFormat("pt-BR", { dateStyle: "medium" });
  return (
    <section
      className={projeto ? "w-full" : "mx-auto w-full max-w-screen-2xl space-y-4 p-4 md:p-6"}
    >
      {!projeto && (
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight">Dev</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Roadmaps de desenvolvimento por projeto.
            </p>
          </div>
          {!showTasks && (
            <Dialog
              open={creating}
              onOpenChange={(v) => {
                if (!saving) {
                  setCreating(v);
                  if (!v) {
                    setName("");
                    setColors(neutralRoadmapColors);
                  }
                  setError("");
                }
              }}
            >
              <DialogTrigger asChild>
                <Button>
                  <Plus size={16} />
                  Novo projeto
                </Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Novo projeto</DialogTitle>
                </DialogHeader>
                <form onSubmit={create} className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="dev-project-name">Nome do projeto</Label>
                    <Input
                      id="dev-project-name"
                      required
                      maxLength={120}
                      autoFocus
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                  <RoadmapColorFields colors={colors} onChange={setColors} />
                  {error && (
                    <p role="alert" className="text-sm text-destructive">
                      {error}
                    </p>
                  )}
                  <Button type="submit" disabled={saving || !name.trim()}>
                    {saving ? "Criando…" : "Criar projeto"}
                  </Button>
                </form>
              </DialogContent>
            </Dialog>
          )}
        </header>
      )}
      {!projeto && (
        <nav className="flex gap-2" aria-label="Visualização do Dev">
          <Button asChild variant={showTasks ? "outline" : "default"} size="sm">
            <Link to="/dev" search={{}} aria-current={!showTasks ? "page" : undefined}>
              Projetos
            </Link>
          </Button>
          <Button asChild variant={showTasks ? "default" : "outline"} size="sm">
            <Link
              to="/dev"
              search={{ aba: "tarefas" }}
              aria-current={showTasks ? "page" : undefined}
            >
              Tarefas
            </Link>
          </Button>
        </nav>
      )}
      {showTasks ? (
        <DevTasks workspace={workspace} userId={userId} />
      ) : query.isPending ? (
        <p role="status" className="flex items-center gap-2 p-4 text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          Carregando…
        </p>
      ) : query.isError ? (
        <div role="alert" className="space-y-2 rounded-xl border p-5">
          <p>Não foi possível carregar os projetos.</p>
          <Button variant="outline" onClick={() => void query.refetch()}>
            Tentar novamente
          </Button>
          {projeto && (
            <Link to="/dev" search={{ projeto: undefined }} className="ml-3 underline">
              Voltar para projetos
            </Link>
          )}
        </div>
      ) : projeto ? (
        project.data ? (
          <ProjectEditor
            key={project.data.id + (project.data.localTag ? ":local" : "")}
            workspace={workspace}
            userId={userId}
            project={project.data}
          />
        ) : (
          <div className="space-y-2 p-4">
            <p>Projeto indisponível neste ambiente.</p>
            <Link to="/dev" search={{ projeto: undefined }} className="underline">
              Voltar para projetos
            </Link>
          </div>
        )
      ) : list.data?.length ? (
        <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.data.map((p) => (
            <li key={p.id}>
              <Link
                to="/dev"
                search={{ projeto: p.id }}
                className="flex items-center gap-4 rounded-xl border bg-card p-5 text-card-foreground shadow-sm transition hover:border-primary/50 focus-visible:outline-primary"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                  <Folder size={22} />
                </span>
                <div className="min-w-0 grow">
                  <h2 className="truncate font-semibold">{p.name}</h2>
                  <p className="text-xs text-muted-foreground">
                    Atualizado em {day.format(new Date(p.updated_at))}
                  </p>
                </div>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <div className="rounded-xl border border-dashed p-8 text-center text-muted-foreground">
          <FolderOpen className="mx-auto mb-2 size-6" />
          Nenhum projeto neste ambiente.
        </div>
      )}
    </section>
  );
}

function ProjectEditor({
  workspace,
  userId,
  project,
}: {
  workspace: string;
  userId: string;
  project: { id: string; name: string; roadmap: Roadmap; revision: number; localTag?: string };
}) {
  const { cartao, item, mencao } = Route.useSearch();
  const team = useQuery({
    queryKey: ["dev_roadmaps", userId, workspace, "team"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("dev_roadmap_team", {
        target_workspace: workspace,
      });
      if (error) throw error;
      return data;
    },
  });
  const assignmentKey = ["dev_roadmaps", userId, workspace, "assignments", project.id];
  const assignments = useQuery({
    queryKey: assignmentKey,
    refetchInterval: 30_000,
    queryFn: async () => {
      const rows = [];
      for (let from = 0; ; from += 500) {
        const { data, error } = await supabase
          .from("dev_roadmap_assignments")
          .select("id,node_id,check_id,user_id,confirmed_at")
          .eq("project_id", project.id)
          .order("id")
          .range(from, from + 499);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 500) return rows;
      }
    },
  });
  const localTag = useRef(project.localTag);
  const revision = useRef(project.revision);
  const cache = useQueryClient();
  const save = useCallback(
    async (roadmap: Roadmap) => {
      if (localTag.current) {
        const response = await localRoadmapRequest(project.id, {
          method: "PUT",
          headers: { "If-Match": localTag.current, "Content-Type": "application/json" },
          body: JSON.stringify(roadmap),
        });
        const tag = response.headers.get("ETag");
        if (!tag) throw new Error("Salvamento local não confirmado.");
        localTag.current = tag;
        return;
      }
      const { data, error, status } = await supabase
        .from("dev_roadmap_projects")
        .update({ roadmap: { ...roadmap, teamVersion: 1 } })
        .eq("workspace_id", workspace)
        .eq("id", project.id)
        .eq("revision", revision.current)
        .select("revision")
        .maybeSingle();
      if (status === 413 || error?.code === "23514")
        throw new Error(
          "O roadmap ultrapassou o limite de tamanho. Reduza ou remova alguns prints e salve novamente.",
        );
      if (error) throw new Error("Falha ao salvar o roadmap. Confira a conexão e tente novamente.");
      if (!data)
        throw new Error(
          "O projeto mudou ou seu acesso foi alterado. Reabra o projeto para carregar a versão atual.",
        );
      revision.current = data.revision;
      void cache.invalidateQueries({
        queryKey: ["dev_roadmaps", userId, workspace, "assignments", project.id],
      });
      void cache.invalidateQueries({ queryKey: ["dev_roadmaps", userId, workspace, "inbox"] });
      void cache.invalidateQueries({ queryKey: ["dev_roadmaps", userId, workspace, "list"] });
    },
    [cache, project.id, userId, workspace],
  );
  const acknowledge = useCallback(
    async (id: string, confirm: boolean) => {
      const { data, error } = await supabase.rpc("dev_roadmap_ack", {
        assignment_id: id,
        confirm_work: confirm,
      });
      if (error || !data)
        throw new Error("Não foi possível registrar. Confira a conexão e tente novamente.");
      await Promise.all(
        ["assignments", "inbox"].map((part) =>
          cache.invalidateQueries({ queryKey: ["dev_roadmaps", userId, workspace, part] }),
        ),
      );
    },
    [cache, userId, workspace],
  );
  return (
    <Suspense fallback={<p role="status">Abrindo mapa…</p>}>
      <Canvas
        projectId={project.id}
        workspace={workspace}
        name={project.name}
        localDraft={Boolean(project.localTag)}
        initial={project.roadmap}
        onSave={save}
        team={team.data}
        teamError={team.isError || assignments.isError}
        onRetry={() => {
          void team.refetch();
          void assignments.refetch();
        }}
        assignments={assignments.data}
        userId={userId}
        onAck={acknowledge}
        targetNode={cartao}
        targetCheck={item}
        mention={mencao}
      />
    </Suspense>
  );
}
