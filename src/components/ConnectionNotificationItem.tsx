import { useQuery } from "@tanstack/react-query";
import { MessageSquare } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import type { ConnectionSummary } from "@/hooks/use-client-connection";

/** Metadata loads only while the bell is open. Reading a preview never marks a conversation read. */
export function ConnectionNotificationItem({
  summary,
  onOpen,
}: {
  summary: ConnectionSummary;
  onOpen: () => void;
}) {
  const { user, activeWorkspace } = useAuth();
  const details = useQuery({
    queryKey: [
      "connection-notification",
      user?.id,
      activeWorkspace?.id,
      summary.client_id,
      summary.last_message_at,
    ],
    staleTime: 30_000,
    queryFn: async () => {
      const [clientResult, messageResult] = await Promise.all([
        supabase
          .from("clients")
          .select("name,avatar_path")
          .eq("id", summary.client_id)
          .eq("workspace_id", activeWorkspace!.id)
          .single(),
        // These conversation tables are not yet in the generated database types.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (supabase as any)
          .from("client_connection_messages")
          .select("body")
          .eq("client_id", summary.client_id)
          .neq("author_id", user!.id)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);
      if (clientResult.error) throw clientResult.error;
      let avatar: string | undefined;
      if (clientResult.data.avatar_path) {
        const signed = await supabase.storage
          .from("task-attachments")
          .createSignedUrl(clientResult.data.avatar_path, 3600);
        avatar = signed.data?.signedUrl;
      }
      return {
        name: clientResult.data.name,
        avatar,
        body: messageResult.error ? null : (messageResult.data?.body as string | null),
      };
    },
  });
  const name = details.data?.name ?? "Conversa do cliente";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-start gap-3 border-b bg-primary/5 px-4 py-3 text-left transition hover:bg-muted/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      aria-label={`${name}, ${summary.unread_count} mensagens não lidas. Abrir conversa`}
    >
      <Avatar className="mt-0.5 h-9 w-9 shrink-0">
        <AvatarImage src={details.data?.avatar} alt="" />
        <AvatarFallback>
          {details.data?.name ? (
            name.slice(0, 2).toUpperCase()
          ) : (
            <MessageSquare className="h-4 w-4" />
          )}
        </AvatarFallback>
      </Avatar>
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-medium text-primary">
          Conexão · {summary.unread_count}{" "}
          {Number(summary.unread_count) === 1 ? "mensagem não lida" : "mensagens não lidas"}
        </span>
        <span className="block truncate text-sm font-semibold">{name}</span>
        <span className="mt-0.5 line-clamp-2 block text-xs text-muted-foreground">
          {details.data?.body || "Abra a conversa para ver as novas mensagens."}
        </span>
      </span>
    </button>
  );
}
