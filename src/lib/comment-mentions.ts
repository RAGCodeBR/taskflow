import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** The existing insert trigger grants participation and sends the notification once per mention. */
export async function persistCommentMentions(
  client: Pick<SupabaseClient<Database>, "from">, commentId: string, mentionedIds: readonly string[],
) {
  if (!mentionedIds.length) return;
  const rows = [...new Set(mentionedIds)].map((id) => ({ comment_id: commentId, mentioned_user_id: id }));
  const { error } = await client.from("comment_mentions").upsert(rows, {
    onConflict: "comment_id,mentioned_user_id",
    ignoreDuplicates: true,
  });
  if (error) throw error;
}
