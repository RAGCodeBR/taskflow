import { taskClientIds } from "./task-clients";
import type { Task } from "@/hooks/use-data";
import type { OfflineOperation } from "./offline-sync";

/** Keep unsent client messages visible while the server catches up after reconnecting. */
export function overlayConnectionMessages<
  T extends { id: string; task_id: string; body: string; created_at: string },
>(rows: T[], operations: OfflineOperation[], clientId: string): T[] {
  const messages = new Map(rows.map((row) => [row.id, row]));
  for (const op of operations) {
    if (op.entity !== "record" || op.payload.table !== "client_connection_messages") continue;
    const record = op.payload.record as { client_id?: string } | undefined;
    if (op.action === "create" && record?.client_id === clientId)
      messages.set(op.entityId, {
        ...record,
        task_id: clientId,
        created_at: op.createdAt,
        edited_at: null,
      } as unknown as T);
    else if (messages.has(op.entityId) && op.action === "update")
      messages.set(op.entityId, {
        ...messages.get(op.entityId)!,
        ...(op.payload.patch as Partial<T>),
      });
    else if (op.action === "delete") messages.delete(op.entityId);
  }
  return [...messages.values()].sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function canOpenClientConnection(
  slug: string | undefined,
  isClient: boolean,
  hasClientsPermission: boolean,
) {
  return slug === "consultoria" && !isClient && hasClientsPermission;
}
export function connectionTasks(tasks: Task[], clientId: string | null, workspaceId?: string) {
  return tasks.filter(
    (task) =>
      task.workspace_id === workspaceId &&
      taskClientIds(task).includes(clientId ?? "") &&
      !task.is_draft,
  );
}
