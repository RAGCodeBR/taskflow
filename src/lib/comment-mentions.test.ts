import { expect, it, vi } from "vitest";
import { persistCommentMentions } from "./comment-mentions";

it("retries exactly the saved recipients under the existing mention uniqueness constraint", async () => {
  const error = { message: "offline" };
  const upsert = vi.fn().mockResolvedValueOnce({ error }).mockResolvedValueOnce({ error: null });
  const from = vi.fn(() => ({ upsert }));
  const client = { from } as unknown as Parameters<typeof persistCommentMentions>[0];
  await persistCommentMentions(client, "c", []);
  expect(from).not.toHaveBeenCalled();
  await expect(persistCommentMentions(client, "c", ["p", "p"])).rejects.toBe(error);
  await persistCommentMentions(client, "c", ["p", "p"]);
  expect(upsert.mock.calls[0]).toEqual(upsert.mock.calls[1]);
  expect(upsert).toHaveBeenCalledWith([{ comment_id: "c", mentioned_user_id: "p" }], {
    onConflict: "comment_id,mentioned_user_id", ignoreDuplicates: true,
  });
});
