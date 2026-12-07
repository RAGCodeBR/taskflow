import { useEffect, useState } from "react";
import { AtSign } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";

interface InboxMention {
  id: string;
  project_id: string;
  node_id: string;
  check_id: string;
  read_at: string | null;
  confirmed_at: string | null;
  dev_roadmap_projects: { name: string; workspace_id: string };
}

export function DevMentionBell({ userId, workspace }: { userId: string; workspace: string }) {
  const [open, setOpen] = useState(false);
  const cache = useQueryClient();

  const key = ["dev_roadmaps", userId, workspace, "inbox"];
  const inbox = useQuery<InboxMention[]>({
    queryKey: key,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("dev_roadmap_assignments")
        .select(
          "id,project_id,node_id,check_id,read_at,confirmed_at,dev_roadmap_projects!inner(name,workspace_id)",
        )
        .eq("user_id", userId)
        .eq("dev_roadmap_projects.workspace_id", workspace)
        .order("read_at", { ascending: true, nullsFirst: true })
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) throw error;
      return data;
    },
  });
  useEffect(() => {
    const channel = supabase
      .channel("dev-mentions-" + crypto.randomUUID())
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "dev_roadmap_assignments",
          filter: "user_id=eq." + userId,
        },
        () =>
          void cache.invalidateQueries({ queryKey: ["dev_roadmaps", userId, workspace, "inbox"] }),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [cache, userId, workspace]);
  const unread = inbox.data?.some((row) => !row.read_at);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          size="icon"
          variant="ghost"
          className="relative h-9 w-9"
          aria-label={unread ? "Menções Dev não lidas" : "Menções Dev"}
          title="Menções Dev"
        >
          <AtSign size={18} />
          {unread && (
            <span className="absolute right-1 top-1 size-2.5 rounded-full bg-emerald-600 motion-safe:animate-pulse" />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[65dvh] w-72 overflow-auto p-2">
        <h2 className="px-2 py-1 font-semibold">Menções no Dev</h2>
        {inbox.isError ? (
          <Button variant="ghost" onClick={() => void inbox.refetch()}>
            Tentar carregar menções
          </Button>
        ) : (
          !inbox.data?.length && (
            <p className="p-2 text-sm text-muted-foreground">
              {inbox.isLoading ? "Carregando…" : "Você ainda não recebeu menções."}
            </p>
          )
        )}
        {inbox.data?.map((row) => (
          <Link
            key={row.id}
            reloadDocument
            to="/dev"
            search={{
              projeto: row.project_id,
              cartao: row.node_id,
              item: row.check_id || undefined,
              mencao: row.id,
            }}
            className="block w-full rounded-md p-2 text-left text-sm hover:bg-muted"
          >
            <span className="font-medium">
              {!row.read_at && (
                <span className="mr-1.5 inline-block size-2 rounded-full bg-emerald-600" />
              )}
              {row.dev_roadmap_projects.name}
            </span>
            <span className="block text-muted-foreground">
              {row.check_id ? "Item do checklist" : "Cartão"} ·{" "}
              {row.confirmed_at ? "Confirmado" : "Você foi mencionado"}
            </span>
          </Link>
        ))}
      </PopoverContent>
    </Popover>
  );
}
