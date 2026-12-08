import { describe, expect, it } from "vitest";
import {
  canOpenClientConnection,
  connectionTasks,
  overlayConnectionMessages,
  connectionUnreadSummary,
} from "./client-connection";
import type { OfflineOperation } from "./offline-sync";
import type { Task } from "@/hooks/use-data";
const queued = (patch: Partial<OfflineOperation>): OfflineOperation => ({
  id: "operation",
  userId: "user",
  createdAt: "2026-12-03T10:00:00Z",
  attempts: 0,
  entity: "record",
  action: "create",
  entityId: "message",
  payload: {},
  ...patch,
});

describe("Conexão da Consultoria", () => {
  it("counts messages in navigation and groups bell alerts by unread client without mutating the cache", () => {
    const rows = [
      { client_id: "a", unread_count: 3, last_message_at: "2026-12-08T10:00:00Z" },
      { client_id: "read", unread_count: 0, last_message_at: "2026-12-08T12:00:00Z" },
      { client_id: "b", unread_count: 2, last_message_at: "2026-12-08T11:00:00Z" },
    ];
    const result = connectionUnreadSummary(rows);
    expect(result.total).toBe(5);
    expect(result.clients.map((row) => row.client_id)).toEqual(["b", "a"]);
    expect(rows.map((row) => row.client_id)).toEqual(["a", "read", "b"]);
    expect(connectionUnreadSummary()).toEqual({ clients: [], total: 0 });
    expect(connectionUnreadSummary(rows.map((row) => ({ ...row, unread_count: 0 }))).total).toBe(0);
  });
  it("merges offline replies and edits only into their own client conversation", () => {
    const message = {
      id: "a",
      task_id: "client-a",
      body: "Original",
      created_at: "2026-12-03T10:00:00Z",
    };
    const operations = [
      {
        entity: "record",
        action: "update",
        entityId: "a",
        payload: { table: "client_connection_messages", patch: { body: "Editada" } },
      },
      {
        entity: "record",
        action: "create",
        entityId: "b",
        createdAt: "2026-12-03T10:01:00Z",
        payload: {
          table: "client_connection_messages",
          record: { id: "b", client_id: "client-a", body: "Resposta", reply_to_id: "a" },
        },
      },
      {
        entity: "record",
        action: "create",
        entityId: "other",
        createdAt: "2026-12-03T10:02:00Z",
        payload: {
          table: "client_connection_messages",
          record: { id: "other", client_id: "client-b", body: "Outra conversa" },
        },
      },
      {
        entity: "comment",
        action: "create",
        entityId: "task-message",
        payload: { comment: { body: "Tarefa" } },
      },
    ].map((operation) => queued(operation as Partial<OfflineOperation>));
    const rows = overlayConnectionMessages([message], operations, "client-a");
    expect(rows.map((row) => row.id)).toEqual(["a", "b"]);
    expect(rows[0].body).toBe("Editada");
    expect(
      overlayConnectionMessages(
        rows,
        [
          queued({
            entity: "record",
            action: "delete",
            entityId: "b",
            payload: { table: "client_connection_messages" },
          }),
        ],
        "client-a",
      ).map((row) => row.id),
    ).toEqual(["a"]);
  });
  it("requires an internal user, Consultoria and client access", () => {
    expect(canOpenClientConnection("consultoria", false, true)).toBe(true);
    expect(canOpenClientConnection("marketing", false, true)).toBe(false);
    expect(canOpenClientConnection("consultoria", true, true)).toBe(false);
    expect(canOpenClientConnection("consultoria", false, false)).toBe(false);
  });
  it("keeps client tasks in their owner workspace and excludes drafts", () => {
    const tasks = [
      { id: "one", client_id: "a", workspace_id: "ws" },
      { id: "two", client_id: "a", workspace_id: "other" },
      { id: "draft", client_id: "a", workspace_id: "ws", is_draft: true },
      { id: "different", client_id: "b", workspace_id: "ws" },
    ] as Task[];
    expect(connectionTasks(tasks, "a", "ws").map((t) => t.id)).toEqual(["one"]);
  });
});
