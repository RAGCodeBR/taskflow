import { persistCommentMentions } from "@/lib/comment-mentions";
import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { createClient } from "@supabase/supabase-js";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { taskCreatePayloadForSync } from "@/lib/offline-task-payload";
import { syncCalendarTaskReschedule } from "@/lib/calendar-task-reschedule";
import { syncTaskAttachmentToClient } from "@/lib/sync-task-attachment-to-client";
import { syncTaskCardActivity } from "@/lib/task-card-activity";
import { isRejectedTaskRemoval, rejectionMessage } from "@/lib/task-delete-permission";
import {
  addOfflineConflict,
  isOffline,
  listOfflineOperations,
  removeOfflineOperation,
  replaceOfflineOperation,
  type OfflineOperation,
} from "@/lib/offline-sync";

type SyncClient = ReturnType<typeof createClient<Database>>;

const sameValue = (first: unknown, second: unknown) => JSON.stringify(first) === JSON.stringify(second);
const isAlreadyStored = (error: { message?: string } | null) =>
  !!error && /duplicate|already exists|resource already exists/i.test(error.message ?? "");

async function storeTaskFieldConflicts(operation: OfflineOperation, server: Record<string, unknown>) {
  const patch = (operation.payload.patch ?? {}) as Record<string, unknown>;
  const baseValues = operation.baseValues ?? {};
  const conflictingFields = Object.keys(patch).filter(
    (field) => !sameValue(server[field], baseValues[field]),
  );

  await Promise.all(
    conflictingFields.map((field) =>
      addOfflineConflict({
        operationId: operation.id,
        userId: operation.userId,
        entity: operation.entity,
        entityId: operation.entityId,
        field,
        serverValue: server[field],
        localValue: patch[field],
        serverUpdatedAt: (server.updated_at as string | null | undefined) ?? null,
      }),
    ),
  );

  return conflictingFields;
}

async function syncTaskUpdate(client: SyncClient, operation: OfflineOperation) {
  const { data, error } = await client.from("tasks").select("*").eq("id", operation.entityId).single();
  if (error) throw error;
  const server = data as Record<string, unknown>;
  const changedOnServer = operation.baseUpdatedAt && server.updated_at !== operation.baseUpdatedAt;
  const patch = (operation.payload.patch ?? {}) as Record<string, unknown>;

  if (!changedOnServer) {
    const { error: updateError } = await (client.from("tasks") as any).update(patch).eq("id", operation.entityId);
    if (updateError) throw updateError;
    return false;
  }

  const conflictingFields = await storeTaskFieldConflicts(operation, server);
  const safePatch = Object.fromEntries(
    Object.entries(patch).filter(([field]) => !conflictingFields.includes(field)),
  );
  if (Object.keys(safePatch).length > 0) {
    const { error: updateError } = await (client.from("tasks") as any).update(safePatch).eq("id", operation.entityId);
    if (updateError) throw updateError;
  }
  return conflictingFields.length > 0;
}

async function syncTaskDelete(client: SyncClient, operation: OfflineOperation) {
  const { data, error } = await client.from("tasks").select("*").eq("id", operation.entityId).maybeSingle();
  if (error) throw error;
  if (!data) return false;
  const server = data as Record<string, unknown>;
  if (operation.baseUpdatedAt && server.updated_at !== operation.baseUpdatedAt) {
    await addOfflineConflict({
      operationId: operation.id,
      userId: operation.userId,
      entity: "task",
      entityId: operation.entityId,
      field: "__deleted",
      serverValue: server,
      localValue: operation.payload.task,
      serverUpdatedAt: (server.updated_at as string | null | undefined) ?? null,
    });
    return true;
  }
  const { error: deleteError } = await client.from("tasks").delete().eq("id", operation.entityId);
  if (deleteError) throw deleteError;
  return false;
}

async function syncOperation(client: SyncClient, operation: OfflineOperation) {
  const isClientReference = operation.payload.table === "client_references" || operation.payload.table === "client_reference_topics";
  if (isClientReference) {
    const { data, error } = await client.from("clients").select("id").eq("id", String(operation.payload.clientId)).maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("Abra o ambiente do cliente para sincronizar suas referências.");
  }
  if (operation.entity === "task_open" || operation.entity === "task_pin") {
    return syncTaskCardActivity(client as unknown as Parameters<typeof syncTaskCardActivity>[0], operation);
  }
  if (operation.entity === "task") {
    if (operation.action === "create") {
      const taskPayload = taskCreatePayloadForSync(
        operation.payload.task as Record<string, unknown>,
      );
      const { error } = await (client.from("tasks") as any).upsert(taskPayload, {
        onConflict: "id",
        ignoreDuplicates: true,
      });
      if (error) throw error;
      return false;
    }
    if (operation.action === "update") {
      if (operation.payload.calendarDueDateChange) return syncCalendarTaskReschedule(client, operation);
      return syncTaskUpdate(client, operation);
    }
    return syncTaskDelete(client, operation);
  }

  if (operation.entity === "subtask") {
    if (operation.action === "create") {
      const { error } = await (client.from("subtasks") as any).upsert(operation.payload.subtask, {
        onConflict: "id",
        ignoreDuplicates: true,
      });
      if (error) throw error;
      return false;
    }
    if (operation.action === "update") {
      const { error } = await (client.from("subtasks") as any).update(operation.payload.patch).eq("id", operation.entityId).select("id").single();
      if (error) throw error;
      return false;
    }
    const { error } = await client.from("subtasks").delete().eq("id", operation.entityId);
    if (error) throw error;
    return false;
  }

  if (operation.entity === "comment") {
    const mentionedIds = Array.isArray(operation.payload.mentionedIds)
      ? operation.payload.mentionedIds.filter((id): id is string => typeof id === "string" && id !== operation.userId)
      : [];
    if (operation.action === "create") {
      const comment = operation.payload.comment as Record<string, unknown>;
      const { error: commentError } = await (client.from("comments") as any).upsert(comment, {
        onConflict: "id",
        ignoreDuplicates: true,
      });
      if (commentError) throw commentError;
      await persistCommentMentions(client, operation.entityId, mentionedIds);
      const audio = operation.payload.audio as
        | { blob: Blob; extension: string; contentType: string; fileName: string }
        | undefined;
      if (audio) {
        const path = `${String(comment.task_id)}/comments/${String(comment.id)}/${String(comment.id)}-audio.${audio.extension}`;
        const { error: uploadError } = await client.storage
          .from("task-attachments")
          .upload(path, audio.blob, { contentType: audio.contentType, upsert: false });
        if (uploadError && !isAlreadyStored(uploadError)) throw uploadError;
        const { error: attachmentError } = await (client.from("comment_attachments") as any).upsert({
          id: comment.id,
          comment_id: comment.id,
          task_id: comment.task_id,
          file_name: audio.fileName,
          storage_path: path,
          mime_type: audio.contentType,
          size_bytes: audio.blob.size,
          uploaded_by: comment.author_id,
        }, { onConflict: "id", ignoreDuplicates: true });
        if (attachmentError) throw attachmentError;
      }
      return false;
    }
    if (operation.action === "update") {
      if (operation.payload.patch) {
        const { error } = await (client.from("comments") as any).update(operation.payload.patch)
          .eq("id", operation.entityId).select("id").single();
        if (error) throw error;
      }
      await persistCommentMentions(client, operation.entityId, mentionedIds);
      return false;
    }
    const { error } = await client.from("comments").delete().eq("id", operation.entityId);
    if (error) throw error;
    return false;
  }

  if (operation.entity === "task_order") {
    const { error } = await client
      .from("user_task_order")
      .upsert(operation.payload.rows as any[], { onConflict: "user_id,task_id" });
    if (error) throw error;
    return false;
  }

  if (operation.entity === "record") {
    const table = operation.payload.table;
    if (typeof table !== "string") throw new Error("Registro offline invÃ¡lido.");
    if (operation.action === "create") {
      const record = operation.payload.record as Record<string, unknown>;
      const compositeConflict =
        table === "service_request_participants" ? "request_id,user_id" : undefined;
      const canRetrySafely = Boolean(operation.payload.upsert || "id" in record || compositeConflict);
      const request = canRetrySafely
        ? (client.from(table as any) as any).upsert(record, {
            onConflict: String(operation.payload.onConflict || compositeConflict || "id"),
            ignoreDuplicates: !operation.payload.upsert,
          })
        : (client.from(table as any) as any).insert(record);
      const { error } = await request;
      if (error) throw error;
      return false;
    }
    if (operation.action === "update") {
      const request = (client.from(table as any) as any)
        .update(operation.payload.patch)
        .eq("id", operation.entityId);
      const { error } = await (isClientReference ? request.select("id").single() : request);
      if (error) throw error;
      return false;
    }
    const { error } = await (client.from(table as any) as any).delete().eq("id", operation.entityId);
    if (error) throw error;
    if (isClientReference) {
      const { data: remaining, error: readError } = await (client.from(table as any) as any).select("id").eq("id", operation.entityId).maybeSingle();
      if (readError) throw readError;
      if (remaining) throw new Error("Seu acesso não permite excluir esta referência.");
    }
    if (table === "client_references" && typeof operation.payload.storagePath === "string") {
      const { error: fileError } = await client.storage.from("client-references").remove([operation.payload.storagePath]);
      if (fileError) throw fileError;
    }
    return false;
  }

  if (operation.entity === "reaction") {
    const reaction = operation.payload.reaction as Record<string, unknown>;
    if (operation.action === "delete") {
      const { error } = await ((client as any).from("mural_post_reactions") as any)
        .delete().match({ post_id: reaction.post_id, user_id: reaction.user_id, emoji: reaction.emoji });
      if (error) throw error;
      return false;
    }
    const { error } = await ((client as any).from("mural_post_reactions") as any).insert(reaction);
    if (error && !String(error.message).toLowerCase().includes("duplicate")) throw error;
    return false;
  }

  if (operation.entity === "attachment") {
    const attachment = operation.payload.attachment as Record<string, unknown>;
    const bucket = String(operation.payload.bucket);
    const blob = operation.payload.blob as Blob;
    const { error: uploadError } = await client.storage.from(bucket).upload(String(attachment.storage_path), blob, {
      contentType: String(attachment.mime_type || "application/octet-stream"), upsert: false,
    });
    if (uploadError && !isAlreadyStored(uploadError)) throw uploadError;
    if (operation.payload.table === "client_avatar_updates") {
      const { error } = await (client.from("clients") as any)
        .update({ avatar_path: attachment.storage_path })
        .eq("id", attachment.client_id);
      if (error) throw error;
      return false;
    }
    if (operation.payload.table === "client_references" && operation.action === "update") {
      const { error } = await (client.from("client_references") as any).update(attachment).eq("id", operation.entityId).select("id").single();
      if (error) throw error;
      return false;
    }
    const { error: insertError } = await (client.from(String(operation.payload.table) as any) as any)
      .upsert(attachment, { onConflict: "id", ignoreDuplicates: true });
    if (insertError) throw insertError;
    if (operation.payload.table === "attachments" && operation.payload.syncClientFile) {
      await syncTaskAttachmentToClient({
        client,
        file: { name: String(attachment.file_name), type: blob.type, size: blob.size },
        taskId: String(attachment.task_id),
        sourceAttachmentId: String(attachment.id),
        sourceStoragePath: String(attachment.storage_path),
        uploadedBy: operation.userId,
      });
    }
    return false;
  }

  throw new Error("Tipo de alteraÃ§Ã£o offline ainda nÃ£o suportado.");
}

/** Envia alterações locais quando a conexão volta, sem bloquear a interface. */
async function createAuthenticatedSyncClient(): Promise<SyncClient> {
  // Use primeiro a sessao persistida. Forcar refresh em toda reconexao rotaciona
  // o token sem necessidade e pode oscilar a autenticacao antes de processar a fila.
  const {
    data: { session: storedSession },
  } = await supabase.auth.getSession();
  let session = storedSession;
  const expiresSoon = !session?.expires_at || session.expires_at * 1000 <= Date.now() + 30_000;

  if (expiresSoon) {
    const { data, error } = await supabase.auth.refreshSession();
    if (error || !data.session?.access_token) {
      throw error ?? new Error("Não foi possível renovar a sessão para sincronizar os dados offline.");
    }
    session = data.session;
  }

  if (!session?.access_token) {
    throw new Error("Não foi possível localizar uma sessão para sincronizar os dados offline.");
  }

  const url = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const publishableKey =
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error("A conexão com o servidor não está configurada.");
  }

  return createClient<Database>(url, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${session.access_token}` } },
  });
}

export function OfflineSyncManager() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const syncing = useRef(false);
  const warnedFailure = useRef(false);

  const sync = useCallback(async () => {
    if (!user || isOffline() || syncing.current) return;
    syncing.current = true;
    let synced = 0;
    let visibleSynced = 0;
    let conflicts = 0;
    let failed = 0;
    const rejectedRemovals: string[] = [];
    try {
      const operations = await listOfflineOperations(user.id);
      if (operations.length === 0) return;
      let client: SyncClient;
      try {
        client = await createAuthenticatedSyncClient();
      } catch (error) {
        // A conexão pode voltar alguns instantes antes de o servidor de sessão
        // estar acessível. Mantemos toda a fila e repetimos automaticamente.
        console.warn("[offline sync] aguardando uma sessão autenticada:", error);
        if (!warnedFailure.current) {
          warnedFailure.current = true;
          toast.warning("Os dados offline continuam salvos neste aparelho e a sincronização será repetida.");
        }
        return;
      }
      const blockedReferenceClients = new Set<string>();
      for (const operation of operations) {
        if (isOffline()) break;
        const referenceClient = operation.payload.table === "client_references" || operation.payload.table === "client_reference_topics"
          ? String(operation.payload.clientId ?? "") : null;
        if (referenceClient && blockedReferenceClients.has(referenceClient)) continue;
        try {
          const hasConflict = await syncOperation(client, operation);
          await removeOfflineOperation(user.id, operation.id);
          synced += 1;
          if (operation.entity !== "task_open" && operation.entity !== "task_pin") visibleSynced += 1;
          if (hasConflict) conflicts += 1;
        } catch (error) {
          if (isRejectedTaskRemoval(operation, error)) {
            // O banco recusou a exclusão por regra (por exemplo, só o criador
            // pode excluir). Repetir nunca mudaria a resposta e manteria a
            // tarefa escondida neste aparelho: a operação sai da fila e a
            // tarefa volta à tela na releitura abaixo.
            await removeOfflineOperation(user.id, operation.id);
            rejectedRemovals.push(rejectionMessage(error));
            continue;
          }
          if (referenceClient) blockedReferenceClients.add(referenceClient);
          // Uma operação inválida ou temporariamente recusada não pode prender
          // toda a fila. Ela permanece guardada para nova tentativa, enquanto
          // criações posteriores e independentes (como uma tarefa) seguem.
          const pending = operation.payload.calendarDueDateChange
            ? (await listOfflineOperations(user.id)).find((item) => item.id === operation.id) ?? operation
            : operation;
          await replaceOfflineOperation({ ...pending, attempts: operation.attempts + 1 });
          failed += 1;
          console.warn("[offline sync] operação pendente após falha:", operation.entity, operation.action, error);
        }
      }
      if (rejectedRemovals.length > 0) {
        await queryClient.invalidateQueries({ queryKey: ["tasks"] });
        toast.error(
          rejectedRemovals.length === 1
            ? `A tarefa não foi excluída e voltou para a lista. ${rejectedRemovals[0]}`
            : `${rejectedRemovals.length} tarefas não foram excluídas e voltaram para a lista. ${rejectedRemovals[0]}`,
        );
      }
      if (failed > 0) {
        console.warn(`[offline sync] ${failed} operação(ões) permaneceram na fila para nova tentativa.`);
        if (!warnedFailure.current) {
          warnedFailure.current = true;
          toast.warning("Algumas alterações ainda não foram sincronizadas. Elas continuam salvas neste aparelho.");
        }
      }
      if (synced > 0) {
        if (operations.some(operation => String(operation.payload.table ?? "").startsWith("client_connection_"))) window.dispatchEvent(new Event("taskflow:client-connection-synced"));
        await Promise.all([
          ...(operations.some(operation => String(operation.payload.table ?? "").startsWith("client_connection_"))
            ? [queryClient.invalidateQueries({ queryKey: ["client-connection"] }), queryClient.invalidateQueries({ queryKey: ["client-connection-panel"] }), queryClient.invalidateQueries({ queryKey: ["client-connection-participants"] })]
            : []),
          ...(operations.some(operation => operation.payload.table === "client_references" || operation.payload.table === "client_reference_topics")
            ? [queryClient.invalidateQueries({ queryKey: ["client_references"] }), queryClient.invalidateQueries({ queryKey: ["client_reference_topics"] })]
            : []),
          ...(operations.some(operation => operation.entity === "task_pin") ? [queryClient.invalidateQueries({ queryKey: ["task_personal_pins"] })] : []),
          ...(operations.some(operation => operation.entity === "task_open") ? [queryClient.invalidateQueries({ queryKey: ["task_card_opens"] })] : []),
          ...(operations.some(operation => operation.entity === "record" && operation.payload.table === "client_important_dates")
            ? [queryClient.invalidateQueries({ queryKey: ["client-important-dates"] })]
            : []),
          ...(visibleSynced > 0 ? [
            queryClient.invalidateQueries({ queryKey: ["tasks"] }),
            queryClient.invalidateQueries({ queryKey: ["subtasks"] }),
            queryClient.invalidateQueries({ queryKey: ["user_task_order"] }),
          ] : []),
          ...(operations.some((operation) => operation.payload.calendarDueDateChange)
            ? [
                queryClient.invalidateQueries({ queryKey: ["task_due_date_changes"] }),
                queryClient.invalidateQueries({ queryKey: ["task_due_date_changes_report"] }),
              ]
            : []),
        ]);
        if (visibleSynced > 0) toast.success(
          conflicts > 0
            ? "Dados sincronizados. Há alterações que precisam de revisão."
            : "Dados offline sincronizados.",
        );
        if (failed === 0) warnedFailure.current = false;
        if (conflicts > 0) window.dispatchEvent(new Event("taskflow:offline-conflicts"));
      }
    } finally {
      syncing.current = false;
    }
  }, [queryClient, user]);

  useEffect(() => {
    void sync();
    window.addEventListener("online", sync);
    window.addEventListener("focus", sync);
    window.addEventListener("taskflow:offline-queue-changed", sync);
    // A opção Offline do DevTools pode voltar a rede sem disparar o evento
    // `online`. A checagem periódica garante que a fila não fique parada.
    const interval = window.setInterval(() => void sync(), 5_000);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("focus", sync);
      window.removeEventListener("taskflow:offline-queue-changed", sync);
      window.clearInterval(interval);
    };
  }, [sync]);

  return null;
}
