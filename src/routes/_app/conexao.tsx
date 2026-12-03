import { useMemo, useState } from "react";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  Network,
  Plus,
  X,
  Search,
  SlidersHorizontal,
  ChevronRight,
  CalendarDays,
  CheckCircle2,
  ListTodo,
  MessageSquare,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import {
  useClients,
  useAssignableProfiles,
  useProfiles,
  useTasks,
  useTaskStatuses,
  type Task,
} from "@/hooks/use-data";
import { useClientConnection } from "@/hooks/use-client-connection";
import { canOpenClientConnection, connectionTasks } from "@/lib/client-connection";
import { supabase } from "@/integrations/supabase/client";
import { TaskConversationPanel } from "@/components/TaskConversationPanel";
import { TaskDialog } from "@/components/TaskDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export const Route = createFileRoute("/_app/conexao")({
  component: ConnectionPage,
  validateSearch: (search: Record<string, unknown>): { client?: string } =>
    typeof search.client === "string" && /^[0-9a-f-]{36}$/i.test(search.client)
      ? { client: search.client }
      : {},
});
const EMPTY_TASKS: Task[] = [];

function ConnectionPage() {
  const { user, activeWorkspace, isClient, hasPermission } = useAuth();
  const { client: linkedClient } = Route.useSearch();
  if (!canOpenClientConnection(activeWorkspace?.slug, isClient, hasPermission("clients")))
    return <Navigate to="/dashboard" replace />;
  return (
    <ConnectionWorkspace
      key={`${activeWorkspace?.id}:${user?.id}:${linkedClient ?? ""}`}
      initialClientId={linkedClient}
    />
  );
}

function ConnectionWorkspace({ initialClientId }: { initialClientId?: string }) {
  const { user, activeWorkspace, hasPermission } = useAuth();
  const clientsQuery = useClients();
  const tasksQuery = useTasks();
  const tasks = tasksQuery.data ?? EMPTY_TASKS;
  const { data: profiles = [] } = useAssignableProfiles();
  const messageProfilesQuery = useProfiles();
  const authorsById = useMemo(
    () =>
      new Map(
        [...profiles, ...(messageProfilesQuery.data ?? [])].map((profile) => [profile.id, profile]),
      ),
    [profiles, messageProfilesQuery.data],
  );
  const { data: statuses = [] } = useTaskStatuses();
  const [clientId, setClientId] = useState<string | null>(initialClientId ?? null);
  const [search, setSearch] = useState("");
  const [inactive, setInactive] = useState(false);
  const { summary } = useClientConnection(null);
  const [tab, setTab] = useState(initialClientId ? "chat" : "demands");
  const [hasOpenedChat, setHasOpenedChat] = useState(!!initialClientId);
  const [taskSearch, setTaskSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("open");
  const [assignee, setAssignee] = useState("");
  const [dueFrom, setDueFrom] = useState("");
  const [dueUntil, setDueUntil] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [taskOpen, setTaskOpen] = useState(false);
  const [chatDirty, setChatDirty] = useState(false);
  const [sending, setSending] = useState(false);
  const clients = (clientsQuery.data ?? []).filter((c) => c.workspace_id === activeWorkspace?.id);
  const avatarPaths = [
    ...new Set(clients.flatMap((c) => (c.avatar_path ? [c.avatar_path] : []))),
  ].sort();
  const { data: avatarUrls = {} } = useQuery({
    queryKey: ["connection-client-avatars", activeWorkspace?.id, user?.id, avatarPaths],
    enabled: !!user && avatarPaths.length > 0,
    staleTime: 45 * 60 * 1000,
    refetchInterval: 45 * 60 * 1000,
    queryFn: async () => {
      const { data, error } = await supabase.storage
        .from("task-attachments")
        .createSignedUrls(avatarPaths, 3600);
      if (error) throw error;
      return Object.fromEntries(
        (data ?? []).flatMap((item: { path?: string | null; signedUrl?: string | null }) =>
          item.path && item.signedUrl ? [[item.path, item.signedUrl]] : [],
        ),
      ) as Record<string, string>;
    },
  });
  const client = clients.find((c) => c.id === clientId);
  const visibleClients = clients.filter(
    (c) => (inactive || c.is_active) && c.name.toLowerCase().includes(search.toLowerCase()),
  );
  const activeFilters =
    Number(statusFilter !== "open") + Number(!!assignee) + Number(!!dueFrom || !!dueUntil);
  const allDemands = useMemo(
    () => connectionTasks(tasks, clientId, activeWorkspace?.id),
    [tasks, clientId, activeWorkspace?.id],
  );
  const completed = (task: Task) =>
    !!task.completed_at ||
    task.status === "done" ||
    statuses.some((s) => s.id === task.status_id && s.is_completed);
  const demands = allDemands.filter(
    (t) =>
      (!taskSearch || t.title.toLowerCase().includes(taskSearch.toLowerCase())) &&
      (!assignee || t.assignee_id === assignee) &&
      (!dueFrom || (!!t.due_date && t.due_date.slice(0, 10) >= dueFrom)) &&
      (!dueUntil || (!!t.due_date && t.due_date.slice(0, 10) <= dueUntil)) &&
      (statusFilter === "all" || completed(t) === (statusFilter === "done")),
  );
  const person = (id: string | null) => (id ? authorsById.get(id)?.full_name : null) || "Usuário";

  function chooseClient(id: string | null) {
    if (chatDirty && !window.confirm("Descartar a mensagem ainda não enviada?")) return;
    setClientId(id);
    setChatDirty(false);
    setTaskSearch("");
    setDueFrom("");
    setDueUntil("");
  }
  return (
    <div
      data-unsaved-conversation={chatDirty || sending ? "true" : undefined}
      className="flex h-[calc(100dvh-3.5rem)] min-h-[480px] flex-col gap-4 p-3 sm:h-[calc(100dvh-4rem)] sm:p-5 lg:p-6"
    >
      <header className="shrink-0">
        <h1 className="flex items-center gap-2.5 text-2xl font-bold tracking-tight sm:text-3xl">
          <Network className="h-6 w-6 shrink-0 text-primary" />
          Conexão
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Demandas e conversas da equipe, organizadas por cliente.
        </p>
      </header>
      <div className="grid min-h-0 flex-1 overflow-hidden rounded-xl border bg-background md:grid-cols-[230px_minmax(0,1fr)] xl:grid-cols-[270px_minmax(0,1fr)]">
        <aside
          aria-label="Clientes da Conexão"
          className={`${clientId ? "hidden md:flex" : "flex"} min-h-0 flex-col md:border-r`}
        >
          <div className="shrink-0 space-y-3 border-b p-4">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground"
              />
              <Input
                className="h-11 rounded-lg pl-9 shadow-none"
                aria-label="Buscar cliente"
                placeholder="Buscar cliente…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <label className="flex min-h-7 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
              <Checkbox
                checked={inactive}
                onCheckedChange={(checked) => setInactive(checked === true)}
              />
              Incluir inativos
            </label>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            {clientsQuery.isLoading ? (
              <p className="p-3 text-sm">Carregando clientes…</p>
            ) : clientsQuery.error ? (
              <p role="alert" className="p-3 text-sm">
                Falha ao carregar clientes.{" "}
                <button onClick={() => void clientsQuery.refetch()} className="underline">
                  Tentar novamente
                </button>
              </p>
            ) : null}
            {visibleClients.map((c) => {
              const unread = Number(
                summary.data?.find((s) => s.client_id === c.id)?.unread_count ?? 0,
              );
              const count = connectionTasks(tasks, c.id, activeWorkspace?.id).filter(
                (t) => !completed(t),
              ).length;
              return (
                <button
                  key={c.id}
                  aria-current={clientId === c.id ? "true" : undefined}
                  disabled={sending}
                  onClick={() => chooseClient(c.id)}
                  className={`mb-1 flex min-h-[76px] w-full items-center gap-3 rounded-lg px-3 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${clientId === c.id ? "bg-primary/10 text-primary" : "hover:bg-muted active:bg-muted"}`}
                >
                  <ConnectionClientAvatar
                    name={c.name}
                    url={c.avatar_path ? avatarUrls[c.avatar_path] : undefined}
                    selected={clientId === c.id}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold leading-snug">
                      {c.name}
                    </span>
                    <span className="mt-1 block text-xs text-muted-foreground">
                      {c.is_active
                        ? `${count} ${count === 1 ? "demanda aberta" : "demandas abertas"}`
                        : "Inativo · histórico"}
                    </span>
                  </span>
                  {unread > 0 && (
                    <span
                      aria-label={`${unread} mensagens não lidas`}
                      className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground"
                    >
                      {unread}
                    </span>
                  )}
                  {!unread && (
                    <ChevronRight
                      aria-hidden="true"
                      className="h-4 w-4 shrink-0 text-muted-foreground"
                    />
                  )}
                </button>
              );
            })}
            {!clientsQuery.isLoading && !clientsQuery.error && !visibleClients.length && (
              <p className="p-3 text-sm text-muted-foreground">Nenhum cliente encontrado.</p>
            )}
          </div>
        </aside>
        <main className={`${clientId ? "flex" : "hidden md:flex"} min-h-0 min-w-0 flex-col`}>
          {!client ? (
            <div className="m-auto p-6 text-center">
              <Network className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
              <p className="font-medium">Selecione um cliente</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Veja suas demandas e abra a conversa geral.
              </p>
            </div>
          ) : (
            <>
              <div className="flex shrink-0 items-center gap-3 border-b px-3 py-4 sm:px-5">
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-11 w-11 shrink-0 rounded-lg md:hidden"
                  aria-label="Voltar aos clientes"
                  disabled={sending}
                  onClick={() => chooseClient(null)}
                >
                  <ArrowLeft />
                </Button>
                <ConnectionClientAvatar
                  name={client.name}
                  url={client.avatar_path ? avatarUrls[client.avatar_path] : undefined}
                />
                <div className="min-w-0 flex-1">
                  <h2 className="break-words text-base font-semibold leading-snug sm:text-lg">
                    {client.name}
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    {client.is_active
                      ? "Conversa interna da Consultoria"
                      : "Cliente inativo · conversa somente para consulta"}
                  </p>
                </div>
                {hasPermission("tasks") && client.is_active && (
                  <Button
                    size="sm"
                    className="ml-auto h-11 shrink-0 gap-1.5 rounded-lg px-3 shadow-none sm:px-4"
                    aria-label="Nova tarefa para este cliente"
                    onClick={() => {
                      setEditing(null);
                      setTaskOpen(true);
                    }}
                  >
                    <Plus className="h-4 w-4" />
                    <span className="hidden sm:inline">Nova tarefa</span>
                    <span className="sm:hidden">Nova</span>
                  </Button>
                )}
              </div>
              <Tabs
                value={tab}
                onValueChange={(value) => {
                  setTab(value);
                  if (value === "chat") setHasOpenedChat(true);
                }}
                className="flex min-h-0 flex-1 flex-col"
              >
                <TabsList className="mx-3 mt-3 h-11 shrink-0 self-start sm:mx-5">
                  <TabsTrigger className="min-h-9 gap-2 px-3" value="demands">
                    <ListTodo className="h-4 w-4" aria-hidden="true" />
                    Demandas <span className="text-xs tabular-nums">{allDemands.length}</span>
                  </TabsTrigger>
                  <TabsTrigger className="min-h-9 gap-2 px-3" value="chat">
                    <MessageSquare className="h-4 w-4" aria-hidden="true" />
                    Conversa
                  </TabsTrigger>
                </TabsList>
                <TabsContent
                  value="demands"
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:px-5"
                >
                  <div className="mb-4 space-y-3">
                    <div className="flex items-center gap-2">
                      <div className="relative min-w-0 flex-1">
                        <Search
                          aria-hidden="true"
                          className="pointer-events-none absolute left-3 top-3.5 h-4 w-4 text-muted-foreground"
                        />
                        <Input
                          className="h-11 rounded-lg pl-9 shadow-none"
                          aria-label="Buscar demanda"
                          placeholder="Buscar demanda…"
                          value={taskSearch}
                          onChange={(e) => setTaskSearch(e.target.value)}
                        />
                      </div>
                      <Button
                        variant="outline"
                        className={`h-11 shrink-0 gap-2 rounded-lg px-3 shadow-none ${filtersOpen ? "bg-muted" : ""}`}
                        aria-expanded={filtersOpen}
                        aria-controls="connection-demand-filters"
                        onClick={() => setFiltersOpen((open) => !open)}
                      >
                        <SlidersHorizontal className="h-4 w-4" />
                        Filtros
                        {activeFilters > 0 && (
                          <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                            {activeFilters}
                          </span>
                        )}
                      </Button>
                    </div>
                    {filtersOpen && (
                      <div
                        id="connection-demand-filters"
                        className="grid grid-cols-2 items-end gap-3 rounded-lg bg-muted/40 p-3 xl:grid-cols-4"
                      >
                        <div className="min-w-0 space-y-1.5">
                          <label
                            id="connection-status-label"
                            className="text-xs font-medium text-muted-foreground"
                          >
                            Situação
                          </label>
                          <Select value={statusFilter} onValueChange={setStatusFilter}>
                            <SelectTrigger
                              aria-labelledby="connection-status-label"
                              className="h-11 w-full rounded-lg shadow-none"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="open">Em aberto</SelectItem>
                              <SelectItem value="done">Concluídas</SelectItem>
                              <SelectItem value="all">Todas</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="min-w-0 space-y-1.5">
                          <label
                            id="connection-assignee-label"
                            className="text-xs font-medium text-muted-foreground"
                          >
                            Responsável
                          </label>
                          <Select
                            value={assignee || "all"}
                            onValueChange={(value) => setAssignee(value === "all" ? "" : value)}
                          >
                            <SelectTrigger
                              aria-labelledby="connection-assignee-label"
                              className="h-11 w-full rounded-lg shadow-none [&>span]:truncate"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="all">Todos</SelectItem>
                              {profiles.map((p) => (
                                <SelectItem key={p.id} value={p.id}>
                                  {p.full_name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                        <label className="min-w-0 space-y-1.5 text-xs font-medium text-muted-foreground">
                          <span>Prazo de</span>
                          <Input
                            aria-label="Prazo a partir de"
                            className="block h-11 w-full min-w-0 rounded-lg px-2 text-sm shadow-none"
                            type="date"
                            value={dueFrom}
                            onChange={(e) => setDueFrom(e.target.value)}
                          />
                        </label>
                        <label className="min-w-0 space-y-1.5 text-xs font-medium text-muted-foreground">
                          <span>Até</span>
                          <Input
                            aria-label="Prazo até"
                            className="block h-11 w-full min-w-0 rounded-lg px-2 text-sm shadow-none"
                            type="date"
                            min={dueFrom}
                            value={dueUntil}
                            onChange={(e) => setDueUntil(e.target.value)}
                          />
                        </label>
                      </div>
                    )}
                    <div className="flex min-h-6 flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <p aria-live="polite">
                        {demands.length} de {allDemands.length} demandas ·{" "}
                        {statusFilter === "open"
                          ? "Em aberto"
                          : statusFilter === "done"
                            ? "Concluídas"
                            : "Todas"}
                      </p>
                      {(activeFilters > 0 || taskSearch) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-8 gap-1 px-2 text-xs"
                          onClick={() => {
                            setStatusFilter("open");
                            setAssignee("");
                            setDueFrom("");
                            setDueUntil("");
                            setTaskSearch("");
                          }}
                        >
                          <X className="h-3 w-3" />
                          Limpar filtros
                        </Button>
                      )}
                    </div>
                  </div>
                  {tasksQuery.isLoading && <p className="py-4 text-sm">Carregando demandas…</p>}
                  {tasksQuery.error && (
                    <div role="alert" className="py-4 text-sm">
                      Não foi possível carregar as demandas.{" "}
                      <button className="underline" onClick={() => void tasksQuery.refetch()}>
                        Tentar novamente
                      </button>
                    </div>
                  )}
                  {demands.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => {
                        setEditing(t);
                        setTaskOpen(true);
                      }}
                      className="group flex min-h-[88px] w-full items-start gap-3 border-b px-1 py-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-3"
                    >
                      {completed(t) ? (
                        <CheckCircle2
                          aria-hidden="true"
                          className="mt-0.5 h-5 w-5 shrink-0 text-primary"
                        />
                      ) : (
                        <ListTodo
                          aria-hidden="true"
                          className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-semibold leading-relaxed">
                          {t.title}
                        </span>
                        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span>{t.assignee_id ? person(t.assignee_id) : "Sem responsável"}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5">
                            {completed(t) ? "Concluída" : "Em aberto"}
                          </span>
                          <span className="flex items-center gap-1 sm:hidden">
                            <CalendarDays className="h-3.5 w-3.5" />
                            {t.due_date
                              ? new Date(t.due_date).toLocaleDateString("pt-BR")
                              : "Sem prazo"}
                          </span>
                        </span>
                      </span>
                      <span className="hidden shrink-0 items-center gap-1.5 pt-1 text-xs tabular-nums text-muted-foreground sm:flex">
                        <CalendarDays className="h-3.5 w-3.5" aria-hidden="true" />
                        {t.due_date
                          ? new Date(t.due_date).toLocaleDateString("pt-BR")
                          : "Sem prazo"}
                      </span>
                      <ChevronRight
                        aria-hidden="true"
                        className="mt-1 hidden h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block"
                      />
                    </button>
                  ))}
                  {!tasksQuery.isLoading && !tasksQuery.error && !demands.length && (
                    <p className="py-12 text-center text-sm text-muted-foreground">
                      Nenhuma demanda para estes filtros.
                    </p>
                  )}
                </TabsContent>
                <TabsContent
                  forceMount
                  value="chat"
                  className="flex min-h-0 flex-1 flex-col overflow-hidden data-[state=inactive]:hidden"
                >
                  {hasOpenedChat && (
                    <TaskConversationPanel
                      key={client.id}
                      taskId=""
                      clientId={client.id}
                      active={tab === "chat"}
                      readOnly={!client.is_active}
                      readOnlyReason="Cliente inativo — conversa somente para consulta."
                      onDraftChange={setChatDirty}
                      onBusyChange={setSending}
                    />
                  )}
                </TabsContent>
              </Tabs>
            </>
          )}
        </main>
      </div>
      <TaskDialog
        open={taskOpen}
        onOpenChange={setTaskOpen}
        task={editing}
        defaults={{ clientId: clientId ?? undefined }}
      />
    </div>
  );
}

function ConnectionClientAvatar({
  name,
  url,
  selected = false,
}: {
  name: string;
  url?: string;
  selected?: boolean;
}) {
  return (
    <Avatar className="h-9 w-9 shrink-0">
      <AvatarImage src={url} alt={`Foto de ${name}`} className="bg-background object-contain" />
      <AvatarFallback
        className={`text-xs font-semibold ${selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}
      >
        {name
          .split(" ")
          .filter(Boolean)
          .slice(0, 2)
          .map((word) => word[0])
          .join("")}
      </AvatarFallback>
    </Avatar>
  );
}
