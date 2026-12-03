/* eslint-disable @typescript-eslint/no-explicit-any -- New tables require generated Supabase types after migration. */
import { useEffect } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import type { ConversationParticipant } from "@/hooks/use-conversation-receipts";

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
  const qc = useQueryClient();
  const enabled = !!user && activeWorkspace?.slug === "consultoria";
  const key = ["client-connection", activeWorkspace?.id, user?.id];
  const summary = useQuery({
    queryKey: [...key, "summary"],
    enabled,
    refetchInterval: 30000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("client_connection_summary");
      if (error) throw error;
      return (data ?? []) as { client_id: string; unread_count: number; last_message_at: string }[];
    },
  });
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
  useEffect(() => {
    if (!enabled) return;
    const channel = supabase
      .channel(`client-connection:${activeWorkspace?.id}:${user?.id}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "client_connection_messages" },
        () => {
          void qc.invalidateQueries({ queryKey: ["client-connection"] });
        },
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [enabled, activeWorkspace?.id, user?.id, qc]);
  return { summary, messages };
}
