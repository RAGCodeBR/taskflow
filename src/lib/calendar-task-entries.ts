import type { Subtask, Task } from "@/hooks/use-data";

import { filtersSubtaskDeadline, matchDateFilter, subtaskDeadlineMatches, type DateFilter } from "./task-utils";

export type CalendarTaskEntry =
  | { kind: "task"; task: Task; subtasks: Subtask[] }
  | { kind: "subtask"; task: Task; subtask: Subtask };

/** Keep children with the parent only when their deadline is the same (or absent). */
export function calendarTaskEntriesForDay(
  tasks: Task[],
  subtasksByTaskId: Map<string, Subtask[]>,
  day: string,
  showSubtasks: boolean,
  dateFilter?: DateFilter,
): CalendarTaskEntry[] {
  const entries: CalendarTaskEntry[] = [];
  const period = filtersSubtaskDeadline(dateFilter) ? dateFilter : undefined;
  for (const task of tasks) {
    const parentDay = task.due_date?.slice(0, 10);
    const children = showSubtasks ? (subtasksByTaskId.get(task.id) ?? []) : [];
    const includeParent = parentDay === day && (!period || matchDateFilter(task, period));
    if (includeParent) {
      entries.push({
        kind: "task",
        task,
        subtasks: children.filter(
          (subtask) => !subtask.due_date || (subtask.due_date.slice(0, 10) === day && (!period || subtaskDeadlineMatches(subtask, period))),
        ),
      });
    }
    for (const subtask of children) {
      if (!includeParent && subtask.due_date?.slice(0, 10) === day && (!period || subtaskDeadlineMatches(subtask, period))) {
        entries.push({ kind: "subtask", task, subtask });
      }
    }
  }
  return entries;
}

/** Personal completed parts stay on their own calendar date without restoring the parent card. */
export function completedPersonalSubtaskEntriesForDay(
  completedParts: Array<{ subtask: Subtask; parent: Task }>,
  day: string,
): CalendarTaskEntry[] {
  return completedParts
    .filter(
      ({ subtask, parent }) =>
        (subtask.due_date ?? subtask.completed_at ?? parent.due_date)?.slice(0, 10) === day,
    )
    .map(({ subtask, parent }) => ({ kind: "subtask" as const, task: parent, subtask }));
}
