/* eslint-disable @typescript-eslint/no-explicit-any -- New tables require generated Supabase types after migration. */
import { useEffect } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import type { ConversationParticipant } from "@/hooks/use-conversation-receipts";
import { canOpenClientConnection } from "@/lib/client-connection";

export interface ConnectionSummary {
  client_id: string;
  unread_count: number;
  last_message_at: string;
}

export function useClientConnectionSummary() {
  const { user, activeWorkspace, isClient, hasPermission } = useAuth();
  const enabled =
    !!user && canOpenClientConnection(activeWorkspace?.slug, isClient, hasPermission("clients"));
  const query = useQuery({
    queryKey: ["client-connection", activeWorkspace?.id, user?.id, "summary"],
    enabled,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async (): Promise<ConnectionSummary[]> => {
      const { data, error } = await (supabase as any).rpc("client_connection_summary");
      if (error) throw error;
      return data ?? [];
    },
  });
  return { ...query, canRead: enabled, data: enabled ? query.data : undefined };
}

/** One global subscription keeps navigation, bell and client list in sync. */
export function useClientConnectionRealtime() {
  const { user, activeWorkspace, isClient, hasPermission } = useAuth();
  const qc = useQueryClient();
  const enabled =
    !!user && canOpenClientConnection(activeWorkspace?.slug, isClient, hasPermission("clients"));
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ["client-connection"] });
        void qc.invalidateQueries({ queryKey: ["connection-notification"] });
        void qc.invalidateQueries({ queryKey: ["client-connection-participants"] });
      }, 100);
    };
    const channel = supabase
      .channel(`connection-alerts:${activeWorkspace?.id}:${user?.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "client_connection_messages" },
        refresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "client_connection_members",
          filter: `user_id=eq.${user?.id}`,
        },
        refresh,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "client_connection_reads",
          filter: `user_id=eq.${user?.id}`,
        },
        refresh,
      )
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") refresh();
      });
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
      void supabase.removeChannel(channel);
    };
  }, [enabled, activeWorkspace?.id, user?.id, qc]);
}

export function useClientConnectionParticipants(clientId?: string) {
  const { user, activeWorkspace } = useAuth();
  return useQuery({
    queryKey: ["client-connection-participants", activeWorkspace?.id, user?.id, clientId],
    enabled: !!clientId && !!user && activeWorkspace?.slug === "consultoria",
    refetchInterval: 15000,
    queryFn: async (): Promise<ConversationParticipant[]> => {
      const { data, error } = await (supabase as any).rpc("client_connection_participants", {
        target_client: clientId,
      });
      if (error) throw error;
      return (data ?? []).map(
        (p: {
          id: string;
          name: string;
          avatar_url: string | null;
          last_read_at: string | null;
          last_seen_at: string | null;
        }) => ({
          id: p.id,
          name: p.name || "Usuário",
          avatarUrl: p.avatar_url,
          lastReadAt: p.last_read_at ? new Date(p.last_read_at).toISOString() : null,
          lastSeenAt: p.last_seen_at,
        }),
      );
    },
  });
}

export interface ConnectionFile {
  name: string;
  path: string;
  size: number;
}
export interface ConnectionMessage {
  id: string;
  client_id: string;
  author_id: string;
  body: string;
  attachments: ConnectionFile[];
  mentioned_user_ids: string[];
  created_at: string;
}
export function useClientConnection(clientId: string | null) {
  const { user, activeWorkspace } = useAuth();
  const enabled = !!user && activeWorkspace?.slug === "consultoria";
  const key = ["client-connection", activeWorkspace?.id, user?.id];
  const summary = useClientConnectionSummary();
  const messages = useInfiniteQuery({
    queryKey: [...key, clientId],
    enabled: enabled && !!clientId,
    initialPageParam: 0,
    queryFn: async ({ pageParam }) => {
      const { data, error } = await (supabase as any)
        .from("client_connection_messages")
        .select("*")
        .eq("client_id", clientId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(pageParam, pageParam + 49);
      if (error) throw error;
      return (data ?? []) as ConnectionMessage[];
    },
    getNextPageParam: (last, pages) => (last.length === 50 ? pages.length * 50 : undefined),
    refetchInterval: 30000,
  });
  return { summary, messages };
}
