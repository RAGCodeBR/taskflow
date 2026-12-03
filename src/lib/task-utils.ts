import {
  endOfDay,
  endOfMonth,
  endOfWeek,
  isAfter,
  isBefore,
  isWithinInterval,
  startOfDay,
  startOfMonth,
  startOfWeek,
  addDays,
  parseISO,
} from "date-fns";

export type DateFilter =
  | "all"
  | "today"
  | "due_today"
  | "tomorrow"
  | "this_week"
  | "this_month"
  | "overdue"
  | "no_due"
  | "completed"
  | "pending";

export const dateFilterLabels: Record<DateFilter, string> = {
  all: "Todas",
  today: "Hoje",
  due_today: "Vence hoje",
  tomorrow: "Amanhã",
  this_week: "Semana",
  this_month: "Mês",
  overdue: "Atrasadas",
  no_due: "Sem prazo",
  completed: "Concluídas",
  pending: "Pendentes",
};

export interface TaskLike {
  id?: string;
  due_date: string | null;
  status: string | null;
  completed_at: string | null;
}

/** A task is complete as soon as either persisted completion marker is present. */
export function isTaskCompleted(task: Partial<Pick<TaskLike, "status" | "completed_at">>): boolean {
  return task.status === "done" || Boolean(task.completed_at);
}

/**
 * A parent task cannot be considered concluded while it still has an open
 * subtask.  This also repairs the display of legacy records that were marked
 * as done before every subtask was completed.
 */
export function normalizeTasksWithOpenSubtasks<
  T extends TaskLike & { id: string; status_id?: string | null },
>(tasks: T[], openSubtaskTaskIds: Set<string>, openStatusId?: string | null): T[] {
  return tasks.map((task) => {
    const markedDone = task.status === "done" || !!task.completed_at;
    if (!markedDone || !openSubtaskTaskIds.has(task.id)) return task;

    return {
      ...task,
      status: "todo",
      completed_at: null,
      ...("status_id" in task ? { status_id: openStatusId ?? null } : {}),
    } as T;
  });
}

export function filtersSubtaskDeadline(filter?: DateFilter) {
  return filter === "today" || filter === "due_today" || filter === "tomorrow" ||
    filter === "this_week" || filter === "this_month" || filter === "overdue";
}

export function subtaskDeadlineMatches(
  subtask: { due_date: string | null; done: boolean; completed_at: string | null },
  filter: DateFilter,
) {
  return matchDateFilter({ ...subtask, status: subtask.done ? "done" : null }, filter);
}

export function matchingSubtaskParentIds(
  subtasks: { task_id: string; due_date: string | null; done: boolean; completed_at: string | null }[],
  filter?: DateFilter,
) {
  const ids = new Set<string>();
  if (filter && filtersSubtaskDeadline(filter)) {
    for (const subtask of subtasks) {
      if (subtaskDeadlineMatches(subtask, filter)) ids.add(subtask.task_id);
    }
  }
  return ids;
}

export function matchDateFilter(task: TaskLike, filter: DateFilter): boolean {
  const now = new Date();
  // parseISO keeps a date-only deadline on its calendar day in the user's timezone.
  const due = task.due_date ? parseISO(task.due_date) : null;
  const isDone = isTaskCompleted(task);

  switch (filter) {
    case "all":
      return true;
    case "today":
      if (!due) return false;
      return isWithinInterval(due, { start: startOfDay(now), end: endOfDay(now) });
    case "due_today":
      if (!due || isDone) return false;
      return isWithinInterval(due, { start: startOfDay(now), end: endOfDay(now) });
    case "tomorrow":
      if (!due) return false;
      const t = addDays(now, 1);
      return isWithinInterval(due, { start: startOfDay(t), end: endOfDay(t) });
    case "this_week":
      if (!due) return false;
      return isWithinInterval(due, {
        start: startOfWeek(now, { weekStartsOn: 1 }),
        end: endOfWeek(now, { weekStartsOn: 1 }),
      });
    case "this_month":
      if (!due) return false;
      return isWithinInterval(due, { start: startOfMonth(now), end: endOfMonth(now) });
    case "overdue":
      if (!due || isDone) return false;
      return isBefore(due, startOfDay(now));
    case "no_due":
      return !due;
    case "completed":
      return isDone;
    case "pending":
      return !isDone;
  }
}

export type DueUrgencyState = "overdue" | "today" | "tomorrow" | "soon" | "future" | "none";

/**
 * Same day-diff rules used for the due-date alert on the task card: the whole
 * due day counts as "today" (even past an explicit due time), and only the
 * following day becomes "overdue".
 */
export function dueUrgencyState(task: {
  due_date: string | null;
  status?: string | null;
  completed_at?: string | null;
}): DueUrgencyState {
  const isDone = isTaskCompleted(task);
  if (!task.due_date || isDone) return "none";
  const now = new Date();
  const due = new Date(task.due_date);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const startOfDue = new Date(due.getFullYear(), due.getMonth(), due.getDate());
  const diffDays = Math.round((startOfDue.getTime() - startOfToday.getTime()) / 86_400_000);
  if (diffDays < 0) return "overdue";
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "tomorrow";
  if (diffDays <= 7) return "soon";
  return "future";
}

export const dueUrgencyTextClass: Record<DueUrgencyState, string> = {
  overdue: "font-medium text-destructive",
  today: "font-semibold text-amber-600 dark:text-amber-400",
  tomorrow: "font-medium text-amber-600 dark:text-amber-400",
  soon: "font-medium text-amber-600 dark:text-amber-400",
  future: "text-blue-600 dark:text-blue-400",
  none: "text-muted-foreground",
};

export function taskUrgency(task: TaskLike): "overdue" | "due_today" | "due_soon" | "ok" {
  if (!task.due_date) return "ok";
  if (isTaskCompleted(task)) return "ok";
  const due = new Date(task.due_date);
  const now = new Date();
  if (isWithinInterval(due, { start: startOfDay(now), end: endOfDay(now) })) return "due_today";
  if (isBefore(due, startOfDay(now))) return "overdue";
  if (isAfter(due, now) && isBefore(due, addDays(now, 2))) return "due_soon";
  return "ok";
}

export const priorityLabels = {
  low: "Baixa",
  medium: "Média",
  high: "Alta",
  urgent: "Urgente",
} as const;

export const priorityColors: Record<string, string> = {
  low: "#64748b",
  medium: "#2563eb",
  high: "#f59e0b",
  urgent: "#dc2626",
};

export const statusLabels = {
  todo: "A Fazer",
  in_progress: "Em Andamento",
  review: "Em Revisão",
  done: "Concluído",
} as const;
