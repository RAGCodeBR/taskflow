import { describe, expect, it, vi } from "vitest";
import { saveSubtaskAssignee, subtaskEditPatch } from "./subtask-edit";

const original = { title: "Arte", assignee_id: "carol", due_date: "2026-12-03T14:00:00Z", done: false, notes: null };

describe("saving assignments", () => {
  it("preserves a concurrent reassignment and completion when saving only the briefing", () => {
    const changedElsewhere = { ...original, assignee_id: "outra-pessoa", done: true };
    const patch = subtaskEditPatch(original, { ...original, due_date: "2026-12-03T15:00:00Z", notes: "Novo briefing" });
    expect({ ...changedElsewhere, ...patch }).toEqual({ ...changedElsewhere, notes: "Novo briefing" });
    expect(subtaskEditPatch(original, { ...original, assignee_id: null })).toEqual({ assignee_id: null });
  });

  it("accepts only the assignment confirmed for the requested subtask", async () => {
    const single = vi.fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { id: "sub", assignee_id: "outra" }, error: null })
      .mockResolvedValueOnce({ data: { id: "sub", assignee_id: "ana" }, error: null });
    const update = vi.fn(() => ({ eq: () => ({ select: () => ({ single }) }) }));
    const client = { from: () => ({ update }) } as unknown as Parameters<typeof saveSubtaskAssignee>[0];
    await expect(saveSubtaskAssignee(client, "sub", "ana")).rejects.toThrow("confirmar");
    await expect(saveSubtaskAssignee(client, "sub", "ana")).rejects.toThrow("confirmar");
    expect(await saveSubtaskAssignee(client, "sub", "ana")).toBe("ana");
    expect(update).toHaveBeenCalledWith({ assignee_id: "ana" });
  });
});
