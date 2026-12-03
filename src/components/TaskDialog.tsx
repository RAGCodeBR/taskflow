import { saveSubtaskAssignee } from "@/lib/subtask-edit";
import { useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@supabase/supabase-js";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import { useAuth } from "@/hooks/use-auth";
import {
  useAssignableProfiles,
  useClients,
  useColumns,
  useProfiles,
  useTaskStatuses,
  useTaskTags,
  useTaskObjectives,
  type Task,
  type Subtask as CachedSubtask,
} from "@/hooks/use-data";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  Trash2,
  Paperclip,
  MessageSquare,
  Download,
  ExternalLink,
  X,
  Plus,
  Link2,
  Pin,
  ChevronDown,
  ChevronRight,
  Clock3,
  FileText,
  ImageIcon,
  Pencil,
  LockKeyhole,
  Save,
  Check,
  UsersRound,
} from "lucide-react";
import { format } from "date-fns";
import { AttachmentPreviewDialog } from "@/components/AttachmentPreviewDialog";
import { TaskConversationPanel } from "@/components/TaskConversationPanel";
import { FileDropZone } from "@/components/FileDropZone";
import { isTaskAttachmentTooLarge, MAX_TASK_ATTACHMENT_LABEL } from "@/lib/attachment-limits";
import { removeTaskAttachmentAndClientCopy } from "@/lib/sync-task-attachment-to-client";
import { createTaskFileSaver } from "@/lib/task-file-save";
import { RichTextEditor, type PastedEditorImage } from "@/components/RichTextEditor";
import {
  attachImagesToDescription,
  pendingDescriptionImageIds,
  stripPendingDescriptionImages,
  stripStoredDescriptionImages,
} from "@/lib/task-description-images";
import { FieldLinks, LinkedText } from "@/components/LinkedText";
import { SubtaskDialog, type EditableSubtask, type EditableSubtaskAttachment } from "@/components/SubtaskDialog";
import {
  createSubtaskWithOfflineSupport,
  createTaskWithOfflineSupport,
  deleteTaskWithOfflineSupport,
  updateTaskWithOfflineSupport,
} from "@/lib/offline-task-mutations";
import { enqueueOfflineOperation, isNetworkFailure, isOffline, listOfflineOperations } from "@/lib/offline-sync";
import { persistTaskEdit, taskEditError, taskEditPatch } from "@/lib/task-edit";
import { persistTaskCollaborators, refreshTaskListsAfterSave } from "@/lib/task-save";
import { canWriteCachedTaskConversation } from "@/lib/task-conversation-access";
import { subtasksQueryKey } from "@/lib/task-query-keys";
import { useRecordTaskCardOpen } from "@/hooks/use-task-card-activity";
import { usesSidePanelForTaskEditor } from "@/lib/environment-access";
import { pastePlainDescription, pasteSingleLine } from "@/lib/paste-single-line";
import { TaskCardOpenings, TaskPinButton } from "@/components/TaskCardActivity";
import { overlayPendingSubtasks } from "@/lib/offline-task-overlay";
import { groupSubtaskAttachments } from "@/lib/subtask-attachment-groups";
import { formIdSet, formValuesChanged, richTextFormValue } from "@/lib/form-changes";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { UnsavedChangesDialog } from "@/components/UnsavedChangesDialog";
import { addCachedTask, findCachedTask } from "@/lib/query-cache";

interface Props {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  task?: Task | null;
  defaultColumnId?: string | null;
  defaultWorkspaceId?: string;
  recurringMeetingAgendaItemId?: string | null;
  fixedClientId?: string | null;
  fixedClientName?: string | null;
  overlayClassName?: string;
  defaults?: {
    clientId?: string;
    title?: string;
    description?: string;
    dueDate?: string;
    dueTime?: string;
    assigneeId?: string | null;
    priority?: Task["priority"];
  };
}

interface Subtask extends EditableSubtask {
  id: string;
  task_id: string;
  title: string;
  done: boolean;
  position: number;
  due_date: string | null;
  assignee_id: string | null;
  notes: string | null;
  completed_at: string | null;
}
interface PendingMarketingSubtask {
  id: string;
  title: string;
  done: boolean;
  dueDate: string;
  assigneeId: string;
  notes: string;
}
interface PendingSubtaskImage {
  id: string;
  file: File;
  previewUrl: string;
  inline: boolean;
}
interface SubtaskAttachment {
  id: string;
  subtask_id: string;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
}

const isSubtaskImage = (attachment: SubtaskAttachment) =>
  Boolean(attachment.mime_type?.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(attachment.file_name));

function SubtaskFileThumbnail({
  attachment,
  userId,
}: {
  attachment: SubtaskAttachment;
  userId?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const isImage = isSubtaskImage(attachment);

  useEffect(() => {
    if (!isImage) return;
    let active = true;
    let localUrl: string | null = null;
    setSrc(null);
    void (async () => {
      if (userId) {
        const pending = (await listOfflineOperations(userId)).find(
          (operation) => operation.entity === "attachment" && operation.entityId === attachment.id,
        );
        const blob = pending?.payload.blob;
        if (blob instanceof Blob) {
          localUrl = URL.createObjectURL(blob);
          if (active) setSrc(localUrl);
          else URL.revokeObjectURL(localUrl);
          return;
        }
      }
      if (!navigator.onLine) return;
      const { data } = await supabase.storage
        .from("task-attachments")
        .createSignedUrl(attachment.storage_path, 3600);
      if (active && data?.signedUrl) setSrc(data.signedUrl);
    })().catch(() => {
      if (active) setSrc(null);
    });
    return () => {
      active = false;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [attachment.id, attachment.storage_path, isImage, userId]);

  return isImage && src ? (
    <img
      src={src}
      alt={`Miniatura de ${attachment.file_name}`}
      className="h-9 w-9 shrink-0 rounded object-cover"
      onError={() => setSrc(null)}
    />
  ) : (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-muted text-muted-foreground">
      {isImage ? <ImageIcon className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
    </span>
  );
}
interface SubtaskDueChange {
  id: string;
  subtask_id: string;
  old_due_date: string | null;
  new_due_date: string | null;
  reason: string | null;
  created_at: string;
}
interface Comment {
  id: string;
  title: string | null;
  body: string;
  author_id: string;
  created_at: string;
}

const DEFAULT_DEADLINE_TIME = "12:00";
const deadlineToIso = (date: string) =>
  date ? new Date(`${date}T${DEFAULT_DEADLINE_TIME}:00`).toISOString() : null;
const completionDateToIso = (date: string) =>
  date ? new Date(`${date}T${DEFAULT_DEADLINE_TIME}:00`).toISOString() : new Date().toISOString();
const hasDueDateChanged = (previousDueDate: string | null | undefined, nextDueDate: string) =>
  previousDueDate
    ? format(new Date(previousDueDate), "yyyy-MM-dd") !== nextDueDate
    : Boolean(nextDueDate);
const normalizeDueTime = (time: string | null) => time?.slice(0, 5) ?? "";
interface Attachment {
  id: string;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  size_bytes: number | null;
}
const LINK_MIME = "text/uri-list";
const COMPLETED_STATUS_VALUE = "__completed__";
const isImageAttachment = (file: File) => file.type.startsWith("image/");
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Nome da pessoa nos seletores de atribuição. A lista já vem filtrada pelo
 * ambiente escolhido, então marcar a origem de cada nome seria repetir a mesma
 * informação em todas as linhas.
 */
function AssigneeOption({
  profile,
  showAvatar = false,
}: {
  profile: { full_name: string | null; email: string | null; avatar_url?: string | null };
  showAvatar?: boolean;
}) {
  const name = profile.full_name || profile.email || "Usuário sem nome";
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      {showAvatar && <Avatar className="h-5 w-5 shrink-0"><AvatarImage src={profile.avatar_url || undefined} alt={name} /><AvatarFallback className="text-[9px]">{name.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>}
      <span className="truncate">{name}</span>
    </span>
  );
}

export function TaskDialog({
  open,
  onOpenChange,
  task,
  defaultColumnId,
  defaultWorkspaceId,
  recurringMeetingAgendaItemId,
  fixedClientId,
  fixedClientName,
  overlayClassName,
  defaults,
}: Props) {
  const meetingClientLocked = fixedClientId !== undefined;
  const meetingClientId = meetingClientLocked ? fixedClientId ?? null : null;
  const qc = useQueryClient();
  const { user, profile, isAdmin, activeWorkspace, workspaces } = useAuth();
  const { data: cols } = useColumns();
  const { data: clients } = useClients();
  const { data: profiles } = useProfiles();
  const [targetWorkspaceId, setTargetWorkspaceId] = useState<string>(defaultWorkspaceId ?? "");
  // Ao lançar a tarefa em outro ambiente, só as pessoas de lá podem assumi-la.
  const { data: assignableProfiles = [] } = useAssignableProfiles(
    targetWorkspaceId || defaultWorkspaceId || activeWorkspace?.id,
  );
  const { data: statuses = [] } = useTaskStatuses();
  const { data: marketingCategories = [] } = useTaskTags(
    targetWorkspaceId || defaultWorkspaceId || activeWorkspace?.id,
  );
  const { data: marketingObjectives = [] } = useTaskObjectives();
  const targetWorkspace = useMemo(
    () =>
      workspaces.find((workspace) => workspace.id === (task?.workspace_id || targetWorkspaceId || defaultWorkspaceId || activeWorkspace?.id)) ??
      activeWorkspace ??
      null,
    [activeWorkspace, defaultWorkspaceId, targetWorkspaceId, task?.workspace_id, workspaces],
  );
  const isMarketingTask = usesSidePanelForTaskEditor({
    activeWorkspace: activeWorkspace?.slug,
    targetWorkspace: targetWorkspace?.slug,
    editing: Boolean(task),
    email: user?.email,
  });
  const isMarketingPanel = isMarketingTask;
  const showMarketingClassification = targetWorkspace?.slug === "marketing";
  // Conclusão é uma situação da tarefa, não uma coluna adicional. Há uma
  // coluna antiga chamada “Concluído” no quadro; sem este filtro ela aparece
  // junto da opção real de concluir e duplica o seletor do formulário.
  const selectableColumns = useMemo(() => {
    const completedNames = new Set(
      statuses
        .filter((status) => status.is_completed)
        .map((status) => status.name.trim().toLocaleLowerCase("pt-BR")),
    );
    return (cols ?? []).filter(
      (column) => !completedNames.has(column.name.trim().toLocaleLowerCase("pt-BR")),
    );
  }, [cols, statuses]);

  const [title, setTitle] = useState("");
  const taskTitleInputRef = useRef<HTMLInputElement>(null);
  const focusTaskTitleOnSubtaskClose = useRef(false);
  const returningFromSubtask = useRef(false);
  const [savingSubtaskBeforeReturn, setSavingSubtaskBeforeReturn] = useState(false);
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<Task["status"]>("todo");
  const [priority, setPriority] = useState<Task["priority"]>("medium");
  const [categoryId, setCategoryId] = useState("");
  const [objectiveId, setObjectiveId] = useState("");
  const [columnId, setColumnId] = useState<string>("");
  const [clientId, setClientId] = useState<string>("");
  const [additionalClientIds, setAdditionalClientIds] = useState<string[]>([]);
  const [clientPickerOpen, setClientPickerOpen] = useState(false);
  const [clientSearch, setClientSearch] = useState("");
  const [assigneeId, setAssigneeId] = useState<string>("");
  const [assigneePickerOpen, setAssigneePickerOpen] = useState(false);
  const [assigneeSearch, setAssigneeSearch] = useState("");
  const [collaboratorIds, setCollaboratorIds] = useState<string[]>([]);
  const collaboratorsEditedRef = useRef(false);
  const syncedNewTaskCollaboratorsRef = useRef<{ taskId: string; ids: string[] } | null>(null);
  const [collaboratorLoad, setCollaboratorLoad] = useState<{
    taskId: string;
    status: "loading" | "ready" | "error";
    loadedIds?: string[];
  } | null>(null);
  const [collaboratorLoadAttempt, setCollaboratorLoadAttempt] = useState(0);
  const [collaboratorPickerOpen, setCollaboratorPickerOpen] = useState(false);
  const [collaboratorSearch, setCollaboratorSearch] = useState("");
  const [dueDate, setDueDate] = useState<string>("");
  const [dueTime, setDueTime] = useState<string>("");
  const [completionDate, setCompletionDate] = useState<string>("");
  const [dueDateChangeReason, setDueDateChangeReason] = useState("");
  const [currentTaskId, setCurrentTaskId] = useState<string | null>(null);
  const conversationWriteAccess = useQuery({
    queryKey: ["task-conversation-write-access", currentTaskId, user?.id],
    enabled: open && targetWorkspace?.slug === "marketing" && !!currentTaskId,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as any)("can_access_task_conversation", {
        _task_id: currentTaskId,
      });
      if (error) throw error;
      return Boolean(data);
    },
    staleTime: 30_000,
    refetchInterval: () => isOffline() ? false : 15_000,
  });
  const relatedRequest = useRef(0);
  const [relatedLoadFailed, setRelatedLoadFailed] = useState(false);
  const currentTaskIdRef = useRef<string | null>(null);
  const editBaseRef = useRef<Task | null>(null);
  const initialFormValuesRef = useRef<Record<string, unknown> | null>(null);
  const initializedFormRef = useRef<string | null>(null);
  const [isDraft, setIsDraft] = useState(false);
  useRecordTaskCardOpen(open, task?.id);
  const [activeTab, setActiveTab] = useState("subtasks");
  const conversationSectionRef = useRef<HTMLDivElement | null>(null);

  const [subtasks, setSubtasks] = useState<Subtask[]>([]);
  const canWriteMarketingConversationOffline = isOffline() && canWriteCachedTaskConversation({
    taskId: currentTaskId,
    userId: user?.id,
    task,
    collaboratorTaskId: collaboratorLoad?.taskId,
    collaboratorIds,
    subtasks,
  });
  const [pendingMarketingSubtasks, setPendingMarketingSubtasks] = useState<PendingMarketingSubtask[]>([]);
  const [activePendingSubtaskId, setActivePendingSubtaskId] = useState<string | null>(null);
  const [editingPendingSubtaskId, setEditingPendingSubtaskId] = useState<string | null>(null);
  const [pendingSubtaskImages, setPendingSubtaskImages] = useState<Record<string, PendingSubtaskImage[]>>({});
  const pendingSubtaskImagesRef = useRef<Record<string, PendingSubtaskImage[]>>({});
  const pendingSubtaskNotesRef = useRef<Record<string, string>>({});
  const uploadedSubtaskImagesRef = useRef<Record<string, string>>({});
  const [newSubtask, setNewSubtask] = useState("");
  const [newSubtaskDue, setNewSubtaskDue] = useState("");
  const [newSubtaskAssignee, setNewSubtaskAssignee] = useState<string>("");
  const [subtaskDialogOpen, setSubtaskDialogOpen] = useState(false);
  const [subtaskInDialog, setSubtaskInDialog] = useState<Subtask | null>(null);
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [subtaskTitleDraft, setSubtaskTitleDraft] = useState("");
  const [subtaskTitleDrafts, setSubtaskTitleDrafts] = useState<Record<string, string>>({});
  const [subtaskNotesDrafts, setSubtaskNotesDrafts] = useState<Record<string, string>>({});

  const [subDueChanges, setSubDueChanges] = useState<Record<string, SubtaskDueChange[]>>({});
  const [subDueOpen, setSubDueOpen] = useState<Record<string, boolean>>({});
  const [subDueReason, setSubDueReason] = useState<{
    open: boolean;
    subtask: Subtask | null;
    next: string | null;
    reason: string;
  }>({ open: false, subtask: null, next: null, reason: "" });
  const [subDueSaving, setSubDueSaving] = useState(false);
  const [subExpanded, setSubExpanded] = useState<Record<string, boolean>>({});
  const [subAttachments, setSubAttachments] = useState<Record<string, SubtaskAttachment[]>>({});
  const [comments, setComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [pendingDescriptionImages, setPendingDescriptionImages] = useState<PastedEditorImage[]>([]);
  const [saveTaskFile] = useState(createTaskFileSaver);
  const uploadedDescriptionImageIdsRef = useRef(new Map<string, string>());
  const storedDescriptionImagePreviewsRef = useRef(new Map<string, string>());
  const [descriptionImagesUploading, setDescriptionImagesUploading] = useState(false);
  const [showMarketingExtra, setShowMarketingExtra] = useState(false);
  const [fileUploadProgress, setFileUploadProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const uploadingFilesRef = useRef(false);
  const [failedUpload, setFailedUpload] = useState<{ files: File[]; subtask?: Subtask } | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [previewAttachment, setPreviewAttachment] = useState<Attachment | null>(null);
  const canDeleteTask = !!currentTaskId && (!!isAdmin || !task || task.created_by === user?.id);
  // A participant can update a task, but only its creator, responsible person
  // or an administrator may change the list of other participants.
  const canManageCollaborators =
    !task || !!isAdmin || task.created_by === user?.id || task.assignee_id === user?.id;
  const collaboratorsReady =
    !task || (collaboratorLoad?.taskId === task.id && collaboratorLoad.status === "ready");
  const canDeleteSubtask = (subtask: Subtask) =>
    !!isAdmin || subtask.assignee_id !== user?.id || task?.created_by === user?.id;

  const filteredClients = useMemo(() => {
    const term = clientSearch.trim().toLocaleLowerCase("pt-BR");
    const activeClients = (clients ?? []).filter((client) => client.is_active);
    return term
      ? activeClients.filter((client) => client.name.toLocaleLowerCase("pt-BR").includes(term))
      : activeClients;
  }, [clients, clientSearch]);
  const selectedClient = clients?.find((client) => client.id === clientId);
  const filteredAssignees = useMemo(() => {
    const term = assigneeSearch.trim().toLocaleLowerCase("pt-BR");
    return term
      ? assignableProfiles.filter((candidate) =>
          `${candidate.full_name ?? ""} ${candidate.email ?? ""}`
            .toLocaleLowerCase("pt-BR")
            .includes(term),
        )
      : assignableProfiles;
  }, [assignableProfiles, assigneeSearch]);
  const selectedAssignee = assignableProfiles.find((candidate) => candidate.id === assigneeId);
  const filteredCollaborators = useMemo(() => {
    const term = collaboratorSearch.trim().toLocaleLowerCase("pt-BR");
    return term
      ? assignableProfiles.filter((candidate) =>
          `${candidate.full_name ?? ""} ${candidate.email ?? ""}`
            .toLocaleLowerCase("pt-BR")
            .includes(term),
        )
      : assignableProfiles;
  }, [assignableProfiles, collaboratorSearch]);
  const mentionableProfiles = useMemo(
    () => (profiles ?? []).filter((candidate) => candidate.is_active !== false),
    [profiles],
  );
  const mentionQuery = useMemo(() => {
    const match = newComment.match(/(?:^|\s)@([^\n@]*)$/);
    return match ? match[1].trim().toLocaleLowerCase("pt-BR") : null;
  }, [newComment]);
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    return mentionableProfiles
      .filter((candidate) => {
        const label = (candidate.full_name || candidate.email || "").toLocaleLowerCase("pt-BR");
        return label.includes(mentionQuery);
      })
      .slice(0, 5);
  }, [mentionQuery, mentionableProfiles]);
  const taskCreator = useMemo(
    () => profiles?.find((profile) => profile.id === task?.created_by) ?? null,
    [profiles, task?.created_by],
  );
  const taskCreatorName =
    taskCreator?.full_name ||
    taskCreator?.email ||
    (task?.created_by === user?.id ? profile?.full_name || user?.email : null) ||
    "Usuário não identificado";

  const updatePendingSubtaskImages = (next: Record<string, PendingSubtaskImage[]>) => {
    pendingSubtaskImagesRef.current = next;
    setPendingSubtaskImages(next);
  };
  const clearPendingSubtaskImages = () => {
    Object.values(pendingSubtaskImagesRef.current).flat().forEach((image) => { if (image.previewUrl) URL.revokeObjectURL(image.previewUrl); });
    updatePendingSubtaskImages({});
    pendingSubtaskNotesRef.current = {};
    uploadedSubtaskImagesRef.current = {};
  };
  const removePendingSubtaskImage = (subtaskId: string, imageId: string) => {
    const current = pendingSubtaskImagesRef.current;
    const image = current[subtaskId]?.find((item) => item.id === imageId);
    if (image?.previewUrl) URL.revokeObjectURL(image.previewUrl);
    updatePendingSubtaskImages({ ...current, [subtaskId]: (current[subtaskId] ?? []).filter((item) => item.id !== imageId) });
  };
  const addPendingSubtaskEditorImages = (subtaskId: string, images: PastedEditorImage[]) => {
    const accepted = images.filter((image) => isImageAttachment(image.file) && !isTaskAttachmentTooLarge(image.file));
    if (accepted.length !== images.length) toast.error(`Alguns prints ultrapassam o limite de ${MAX_TASK_ATTACHMENT_LABEL} por arquivo.`);
    if (!accepted.length) return;
    updatePendingSubtaskImages({
      ...pendingSubtaskImagesRef.current,
      [subtaskId]: [...(pendingSubtaskImagesRef.current[subtaskId] ?? []), ...accepted.map((image) => ({ id: image.id, file: image.file, previewUrl: image.src, inline: true }))],
    });
  };
  const addPendingSubtaskFiles = (subtaskId: string, files: FileList | null) => {
    if (!files) return;
    const accepted = Array.from(files).filter((file) => {
      if (!isTaskAttachmentTooLarge(file)) return true;
      toast.error(`${file.name} ultrapassa ${MAX_TASK_ATTACHMENT_LABEL}.`);
      return false;
    });
    if (!accepted.length) return;
    updatePendingSubtaskImages({
      ...pendingSubtaskImagesRef.current,
      [subtaskId]: [...(pendingSubtaskImagesRef.current[subtaskId] ?? []), ...accepted.map((file) => ({ id: crypto.randomUUID(), file, previewUrl: file.type.startsWith("image/") ? URL.createObjectURL(file) : "", inline: false }))],
    });
  };

  useEffect(() => {
    if (!open) {
      setFailedUpload(null);
      clearPendingSubtaskImages();
      pendingDescriptionImages.forEach((image) => URL.revokeObjectURL(image.src));
      storedDescriptionImagePreviewsRef.current.forEach((url) => URL.revokeObjectURL(url));
      storedDescriptionImagePreviewsRef.current.clear();
      ++relatedRequest.current;
      initializedFormRef.current = null;
      return;
    }
    if (task?.workspace_id && workspaces.length === 0) return;
    const formKey = task?.id ?? "new";
    if (initializedFormRef.current === formKey) return;
    initializedFormRef.current = formKey;
    ++relatedRequest.current;
    setRelatedLoadFailed(false);
    setComments([]);
    setAttachments([]);
    setSubtasks([]);
    setSubAttachments({});
    collaboratorsEditedRef.current = false;
    syncedNewTaskCollaboratorsRef.current = null;
    editBaseRef.current = task ?? null;
    setActiveTab("subtasks");
    setClientPickerOpen(false);
    setClientSearch("");
    setEditingSubtaskId(null);
    setSubtaskTitleDraft("");
    setSubtaskTitleDrafts({});
    setSubtaskNotesDrafts({});
    setShowMarketingExtra(false);
    setPendingMarketingSubtasks([]);
    setActivePendingSubtaskId(null);
    setEditingPendingSubtaskId(null);
    clearPendingSubtaskImages();
    uploadedDescriptionImageIdsRef.current.clear();
    const initialValues = {
      title: task?.title ?? defaults?.title ?? "",
      description: task ? isMarketingTask ? task.description ?? "" : stripStoredDescriptionImages(task.description ?? "") : defaults?.description ?? "",
      status: task ? task.status === "done" || task.completed_at ? "done" : task.status ?? "todo" : "todo",
      priority: task?.priority ?? defaults?.priority ?? "medium",
      categoryId: task?.tag_id ?? "",
      objectiveId: task?.objective_id ?? "",
      columnId: task?.column_id ?? (task ? "" : defaultColumnId ?? ""),
      targetWorkspaceId: task ? task.workspace_id ?? activeWorkspace?.id ?? "" : defaultWorkspaceId || activeWorkspace?.id || "",
      clientId: meetingClientLocked ? meetingClientId ?? "" : task ? task.client_id ?? "" : defaults?.clientId ?? "",
      additionalClientIds: targetWorkspace?.slug === "marketing" && task ? [...new Set([...(task.additional_client_ids ?? []), task.secondary_client_id].filter((id): id is string => Boolean(id)))] : [],
      assigneeId: task ? task.assignee_id ?? "" : defaults?.assigneeId ?? user?.id ?? "",
      dueDate: task?.due_date ? format(new Date(task.due_date), "yyyy-MM-dd") : task ? "" : defaults?.dueDate ?? "",
      dueTime: task ? normalizeDueTime(task.due_time) : defaults?.dueTime ?? "",
      completionDate: task?.completed_at ? format(new Date(task.completed_at), "yyyy-MM-dd") : "",
    };
    initialFormValuesRef.current = { ...initialValues, description: richTextFormValue(initialValues.description), additionalClientIds: formIdSet(initialValues.additionalClientIds) };
    if (task) {
      setIsDraft(Boolean(task.is_draft));
      setTitle(task.title);
      setDescription(isMarketingTask ? task.description ?? "" : stripStoredDescriptionImages(task.description ?? ""));
      setStatus(task.status === "done" || task.completed_at ? "done" : (task.status ?? "todo"));
      setPriority(task.priority);
      setCategoryId(task.tag_id ?? "");
      setObjectiveId(task.objective_id ?? "");
      setColumnId(task.column_id ?? "");
      setTargetWorkspaceId(task.workspace_id ?? activeWorkspace?.id ?? "");
      setClientId(meetingClientLocked ? meetingClientId ?? "" : task.client_id ?? "");
      setAdditionalClientIds(targetWorkspace?.slug === "marketing" ? [...new Set([...(task.additional_client_ids ?? []), task.secondary_client_id].filter((id): id is string => Boolean(id)))] : []);
      setAssigneeId(task.assignee_id ?? "");
      setDueDate(task.due_date ? format(new Date(task.due_date), "yyyy-MM-dd") : "");
      setDueTime(normalizeDueTime(task.due_time));
      setCompletionDate(task.completed_at ? format(new Date(task.completed_at), "yyyy-MM-dd") : "");
      setDueDateChangeReason("");
      currentTaskIdRef.current = task.id;
      setCurrentTaskId(task.id);
      setNewSubtask("");
      setNewSubtaskDue("");
      setNewSubtaskAssignee("");
      setPendingDescriptionImages([]);
      loadRelated(task.id);
    } else {
      setIsDraft(false);
      setTitle(defaults?.title ?? "");
      setDescription(defaults?.description ?? "");
      setStatus("todo");
      setPriority(defaults?.priority ?? "medium");
      setCategoryId("");
      setObjectiveId("");
      setColumnId(defaultColumnId ?? "");
      setTargetWorkspaceId(defaultWorkspaceId || activeWorkspace?.id || "");
      setClientId(meetingClientLocked ? meetingClientId ?? "" : defaults?.clientId ?? "");
      setAdditionalClientIds([]);
      setAssigneeId(defaults?.assigneeId ?? user?.id ?? "");
      setCollaboratorIds([]);
      setDueDate(defaults?.dueDate ?? "");
      setDueTime(defaults?.dueTime ?? "");
      setCompletionDate("");
      setDueDateChangeReason("");
      currentTaskIdRef.current = null;
      setCurrentTaskId(null);
      setSubtasks([]);
      setComments([]);
      setAttachments([]);
      setPendingDescriptionImages([]);
      setNewComment("");
      setNewSubtask("");
      setNewSubtaskDue("");
      setNewSubtaskAssignee("");
    }
  }, [
    open,
    task,
    defaultColumnId,
    user?.id,
    activeWorkspace?.id,
    workspaces,
    defaultWorkspaceId,
    defaults?.title,
    defaults?.clientId,
    meetingClientLocked,
    meetingClientId,
    defaults?.description,
    defaults?.priority,
    defaults?.assigneeId,
    defaults?.dueDate,
    defaults?.dueTime,
  ]);

  useEffect(() => {
    if (!open || !task?.id) {
      setCollaboratorLoad(null);
      return;
    }
    let cancelled = false;
    const taskId = task.id;
    setCollaboratorIds([]);
    setCollaboratorLoad({ taskId, status: "loading" });
    void (async () => {
      const { data, error } = await (supabase.from("task_collaborators") as any)
        .select("collaborator_id")
        .eq("task_id", taskId);
      if (cancelled) return;
      if (error) {
        setCollaboratorLoad({ taskId, status: "error" });
        toast.error(taskEditError(error, "Não foi possível carregar os participantes da tarefa."));
        return;
      }
      const loadedIds = (data ?? []).map(
        (collaborator: { collaborator_id: string }) => collaborator.collaborator_id,
      );
      if (!collaboratorsEditedRef.current) setCollaboratorIds(loadedIds);
      setCollaboratorLoad({ taskId, status: "ready", loadedIds });
    })();
    return () => {
      cancelled = true;
    };
  }, [open, task?.id, collaboratorLoadAttempt]);

  useEffect(() => {
    if (!open || activeTab !== "comments" || !currentTaskId) return;
    const frame = requestAnimationFrame(() =>
      conversationSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open, activeTab, currentTaskId]);

  const loadRelated = async (taskId: string) => {
    const version = ++relatedRequest.current;
    const [s, c, a, subFiles] = await Promise.all([
      supabase.from("subtasks").select("*").eq("task_id", taskId).order("position").order("id"),
      supabase.from("comments").select("*").eq("task_id", taskId).order("created_at"),
      supabase.from("attachments").select("*").eq("task_id", taskId).order("created_at"),
      supabase.from("subtask_attachments").select("*").eq("task_id", taskId).order("created_at"),
    ]);
    if (version !== relatedRequest.current) return;
    let pendingAttachments: Awaited<ReturnType<typeof listOfflineOperations>> = [];
    if (user?.id) {
      try {
        pendingAttachments = await listOfflineOperations(user.id);
      } catch {
        // The server list remains usable when the local offline store is unavailable.
      }
    }
    if (version !== relatedRequest.current || taskId !== currentTaskIdRef.current) return;
    const loadedSubtasks = overlayPendingSubtasks(s.data ?? [], pendingAttachments, new Set([taskId]));
    if (!s.error) setSubtasks(loadedSubtasks.map((row) => ({ ...row, notes: row.notes ?? null })));
    setRelatedLoadFailed(Boolean(s.error || c.error || a.error || subFiles.error));
    const groupedSubFiles = groupSubtaskAttachments(
      loadedSubtasks.map((subtask) => subtask.id),
      (subFiles.data ?? []) as SubtaskAttachment[],
      pendingAttachments,
    );
    if (!s.error && !subFiles.error) setSubAttachments(groupedSubFiles);
    if (!c.error) setComments((c.data ?? []) as Comment[]);
    if (!a.error) setAttachments((a.data ?? []) as Attachment[]);
  };

  useEffect(() => {
    if (!open || !currentTaskId) return;
    let timer: ReturnType<typeof setTimeout>;
    const reloadVisible = () => {
      if (document.hidden || isOffline()) return;
      clearTimeout(timer);
      timer = setTimeout(() => void loadRelated(currentTaskId), 200);
    };
    document.addEventListener("visibilitychange", reloadVisible);
    window.addEventListener("online", reloadVisible);
    const channel = supabase
      .channel(`task-comments-${currentTaskId}-${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "subtasks", filter: `task_id=eq.${currentTaskId}` }, reloadVisible)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "comments",
          filter: `task_id=eq.${currentTaskId}`,
        },
        ({ new: comment }: { new: Record<string, unknown> }) => {
          setComments((existing) =>
            existing.some((item) => item.id === comment.id)
              ? existing
              : [...existing, comment as unknown as Comment],
          );
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "comments",
          filter: `task_id=eq.${currentTaskId}`,
        },
        ({ old: comment }: { old: { id: string } }) =>
          setComments((existing) => existing.filter((item) => item.id !== comment.id)),
      )
      .subscribe();

    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", reloadVisible);
      window.removeEventListener("online", reloadVisible);
      supabase.removeChannel(channel);
    };
  }, [open, currentTaskId]);

  // Um anexo sobe via upload direto no Storage, sem passar pelo cache do
  // react-query — a sessão que fez o upload já atualiza o próprio estado local.
  // Sem isto, quem está com a tarefa aberta em outra sessão (outro ambiente,
  // outra aba) só vê o anexo novo ao recarregar a página.
  useEffect(() => {
    if (!open || !currentTaskId) return;
    const channel = supabase
      .channel(`task-attachments-${currentTaskId}-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "attachments",
          filter: `task_id=eq.${currentTaskId}`,
        },
        ({ new: attachment }: { new: Record<string, unknown> }) => {
          setAttachments((existing) =>
            existing.some((item) => item.id === attachment.id)
              ? existing
              : [...existing, attachment as unknown as Attachment],
          );
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: "attachments",
          filter: `task_id=eq.${currentTaskId}`,
        },
        ({ old: attachment }: { old: { id: string } }) =>
          setAttachments((existing) => existing.filter((item) => item.id !== attachment.id)),
      )
      .subscribe((status: string, err?: Error) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || err) {
          console.warn("[attachments realtime] canal não conectou:", status, err);
        }
      });

    return () => {
      supabase.removeChannel(channel);
    };
  }, [open, currentTaskId]);

  const syncCollaborators = async (taskId: string, client: typeof supabase = supabase) => {
    if (!canManageCollaborators) return;
    if (task && (!collaboratorsReady || task.id !== taskId)) {
      throw new Error("Aguarde carregar os colaboradores desta tarefa antes de salvar.");
    }
    const loadedIds = task ? collaboratorLoad?.loadedIds ?? []
      : syncedNewTaskCollaboratorsRef.current?.taskId === taskId ? syncedNewTaskCollaboratorsRef.current.ids : [];
    const changed = await persistTaskCollaborators(client, taskId, loadedIds, collaboratorIds);
    if (!task) syncedNewTaskCollaboratorsRef.current = { taskId, ids: [...collaboratorIds] };
    if (changed) void qc.invalidateQueries({ queryKey: ["task_collaborators"] }).catch(() => {});
  };

  const toggleCollaborator = (collaboratorId: string) => {
    collaboratorsEditedRef.current = true;
    setCollaboratorIds((current) =>
      current.includes(collaboratorId)
        ? current.filter((id) => id !== collaboratorId)
        : [...current, collaboratorId],
    );
  };

  // Trocar o ambiente troca o elenco disponível. Em vez de limpar tudo na hora,
  // espera a lista do novo ambiente chegar e descarta apenas quem não existe
  // lá — assim você não perde a si mesmo como responsável ao lançar numa
  // equipe da qual também faz parte. Só vale na criação: numa tarefa que já
  // existe, um responsável fora da lista (inativo, por exemplo) é preservado.
  useEffect(() => {
    if (task || !open || assignableProfiles.length === 0) return;
    const disponiveis = new Set(assignableProfiles.map((profile) => profile.id));
    setAssigneeId((atual) => (atual && !disponiveis.has(atual) ? "" : atual));
    setCollaboratorIds((atuais) => atuais.filter((id) => disponiveis.has(id)));
  }, [assignableProfiles, task, open]);

  const buildPayload = () => {
    const matchingStatus = statuses.find((item) =>
      status === "done" ? item.is_completed : !item.is_completed,
    );
    return {
      title: title.trim() || "Sem título",
      // No Marketing, imagens salvas conservam sua posição no texto pelo ID do
      // anexo. Prévia blob nunca é persistida; nos demais ambientes os prints
      // continuam aparecendo apenas em Arquivos.
      description: (isMarketingTask
        ? stripPendingDescriptionImages(description)
        : stripStoredDescriptionImages(stripPendingDescriptionImages(description))) || null,
      status,
      status_id: matchingStatus?.id ?? null,
      priority,
      column_id: columnId || null,
      client_id: meetingClientLocked ? meetingClientId : clientId || null,
      ...(targetWorkspace?.slug === "marketing" ? { secondary_client_id: additionalClientIds[0] ?? null, additional_client_ids: additionalClientIds } : {}),
      assignee_id: assigneeId || null,
      due_date: deadlineToIso(dueDate),
      due_time: dueDate ? dueTime || null : null,
      completed_at: status === "done" ? completionDateToIso(completionDate) : null,
      // Marketing uses one category per task. Other environments keep their
      // current primary label untouched when a task is edited.
      tag_id: showMarketingClassification ? categoryId || null : task?.tag_id ?? null,
      objective_id: showMarketingClassification ? objectiveId || null : task?.objective_id ?? null,
    };
  };

  // React can retain the previous user while Supabase refreshes or clears an
  // expired token. Database writes must use the live session so they are sent
  // as `authenticated`, not `anon` (which RLS correctly rejects).
  const getAuthenticatedUser = async () => {
    const { data: { session }, error } = await supabase.auth.getSession();
    if (error) throw error;
    if (!session?.access_token || session.user.id !== user?.id) {
      toast.error("Sua sessão expirou. Entre novamente para criar uma tarefa.");
      return null;
    }
    const { data: verified, error: authError } = await supabase.auth.getUser(session.access_token);
    if (authError && isNetworkFailure(authError)) throw authError;
    if (authError || verified.user?.id !== session.user.id) {
      toast.error("Não foi possível validar sua sessão. Entre novamente para criar uma tarefa.");
      return null;
    }
    const url = import.meta.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const publishableKey =
      import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || process.env.SUPABASE_PUBLISHABLE_KEY;
    if (!url || !publishableKey) {
      toast.error("A conexão com o Supabase não está configurada.");
      return null;
    }

    // Use the current access token explicitly for task creation. This avoids a
    // stale internal auth state causing PostgREST to receive the request as anon.
    const authenticatedClient = createClient<Database>(url, publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: `Bearer ${session.access_token}` } },
    });
    return { user: session.user, client: authenticatedClient };
  };

  // Ensures a task row exists so sub-features (subtasks/comments/files) can attach.
  // Auto-creates a draft when the dialog is in "new task" mode.
  const ensureTask = async (): Promise<string | null> => {
    const existingId = currentTaskIdRef.current ?? currentTaskId;
    if (existingId) return existingId;
    if (!title.trim()) {
      toast.error("Defina um título antes de adicionar itens");
      return null;
    }
    if (!dueDate) {
      toast.error("Defina um prazo antes de criar a tarefa");
      return null;
    }
    const authenticated = await getAuthenticatedUser();
    if (!authenticated) return null;
    // Do not use INSERT ... RETURNING here. The tasks SELECT policy checks
    // visibility through can_view_task(), which cannot see a just-inserted row
    // from inside the same RETURNING statement. A client UUID lets us continue
    // with the new task without that second RLS evaluation.
    const taskId = crypto.randomUUID();
    const { error } = await authenticated.client.from("tasks").insert({
      id: taskId,
      ...buildPayload(),
      status: "todo",
      status_id: statuses.find((item) => !item.is_completed)?.id ?? null,
      completed_at: null,
      is_draft: true,
      recurring_meeting_agenda_item_id: recurringMeetingAgendaItemId ?? null,
      workspace_id: targetWorkspaceId || null,
      created_by: authenticated.user.id,
    });
    if (error) {
      toast.error(error.message);
      return null;
    }
    currentTaskIdRef.current = taskId;
    setCurrentTaskId(taskId);
    setIsDraft(true);
    await syncCollaborators(taskId, authenticated.client);
    await supabase
      .from("task_history")
      .insert({ task_id: taskId, user_id: authenticated.user.id, action: "created" });
    qc.invalidateQueries({ queryKey: ["tasks"] });
    return taskId;
  };

  const saveInlineSubtaskDrafts = async () => {
    for (const [id, title] of Object.entries(subtaskTitleDrafts)) {
      const edited = subtasks.find((item) => item.id === id);
      if (edited && title !== edited.title && !(await saveSubtaskTitle(edited, title))) return false;
    }
    for (const [id, notes] of Object.entries(subtaskNotesDrafts)) {
      const edited = subtasks.find((item) => item.id === id);
      if (edited && notes !== (edited.notes ?? "") && !(await updateSubtaskNotes(edited, notes))) return false;
    }
    return true;
  };

  const saveDraft = async (showConversation = false): Promise<boolean> => {
    if (savingRef.current || saving || uploadingFilesRef.current || failedUpload) return false;
    if (!newSubtask.trim() && (newSubtaskDue || newSubtaskAssignee)) {
      toast.error("Informe o título da nova subtarefa ou limpe seus campos antes de salvar.");
      return false;
    }
    if (pendingMarketingSubtasks.some((subtask) => !subtask.title.trim() && (subtask.dueDate || subtask.assigneeId || subtask.done || subtask.notes.trim() || pendingSubtaskImages[subtask.id]?.length))) {
      toast.error("Preencha ou remova a subtarefa sem título.");
      return false;
    }
    if (task && !collaboratorsReady) {
      toast.error("Aguarde carregar os colaboradores desta tarefa antes de salvar.");
      return false;
    }
    if (!title.trim() || !dueDate) {
      toast.error("Informe o título e o prazo para salvar a tarefa em elaboração.");
      return false;
    }
    if (isOffline()) {
      toast.error("Conecte-se à internet para salvar a tarefa em elaboração.");
      return false;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if (!(await saveInlineSubtaskDrafts())) return false;
      const existingId = currentTaskIdRef.current ?? currentTaskId;
      const taskId = existingId ?? (await ensureTask());
      if (!taskId) return false;
      if (existingId && isDraft) {
        const authenticated = await getAuthenticatedUser();
        if (!authenticated) return false;
        const { error } = await authenticated.client.from("tasks").update({
          ...buildPayload(),
          status: "todo",
          status_id: statuses.find((item) => !item.is_completed)?.id ?? null,
          completed_at: null,
          is_draft: true,
        }).eq("id", taskId);
        if (error) throw error;
        await syncCollaborators(taskId, authenticated.client);
      }
      if (!(await commitMarketingSubtasks(taskId))) return false;
      if (!(await commitPendingSubtask(taskId))) return false;
      if (!(await persistPendingSubtaskImages(taskId))) return false;
      const printResult = await uploadDescriptionImages(taskId);
      if (!printResult.allUploaded) {
        toast.error("O rascunho foi salvo, mas um print não foi enviado. Tente novamente.");
        return false;
      }
      await qc.invalidateQueries({ queryKey: ["tasks"] });
      if (showConversation) setActiveTab("comments");
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível salvar o rascunho.");
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const commitPendingSubtask = async (taskId: string, refresh = true): Promise<boolean> => {
    const title = newSubtask.trim();
    if (!title) return true;

    const due = newSubtaskDue;
    const assignee = newSubtaskAssignee;
    const position = subtasks.length;
    const { data, error } = await supabase
      .from("subtasks")
      .insert({
        task_id: taskId,
        title,
        position,
        due_date: deadlineToIso(due),
        assignee_id: assignee || null,
      } as any)
      .select("id, title, done, position, due_date, assignee_id, notes, completed_at")
      .single();

    if (error) {
      toast.error(error.message);
      return false;
    }

    setSubtasks((prev) => [...prev, data as Subtask]);
    setNewSubtask("");
    setNewSubtaskDue("");
    setNewSubtaskAssignee("");
    if (refresh) {
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      void qc.invalidateQueries({ queryKey: ["subtasks"] });
    }
    return true;
  };

  const commitMarketingSubtasks = async (taskId: string): Promise<boolean> => {
    const pending = pendingMarketingSubtasks.filter((item) => item.title.trim());
    if (!pending.length) return true;
    const completedAt = new Date().toISOString();
    const rows = pending.map((subtask, index) => ({
        id: subtask.id,
        task_id: taskId,
        title: subtask.title.trim(),
        done: subtask.done,
        completed_at: subtask.done ? completedAt : null,
        position: subtasks.length + index,
        due_date: deadlineToIso(subtask.dueDate),
        assignee_id: subtask.assigneeId || null,
        notes: stripPendingDescriptionImages(subtask.notes).trim() || null,
    }));
    const { error } = await supabase.from("subtasks").upsert(rows, { onConflict: "id", ignoreDuplicates: true });
    if (error) {
      toast.error(`Não foi possível salvar as subtarefas: ${error.message}`);
      return false;
    }
    setSubtasks((current) => {
      const existing = new Set(current.map((item) => item.id));
      return [...current, ...rows.filter((row) => !existing.has(row.id))];
    });
    const savedIds = new Set(rows.map((row) => row.id));
    for (const subtask of pending) {
      pendingSubtaskNotesRef.current[subtask.id] = subtask.notes;
    }
    setPendingMarketingSubtasks((current) => current.filter((item) => !savedIds.has(item.id)));
    void qc.invalidateQueries({ queryKey: ["subtasks"] }).catch(() => {});
    return true;
  };

  const persistPendingSubtaskImages = async (taskId: string, queueOffline = false): Promise<boolean> => {
    if (!user) return false;
    for (const [subtaskId, images] of Object.entries(pendingSubtaskImagesRef.current)) {
      for (const image of [...images]) {
        if (image.inline && !pendingDescriptionImageIds(pendingSubtaskNotesRef.current[subtaskId] ?? "").has(image.id)) {
          removePendingSubtaskImage(subtaskId, image.id);
          continue;
        }
        let attachmentId = uploadedSubtaskImagesRef.current[image.id];
        if (!attachmentId) {
          const attachment = await saveTaskFile(image.file, { taskId, subtaskId, userId: user.id }, queueOffline);
          attachmentId = attachment.id;
          uploadedSubtaskImagesRef.current[image.id] = attachmentId;
          setSubAttachments((current) => {
            const files = current[subtaskId] ?? [];
            if (files.some((item) => item.id === attachment.id)) return current;
            return { ...current, [subtaskId]: [...files, { ...attachment, subtask_id: subtaskId }] };
          });
        }
        if (!image.inline) {
          removePendingSubtaskImage(subtaskId, image.id);
          delete uploadedSubtaskImagesRef.current[image.id];
          continue;
        }
        const nextNotes = attachImagesToDescription(pendingSubtaskNotesRef.current[subtaskId] ?? "", new Map([[image.id, attachmentId]]));
        const persistedNotes = stripPendingDescriptionImages(nextNotes) || null;
        if (queueOffline) {
          await enqueueOfflineOperation({ userId: user.id, entity: "subtask", action: "update", entityId: subtaskId, payload: { patch: { notes: persistedNotes } } });
        } else {
          const { error } = await supabase.from("subtasks").update({ notes: persistedNotes }).eq("id", subtaskId).select("id").single();
          if (error) { toast.error(`Print enviado, mas a posição na descrição não foi salva: ${error.message}`); return false; }
        }
        pendingSubtaskNotesRef.current[subtaskId] = nextNotes;
        setSubtasks((current) => current.map((item) => item.id === subtaskId ? { ...item, notes: persistedNotes } : item));
        removePendingSubtaskImage(subtaskId, image.id);
        delete uploadedSubtaskImagesRef.current[image.id];
      }
      if (!(pendingSubtaskImagesRef.current[subtaskId] ?? []).length) delete pendingSubtaskNotesRef.current[subtaskId];
    }
    if (Object.keys(pendingSubtaskImagesRef.current).length) await qc.invalidateQueries({ queryKey: ["subtask_attachments"] });
    return true;
  };

  const newTaskPreview = (taskId: string, userId: string, payload: ReturnType<typeof buildPayload>, now: string): Task => ({
    id: taskId,
    ...payload,
    is_draft: false,
    due_time: payload.due_time ?? null,
    assigned_by: null,
    assigned_at: null,
    position: 0,
    color: null,
    created_by: userId,
    tag_id: payload.tag_id ?? null,
    deleted_at: null,
    deleted_by: null,
    archived_at: null,
    archived_reason: null,
    created_at: now,
    updated_at: now,
    card_width: null,
    recurring_meeting_agenda_item_id: recurringMeetingAgendaItemId ?? null,
    workspace_id: targetWorkspaceId || activeWorkspace?.id || null,
    origin_workspace_id: activeWorkspace?.id ?? null,
  });

  const queueTaskLocally = async (
    existingTaskId: string | null,
    createTaskId?: string,
    options: { stayOnTask?: boolean } = {},
  ) => {
    if (!user) throw new Error("Sua sessão local não está disponível.");
    if (canManageCollaborators && collaboratorsEditedRef.current && (!collaboratorsReady || JSON.stringify(formIdSet(collaboratorIds)) !== JSON.stringify(formIdSet(collaboratorLoad?.loadedIds ?? [])))) {
      throw new Error("Conecte-se à internet para salvar alterações nos colaboradores. Suas alterações continuam no formulário.");
    }
    const payload = buildPayload();
    const now = new Date().toISOString();
    let taskId = existingTaskId;

    if (taskId) {
      const localTask =
        editBaseRef.current ?? task ?? findCachedTask<Task>(qc, taskId);
      if (!localTask) throw new Error("Não foi possível localizar a tarefa neste aparelho.");
      await updateTaskWithOfflineSupport({
        userId: user.id,
        task: localTask,
        patch: { ...taskEditPatch(localTask, payload, { preserveDescriptionImages: isMarketingTask }), is_draft: false },
        queryClient: qc,
        forceQueue: true,
      });
    } else {
      taskId = createTaskId ?? crypto.randomUUID();
      const localTask = newTaskPreview(taskId, user.id, payload, now);
      await createTaskWithOfflineSupport({ userId: user.id, task: localTask, queryClient: qc });
      editBaseRef.current = localTask;
      currentTaskIdRef.current = taskId;
      setCurrentTaskId(taskId);
    }

    if (newSubtask.trim()) {
      const localSubtask = {
        id: crypto.randomUUID(),
        task_id: taskId,
        title: newSubtask.trim(),
        done: false,
        position: subtasks.length,
        due_date: deadlineToIso(newSubtaskDue),
        assignee_id: newSubtaskAssignee || null,
        notes: null,
        completed_at: null,
      };
      await createSubtaskWithOfflineSupport({
        userId: user.id,
        workspaceId: activeWorkspace?.id,
        subtask: localSubtask,
        queryClient: qc,
      });
      setSubtasks((current) => [...current, localSubtask as Subtask]);
      setNewSubtask("");
      setNewSubtaskDue("");
      setNewSubtaskAssignee("");
    }

    for (const [index, subtask] of pendingMarketingSubtasks.filter((item) => item.title.trim()).entries()) {
      const localSubtask = {
        id: subtask.id,
        task_id: taskId,
        title: subtask.title.trim(),
        done: subtask.done,
        completed_at: subtask.done ? now : null,
        position: subtasks.length + index,
        due_date: deadlineToIso(subtask.dueDate),
        assignee_id: subtask.assigneeId || null,
        notes: stripPendingDescriptionImages(subtask.notes).trim() || null,
      };
      await createSubtaskWithOfflineSupport({ userId: user.id, workspaceId: activeWorkspace?.id, subtask: localSubtask, queryClient: qc });
      pendingSubtaskNotesRef.current[subtask.id] = subtask.notes;
      setPendingMarketingSubtasks((current) => current.filter((item) => item.id !== subtask.id));
    }

    if (!(await persistPendingSubtaskImages(taskId, true))) throw new Error("Não foi possível guardar as imagens das subtarefas neste aparelho.");

    const printResult = await uploadDescriptionImages(taskId, true);
    if (!printResult.allUploaded) throw new Error("Não foi possível guardar todos os prints neste aparelho. Tente salvar novamente antes de sair.");
    toast.success("Tarefa salva neste aparelho. Será sincronizada ao reconectar.");
    if (options.stayOnTask) {
      rebaseAfterSave(taskId, { ...(editBaseRef.current ?? task ?? {}), ...payload, id: taskId, is_draft: false } as Task);
      return;
    }
    onOpenChange(false);
  };

  /**
   * Depois de salvar sem fechar a tarefa, o que acabou de ser salvo passa a ser
   * a nova base de comparação. Sem isso, o próximo salvamento trataria o prazo
   * como alterado de novo (pedindo outra justificativa e gravando histórico
   * repetido) e refaria a diferença de colaboradores a partir da lista antiga.
   */
  const rebaseAfterSave = (taskId: string, savedTask: Task | null) => {
    if (savedTask) editBaseRef.current = savedTask;
    initialFormValuesRef.current = currentFormValues;
    setDueDateChangeReason("");
    setIsDraft(false);
    collaboratorsEditedRef.current = false;
    if (task) setCollaboratorLoad({ taskId, status: "ready", loadedIds: [...collaboratorIds] });
    setActivePendingSubtaskId(null);
  };

  /**
   * Salva a tarefa. Com `stayOnTask`, a tarefa continua aberta depois de
   * salvar ("Salvar e sair" dos detalhes de uma subtarefa nova volta para a
   * tarefa). Sem a opção, o editor fecha, como no botão Salvar.
   */
  const writeOnlineTask = async (
    existingTaskId: string | null,
    options: { stayOnTask?: boolean },
    preview?: Task,
  ) => {
    let authenticated: Awaited<ReturnType<typeof getAuthenticatedUser>>;
    try {
      authenticated = await getAuthenticatedUser();
    } catch (error) {
      if (!isNetworkFailure(error)) {
        toast.error(
          error instanceof Error ? error.message : "Não foi possível validar sua sessão.",
        );
        return;
      }
      try {
        await queueTaskLocally(existingTaskId, preview?.id, options);
      } catch (localError) {
        toast.error(
          localError instanceof Error
            ? localError.message
            : "Não foi possível salvar a tarefa neste aparelho.",
        );
      }
      return;
    }
    if (!authenticated) return;
    let parentConfirmed = false;
    try {
      const payload = buildPayload();
      let savedTaskId = existingTaskId;
      let savedTaskRow: Task | null = null;
      if (existingTaskId) {
        const original = editBaseRef.current;
        const previousDueDate = original?.due_date ?? null;
        const dueDateChanged = hasDueDateChanged(previousDueDate, dueDate);
        // Definir o primeiro prazo não é uma alteração. A justificativa só é
        // obrigatória a partir da segunda definição/alteração do prazo.
        const dueChangeReason =
          dueDateChanged && previousDueDate ? dueDateChangeReason.trim() : null;
        if (dueDateChanged && previousDueDate && !dueChangeReason) {
          toast.error("Informe a justificativa para alterar o prazo da tarefa.");
          return;
        }
        const patch = original ? taskEditPatch(original, payload, { preserveDescriptionImages: isMarketingTask }) : payload;
        const handingOffManagement = !!original && !isAdmin && original.created_by !== user?.id &&
          original.assignee_id === user?.id && patch.assignee_id !== undefined && patch.assignee_id !== original.assignee_id;
        if (handingOffManagement) await syncCollaborators(existingTaskId, authenticated.client);
        savedTaskRow = await persistTaskEdit(
          authenticated.client, existingTaskId, { ...patch, is_draft: false }, qc,
        );
        parentConfirmed = true;
        if (dueDateChanged && previousDueDate) {
          const { error: historyError } = await authenticated.client.from("task_due_date_changes").insert({
            task_id: existingTaskId,
            user_id: authenticated.user.id,
            old_due_date: previousDueDate,
            new_due_date: payload.due_date,
            reason: dueChangeReason,
          });
          if (historyError) throw historyError;
        }
        if (!handingOffManagement) await syncCollaborators(existingTaskId, authenticated.client);
        await authenticated.client
          .from("task_history")
          .insert({ task_id: existingTaskId, user_id: authenticated.user.id, action: "updated" });
        if (!(await commitMarketingSubtasks(existingTaskId))) return;
        if (!(await commitPendingSubtask(existingTaskId, false))) return;
      } else {
        if (!preview || preview.created_by !== authenticated.user.id) {
          throw new Error("Sua sessão mudou. Reabra a tarefa antes de salvar.");
        }
        const taskId = preview.id;
        // INSERT ... RETURNING may fail the task visibility policy on a fresh row.
        const { error } = await authenticated.client.from("tasks").insert({
          ...payload, id: taskId, created_by: authenticated.user.id,
          is_draft: false, workspace_id: preview.workspace_id,
          recurring_meeting_agenda_item_id: preview.recurring_meeting_agenda_item_id,
        });
        if (error) throw error;
        savedTaskRow = preview;
        parentConfirmed = true;
        currentTaskIdRef.current = taskId;
        editBaseRef.current = savedTaskRow;
        setCurrentTaskId(taskId);
        savedTaskId = taskId;
        await qc.cancelQueries({ queryKey: ["tasks", authenticated.user.id] });
        addCachedTask(qc, savedTaskRow);
        await Promise.all([
          authenticated.client.from("task_history").insert({ task_id: taskId, user_id: authenticated.user.id, action: "created" }),
          syncCollaborators(taskId, authenticated.client),
        ]);
        if (!(await commitMarketingSubtasks(taskId))) return;
        if (!(await commitPendingSubtask(taskId, false))) return;
      }
      if (savedTaskId) {
        if (!(await persistPendingSubtaskImages(savedTaskId))) return;
        const printResult = await uploadDescriptionImages(savedTaskId);
        if (!printResult.allUploaded) {
          toast.error("A tarefa foi salva, mas um ou mais prints não foram enviados. Tente salvar novamente.");
          return;
        }
      }
      toast.success(currentTaskId || task ? "Tarefa atualizada" : "Tarefa criada");
      if (options.stayOnTask && savedTaskId) {
        if (!existingTaskId || !savedTaskRow) {
          const { data } = await authenticated.client.from("tasks").select("*").eq("id", savedTaskId).maybeSingle();
          savedTaskRow = (data as Task | null) ?? savedTaskRow;
        }
        rebaseAfterSave(savedTaskId, savedTaskRow);
      } else {
        onOpenChange(false);
      }
      refreshTaskListsAfterSave(qc);
    } catch (error) {
      if (isNetworkFailure(error) && !parentConfirmed) {
        try {
          await queueTaskLocally(existingTaskId, preview?.id, options);
        } catch (localError) {
          toast.error(
            localError instanceof Error
              ? localError.message
              : "Não foi possível salvar a tarefa neste aparelho.",
          );
        }
      } else {
        toast.error(taskEditError(error));
      }
    }
  };

  // React Query exposes this preview only while the entire write is in flight.
  // The offline mirror receives the parent only after the server acknowledges it.
  const createTask = useMutation({
    mutationKey: ["create-task", user?.id, activeWorkspace?.id],
    networkMode: "always",
    retry: false,
    gcTime: 0,
    mutationFn: ({ preview, options }: { preview: Task; options: { stayOnTask?: boolean } }) =>
      writeOnlineTask(null, options, preview),
  });

  const persistForm = async (options: { stayOnTask?: boolean } = {}) => {
    if (!newSubtask.trim() && (newSubtaskDue || newSubtaskAssignee)) {
      toast.error("Informe o título da nova subtarefa ou limpe seus campos antes de salvar.");
      return;
    }
    if (pendingMarketingSubtasks.some((subtask) => !subtask.title.trim() && (subtask.dueDate || subtask.assigneeId || subtask.done || subtask.notes.trim() || pendingSubtaskImages[subtask.id]?.length))) {
      toast.error("Preencha ou remova a subtarefa sem título.");
      return;
    }
    if (task && !collaboratorsReady && !isOffline()) {
      toast.error("Aguarde carregar os colaboradores desta tarefa antes de salvar.");
      return;
    }
    if (!title.trim()) {
      toast.error("Informe o título da tarefa principal.");
      return;
    }
    if (
      status === "done" &&
      (subtasks.some((subtask) => !subtask.done) || pendingMarketingSubtasks.some((subtask) => subtask.title.trim() && !subtask.done) || Boolean(newSubtask.trim()))
    ) {
      toast.error("Conclua todas as subtarefas antes de concluir a tarefa.");
      return;
    }
    const existingTaskId = currentTaskIdRef.current ?? currentTaskId;
    try {
      if (!(await saveInlineSubtaskDrafts())) return;
    } catch (error) {
      toast.error(taskEditError(error, "Não foi possível salvar as alterações das subtarefas."));
      return;
    }
    if (isOffline()) {
      if (!existingTaskId && !dueDate) {
        toast.error("Prazo é obrigatório para criar uma tarefa");
        return;
      }
      try {
        await queueTaskLocally(existingTaskId, undefined, options);
      } catch (error) {
        toast.error(
          error instanceof Error
            ? error.message
            : "Não foi possível salvar a tarefa neste aparelho.",
        );
      }
      return;
    }
    if (!existingTaskId && !dueDate) {
      toast.error("Prazo é obrigatório para criar uma tarefa");
      return;
    }
    if (existingTaskId) {
      await writeOnlineTask(existingTaskId, options);
    } else if (user) {
      const preview = newTaskPreview(crypto.randomUUID(), user.id, buildPayload(), new Date().toISOString());
      await createTask.mutateAsync({ preview, options });
    } else {
      toast.error("Entre novamente para criar a tarefa.");
    }
  };

  const save = async (options: { stayOnTask?: boolean } = {}) => {
    if (savingRef.current || saving || uploadingFilesRef.current || failedUpload) return;
    savingRef.current = true;
    setSaving(true);
    try {
      await persistForm(options);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const remove = async () => {
    if (saving || uploadingFilesRef.current || !currentTaskId) return;
    if (!confirm("Mover esta tarefa para a lixeira? Você pode restaurá-la depois.")) return;
    if (!user) return toast.error("Sua sessão local não está disponível.");
    const localTask =
      task ?? findCachedTask<Task>(qc, currentTaskId);
    if (!localTask) return toast.error("Não foi possível localizar a tarefa neste aparelho.");
    try {
      await deleteTaskWithOfflineSupport({ userId: user.id, task: localTask, queryClient: qc });
    } catch (error) {
      return toast.error(
        error instanceof Error ? error.message : "Não foi possível excluir a tarefa.",
      );
    }
    toast.success("Tarefa movida para a lixeira");
    onOpenChange(false);
  };

  // Subtasks
  const addSubtask = async () => {
    if (!newSubtask.trim()) return;
    if (isMarketingPanel) {
      setPendingMarketingSubtasks((current) => [...current, {
        id: crypto.randomUUID(),
        title: newSubtask.trim(),
        done: false,
        dueDate: newSubtaskDue,
        assigneeId: newSubtaskAssignee,
        notes: "",
      }]);
      setNewSubtask("");
      setNewSubtaskDue("");
      setNewSubtaskAssignee("");
      return;
    }
    const tid = await ensureTask();
    if (!tid) return;
    await commitPendingSubtask(tid);
  };

  const addMarketingSubtaskRow = () => {
    const emptyRow = pendingMarketingSubtasks.find((item) => !item.title.trim());
    if (emptyRow) {
      setEditingPendingSubtaskId(emptyRow.id);
      document.getElementById(`pending-subtask-title-${emptyRow.id}`)?.focus();
      return;
    }
    const id = crypto.randomUUID();
    setEditingPendingSubtaskId(id);
    setPendingMarketingSubtasks((current) => [...current, {
      id, title: "", done: false, dueDate: "", assigneeId: "", notes: "",
    }]);
  };
  const removeMarketingSubtaskRow = (id: string) => {
    for (const image of pendingSubtaskImagesRef.current[id] ?? []) if (image.previewUrl) URL.revokeObjectURL(image.previewUrl);
    const next = { ...pendingSubtaskImagesRef.current };
    delete next[id];
    updatePendingSubtaskImages(next);
    if (activePendingSubtaskId === id) setActivePendingSubtaskId(null);
    if (editingPendingSubtaskId === id) setEditingPendingSubtaskId(null);
    setPendingMarketingSubtasks((current) => current.filter((item) => item.id !== id));
  };

  const openNewSubtaskDialog = async () => {
    const tid = await ensureTask();
    if (!tid) return;
    setSubtaskInDialog(null);
    setSubtaskDialogOpen(true);
  };

  const openSubtaskDialog = (subtask: Subtask) => {
    setSubtaskInDialog({ ...subtask, title: subtaskTitleDrafts[subtask.id] ?? subtask.title, notes: subtaskNotesDrafts[subtask.id] ?? subtask.notes });
    setSubtaskDialogOpen(true);
    if (!subAttachments[subtask.id]) void loadSubAttachments(subtask.id);
  };

  const handleSubtaskDialogSaved = (savedSubtask: EditableSubtask) => {
    const parentId = currentTaskIdRef.current ?? currentTaskId ?? task?.id;
    if (!parentId) return;
    setSubtaskTitleDrafts((current) => { const next = { ...current }; delete next[savedSubtask.id]; return next; });
    setSubtaskNotesDrafts((current) => { const next = { ...current }; delete next[savedSubtask.id]; return next; });
    setSubtasks((current) => {
      const exists = current.some((subtask) => subtask.id === savedSubtask.id);
      return exists
        ? current.map((subtask) => (subtask.id === savedSubtask.id ? { ...subtask, ...savedSubtask } : subtask))
        : [...current, { ...savedSubtask, task_id: parentId }];
    });
    setNewSubtask("");
    setNewSubtaskDue("");
    setNewSubtaskAssignee("");
  };

  const handleSubtaskAttachmentSaved = (attachment: EditableSubtaskAttachment) => {
    setSubAttachments((current) => {
      const existing = current[attachment.subtask_id] ?? [];
      if (existing.some((item) => item.id === attachment.id)) return current;
      return { ...current, [attachment.subtask_id]: [...existing, attachment] };
    });
  };

  const toggleSubtask = async (st: Subtask) => {
    const nextDone = !st.done;
    const nextCompletedAt = nextDone ? new Date().toISOString() : null;
    const offline = Boolean(user && isOffline());
    if (user && offline) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "subtask",
        action: "update",
        entityId: st.id,
        payload: { patch: { done: nextDone } },
      });
    } else {
      const { error } = await supabase.from("subtasks").update({ done: nextDone }).eq("id", st.id).select("id").single();
      if (error) {
        toast.error(error.message);
        return;
      }
    }
    setSubtasks((current) =>
      current.map((item) =>
        item.id === st.id ? { ...item, done: nextDone, completed_at: nextCompletedAt } : item,
      ),
    );
    qc.setQueryData<CachedSubtask[]>(subtasksQueryKey(user?.id, activeWorkspace?.id), (current) =>
      current?.map((item) =>
        item.id === st.id ? { ...item, done: nextDone, completed_at: nextCompletedAt } : item,
      ),
    );
    if (offline) {
      toast.success("Alteração salva neste aparelho. Será sincronizada ao reconectar.");
    } else {
      void qc.invalidateQueries({ queryKey: ["subtasks"] });
    }
  };
  const deleteSubtask = async (id: string) => {
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "subtask",
        action: "delete",
        entityId: id,
        payload: {},
      });
      setSubtasks((current) => current.filter((item) => item.id !== id));
      toast.success("ExclusÃ£o salva neste aparelho. SerÃ¡ sincronizada ao reconectar.");
      return;
    }
    const { error } = await supabase.from("subtasks").delete().eq("id", id).select("id").single();
    if (error) { toast.error("Não foi possível excluir a subtarefa."); return; }
    setSubtasks((current) => current.filter((s) => s.id !== id));
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
  };
  const startEditingSubtaskTitle = (subtask: Subtask) => {
    setEditingSubtaskId(subtask.id);
    setSubtaskTitleDraft(subtaskTitleDrafts[subtask.id] ?? subtask.title);
  };
  const saveSubtaskTitle = async (subtask: Subtask, value: string) => {
    const nextTitle = value.trim();
    if (!nextTitle) {
      toast.error("O título da subtarefa não pode ficar vazio.");
      return false;
    }
    if (nextTitle === subtask.title) {
      setEditingSubtaskId((current) => (current === subtask.id ? null : current));
      return true;
    }
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "subtask",
        action: "update",
        entityId: subtask.id,
        payload: { patch: { title: nextTitle } },
      });
      setSubtasks((current) =>
        current.map((item) => (item.id === subtask.id ? { ...item, title: nextTitle } : item)),
      );
      setEditingSubtaskId((current) => (current === subtask.id ? null : current));
      toast.success("AlteraÃ§Ã£o salva neste aparelho. SerÃ¡ sincronizada ao reconectar.");
      return true;
    }

    const { error } = await supabase
      .from("subtasks")
      .update({ title: nextTitle })
      .eq("id", subtask.id).select("id").single();
    if (error) {
      toast.error(error.message);
      return false;
    }

    setSubtasks((current) =>
      current.map((item) => (item.id === subtask.id ? { ...item, title: nextTitle } : item)),
    );
    setEditingSubtaskId((current) => (current === subtask.id ? null : current));
    return true;
  };
  const applySubtaskDue = async (st: Subtask, next: string | null, reason?: string) => {
    const prev = st.due_date;
    setSubDueSaving(true);
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "subtask",
        action: "update",
        entityId: st.id,
        payload: { patch: { due_date: next } },
      });
      setSubtasks((current) =>
        current.map((item) => (item.id === st.id ? { ...item, due_date: next } : item)),
      );
      setSubDueSaving(false);
      toast.success("Prazo salvo neste aparelho. SerÃ¡ sincronizado ao reconectar.");
      return true;
    }
    const { error } = await supabase.from("subtasks").update({ due_date: next }).eq("id", st.id).select("id").single();
    if (error) {
      setSubDueSaving(false);
      toast.error(`Não foi possível salvar o prazo: ${error.message}`);
      return false;
    }

    setSubtasks((current) =>
      current.map((subtask) => (subtask.id === st.id ? { ...subtask, due_date: next } : subtask)),
    );
    if (user) {
      const { error: historyError } = await supabase.from("subtask_due_date_changes").insert({
        subtask_id: st.id,
        old_due_date: prev,
        new_due_date: next,
        reason: reason?.trim() || null,
        user_id: user.id,
      });
      if (historyError) {
        toast.warning("Prazo atualizado, mas não foi possível registrar a justificativa.");
      }
      if (subDueOpen[st.id]) void loadSubDueChanges(st.id);
    }
    setSubDueSaving(false);
    void qc.invalidateQueries({ queryKey: ["subtasks"] });
    toast.success("Prazo da subtarefa atualizado");
    return true;
  };

  const updateSubtaskDue = async (st: Subtask, isoOrEmpty: string) => {
    const next = deadlineToIso(isoOrEmpty);
    const prev = st.due_date;
    if (next === prev) return;
    if (!prev) {
      await applySubtaskDue(st, next);
      return;
    }
    setSubDueReason({ open: true, subtask: st, next, reason: "" });
  };
  const loadSubDueChanges = async (subtaskId: string) => {
    const { data } = await supabase
      .from("subtask_due_date_changes")
      .select("*")
      .eq("subtask_id", subtaskId)
      .order("created_at", { ascending: false });
    setSubDueChanges((prev) => ({ ...prev, [subtaskId]: (data ?? []) as SubtaskDueChange[] }));
  };
  const toggleSubDueHistory = async (subtaskId: string) => {
    const willOpen = !subDueOpen[subtaskId];
    setSubDueOpen((prev) => ({ ...prev, [subtaskId]: willOpen }));
    if (willOpen && !subDueChanges[subtaskId]) await loadSubDueChanges(subtaskId);
  };
  const updateSubtaskAssignee = async (st: Subtask, value: string) => {
    const next = value === "none" ? null : value;
    if (next === st.assignee_id) return;
    try {
      const confirmed = await saveSubtaskAssignee(supabase, st.id, next);
      setSubtasks((current) => current.map((item) => item.id === st.id ? { ...item, assignee_id: confirmed } : item));
      void qc.invalidateQueries({ queryKey: ["subtasks"] });
    } catch (error) {
      toast.error((error as Error).message);
    }
  };
  const updateSubtaskNotes = async (st: Subtask, notes: string) => {
    if (user && isOffline()) {
      await enqueueOfflineOperation({ userId: user.id, entity: "subtask", action: "update", entityId: st.id, payload: { patch: { notes: notes || null } } });
    } else {
      const { error } = await (supabase.from("subtasks") as any)
        .update({ notes: notes || null })
        .eq("id", st.id).select("id").single();
      if (error) { toast.error(error.message); return false; }
    }
    setSubtasks((current) => current.map((s) => (s.id === st.id ? { ...s, notes: notes || null } : s)));
    setSubtaskNotesDrafts((current) => {
      if (current[st.id] !== notes) return current;
      const next = { ...current }; delete next[st.id]; return next;
    });
    return true;
  };
  const loadSubAttachments = async (subtaskId: string) => {
    const version = relatedRequest.current;
    const { data, error } = await (supabase.from("subtask_attachments") as any)
      .select("*")
      .eq("subtask_id", subtaskId)
      .order("created_at");
    if (version !== relatedRequest.current) return;
    if (error) { toast.error("Não foi possível carregar os arquivos da subtarefa."); return; }
    setSubAttachments((prev) => ({ ...prev, [subtaskId]: (data ?? []) as SubtaskAttachment[] }));
  };
  const toggleSubExpanded = async (id: string) => {
    const willOpen = !subExpanded[id];
    setSubExpanded((prev) => ({ ...prev, [id]: willOpen }));
    if (willOpen && !subAttachments[id]) await loadSubAttachments(id);
  };
  const uploadSubFile = async (st: Subtask, file: File): Promise<boolean> => {
    if (!user) return false;
    const tid = currentTaskId ?? (await ensureTask());
    if (!tid) return false;
    const offline = isOffline();
    const attachment = await saveTaskFile(file, { taskId: tid, subtaskId: st.id, userId: user.id }, offline);
    setSubAttachments((prev) => {
      const files = prev[st.id] ?? [];
      if (files.some((item) => item.id === attachment.id)) return prev;
      return { ...prev, [st.id]: [...files, { ...attachment, subtask_id: st.id }] };
    });
    if (offline) toast.success("Arquivo salvo neste aparelho. Será enviado ao reconectar.");
    return true;
  };

  const downloadSubFile = async (att: SubtaskAttachment) => {
    const { data, error } = await supabase.storage
      .from("task-attachments")
      .download(att.storage_path);
    if (error) return toast.error(error.message);
    const url = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = url;
    a.download = att.file_name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  const deleteSubFile = async (att: SubtaskAttachment) => {
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "record",
        action: "delete",
        entityId: att.id,
        payload: { table: "subtask_attachments" },
      });
      setSubAttachments((prev) => ({
        ...prev,
        [att.subtask_id]: (prev[att.subtask_id] ?? []).filter((item) => item.id !== att.id),
      }));
      return;
    }
    await supabase.storage.from("task-attachments").remove([att.storage_path]);
    await (supabase.from("subtask_attachments") as any).delete().eq("id", att.id);
    setSubAttachments((prev) => ({
      ...prev,
      [att.subtask_id]: (prev[att.subtask_id] ?? []).filter((x) => x.id !== att.id),
    }));
  };

  // Comments
  const insertMention = (mentionedProfile: { full_name: string | null; email: string | null }) => {
    const name = mentionedProfile.full_name || mentionedProfile.email;
    if (!name) return;
    setNewComment((current) => current.replace(/(^|\s)@[^\n@]*$/, `$1@${name} `));
  };

  const mentionedProfileIds = (body: string) =>
    mentionableProfiles
      .filter((candidate) => {
        const name = candidate.full_name || candidate.email;
        if (!name) return false;
        return new RegExp(`(^|\\s)@${escapeRegExp(name)}(?=$|[\\s.,!?:;])`, "i").test(body);
      })
      .map((candidate) => candidate.id);

  const deleteComment = async (id: string) => {
    const { error } = await supabase.from("comments").delete().eq("id", id);
    if (error) return toast.error(error.message);
    setComments(comments.filter((c) => c.id !== id));
  };

  const addDescriptionImages = (images: PastedEditorImage[]) => {
    const accepted = images.filter((image) => isImageAttachment(image.file) && !isTaskAttachmentTooLarge(image.file));
    if (accepted.length !== images.length) {
      toast.error(`Alguns prints ultrapassam o limite de ${MAX_TASK_ATTACHMENT_LABEL} por arquivo.`);
    }
    if (!accepted.length) return;
    setPendingDescriptionImages((current) => {
      const known = new Set(current.map((image) => image.id));
      return [...current, ...accepted.filter((image) => !known.has(image.id))];
    });
  };

  const uploadDescriptionImages = async (taskId: string, offline = isOffline()) => {
    if (!pendingDescriptionImages.length) return { allUploaded: true };
    setDescriptionImagesUploading(true);
    let allUploaded = true;
    const visibleIds = pendingDescriptionImageIds(description);
    const savedIds = uploadedDescriptionImageIdsRef.current;
    try {
      for (const image of pendingDescriptionImages) {
        // A imagem pode ter sido removida do editor antes de salvar.
        if (!visibleIds.has(image.id)) continue;
        if (savedIds.has(image.id)) continue;
        const uploaded = await uploadFile(image.file, taskId, offline);
        if (uploaded) {
          savedIds.set(image.id, uploaded.id);
          storedDescriptionImagePreviewsRef.current.set(uploaded.id, image.src);
        } else {
          allUploaded = false;
        }
      }
      if (!allUploaded) return { allUploaded: false };
      if (isMarketingTask && savedIds.size) {
        const nextDescription = attachImagesToDescription(description, savedIds);
        const savedDescription = stripPendingDescriptionImages(nextDescription) || null;
        if (offline) {
          const localTask = findCachedTask<Task>(qc, taskId)
            ?? (editBaseRef.current?.id === taskId ? editBaseRef.current : null)
            ?? (task?.id === taskId ? task : null);
          if (!user || !localTask) throw new Error("Não foi possível guardar a posição dos prints neste aparelho.");
          await updateTaskWithOfflineSupport({
            userId: user.id,
            task: localTask,
            patch: { description: savedDescription },
            queryClient: qc,
            forceQueue: true,
          });
        } else {
          const authenticated = await getAuthenticatedUser();
          if (!authenticated) throw new Error("Entre novamente para salvar os prints na descrição.");
          await persistTaskEdit(authenticated.client, taskId, { description: savedDescription }, qc);
        }
        setDescription(nextDescription);
      }
      const processedIds = new Set(pendingDescriptionImages.map((image) => image.id));
      setPendingDescriptionImages((current) => current.filter((image) => !processedIds.has(image.id)));
      savedIds.clear();
    } finally {
      setDescriptionImagesUploading(false);
    }
    return { allUploaded };
  };

  // Attachments
  const uploadFile = async (file: File, taskId?: string, offline = isOffline()): Promise<Attachment | null> => {
    if (!user) return null;
    if (isTaskAttachmentTooLarge(file)) {
      toast.error(`${file.name} ultrapassa o limite de ${MAX_TASK_ATTACHMENT_LABEL} por arquivo.`);
      return null;
    }
    const tid = taskId ?? (await ensureTask());
    if (!tid) return null;
    const attachment = await saveTaskFile(file, { taskId: tid, userId: user.id }, offline);
    setAttachments((current) =>
      current.some((item) => item.id === attachment.id) ? current : [...current, attachment],
    );
    if (offline) toast.success("Arquivo salvo neste aparelho. Será enviado ao reconectar.");
    return attachment;
  };

  const uploadFiles = async (files: FileList | File[], subtask?: Subtask) => {
    const selectedFiles = Array.from(files);
    if (!selectedFiles.length || uploadingFilesRef.current || saving) return;
    if (selectedFiles.some(isTaskAttachmentTooLarge)) {
      toast.error(`Escolha arquivos de até ${MAX_TASK_ATTACHMENT_LABEL} cada.`);
      return;
    }
    uploadingFilesRef.current = true;
    setFileUploadProgress({ current: 0, total: selectedFiles.length });
    const remaining = [...selectedFiles];
    try {
      let taskId = currentTaskIdRef.current;
      if (!taskId && isOffline()) {
        if (!user || !title.trim() || !dueDate) throw new Error("Defina o título e o prazo para guardar os arquivos neste aparelho.");
        const draft = newTaskPreview(crypto.randomUUID(), user.id, buildPayload(), new Date().toISOString());
        draft.is_draft = true;
        draft.status = "todo";
        draft.completed_at = null;
        draft.status_id = statuses.find((item) => !item.is_completed)?.id ?? null;
        await createTaskWithOfflineSupport({ userId: user.id, task: draft, queryClient: qc });
        taskId = draft.id;
        currentTaskIdRef.current = taskId;
        editBaseRef.current = draft;
        setCurrentTaskId(taskId);
        setIsDraft(true);
      }
      taskId ??= await ensureTask();
      if (!taskId) return;
      for (const [index, file] of selectedFiles.entries()) {
        setFileUploadProgress({ current: index + 1, total: selectedFiles.length });
        const saved = subtask ? await uploadSubFile(subtask, file) : await uploadFile(file, taskId);
        if (!saved) return;
        remaining.shift();
      }
      toast.success(selectedFiles.length === 1 ? "Arquivo anexado" : "Arquivos anexados");
    } catch (error) {
      toast.error(taskEditError(error, "Falha ao enviar o arquivo."));
    } finally {
      setFailedUpload(remaining.length ? { files: remaining, subtask } : null);
      uploadingFilesRef.current = false;
      setFileUploadProgress(null);
    }
  };

  const openAttachment = async (att: Attachment) => {
    if (att.mime_type === LINK_MIME) {
      window.open(att.storage_path, "_blank", "noopener,noreferrer");
      return;
    }

    setPreviewAttachment(att);
  };
  const downloadAttachment = async (att: Attachment) => {
    if (att.mime_type === LINK_MIME) return openAttachment(att);
    const { data, error } = await supabase.storage
      .from("task-attachments")
      .download(att.storage_path);
    if (error) return toast.error(error.message);

    const blobUrl = URL.createObjectURL(data);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = att.file_name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 30_000);
  };
  const deleteAttachment = async (att: Attachment) => {
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: "record",
        action: "delete",
        entityId: att.id,
        payload: { table: "attachments" },
      });
      setAttachments((current) => current.filter((item) => item.id !== att.id));
      return;
    }
    try {
      await removeTaskAttachmentAndClientCopy(att.id);
      setAttachments(attachments.filter((a) => a.id !== att.id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível excluir o arquivo.");
    }
  };

  const activePendingSubtask = pendingMarketingSubtasks.find((item) => item.id === activePendingSubtaskId) ?? null;
  const hasUnsavedMarketingSubtasks = pendingMarketingSubtasks.some((subtask) =>
    Boolean(subtask.title.trim() || subtask.dueDate || subtask.assigneeId || subtask.done ||
      subtask.notes.trim() || pendingSubtaskImages[subtask.id]?.length),
  );
  const currentFormValues = {
    title, description: richTextFormValue(description), status, priority, categoryId, objectiveId,
    columnId, targetWorkspaceId, clientId, additionalClientIds: formIdSet(additionalClientIds),
    assigneeId, dueDate, dueTime, completionDate,
  };
  const hasUnsavedFormFields = Boolean(initialFormValuesRef.current && formValuesChanged(initialFormValuesRef.current, currentFormValues));
  const hasUnsavedCollaborators = collaboratorsEditedRef.current && (!collaboratorsReady || JSON.stringify(formIdSet(collaboratorIds)) !== JSON.stringify(formIdSet(collaboratorLoad?.loadedIds ?? [])));
  const hasUnsavedSubtaskTitle = Object.entries(subtaskTitleDrafts).some(([id, title]) => title !== subtasks.find((item) => item.id === id)?.title);
  const hasUnsavedSubtaskNotes = Object.entries(subtaskNotesDrafts).some(([id, notes]) => notes !== (subtasks.find((item) => item.id === id)?.notes ?? ""));
  const hasUnsavedChanges = hasUnsavedFormFields || hasUnsavedCollaborators || hasUnsavedMarketingSubtasks ||
    hasUnsavedSubtaskTitle || hasUnsavedSubtaskNotes || Boolean(newSubtask.trim() || newSubtaskDue || newSubtaskAssignee || dueDateChangeReason.trim()) ||
    Boolean(failedUpload) || pendingDescriptionImages.length > 0 || Object.values(pendingSubtaskImages).some((images) => images.length > 0);
  const exitGuard = useUnsavedChanges({
    open, dirty: hasUnsavedChanges, busy: saving || !!fileUploadProgress || descriptionImagesUploading,
    onClose: () => onOpenChange(false),
    onSave: () => save(),
  });
  const pendingSubtaskHasContent = Boolean(activePendingSubtask && (
    activePendingSubtask.title.trim() || activePendingSubtask.notes.trim() || activePendingSubtask.dueDate ||
    activePendingSubtask.assigneeId || activePendingSubtask.done || pendingSubtaskImages[activePendingSubtask.id]?.length
  ));
  const savePendingSubtaskAndReturn = async (returnToParentOnError = false) => {
    if (!activePendingSubtask || returningFromSubtask.current || saving || descriptionImagesUploading) return;
    if (!pendingSubtaskHasContent) {
      setActivePendingSubtaskId(null);
      return;
    }
    const missingParentDate = !currentTaskIdRef.current && !dueDate;
    if (!title.trim() || missingParentDate || !activePendingSubtask.title.trim()) {
      focusTaskTitleOnSubtaskClose.current = !title.trim();
      setActivePendingSubtaskId(null);
      return;
    }
    returningFromSubtask.current = true;
    setSavingSubtaskBeforeReturn(true);
    try {
      await save({ stayOnTask: true });
      // On success save() returns to the parent. Its breadcrumb also lets the
      // user reach a parent field that failed validation, retaining the draft.
      if (returnToParentOnError) setActivePendingSubtaskId(null);
    } finally {
      returningFromSubtask.current = false;
      setSavingSubtaskBeforeReturn(false);
    }
  };
  const pendingSubtaskExitGuard = useUnsavedChanges({
    open: Boolean(activePendingSubtask),
    dirty: pendingSubtaskHasContent,
    busy: saving || savingSubtaskBeforeReturn || descriptionImagesUploading,
    onClose: () => setActivePendingSubtaskId(null),
    onDiscard: () => { if (activePendingSubtask) removeMarketingSubtaskRow(activePendingSubtask.id); },
    onSave: savePendingSubtaskAndReturn,
  });
  const requestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && (uploadingFilesRef.current || activePendingSubtask || subtaskDialogOpen || returningFromSubtask.current)) return;
    if (!nextOpen) exitGuard.requestClose();
    else onOpenChange(true);
  };

  return (
    <Dialog open={open} onOpenChange={requestOpenChange}>
      <DialogContent
        inert={saving || undefined}
        aria-busy={saving || !!fileUploadProgress}
        placement={isMarketingPanel ? "right" : "center"}
        overlayClassName={isMarketingPanel ? "!bg-transparent" : overlayClassName}
        className={isMarketingPanel
          ? "marketing-task-dialog [&>button]:z-30 !h-dvh !max-h-dvh !w-full !max-w-[720px] gap-0 overflow-y-auto !rounded-none !border-y-0 !border-r-0 p-0 shadow-2xl sm:!w-[min(720px,100vw)] sm:!rounded-none sm:!p-0"
          : "max-h-[calc(100dvh-1rem)] max-w-4xl gap-0 overflow-y-auto rounded-lg p-0 shadow-2xl sm:max-h-[90vh]"}
      >
        <DialogHeader className={isMarketingPanel
          ? "marketing-task-header sticky top-0 z-20 flex-row items-center justify-between gap-3 space-y-0 border-b bg-background px-5 py-3 pr-12 text-left"
          : "border-b bg-muted/20 px-4 py-4 sm:px-6 sm:py-5"}>
          {isMarketingPanel ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={status === "done"
                  ? "h-8 border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                  : "h-8 border-primary/30 text-primary hover:bg-primary/10"}
                onClick={() => {
                  if (status === "done") {
                    setStatus("todo");
                    setCompletionDate("");
                  } else {
                    setStatus("done");
                    setCompletionDate((current) => current || format(new Date(), "yyyy-MM-dd"));
                  }
                }}
              >
                <Check className="mr-1.5 h-4 w-4" />
                {status === "done" ? "Concluída" : "Marcar como concluída"}
              </Button>
              <DialogTitle className="min-w-0 flex-1 truncate text-sm font-medium text-muted-foreground">
                {isDraft ? "Rascunho" : task ? "Detalhes da tarefa" : "Nova tarefa"}
              </DialogTitle>
              <button type="button" className="inline-flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted" title="Gerenciar colaboradores" onClick={() => { setShowMarketingExtra(true); setCollaboratorPickerOpen(true); }}>
                {collaboratorIds.length ? collaboratorIds.slice(0, 3).map((id) => {
                  const person = assignableProfiles.find((candidate) => candidate.id === id);
                  const name = person?.full_name || person?.email || "Colaborador";
                  return <Avatar key={id} className="h-6 w-6"><AvatarImage src={person?.avatar_url || undefined} alt={name} /><AvatarFallback className="text-[9px]">{name.slice(0, 2).toUpperCase()}</AvatarFallback></Avatar>;
                }) : <UsersRound className="h-4 w-4" />}
                {collaboratorIds.length}
              </button>
              <div className="flex shrink-0 gap-1">
                {targetWorkspace?.slug === "marketing" && <Button type="button" variant="ghost" size="sm" className="gap-1.5" disabled={!task?.id} title={task?.id ? "Copiar link da tarefa" : "Salve a tarefa para copiar o link"} aria-label="Copiar link da tarefa" onClick={async () => {
                  const linkTaskId = task?.id;
                  if (!linkTaskId) return;
                  try {
                    await navigator.clipboard.writeText(`${window.location.origin}/tasks/list?task=${encodeURIComponent(linkTaskId)}`);
                    toast.success("Link da tarefa copiado");
                  } catch { toast.error("Não foi possível copiar o link."); }
                }}><Link2 className="h-4 w-4" /><span className="hidden sm:inline">Copiar link</span></Button>}
                {task ? <><TaskPinButton task={task} /><TaskCardOpenings task={task} /></> : <Button type="button" variant="ghost" size="sm" className="gap-1.5" disabled title="Salve a tarefa para fixá-la" aria-label="Fixar prioridade"><Pin className="h-3.5 w-3.5" /><span className="hidden sm:inline">Fixar prioridade</span></Button>}
              </div>
            </>
          ) : (
            <>
              <DialogTitle className="text-xl">
                {isDraft ? "Tarefa em elaboração" : task ? "Editar tarefa" : "Nova tarefa"}
              </DialogTitle>
              {task && <div className="flex flex-wrap gap-1"><TaskPinButton task={task} /><TaskCardOpenings task={task} /></div>}
            </>
          )}
        </DialogHeader>

        <div className={isMarketingPanel ? "marketing-task-body space-y-0 px-5 pb-0 pt-5 sm:px-7" : "space-y-5 px-4 py-5 sm:px-6"}>
          <div className={isMarketingPanel ? "marketing-task-title space-y-1 pb-5" : "space-y-2"}>
            <Label className={isMarketingPanel ? "sr-only" : undefined}>Título *</Label>
            <Input
              ref={taskTitleInputRef}
              aria-label="Título da tarefa principal"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onPaste={(event) => pasteSingleLine(event, setTitle)}
              placeholder="O que precisa ser feito?"
              className={isMarketingPanel ? "h-auto min-h-12 border-0 bg-transparent px-0 py-1 text-2xl font-semibold leading-tight shadow-none placeholder:text-muted-foreground/60 focus-visible:ring-0" : "h-11 text-base"}
            />
            <FieldLinks value={title} />
          </div>

          {!task && isAdmin && workspaces.length > 1 ? (
            <div className="space-y-2 rounded-md border border-amber-300/70 bg-amber-50/60 p-3 dark:border-amber-800/60 dark:bg-amber-950/25">
              <Label className="text-xs">Ambiente</Label>
              <Select value={targetWorkspaceId} onValueChange={setTargetWorkspaceId}>
                <SelectTrigger>
                  <SelectValue placeholder="Selecione o ambiente" />
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((workspace) => (
                    <SelectItem key={workspace.id} value={workspace.id}>
                      {workspace.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                A tarefa é lançada neste ambiente. Ao trocar, a lista passa a mostrar apenas as
                pessoas de lá, e quem já estava escolhido só é removido se não existir no destino.
              </p>
            </div>
          ) : null}

          <div className={isMarketingPanel
            ? "marketing-task-fields grid grid-cols-1 gap-0 border-b pb-5"
            : "grid grid-cols-1 gap-3 rounded-md border bg-muted/15 p-4 sm:grid-cols-2 md:grid-cols-3"}>
            <div className={isMarketingPanel ? `${showMarketingExtra ? "order-6" : "hidden"} space-y-2` : "order-1 space-y-2"}>
              <Label className="text-xs">Prioridade</Label>
              <Select
                value={priority ?? "none"}
                onValueChange={(v) => setPriority(v === "none" ? null : (v as Task["priority"]))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Sem prioridade</SelectItem>
                  <SelectItem value="low">Baixa</SelectItem>
                  <SelectItem value="medium">Média</SelectItem>
                  <SelectItem value="high">Alta</SelectItem>
                  <SelectItem value="urgent">Urgente</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {showMarketingClassification ? (
              <div className={isMarketingPanel ? `${showMarketingExtra ? "order-7" : "hidden"} space-y-2` : "order-2 space-y-2"}>
                <Label className="text-xs">Formato</Label>
                <Select
                  value={categoryId || "__no_marketing_category__"}
                  onValueChange={(value) =>
                    setCategoryId(value === "__no_marketing_category__" ? "" : value)
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione um formato" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__no_marketing_category__">Sem formato</SelectItem>
                    {marketingCategories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {marketingCategories.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    Crie formatos no botão Formatos para classificá-la.
                  </p>
                ) : null}
              </div>
            ) : null}
            {showMarketingClassification ? (
              <div className={isMarketingPanel ? `${showMarketingExtra ? "order-8" : "hidden"} space-y-2` : "order-3 space-y-2"}>
                <Label className="text-xs">Objetivo da tarefa</Label>
                <Select value={objectiveId || "__no_marketing_objective__"} onValueChange={(value) => setObjectiveId(value === "__no_marketing_objective__" ? "" : value)}>
                  <SelectTrigger><SelectValue placeholder="Selecione um objetivo" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__no_marketing_objective__">Sem objetivo</SelectItem>
                    {marketingObjectives.map((objective) => <SelectItem key={objective.id} value={objective.id}>{objective.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            <div className={isMarketingPanel ? "order-2 space-y-2" : "order-6 space-y-2"}>
              <Label className="text-xs">
                Prazo {!task ? <span className="text-destructive">*</span> : null}
              </Label>
              <div className="rounded-md border bg-muted/30 p-1.5 shadow-sm">
                <div className="flex items-center gap-1.5">
                  <Input
                    type="date"
                    value={dueDate}
                    onChange={(e) => setDueDate(e.target.value)}
                    className="task-deadline-date h-9 flex-1 border-0 bg-transparent px-2 shadow-none focus-visible:ring-0"
                    required={!task}
                  />
                  {dueDate && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-8 w-8 shrink-0"
                      onClick={() => {
                        setDueDate("");
                        setDueTime("");
                      }}
                      title="Sem prazo"
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  )}
                </div>
                <div className="mt-1 flex items-center gap-2 border-t px-1.5 pt-1.5">
                  <Clock3 className="h-3.5 w-3.5 text-primary" />
                  <Input
                    type="time"
                    value={dueTime}
                    onChange={(e) => setDueTime(e.target.value)}
                    className="h-7 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    step="300"
                    disabled={!dueDate}
                    aria-label="Hora do prazo (opcional)"
                  />
                  <span className="whitespace-nowrap text-[10px] text-muted-foreground">
                    Opcional
                  </span>
                </div>
              </div>
              {task && hasDueDateChanged(task.due_date, dueDate) && (
                <div className="space-y-1">
                  <Label htmlFor="due-date-change-reason" className="text-xs">
                    Justificativa da alteração de prazo <span className="text-destructive">*</span>
                  </Label>
                  <Textarea
                    id="due-date-change-reason"
                    value={dueDateChangeReason}
                    onChange={(event) => setDueDateChangeReason(event.target.value)}
                    onPaste={(event) => pastePlainDescription(event, setDueDateChangeReason)}
                    placeholder="Explique o motivo da alteração"
                    className="min-h-16 text-xs"
                  />
                  <FieldLinks value={dueDateChangeReason} />
                </div>
              )}
            </div>
            <div className={isMarketingPanel ? `${showMarketingExtra ? "order-9" : "hidden"} space-y-2` : "order-5 space-y-2"}>
              <Label className="text-xs">Colaboradores</Label>
              <Popover open={collaboratorPickerOpen} onOpenChange={setCollaboratorPickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    variant="outline"
                    className="w-full justify-between font-normal"
                    disabled={!canManageCollaborators || !collaboratorsReady}
                    title={
                      canManageCollaborators
                        ? undefined
                        : "Somente o criador ou responsável pode alterar colaboradores"
                    }
                  >
                    <span className="truncate">
                      {!collaboratorsReady
                        ? collaboratorLoad?.status === "error"
                          ? "Não foi possível carregar"
                          : "Carregando colaboradores..."
                        : collaboratorIds.length === 0
                          ? "Selecionar nomes"
                          : `${collaboratorIds.length} selecionado${collaboratorIds.length === 1 ? "" : "s"}`}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-2">
                  <Input
                    autoFocus
                    value={collaboratorSearch}
                    onChange={(event) => setCollaboratorSearch(event.target.value)}
                    placeholder="Pesquisar pessoa..."
                    className="mb-2 h-8 text-xs"
                  />
                  <div className="max-h-56 space-y-0.5 overflow-y-auto overscroll-contain pr-1">
                    {filteredCollaborators.map((profile) => {
                      const selected = collaboratorIds.includes(profile.id);
                      return (
                        <label
                          key={profile.id}
                          className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
                        >
                          <Checkbox
                            checked={selected}
                            onCheckedChange={() => toggleCollaborator(profile.id)}
                          />
                          <AssigneeOption profile={profile} showAvatar={isMarketingTask} />
                        </label>
                      );
                    })}
                    {filteredCollaborators.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">
                        Nenhuma pessoa encontrada.
                      </p>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
              {task && collaboratorLoad?.taskId === task.id && collaboratorLoad.status === "error" && (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0 text-xs"
                  onClick={() => setCollaboratorLoadAttempt((attempt) => attempt + 1)}
                >
                  Tentar carregar colaboradores novamente
                </Button>
              )}
            </div>
            <div className={isMarketingPanel ? `${showMarketingExtra ? "order-10" : "hidden"} space-y-2` : "order-2 space-y-2"}>
              <Label className="text-xs">Status</Label>
              <Select
                value={status === "done" ? COMPLETED_STATUS_VALUE : columnId || "none"}
                onValueChange={(value) => {
                  if (value === COMPLETED_STATUS_VALUE) {
                    setStatus("done");
                    setCompletionDate((current) => current || format(new Date(), "yyyy-MM-dd"));
                    return;
                  }
                  setStatus("todo");
                  setColumnId(value === "none" ? "" : value);
                }}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Nenhuma" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Nenhuma</SelectItem>
                  {selectableColumns.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                  <SelectItem value={COMPLETED_STATUS_VALUE}>Concluído</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {status === "done" ? (
              <div className="order-4 space-y-2">
                <Label htmlFor="completion-date" className="text-xs">
                  Data de conclusão
                </Label>
                <Input
                  id="completion-date"
                  type="date"
                  value={completionDate}
                  max={format(new Date(), "yyyy-MM-dd")}
                  onChange={(event) => setCompletionDate(event.target.value)}
                  required
                />
                <p className="text-[10px] text-muted-foreground">
                  Esta data define se a entrega foi feita dentro do prazo. O sistema também mantém o
                  momento em que este lançamento foi salvo.
                </p>
              </div>
            ) : null}
            <div className="order-3 space-y-2">
              <Label className="text-xs">Cliente</Label>
              {meetingClientLocked ? (
                <div
                  aria-label="Cliente da reunião, não editável"
                  className="flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 text-sm"
                >
                  <span className="truncate">
                    {meetingClientId
                      ? fixedClientName ?? selectedClient?.name ?? "Cliente da reunião"
                      : "Nenhum"}
                  </span>
                  <LockKeyhole
                    className="h-4 w-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                </div>
              ) : null}
              {!meetingClientLocked && (
                <Popover open={clientPickerOpen} onOpenChange={setClientPickerOpen}>
                  <PopoverTrigger asChild>
                    <Button variant="outline" className="w-full justify-between font-normal">
                      <span className="truncate">{selectedClient?.name ?? "Nenhum"}</span>
                      <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="start"
                    className="w-[var(--radix-popover-trigger-width)] p-2"
                  >
                    <Input
                      autoFocus
                      value={clientSearch}
                      onChange={(event) => setClientSearch(event.target.value)}
                      placeholder="Pesquisar cliente..."
                      className="mb-2 h-8 text-xs"
                    />
                    <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                      <button
                        type="button"
                        onClick={() => {
                          setClientId("");
                          setAdditionalClientIds([]);
                          setClientPickerOpen(false);
                        }}
                        className={`flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted ${!clientId ? "bg-muted font-medium" : ""}`}
                      >
                        Nenhum
                      </button>
                      {filteredClients.map((client) => (
                        <button
                          key={client.id}
                          type="button"
                          onClick={() => {
                            setClientId(client.id);
                            setAdditionalClientIds((current) => current.filter((id) => id !== client.id));
                            setClientPickerOpen(false);
                          }}
                          className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted ${clientId === client.id ? "bg-muted font-medium" : ""}`}
                        >
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: client.color ?? "#94a3b8" }}
                          />
                          <span className="truncate">{client.name}</span>
                        </button>
                      ))}
                      {filteredClients.length === 0 && (
                        <p className="px-2 py-2 text-xs text-muted-foreground">
                          Nenhum cliente encontrado.
                        </p>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              {targetWorkspace?.slug === "marketing" && !meetingClientLocked && clientId && (
                <div className="mt-2">
                  <Label className="mb-1 block text-xs text-muted-foreground">Outros clientes (opcional)</Label>
                  <Popover>
                    <PopoverTrigger asChild><Button type="button" variant="outline" className="w-full justify-between font-normal">{additionalClientIds.length ? `${additionalClientIds.length} cliente${additionalClientIds.length > 1 ? "s" : ""} adicional${additionalClientIds.length > 1 ? "is" : ""}` : "Adicionar clientes"}<ChevronDown className="h-4 w-4" /></Button></PopoverTrigger>
                    <PopoverContent align="start" className="max-h-64 w-[var(--radix-popover-trigger-width)] overflow-y-auto p-2">
                      {(clients ?? []).filter((client) => client.is_active && client.id !== clientId && client.workspace_id === targetWorkspace?.id).map((client) => (
                        <label key={client.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
                          <Checkbox checked={additionalClientIds.includes(client.id)} onCheckedChange={(checked) => setAdditionalClientIds((current) => checked ? [...current, client.id] : current.filter((id) => id !== client.id))} />
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: client.color ?? "#94a3b8" }} />{client.name}
                        </label>
                      ))}
                    </PopoverContent>
                  </Popover>
                  {additionalClientIds.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Um único card, com responsável, colaboradores, subtarefas e conversa compartilhados entre esses clientes.</p>}
                </div>
              )}
            </div>
            <div className={isMarketingPanel ? "order-1 space-y-2" : "order-4 space-y-2"}>
              <Label className="text-xs">Responsável</Label>
              <Popover open={assigneePickerOpen} onOpenChange={setAssigneePickerOpen}>
                <PopoverTrigger asChild>
                  <Button variant="outline" className="w-full justify-between font-normal">
                    <span className="truncate">
                      {selectedAssignee?.full_name || selectedAssignee?.email || "Ninguém"}
                    </span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="start"
                  className="w-[var(--radix-popover-trigger-width)] p-2"
                >
                  <Input
                    autoFocus
                    value={assigneeSearch}
                    onChange={(event) => setAssigneeSearch(event.target.value)}
                    placeholder="Pesquisar pessoa..."
                    className="mb-2 h-8 text-xs"
                  />
                  <div className="max-h-56 space-y-1 overflow-y-auto pr-1">
                    <button
                      type="button"
                      onClick={() => {
                        setAssigneeId("");
                        setAssigneePickerOpen(false);
                      }}
                      className={`flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted ${!assigneeId ? "bg-muted font-medium" : ""}`}
                    >
                      Ninguém
                    </button>
                    {filteredAssignees.map((candidate) => (
                      <button
                        key={candidate.id}
                        type="button"
                        onClick={() => {
                          setAssigneeId(candidate.id);
                          setAssigneePickerOpen(false);
                        }}
                        className={`flex w-full items-center rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted ${assigneeId === candidate.id ? "bg-muted font-medium" : ""}`}
                      >
                        <AssigneeOption profile={candidate} showAvatar={isMarketingTask} />
                      </button>
                    ))}
                    {filteredAssignees.length === 0 && (
                      <p className="px-2 py-2 text-xs text-muted-foreground">
                        Nenhuma pessoa encontrada.
                      </p>
                    )}
                  </div>
                </PopoverContent>
              </Popover>
              {task && (
                <div className="pt-1">
                  <Label className="text-xs text-muted-foreground">Criada por</Label>
                  <p className="mt-1 text-sm font-medium">{taskCreatorName}</p>
                </div>
              )}
            </div>
            {isMarketingPanel ? (
              <button type="button" className="order-5 mt-2 flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-primary hover:bg-primary/10" onClick={() => setShowMarketingExtra((current) => !current)} aria-expanded={showMarketingExtra}>
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showMarketingExtra ? "rotate-180" : ""}`} />
                {showMarketingExtra ? "Ocultar campos" : "Mais campos"}
              </button>
            ) : null}
          </div>

          {(!task || isDraft) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/15 px-3 py-2">
              <p className="text-xs text-muted-foreground">
                Informe título e prazo, escolha os participantes e converse antes de finalizar.
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void saveDraft(true)}
                disabled={saving || !!fileUploadProgress || !!failedUpload || descriptionImagesUploading || !collaboratorsReady}
              >
                <MessageSquare className="mr-1.5 h-4 w-4" /> Abrir conversa
              </Button>
            </div>
          )}

          <div className={isMarketingPanel ? "marketing-task-description space-y-2 border-b py-6" : "space-y-2"}>
            <Label>Descrição</Label>
            <RichTextEditor
              value={description}
              onChange={setDescription}
              onImagePaste={addDescriptionImages}
              onStoredImageClick={isMarketingTask ? (attachmentId) => {
                const attachment = attachments.find((item) => item.id === attachmentId);
                if (attachment) setPreviewAttachment(attachment);
                else toast.error("O print ainda está carregando. Tente novamente em instantes.");
              } : undefined}
              storedImagePreviews={isMarketingTask ? storedDescriptionImagePreviewsRef.current : undefined}
              imageTools={isMarketingTask}
              disabled={isMarketingTask && (saving || descriptionImagesUploading)}
              className={isMarketingTask ? "[&_img]:!max-w-full [&_img]:!max-h-72 [&_img]:!h-auto [&_img[data-task-attachment-id]]:cursor-zoom-in" : undefined}
              placeholder={isMarketingTask
                ? "Descreva a tarefa e insira os prints onde fizerem sentido."
                : "Descreva a tarefa... Cole um print com ⌘V / Ctrl+V."}
              minHeight={isMarketingPanel ? 200 : 100}
              maxHeight={isMarketingPanel ? 480 : 320}
              copyable
            />
            {isMarketingTask ? (
              <p className="text-xs text-muted-foreground">
                Cole, arraste ou use o botão de imagem no ponto desejado do texto. Clique no print salvo para ampliar e baixar; ele também fica em Arquivos.
              </p>
            ) : null}
          </div>

          {
            <Tabs value={activeTab} onValueChange={setActiveTab} className={isMarketingPanel ? "marketing-task-tabs pt-5" : undefined}>
              {relatedLoadFailed && currentTaskId && (
                <div role="alert" className="flex items-center gap-2 text-sm">
                  Parte dos dados da tarefa não carregou.
                  <Button type="button" size="sm" variant="outline" onClick={() => void loadRelated(currentTaskId)}>Tentar novamente</Button>
                </div>
              )}
              <TabsList>
                <TabsTrigger value="subtasks">Subtarefas ({subtasks.length + pendingMarketingSubtasks.length})</TabsTrigger>
                <TabsTrigger value="comments">Conversa ({comments.length})</TabsTrigger>
                <TabsTrigger value="files">Arquivos ({attachments.length})</TabsTrigger>
              </TabsList>
              <TabsContent value="subtasks" className="space-y-2">
                {hasUnsavedMarketingSubtasks && <p role="status" className="rounded-md border border-amber-200 bg-amber-50/60 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/20 dark:text-amber-200">As subtarefas novas ainda não foram salvas. Clique em Salvar na tarefa para guardá-las.</p>}
                {!isMarketingTask && (hasUnsavedSubtaskTitle || hasUnsavedSubtaskNotes) && <p role="status" className="text-xs text-muted-foreground">Clique em Salvar na tarefa para guardar os títulos e as anotações alterados nas subtarefas.</p>}
                {pendingMarketingSubtasks.map((subtask, index) => (
                  <div key={subtask.id} className="space-y-2 border-b px-1 py-2.5">
                    <div className="flex items-center gap-2">
                      <Checkbox checked={subtask.done} onCheckedChange={(checked) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, done: checked === true } : item))} aria-label={`Concluir ${subtask.title}`} />
                      {editingPendingSubtaskId === subtask.id || !subtask.title.trim() ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1" onBlur={(event) => {
                          if (!event.currentTarget.contains(event.relatedTarget)) {
                            setEditingPendingSubtaskId((current) => current === subtask.id ? null : current);
                          }
                        }}>
                          <Input
                            id={`pending-subtask-title-${subtask.id}`}
                            value={subtask.title}
                            onFocus={() => setEditingPendingSubtaskId(subtask.id)}
                            onChange={(event) => {
                              const title = event.currentTarget.value;
                              setPendingMarketingSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, title } : item));
                            }}
                            onPaste={(event) => pasteSingleLine(event, (value) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, title: value } : item)))}
                            onKeyDown={(event) => {
                              if (event.nativeEvent.isComposing) return;
                              if (event.key === "Enter") {
                                event.preventDefault();
                                if (!event.repeat && subtask.title.trim()) addMarketingSubtaskRow();
                              }
                              if (event.key === "Escape" && !subtask.title.trim()) {
                                event.stopPropagation();
                                removeMarketingSubtaskRow(subtask.id);
                              }
                            }}
                            autoFocus={editingPendingSubtaskId === subtask.id}
                            enterKeyHint="next"
                            placeholder="Nome da subtarefa"
                            aria-label="Título da subtarefa"
                            className="h-8 min-w-0 flex-1 border-0 px-1 shadow-none focus-visible:ring-1"
                          />
                          {activeWorkspace?.slug === "marketing" && (
                            <Button type="button" size="sm" variant="outline" disabled={!subtask.title.trim()}
                              aria-label="OK, continuar na próxima subtarefa" onClick={addMarketingSubtaskRow}>
                              OK
                            </Button>
                          )}
                        </div>
                      ) : <button type="button" onClick={() => setActivePendingSubtaskId(subtask.id)} aria-label={`Abrir detalhes da subtarefa ${subtask.title}`} className="group flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-1 py-1.5 text-left text-sm font-medium transition-colors hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"><span className="truncate">{subtask.title}</span><ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" /></button>}
                      {!subtask.title.trim() && <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title="Abrir detalhes da subtarefa" aria-label={`Abrir detalhes da subtarefa ${index + 1}`} onClick={() => setActivePendingSubtaskId(subtask.id)}><ChevronRight className="h-4 w-4" /></Button>}
                      <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title="Remover subtarefa" onClick={() => removeMarketingSubtaskRow(subtask.id)}><X className="h-4 w-4" /></Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pl-6">
                      <Input type="date" value={subtask.dueDate} onChange={(event) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, dueDate: event.target.value } : item))} title="Prazo da subtarefa (opcional)" aria-label="Prazo da subtarefa" className="h-8 w-40 text-xs" />
                      <Select value={subtask.assigneeId || "none"} onValueChange={(value) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === subtask.id ? { ...item, assigneeId: value === "none" ? "" : value } : item))}>
                        <SelectTrigger className="h-8 w-48 text-xs" aria-label="Responsável pela subtarefa"><SelectValue placeholder="Sem responsável" /></SelectTrigger>
                        <SelectContent><SelectItem value="none">Sem responsável</SelectItem>{assignableProfiles.map((person) => <SelectItem key={person.id} value={person.id}><AssigneeOption profile={person} showAvatar /></SelectItem>)}</SelectContent>
                      </Select>
                      {(pendingSubtaskImages[subtask.id] ?? []).length > 0 && <button type="button" className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-primary hover:bg-primary/10" onClick={() => setActivePendingSubtaskId(subtask.id)}><Paperclip className="h-3.5 w-3.5" />{pendingSubtaskImages[subtask.id].length} arquivo(s)</button>}
                    </div>
                  </div>
                ))}
                {subtasks.map((s) => {
                  const dueStr = s.due_date ? format(new Date(s.due_date), "yyyy-MM-dd") : "";
                  const historyOpen = subDueOpen[s.id];
                  const history = subDueChanges[s.id] ?? [];
                  const expanded = subExpanded[s.id];
                  const files = subAttachments[s.id] ?? [];
                  const assignee = profiles?.find((p) => p.id === s.assignee_id);
                  return (
                    <div key={s.id} className={isMarketingPanel ? "space-y-1.5 border-b px-1 py-2.5" : "space-y-1.5 rounded-md border bg-muted/30 px-3 py-2"}>
                      <div className="flex items-center gap-2">
                        <Checkbox checked={s.done} onCheckedChange={() => toggleSubtask(s)} />
                        {isMarketingTask ? <button type="button" onClick={() => openSubtaskDialog(s)} aria-label={`Abrir detalhes da subtarefa ${s.title}`} className={`group flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-md px-1 py-1.5 text-left text-sm font-medium transition-colors hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${s.done ? "line-through text-muted-foreground" : ""}`}><span className="truncate">{s.title}</span><ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" /></button> : editingSubtaskId === s.id ? (
                          <Input
                            value={subtaskTitleDraft}
                            onChange={(event) => { setSubtaskTitleDraft(event.target.value); setSubtaskTitleDrafts((current) => ({ ...current, [s.id]: event.target.value })); }}
                            onBlur={() => setEditingSubtaskId((current) => current === s.id ? null : current)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") event.currentTarget.blur();
                              if (event.key === "Escape") {
                                event.preventDefault();
                                event.stopPropagation();
                                exitGuard.requestClose();
                              }
                            }}
                            autoFocus
                            aria-label="Título da subtarefa"
                            className="h-7 flex-1 text-sm"
                          />
                        ) : (
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => startEditingSubtaskTitle(s)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" || event.key === " ") {
                                event.preventDefault();
                                startEditingSubtaskTitle(s);
                              }
                            }}
                            className={`min-w-0 flex-1 truncate text-left text-sm hover:text-primary ${s.done ? "line-through text-muted-foreground" : ""}`}
                            title={`${s.title} — clique para abrir`}
                          >
                            <LinkedText text={subtaskTitleDrafts[s.id] ?? s.title} />
                          </div>
                        )}
                        {editingSubtaskId !== s.id && !isMarketingTask && (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => startEditingSubtaskTitle(s)}
                            title="Editar título"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        {assignee && <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary"><AssigneeOption profile={assignee} showAvatar={isMarketingTask} /></span>}
                        {isMarketingTask && s.due_date && <span className="text-[10px] text-muted-foreground">{format(new Date(s.due_date), "dd/MM")}</span>}
                        {isMarketingTask && files.length > 0 && <span className="inline-flex items-center gap-1 text-[10px] text-muted-foreground"><Paperclip className="h-3 w-3" />{files.length}</span>}
                        {!isMarketingTask && <Button
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7"
                          onClick={() => toggleSubExpanded(s.id)}
                          title="Abrir detalhes"
                        >
                          {expanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </Button>}
                        {canDeleteSubtask(s) && (
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => deleteSubtask(s.id)}
                          >
                            <X className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                      {!isMarketingTask && <div className="flex flex-wrap items-center gap-2 pl-6">
                        <Label className="text-[10px] text-muted-foreground">Prazo</Label>
                        <Input
                          type="date"
                          value={dueStr}
                          onChange={(e) => updateSubtaskDue(s, e.target.value)}
                          className="h-7 w-52 text-xs"
                        />
                        {s.due_date && (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-muted-foreground"
                            onClick={() => void updateSubtaskDue(s, "")}
                          >
                            Indefinido
                          </Button>
                        )}
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-xs"
                          onClick={() => toggleSubDueHistory(s.id)}
                        >
                          {historyOpen ? (
                            <ChevronDown className="mr-1 h-3 w-3" />
                          ) : (
                            <ChevronRight className="mr-1 h-3 w-3" />
                          )}
                          Alterações
                        </Button>
                        {!expanded && files.length > 0 && (
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/10 px-2 py-1 text-[10px] font-medium text-primary"
                            title={`${files.length} arquivo(s) anexado(s)`}
                            aria-label={`${files.length} arquivo(s) anexado(s) à subtarefa`}
                          >
                            <Paperclip className="h-3 w-3" />
                            {files.length} {files.length === 1 ? "arquivo" : "arquivos"}
                          </span>
                        )}
                      </div>}
                      {!isMarketingTask && historyOpen && (
                        <div className="ml-6 space-y-1 border-l pl-2">
                          {history.length === 0 ? (
                            <p className="text-[11px] text-muted-foreground">
                              Sem alterações registradas.
                            </p>
                          ) : (
                            history.map((h) => (
                              <div key={h.id} className="text-[11px] text-muted-foreground">
                                <span className="font-medium text-foreground">
                                  {h.old_due_date
                                    ? format(new Date(h.old_due_date), "dd/MM/yyyy")
                                    : "sem prazo"}
                                </span>
                                {" → "}
                                <span className="font-medium text-foreground">
                                  {h.new_due_date
                                    ? format(new Date(h.new_due_date), "dd/MM/yyyy")
                                    : "sem prazo"}
                                </span>
                                {h.reason ? <> — <LinkedText text={h.reason} /></> : null}
                                <span className="ml-2 opacity-60">
                                  {format(new Date(h.created_at), "dd/MM/yyyy")}
                                </span>
                              </div>
                            ))
                          )}
                        </div>
                      )}
                      {!isMarketingTask && expanded && (
                        <div className="ml-6 space-y-2 border-l pl-3">
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Responsável</Label>
                            <div className="flex gap-1.5">
                              <Select
                                value={s.assignee_id || "none"}
                                onValueChange={(v) => updateSubtaskAssignee(s, v)}
                              >
                                <SelectTrigger className="h-8">
                                  <SelectValue placeholder="Ninguém" />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="none">Ninguém</SelectItem>
                                  {assignableProfiles.map((p) => (
                                    <SelectItem key={p.id} value={p.id}>
                                      <AssigneeOption profile={p} showAvatar={isMarketingTask} />
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="h-8 w-8 shrink-0"
                                title="Abrir subtarefa"
                                onClick={() => openSubtaskDialog(s)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                                <span className="sr-only">Abrir subtarefa</span>
                              </Button>
                            </div>
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Anotações</Label>
                            {isMarketingTask ? <button type="button" onClick={() => openSubtaskDialog(s)} className="w-full rounded border px-3 py-2 text-left text-xs text-muted-foreground hover:border-primary hover:text-primary">Abrir a descrição e os prints da subtarefa</button> : <Textarea
                              rows={2}
                              value={subtaskNotesDrafts[s.id] ?? s.notes ?? ""}
                              onChange={(event) => setSubtaskNotesDrafts((current) => ({ ...current, [s.id]: event.target.value }))}
                              onPaste={(event) => pastePlainDescription(event, (value) => setSubtaskNotesDrafts((current) => ({ ...current, [s.id]: value })))}
                              placeholder="Notas desta subtarefa"
                              className="text-xs"
                            />}
                            {!isMarketingTask && <FieldLinks value={s.notes} />}
                          </div>
                          <div className="space-y-1">
                            <Label className="text-[10px] text-muted-foreground">Arquivos</Label>
                            {files.map((a) => (
                              <div
                                key={a.id}
                                className="flex items-center gap-2 rounded border bg-background px-2 py-1 text-xs"
                              >
                                <SubtaskFileThumbnail attachment={a} userId={user?.id} />
                                <span className="min-w-0 flex-1 truncate" title={a.file_name}>{a.file_name}</span>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6"
                                  onClick={() => downloadSubFile(a)}
                                >
                                  <Download className="h-3 w-3" />
                                </Button>
                                <Button
                                  size="icon"
                                  variant="ghost"
                                  className="h-6 w-6"
                                  onClick={() => deleteSubFile(a)}
                                >
                                  <X className="h-3 w-3" />
                                </Button>
                              </div>
                            ))}
                            <FileDropZone
                              disabled={saving || !!fileUploadProgress || !!failedUpload}
                              onFiles={(files) => uploadFiles(files, s)}
                            >
                              <label className="flex cursor-pointer items-center justify-center gap-2 rounded border border-dashed py-1.5 text-[11px] text-muted-foreground hover:bg-muted/40">
                                <Paperclip className="h-3 w-3" /> Anexar arquivo
                                <input
                                  type="file"
                                  multiple
                                  className="hidden"
                                  disabled={saving || !!fileUploadProgress || !!failedUpload}
                                  onChange={(e) => {
                                    const files = e.target.files;
                                    if (files) void uploadFiles(files, s);
                                    e.target.value = "";
                                  }}
                                />
                              </label>
                            </FileDropZone>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
                {isMarketingPanel ? (
                  <button type="button" onClick={addMarketingSubtaskRow} className="flex w-full items-center gap-2 border-b px-1 py-2.5 text-left text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground">
                    <Plus className="h-4 w-4" /> Adicionar subtarefa
                  </button>
                ) : <div className="flex flex-wrap gap-2">
                  <Input
                    placeholder="Nova subtarefa"
                    value={newSubtask}
                    onChange={(e) => setNewSubtask(e.target.value)}
                    onPaste={(event) => pasteSingleLine(event, setNewSubtask)}
                    onKeyDown={(e) => e.key === "Enter" && addSubtask()}
                    className="min-w-[180px] flex-1"
                  />
                  <Input
                    type="date"
                    value={newSubtaskDue}
                    onChange={(e) => setNewSubtaskDue(e.target.value)}
                    className="w-52"
                    title="Prazo (opcional)"
                  />
                  <div className="flex gap-1.5">
                    <Select
                      value={newSubtaskAssignee || "none"}
                      onValueChange={(v) => setNewSubtaskAssignee(v === "none" ? "" : v)}
                    >
                      <SelectTrigger className="w-44" title="Responsável (opcional)">
                        <SelectValue placeholder="Responsável" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">Sem responsável</SelectItem>
                        {assignableProfiles.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            <AssigneeOption profile={p} showAvatar={isMarketingTask} />
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {(!isMarketingPanel || Boolean(currentTaskIdRef.current ?? currentTaskId)) && <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      title="Abrir editor completo da subtarefa"
                      onClick={() => void openNewSubtaskDialog()}
                    >
                      <Pencil className="h-4 w-4" />
                      <span className="sr-only">Abrir editor completo da subtarefa</span>
                    </Button>}
                  </div>
                  <Button onClick={addSubtask} size="icon">
                    <Plus className="h-4 w-4" />
                  </Button>
                </div>}
                {!isMarketingPanel && <p className="text-[11px] text-muted-foreground">
                  Defina responsável e prazo já ao criar. Use a seta para editar anotações e anexar
                  arquivos.
                </p>}
              </TabsContent>

              <TabsContent value="comments" className="space-y-3">
                <div ref={conversationSectionRef}>
                  {currentTaskId ? (
                    <TaskConversationPanel
                      taskId={currentTaskId}
                      readOnly={Boolean(task?.completed_at || task?.status === "done" || task?.conversation_closed_at || (targetWorkspace?.slug === "marketing" && !conversationWriteAccess.data && !canWriteMarketingConversationOffline))}
                      readOnlyReason={targetWorkspace?.slug === "marketing" && !conversationWriteAccess.data && !canWriteMarketingConversationOffline && !task?.completed_at && task?.status !== "done" && !task?.conversation_closed_at
                        ? "Conversa disponível para consulta. Para responder, participe da tarefa ou de uma subtarefa."
                        : undefined}
                      className="h-[360px] overflow-hidden rounded-md border"
                      onActivity={() => void loadRelated(currentTaskId)}
                    />
                  ) : (
                    <p className="rounded-md border bg-muted/10 p-6 text-center text-sm text-muted-foreground">
                      Informe título e prazo e clique em Abrir conversa.
                    </p>
                  )}
                </div>
              </TabsContent>
              <TabsContent value="files" className="space-y-2">
                {attachments.map((a) => (
                  <div
                    key={a.id}
                    className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2"
                  >
                    {a.mime_type === LINK_MIME ? (
                      <Link2 className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <Paperclip className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span className="flex-1 truncate text-sm">{a.file_name}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={() => openAttachment(a)}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </Button>
                    {a.mime_type !== LINK_MIME && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => downloadAttachment(a)}
                      >
                        <Download className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      onClick={() => deleteAttachment(a)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ))}
                <FileDropZone onFiles={uploadFiles} disabled={saving || !!fileUploadProgress || !!failedUpload}>
                  <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed py-3 text-sm text-muted-foreground hover:bg-muted/40">
                    <Paperclip className="h-4 w-4" />{" "}
                    {fileUploadProgress
                      ? `Enviando ${fileUploadProgress.current}/${fileUploadProgress.total}…`
                      : `Anexar arquivos (até ${MAX_TASK_ATTACHMENT_LABEL} cada)`}
                    <input
                      type="file"
                      multiple
                      className="hidden"
                      disabled={saving || !!fileUploadProgress || !!failedUpload}
                      onChange={(e) => {
                        const files = e.target.files;
                        if (files) void uploadFiles(files);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </FileDropZone>
              </TabsContent>
            </Tabs>
          }

          {failedUpload && (
            <div role="alert" className="flex flex-wrap items-center gap-2 rounded border p-2 text-sm">
              <span>Envio pendente: {failedUpload.files.map((file) => file.name).join(", ")}</span>
              <Button type="button" size="sm" variant="outline" disabled={!!fileUploadProgress} onClick={() => void uploadFiles(failedUpload.files, failedUpload.subtask)}>Tentar novamente</Button>
              <Button type="button" size="sm" variant="ghost" disabled={!!fileUploadProgress} onClick={() => setFailedUpload(null)}>Remover pendentes</Button>
            </div>
          )}
          <div className={isMarketingPanel ? "marketing-task-footer sticky bottom-0 z-10 -mx-5 flex justify-between gap-2 border-t bg-background px-5 py-3 sm:-mx-7 sm:px-7" : "flex justify-between gap-2 pt-2"}>
            <div>
              {currentTaskId && canDeleteTask && (
                <Button
                  variant="ghost"
                  disabled={saving || !!fileUploadProgress}
                  onClick={remove}
                  className="text-destructive hover:text-destructive"
                >
                  <Trash2 className="mr-2 h-4 w-4" /> Excluir
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button variant="outline" disabled={saving || !!fileUploadProgress || descriptionImagesUploading} onClick={() => requestOpenChange(false)}>
                Cancelar
              </Button>
              {(!task || isDraft) && (
                <Button
                  variant="outline"
                  disabled={saving || !!fileUploadProgress || !!failedUpload || descriptionImagesUploading || !collaboratorsReady}
                  onClick={() => void saveDraft().then((saved) => {
                    if (saved) onOpenChange(false);
                  })}
                >
                  Salvar rascunho
                </Button>
              )}
              <Button
                onClick={() => void save()}
                disabled={saving || !!fileUploadProgress || !!failedUpload || descriptionImagesUploading || (!collaboratorsReady && !isOffline())}
              >
                {descriptionImagesUploading
                  ? "Enviando prints…"
                  : saving
                    ? "Salvando…"
                  : isDraft
                    ? "Finalizar tarefa"
                    : "Salvar"}
              </Button>
            </div>
          </div>
        </div>

        <AttachmentPreviewDialog
          open={!!previewAttachment}
          onOpenChange={(open) => {
            if (!open) setPreviewAttachment(null);
          }}
          attachment={previewAttachment}
        />
        <SubtaskDialog
          open={subtaskDialogOpen}
          onOpenChange={setSubtaskDialogOpen}
          taskId={currentTaskId}
          workspaceId={targetWorkspaceId || activeWorkspace?.id}
          showAvatars={isMarketingTask}
          marketingLayout={isMarketingTask}
          parentTitle={title}
          attachments={subtaskInDialog ? subAttachments[subtaskInDialog.id] ?? [] : []}
          subtask={subtaskInDialog}
          position={subtasks.length}
          defaults={{
            title: newSubtask,
            dueDate: newSubtaskDue,
            assigneeId: newSubtaskAssignee,
          }}
          onSaved={handleSubtaskDialogSaved}
          onAttachmentSaved={handleSubtaskAttachmentSaved}
          onAttachmentsComplete={(subtaskId) => void loadSubAttachments(subtaskId)}
        />
        <Dialog open={Boolean(activePendingSubtask)} onOpenChange={(nextOpen) => { if (!nextOpen) pendingSubtaskExitGuard.requestClose(); }}>
          <DialogContent inert={saving || undefined} onCloseAutoFocus={(event) => {
            if (!focusTaskTitleOnSubtaskClose.current) return;
            focusTaskTitleOnSubtaskClose.current = false;
            event.preventDefault();
            taskTitleInputRef.current?.focus();
          }} overlayClassName="!bg-transparent" className="[&>button]:z-30 !left-auto !right-0 !top-0 !h-dvh !max-h-dvh !w-full !max-w-[720px] !translate-x-0 !translate-y-0 gap-0 overflow-y-auto !rounded-none !border-y-0 !border-r-0 p-0 shadow-2xl sm:!w-[min(720px,100vw)] sm:!rounded-none sm:!p-0">
            {activePendingSubtask && <>
              <DialogHeader className="sticky top-0 z-20 border-b bg-background px-5 py-4 pr-12 text-left sm:px-7">
                <button type="button" disabled={saving || savingSubtaskBeforeReturn} title="Salvar e voltar à tarefa" onClick={() => void savePendingSubtaskAndReturn(true)} className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-primary"><ChevronRight className="h-3.5 w-3.5 rotate-180" />{title.trim() || "Nova tarefa"}</button>
                <DialogTitle className="pt-1 text-lg">Detalhes da subtarefa</DialogTitle>
                <p className="text-xs text-muted-foreground">Ao voltar, suas alterações são salvas com a tarefa principal.</p>
              </DialogHeader>
              <div inert={savingSubtaskBeforeReturn} className="space-y-6 px-5 py-6 sm:px-7">
                <Input value={activePendingSubtask.title} onChange={(event) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === activePendingSubtask.id ? { ...item, title: event.target.value } : item))} placeholder="Nome da subtarefa" aria-label="Título da subtarefa" className="h-auto min-h-12 border-0 px-0 text-2xl font-semibold shadow-none focus-visible:ring-0" />
                <div className="grid gap-4 border-y py-5 sm:grid-cols-[120px_1fr] sm:items-center">
                  <Label htmlFor={`pending-subtask-assignee-${activePendingSubtask.id}`}>Responsável</Label>
                  <Select value={activePendingSubtask.assigneeId || "none"} onValueChange={(value) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === activePendingSubtask.id ? { ...item, assigneeId: value === "none" ? "" : value } : item))}>
                    <SelectTrigger id={`pending-subtask-assignee-${activePendingSubtask.id}`}><SelectValue placeholder="Sem responsável" /></SelectTrigger>
                    <SelectContent><SelectItem value="none">Sem responsável</SelectItem>{assignableProfiles.map((person) => <SelectItem key={person.id} value={person.id}><AssigneeOption profile={person} showAvatar /></SelectItem>)}</SelectContent>
                  </Select>
                  <Label htmlFor={`pending-subtask-date-${activePendingSubtask.id}`}>Prazo</Label>
                  <Input id={`pending-subtask-date-${activePendingSubtask.id}`} type="date" value={activePendingSubtask.dueDate} onChange={(event) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === activePendingSubtask.id ? { ...item, dueDate: event.target.value } : item))} />
                </div>
                <div className="space-y-2">
                  <Label>Descrição</Label>
                  <RichTextEditor
                    key={activePendingSubtask.id}
                    value={activePendingSubtask.notes}
                    onChange={(html) => setPendingMarketingSubtasks((current) => current.map((item) => item.id === activePendingSubtask.id ? { ...item, notes: html } : item))}
                    onImagePaste={(images) => addPendingSubtaskEditorImages(activePendingSubtask.id, images)}
                    imageTools
                    placeholder="Escreva e insira prints na posição desejada."
                    minHeight={180}
                    maxHeight={420}
                  />
                  <p className="text-xs text-muted-foreground">Cole, arraste ou use o botão de imagem no ponto desejado. Os prints também ficarão em Arquivos.</p>
                </div>
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-2"><Label>Arquivos que serão salvos</Label><label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-3 py-2 text-xs text-primary hover:bg-primary/5"><Paperclip className="h-4 w-4" />Anexar arquivo<input type="file" multiple className="sr-only" aria-label="Selecionar arquivos para a subtarefa" onChange={(event) => { addPendingSubtaskFiles(activePendingSubtask.id, event.target.files); event.target.value = ""; }} /></label></div>
                  {(pendingSubtaskImages[activePendingSubtask.id] ?? []).filter((image) => !image.inline || pendingDescriptionImageIds(activePendingSubtask.notes).has(image.id)).length ? <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{pendingSubtaskImages[activePendingSubtask.id].filter((image) => !image.inline || pendingDescriptionImageIds(activePendingSubtask.notes).has(image.id)).map((image) => <div key={image.id} className="relative rounded-lg border bg-muted/20 p-2">{image.previewUrl ? <img src={image.previewUrl} alt={image.file.name} className="h-28 w-full rounded object-contain" /> : <span className="flex h-28 items-center justify-center text-muted-foreground"><FileText className="h-7 w-7" /></span>}<p className="mt-1 truncate text-xs text-muted-foreground" title={image.file.name}>{image.file.name}</p>{!image.inline && <button type="button" aria-label={`Remover ${image.file.name}`} className="absolute right-1 top-1 rounded-full bg-background p-1 shadow" onClick={() => removePendingSubtaskImage(activePendingSubtask.id, image.id)}><X className="h-3.5 w-3.5" /></button>}</div>)}</div> : <p className="text-xs text-muted-foreground">Nenhum arquivo nesta subtarefa.</p>}
                </div>
              </div>
              <DialogFooter className="sticky bottom-0 border-t bg-background px-5 py-3 sm:px-7">
                <Button type="button" disabled={saving || savingSubtaskBeforeReturn || descriptionImagesUploading}
                  onClick={() => void savePendingSubtaskAndReturn()}>
                  <Save className="mr-2 h-4 w-4" />
                  {savingSubtaskBeforeReturn || saving ? "Salvando…" : "Salvar e voltar à tarefa"}
                </Button>
              </DialogFooter>
            </>}
          </DialogContent>
        </Dialog>
        <UnsavedChangesDialog open={pendingSubtaskExitGuard.confirming} onContinue={pendingSubtaskExitGuard.continueEditing} onDiscard={pendingSubtaskExitGuard.discard} onSave={pendingSubtaskExitGuard.saveAndLeave} description="Esta subtarefa ainda não foi salva. Salvar e sair guarda a tarefa principal e suas subtarefas novas e volta para a tarefa. Descartar remove apenas esta subtarefa nova." />
        <UnsavedChangesDialog open={exitGuard.confirming} onContinue={exitGuard.continueEditing} onDiscard={exitGuard.discard} onSave={exitGuard.saveAndLeave} />
        <Dialog
          open={subDueReason.open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen && !subDueSaving) {
              setSubDueReason({ open: false, subtask: null, next: null, reason: "" });
            }
          }}
        >
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>Justificar alteração do prazo</DialogTitle>
            </DialogHeader>
            <div className="space-y-3">
              <div className="rounded-md border bg-muted/40 p-3 text-sm">
                <p>
                  <strong>Prazo anterior:</strong>{" "}
                  {subDueReason.subtask?.due_date
                    ? format(new Date(subDueReason.subtask.due_date), "dd/MM/yyyy")
                    : "sem prazo"}
                </p>
                <p>
                  <strong>Novo prazo:</strong>{" "}
                  {subDueReason.next
                    ? format(new Date(subDueReason.next), "dd/MM/yyyy")
                    : "sem prazo"}
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="subtask-due-reason">Justificativa *</Label>
                <Textarea
                  id="subtask-due-reason"
                  value={subDueReason.reason}
                  onChange={(event) =>
                    setSubDueReason((current) => ({ ...current, reason: event.target.value }))
                  }
                  onPaste={(event) => pastePlainDescription(event, (value) => setSubDueReason((current) => ({ ...current, reason: value })))}
                  placeholder="Explique o motivo da alteração"
                  rows={3}
                  autoFocus
                />
                <FieldLinks value={subDueReason.reason} />
              </div>
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={subDueSaving}
                onClick={() =>
                  setSubDueReason({ open: false, subtask: null, next: null, reason: "" })
                }
              >
                Cancelar
              </Button>
              <Button
                type="button"
                disabled={subDueSaving || !subDueReason.reason.trim()}
                onClick={async () => {
                  const subtask = subDueReason.subtask;
                  if (!subtask) return;
                  const saved = await applySubtaskDue(
                    subtask,
                    subDueReason.next,
                    subDueReason.reason,
                  );
                  if (saved) {
                    setSubDueReason({ open: false, subtask: null, next: null, reason: "" });
                  }
                }}
              >
                {subDueSaving ? "Salvando..." : "Salvar alteração"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
