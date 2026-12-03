import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export type SubtaskFields = {
  title: string;
  assignee_id: string | null;
  due_date: string | null;
  done: boolean;
  notes: string | null;
};

/** Compare the editor's inputs, so saving a briefing never reassigns someone else's work. */
export function subtaskEditPatch(original: SubtaskFields, form: SubtaskFields): Partial<SubtaskFields> {
  const patch: Partial<SubtaskFields> = {};
  if (original.title.trim() !== form.title) patch.title = form.title;
  if (original.notes?.trim() !== form.notes?.trim()) patch.notes = form.notes;
  if (original.done !== form.done) patch.done = form.done;
  if (original.assignee_id !== form.assignee_id) patch.assignee_id = form.assignee_id;
  if (original.due_date?.slice(0, 10) !== form.due_date?.slice(0, 10)) patch.due_date = form.due_date;
  return patch;
}

export async function saveSubtaskAssignee(
  client: Pick<SupabaseClient<Database>, "from">, id: string, assigneeId: string | null,
) {
  const { data, error } = await client.from("subtasks").update({ assignee_id: assigneeId })
    .eq("id", id).select("id, assignee_id").single();
  if (error || data?.id !== id || data.assignee_id !== assigneeId) {
    throw new Error("Não foi possível confirmar o responsável da subtarefa. Reabra o card e tente novamente.");
  }
  return data.assignee_id;
}
