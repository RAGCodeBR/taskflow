import { persistCommentMentions } from "@/lib/comment-mentions";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Send,
  SmilePlus,
  X,
  Reply,
  Pencil,
  Check,
  CheckCheck,
  LoaderCircle,
  Mic,
  Square,
  Paperclip,
  FileText,
} from "lucide-react";
import { format } from "date-fns";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { pastePlainDescription } from "@/lib/paste-single-line";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useAssignableProfiles, useProfiles } from "@/hooks/use-data";
import { useClientConnectionParticipants } from "@/hooks/use-client-connection";
import { useMarkConversationRead } from "@/hooks/use-task-conversations";
import {
  formatSeenAt,
  useConversationParticipants,
  whoSawMessage,
  type ConversationParticipant,
} from "@/hooks/use-conversation-receipts";
import { cn } from "@/lib/utils";
import { participantColor } from "@/lib/participant-color";
import { toast } from "sonner";
import {
  enqueueOfflineOperation,
  isNetworkFailure,
  isOffline,
  listOfflineOperations,
} from "@/lib/offline-sync";
import { overlayConnectionMessages } from "@/lib/client-connection";
import { isTaskAttachmentTooLarge, MAX_TASK_ATTACHMENT_LABEL } from "@/lib/attachment-limits";
import { CommentAttachments } from "@/components/CommentAttachments";
import { FieldLinks, LinkedText } from "@/components/LinkedText";

type Comment = {
  id: string;
  task_id: string;
  body: string;
  author_id: string;
  created_at: string;
  reply_to_id: string | null;
  edited_at: string | null;
};

type AudioAttachment = {
  id: string;
  comment_id: string;
  file_name: string;
  storage_path: string;
  mime_type: string | null;
  signed_url: string;
};

type Props = {
  taskId: string;
  /** Client mode shares the task conversation UI with its own isolated storage. */
  clientId?: string;
  onDraftChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  active?: boolean;
  /** Tarefa concluída: histórico visível, sem campo de envio. */
  readOnly?: boolean;
  /** Texto do rodapé quando `readOnly` — o padrão fala em tarefa concluída. */
  readOnlyReason?: string;
  /** Chamado quando uma mensagem entra ou sai — a lista de conversas usa isso. */
  onActivity?: () => void;
  className?: string;
};

const SELECT = "id, task_id, body, author_id, created_at, reply_to_id, edited_at";
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MESSAGE_EMOJIS = [
  "\u{1F600}",
  "\u{1F602}",
  "\u{1F44B}",
  "\u{1F680}",
  "\u{1F4A1}",
  "\u{2764}\u{FE0F}",
  "\u{1F389}",
  "\u{1F44F}",
];
const MAX_AUDIO_SECONDS = 60;
const COMMENTS_PAGE_SIZE = 50;

function initialsOf(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Faixa fixa de presença: foto + horário da última vez que cada participante
 * abriu esta conversa. Sempre renderizada — não é tooltip, não é hover, não
 * some.
 */
function ParticipantsLastSeen({ participants }: { participants: ConversationParticipant[] }) {
  if (participants.length === 0) return null;
  return (
    <div className="border-t bg-muted/30 px-4 pb-1.5 pt-1 sm:px-6">
      <p className="mb-1 text-[9px] text-muted-foreground/70">
        Último horário que a pessoa entrou na janela dessa conversa
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {participants.map((participant) => (
          <div key={participant.id} className="flex items-center gap-1.5" title={participant.name}>
            <Avatar className="h-5 w-5">
              <AvatarImage src={participant.avatarUrl || undefined} alt={participant.name} />
              <AvatarFallback className="bg-primary/10 text-[8px] font-semibold text-primary">
                {initialsOf(participant.name)}
              </AvatarFallback>
            </Avatar>
            <span className="text-[10px] text-muted-foreground">
              {formatSeenAt(participant.lastSeenAt ?? participant.lastReadAt)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function audioPlayerWidth(duration: number | undefined) {
  if (!duration || !Number.isFinite(duration)) return 300;
  return Math.min(420, Math.max(280, 260 + Math.round(duration * 2.5)));
}

function createWavBlob(chunks: Float32Array[], sampleRate: number) {
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const buffer = new ArrayBuffer(44 + sampleCount * 2);
  const view = new DataView(buffer);
  const writeText = (offset: number, value: string) => {
    [...value].forEach((character, index) =>
      view.setUint8(offset + index, character.charCodeAt(0)),
    );
  };

  writeText(0, "RIFF");
  view.setUint32(4, 36 + sampleCount * 2, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, sampleCount * 2, true);

  let offset = 44;
  chunks.forEach((chunk) => {
    chunk.forEach((sample) => {
      const normalized = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, normalized < 0 ? normalized * 0x8000 : normalized * 0x7fff, true);
      offset += 2;
    });
  });

  return new Blob([buffer], { type: "audio/wav" });
}

/**
 * O chat de uma tarefa: mensagens em `comments`, realtime por `task_id`,
 * @menção, responder citando, editar a própria mensagem, apagar. Sem casca de
 * layout — serve o diálogo, a aba do card/editor e a tela de Conversas.
 */
export function TaskConversationPanel({
  taskId: suppliedTaskId,
  clientId,
  onDraftChange,
  onBusyChange,
  active = true,
  readOnly = false,
  readOnlyReason,
  onActivity,
  className,
}: Props) {
  const { user, isAdmin, activeWorkspace } = useAuth();
  const taskId = clientId ?? suppliedTaskId;
  const messageTable = clientId ? "client_connection_messages" : "comments";
  const attachmentTable = clientId ? "client_connection_attachments" : "comment_attachments";
  const scopeColumn = clientId ? "client_id" : "task_id";
  const bucket = clientId ? "client-connections" : "task-attachments";
  const select = clientId ? SELECT.replace("task_id", "task_id:client_id") : SELECT;
  const cachePrefix = clientId ? "client-connection-panel" : "task-conversation-panel";
  const conversationCacheId = clientId ? `${user?.id}:${activeWorkspace?.id}:${clientId}` : taskId;
  const queryClient = useQueryClient();
  const { data: profiles = [] } = useProfiles();
  // O autocomplete de @menção só oferece quem é do ambiente da tarefa.
  const { data: assignableProfiles = [] } = useAssignableProfiles();
  // "Visto por" — quem participa da conversa e quando cada um leu por
  // último. Fixo, sempre visível; não é uma preferência que dá pra desligar.
  const { participants: conversationParticipants } = useConversationParticipants(
    clientId ? "" : taskId,
  );
  const clientParticipants = useClientConnectionParticipants(clientId);
  const participants = clientId ? (clientParticipants.data ?? []) : conversationParticipants;
  const markTaskRead = useMarkConversationRead();
  const lastLoadedAt = useRef("1970-01-01T00:00:00Z");
  const markConversationRead = async (id: string) => {
    if (!clientId) return markTaskRead(id);
    if (!active) return;
    const { error } = await (supabase as any).rpc("mark_client_connection_read", {
      target_client: clientId,
      through_time: lastLoadedAt.current,
    });
    if (!error) {
      void queryClient.invalidateQueries({ queryKey: ["client-connection"] });
      void queryClient.invalidateQueries({ queryKey: ["client-connection-participants"] });
    }
  };
  const [comments, setComments] = useState<Comment[]>([]);
  const [message, setMessage] = useState("");
  const [replyingTo, setReplyingTo] = useState<Comment | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [audioByComment, setAudioByComment] = useState<Record<string, AudioAttachment[]>>({});
  const [audioDurationById, setAudioDurationById] = useState<Record<string, number>>({});
  const [hasOlderComments, setHasOlderComments] = useState(false);
  const [isLoadingOlderComments, setIsLoadingOlderComments] = useState(false);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioPreviewUrl, setAudioPreviewUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [sendingAudio, setSendingAudio] = useState(false);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [sendingMessage, setSendingMessage] = useState(false);
  const sendingMessageRef = useRef(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attachmentRevision, setAttachmentRevision] = useState(0);
  const messageRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const commentsContainerRef = useRef<HTMLDivElement>(null);
  const restoreScrollRef = useRef<{ height: number; top: number } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const audioProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const silentGainRef = useRef<GainNode | null>(null);
  const audioChunksRef = useRef<Float32Array[]>([]);
  const audioSampleRateRef = useRef(44_100);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingTimeoutRef = useRef<number | null>(null);
  const recordingSecondsRef = useRef(0);
  const recordingStartedAtRef = useRef<number | null>(null);

  useEffect(() => {
    onDraftChange?.(
      !!message.trim() || pendingFiles.length > 0 || !!audioBlob || isRecordingAudio || !!editingId,
    );
  }, [message, pendingFiles.length, audioBlob, isRecordingAudio, editingId, onDraftChange]);
  useEffect(() => {
    onBusyChange?.(sendingMessage || sendingAudio || isRecordingAudio);
  }, [sendingMessage, sendingAudio, isRecordingAudio, onBusyChange]);
  useEffect(
    () => () => {
      onDraftChange?.(false);
      onBusyChange?.(false);
    },
    [onDraftChange, onBusyChange],
  );
  useEffect(() => {
    if (!clientId) return;
    const preventUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const dirty =
      !!message.trim() ||
      pendingFiles.length > 0 ||
      !!audioBlob ||
      isRecordingAudio ||
      sendingMessage ||
      sendingAudio ||
      !!editingId;
    if (dirty) window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [
    clientId,
    message,
    pendingFiles.length,
    audioBlob,
    isRecordingAudio,
    sendingMessage,
    sendingAudio,
    editingId,
  ]);
  useEffect(() => {
    if (!clientId || !active) return;
    lastLoadedAt.current = comments.reduce(
      (latest, comment) =>
        Date.parse(comment.created_at) > Date.parse(latest) ? comment.created_at : latest,
      "1970-01-01T00:00:00Z",
    );
    const visit = async () => {
      if (document.hidden || isOffline()) return;
      const { error } = await (supabase as any).rpc("mark_client_connection_read", {
        target_client: clientId,
        through_time: lastLoadedAt.current,
      });
      if (!error) {
        void queryClient.invalidateQueries({ queryKey: ["client-connection"] });
        void queryClient.invalidateQueries({ queryKey: ["client-connection-participants"] });
      }
    };
    void visit();
    const timer = window.setInterval(() => void visit(), 30000);
    document.addEventListener("visibilitychange", visit);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", visit);
    };
  }, [clientId, comments, queryClient, active]);

  const mentionableProfiles = useMemo(
    () => assignableProfiles.filter((profile) => profile.is_active !== false),
    [assignableProfiles],
  );
  const mentionQuery = useMemo(() => {
    const match = message.match(/(?:^|\s)@([^\n@]*)$/);
    return match ? match[1].trim().toLocaleLowerCase("pt-BR") : null;
  }, [message]);
  const mentionCandidates = useMemo(() => {
    if (mentionQuery === null) return [];
    return mentionableProfiles.filter((profile) =>
      (profile.full_name || profile.email || "").toLocaleLowerCase("pt-BR").includes(mentionQuery),
    );
  }, [mentionQuery, mentionableProfiles]);

  const nameOf = (id: string | null | undefined) => {
    const p = profiles.find((profile) => profile.id === id);
    return p?.full_name || p?.email || "Usuário";
  };

  const loadComments = useCallback(async () => {
    const cacheKey = [cachePrefix, conversationCacheId] as const;
    const restoreCachedComments = () => {
      // A tela de Conversas já carrega o resumo completo das mensagens. Assim,
      // mesmo uma conversa cujo painel ainda não foi aberto individualmente
      // continua com o seu histórico disponível no modo avião.
      const cachedComments =
        queryClient.getQueryData<Comment[]>(cacheKey) ??
        queryClient
          .getQueryData<Comment[]>(["task-conversation-messages"])
          ?.filter((comment) => comment.task_id === taskId) ??
        [];
      setAudioByComment({});
      setComments(cachedComments);
      setHasOlderComments(false);
    };
    if (isOffline()) {
      restoreCachedComments();
      return;
    }
    const { data, error } = await (supabase as any)
      .from(messageTable)
      .select(select)
      .eq(scopeColumn, taskId)
      .order("created_at", { ascending: false })
      .limit(COMMENTS_PAGE_SIZE);
    if (error) {
      if (/failed to fetch/i.test(error.message ?? "")) {
        restoreCachedComments();
        return;
      }
      setLoadError(error.message);
      return toast.error(error.message);
    }
    setLoadError(null);
    const fetchedComments = ((data ?? []) as Comment[]).reverse();
    const latestComments =
      clientId && user
        ? overlayConnectionMessages(fetchedComments, await listOfflineOperations(user.id), clientId)
        : fetchedComments;
    setAudioByComment({});
    setComments(latestComments);
    setHasOlderComments(latestComments.length === COMMENTS_PAGE_SIZE);
    queryClient.setQueryData(cacheKey, latestComments);
  }, [
    queryClient,
    taskId,
    cachePrefix,
    conversationCacheId,
    messageTable,
    scopeColumn,
    select,
    clientId,
    user,
  ]);

  useEffect(() => {
    if (!clientId) return;
    const reload = () => void loadComments();
    window.addEventListener("taskflow:client-connection-synced", reload);
    window.addEventListener("online", reload);
    return () => {
      window.removeEventListener("taskflow:client-connection-synced", reload);
      window.removeEventListener("online", reload);
    };
  }, [clientId, loadComments]);

  const loadOlderComments = async () => {
    const oldestComment = comments[0];
    if (!oldestComment || isLoadingOlderComments || !hasOlderComments || isOffline()) return;
    setIsLoadingOlderComments(true);
    const container = commentsContainerRef.current;
    if (container) {
      restoreScrollRef.current = { height: container.scrollHeight, top: container.scrollTop };
    }
    const { data, error } = await (supabase as any)
      .from(messageTable)
      .select(select)
      .eq(scopeColumn, taskId)
      .lt("created_at", oldestComment.created_at)
      .order("created_at", { ascending: false })
      .limit(COMMENTS_PAGE_SIZE);
    setIsLoadingOlderComments(false);
    if (error) {
      if (isNetworkFailure(error)) return;
      return toast.error(error.message);
    }
    const olderComments = ((data ?? []) as Comment[]).reverse();
    setComments((current) => [...olderComments, ...current]);
    setHasOlderComments(olderComments.length === COMMENTS_PAGE_SIZE);
  };

  const loadAudioAttachments = useCallback(async () => {
    if (isOffline()) return;
    const commentIds = comments.map((comment) => comment.id);
    if (!commentIds.length) {
      setAudioByComment({});
      return;
    }
    const { data, error } = await (supabase.from(attachmentTable as "comment_attachments") as any)
      .select("id, comment_id, file_name, storage_path, mime_type")
      .in("comment_id", commentIds)
      .like("mime_type", "audio/%");
    if (error) return;
    const attachments = await Promise.all(
      (data ?? []).map(async (attachment: Omit<AudioAttachment, "signed_url">) => {
        const { data: signed } = await supabase.storage
          .from(bucket)
          .createSignedUrl(attachment.storage_path, 60 * 60);
        return signed ? { ...attachment, signed_url: signed.signedUrl } : null;
      }),
    );
    const grouped: Record<string, AudioAttachment[]> = {};
    attachments.filter(Boolean).forEach((attachment) => {
      const audio = attachment as AudioAttachment;
      grouped[audio.comment_id] = [...(grouped[audio.comment_id] ?? []), audio];
    });
    setAudioByComment(grouped);
  }, [comments, attachmentTable, bucket]);

  useEffect(() => {
    void loadAudioAttachments();
  }, [loadAudioAttachments]);
  useEffect(() => {
    if (!clientId || isOffline()) return;
    const channel = supabase
      .channel(`connection-files-${clientId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: attachmentTable }, () => {
        setAttachmentRevision((value) => value + 1);
        void loadAudioAttachments();
      })
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [clientId, attachmentTable, loadAudioAttachments]);

  useEffect(() => {
    const container = commentsContainerRef.current;
    if (!container || !active) return;
    const frame = window.requestAnimationFrame(() => {
      const restorePosition = restoreScrollRef.current;
      if (restorePosition) {
        container.scrollTop = container.scrollHeight - restorePosition.height + restorePosition.top;
        restoreScrollRef.current = null;
      } else {
        container.scrollTop = container.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [taskId, comments.length, active]);

  useEffect(
    () => () => {
      if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
      if (recordingTimeoutRef.current !== null) window.clearTimeout(recordingTimeoutRef.current);
      audioProcessorRef.current?.disconnect();
      audioSourceRef.current?.disconnect();
      silentGainRef.current?.disconnect();
      void audioContextRef.current?.close();
      streamRef.current?.getTracks().forEach((track) => track.stop());
    },
    [],
  );

  const clearRecordingTimers = () => {
    if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
    if (recordingTimeoutRef.current !== null) window.clearTimeout(recordingTimeoutRef.current);
    recordingTimerRef.current = null;
    recordingTimeoutRef.current = null;
  };

  const clearAudioPreview = () => {
    if (audioPreviewUrl) URL.revokeObjectURL(audioPreviewUrl);
    setAudioPreviewUrl(null);
    setAudioBlob(null);
    setAudioDuration(0);
  };

  const stopRecordingAudio = () => {
    clearRecordingTimers();
    const elapsedSeconds = Math.max(
      recordingSecondsRef.current,
      recordingStartedAtRef.current
        ? Math.floor((Date.now() - recordingStartedAtRef.current) / 1000)
        : 0,
    );
    recordingStartedAtRef.current = null;

    audioProcessorRef.current?.disconnect();
    audioSourceRef.current?.disconnect();
    silentGainRef.current?.disconnect();
    void audioContextRef.current?.close();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    audioContextRef.current = null;
    audioSourceRef.current = null;
    audioProcessorRef.current = null;
    silentGainRef.current = null;

    const blob = createWavBlob(audioChunksRef.current, audioSampleRateRef.current);
    audioChunksRef.current = [];
    if (blob.size > 44 && elapsedSeconds >= 1) {
      const previewUrl = URL.createObjectURL(blob);
      setAudioBlob(blob);
      setAudioPreviewUrl(previewUrl);
      setAudioDuration(elapsedSeconds);
    } else if (elapsedSeconds < 1) {
      toast.error("Grave o áudio por pelo menos 1 segundo antes de parar.");
    } else {
      toast.error("Nenhum áudio foi capturado. Verifique o microfone e tente novamente.");
    }
    setIsRecordingAudio(false);
  };

  const startRecordingAudio = async () => {
    if (readOnly || isRecordingAudio || sendingAudio) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      return toast.error("A gravação de áudio não é compatível com este navegador.");
    }
    clearAudioPreview();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      const audioContext = new AudioContext();
      await audioContext.resume();
      const source = audioContext.createMediaStreamSource(stream);
      const processor = audioContext.createScriptProcessor(4096, 1, 1);
      const silentGain = audioContext.createGain();
      silentGain.gain.value = 0;
      audioChunksRef.current = [];
      audioSampleRateRef.current = audioContext.sampleRate;
      processor.onaudioprocess = (event) => {
        audioChunksRef.current.push(new Float32Array(event.inputBuffer.getChannelData(0)));
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(audioContext.destination);
      audioContextRef.current = audioContext;
      audioSourceRef.current = source;
      audioProcessorRef.current = processor;
      silentGainRef.current = silentGain;
      recordingSecondsRef.current = 0;
      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);
      setIsRecordingAudio(true);
      recordingTimerRef.current = window.setInterval(() => {
        recordingSecondsRef.current = Math.min(
          MAX_AUDIO_SECONDS,
          Math.floor((Date.now() - (recordingStartedAtRef.current ?? Date.now())) / 1000),
        );
        setRecordingSeconds(recordingSecondsRef.current);
      }, 1000);
      recordingTimeoutRef.current = window.setTimeout(
        () => stopRecordingAudio(),
        MAX_AUDIO_SECONDS * 1000,
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível acessar o microfone.");
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    void loadComments();
    if (isOffline()) return;
    const channel = supabase
      .channel(`task-conversation-${taskId}-${Math.random().toString(36).slice(2)}`)
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: messageTable,
          filter: `${scopeColumn}=eq.${taskId}`,
        },
        ({ new: comment }: { new: Record<string, unknown> }) => {
          setComments((current) =>
            current.some((item) => item.id === comment.id)
              ? current
              : [...current, comment as unknown as Comment],
          );
          onActivity?.();
        },
      )
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: messageTable,
          filter: `${scopeColumn}=eq.${taskId}`,
        },
        ({ new: comment }: { new: Record<string, unknown> }) => {
          setComments((current) =>
            current.map((item) =>
              item.id === (comment as { id: string }).id ? (comment as unknown as Comment) : item,
            ),
          );
        },
      )
      .on(
        "postgres_changes",
        {
          event: "DELETE",
          schema: "public",
          table: messageTable,
          ...(clientId ? {} : { filter: `${scopeColumn}=eq.${taskId}` }),
        },
        ({ old: comment }: { old: { id: string } }) => {
          setComments((current) => current.filter((item) => item.id !== comment.id));
          onActivity?.();
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [taskId, loadComments, onActivity, messageTable, scopeColumn, clientId]);

  const insertMention = (profile: { full_name: string | null; email: string | null }) => {
    const name = profile.full_name || profile.email;
    if (!name) return;
    setMessage((current) => current.replace(/(^|\s)@[^\n@]*$/, `$1@${name} `));
  };

  const mentionedProfileIds = (body: string) =>
    mentionableProfiles
      .filter((profile) => {
        const name = profile.full_name || profile.email;
        return (
          !!name && new RegExp(`(^|\\s)@${escapeRegExp(name)}(?=$|[\\s.,!?:;])`, "i").test(body)
        );
      })
      .map((profile) => profile.id);

  const queueMessageLocally = async (localComment: Comment) => {
    if (!user) return;
    const mentionedIds = mentionedProfileIds(localComment.body).filter((id) => id !== user.id);
    await enqueueOfflineOperation({
      userId: user.id,
      entity: clientId ? "record" : "comment",
      action: "create",
      entityId: localComment.id,
      payload: clientId
        ? {
            table: messageTable,
            record: {
              id: localComment.id,
              client_id: clientId,
              author_id: localComment.author_id,
              body: localComment.body,
              reply_to_id: localComment.reply_to_id,
              mentioned_user_ids: mentionedIds,
            },
          }
        : { comment: localComment, mentionedIds },
    });
    setComments((current) =>
      current.some((comment) => comment.id === localComment.id)
        ? current
        : [...current, localComment],
    );
    queryClient.setQueryData<Comment[]>([cachePrefix, conversationCacheId], (current = []) =>
      current.some((comment) => comment.id === localComment.id)
        ? current
        : [...current, localComment],
    );
    if (!clientId)
      queryClient.setQueryData<Comment[]>(["task-conversation-messages"], (current = []) =>
        current.some((comment) => comment.id === localComment.id)
          ? current
          : [...current, localComment],
      );
    setMessage("");
    setReplyingTo(null);
    onActivity?.();
    toast.success("Mensagem salva neste aparelho. Será enviada ao reconectar.");
  };

  const notifyMentions = async (commentId: string, mentionedIds: string[]) => {
    if (!user || !mentionedIds.length) return;
    try {
      await persistCommentMentions(supabase, commentId, mentionedIds);
    } catch (error) {
      if (isNetworkFailure(error)) {
        try {
          await enqueueOfflineOperation({
            userId: user.id, entity: "comment", action: "update", entityId: commentId, payload: { mentionedIds },
          });
          toast.info("Mensagem salva. As menções serão sincronizadas ao reconectar.");
          return;
        } catch { /* Report the incomplete delivery below. */ }
      }
      toast.error("Mensagem salva, mas as menções não puderam ser confirmadas.");
    }
  };

  const sendMessageImpl = async () => {
    if ((!message.trim() && pendingFiles.length === 0) || !user || readOnly) return;
    if (pendingFiles.length > 0 && isOffline()) {
      toast.error("Conecte-se à internet para enviar arquivos nesta conversa.");
      return;
    }
    const files = pendingFiles;
    const body =
      files.length > 0
        ? `📎 ${message.trim() || `${files.length} arquivo${files.length > 1 ? "s" : ""}`}`
        : message.trim();
    const localComment: Comment = {
      id: crypto.randomUUID(),
      task_id: taskId,
      author_id: user.id,
      body,
      created_at: new Date().toISOString(),
      reply_to_id: replyingTo?.id ?? null,
      edited_at: null,
    };
    if (isOffline()) {
      await queueMessageLocally(localComment);
      return;
    }
    const mentionedIds = mentionedProfileIds(body).filter((id) => id !== user.id);
    const { data, error } = await (supabase as any)
      .from(messageTable)
      .insert({
        id: localComment.id,
        [scopeColumn]: taskId,
        author_id: user.id,
        body,
        ...(clientId ? { mentioned_user_ids: mentionedIds } : {}),
        ...(clientId ? {} : { title: null }),
        reply_to_id: replyingTo?.id ?? null,
      })
      .select(select)
      .single();
    if (error) {
      if (isNetworkFailure(error)) {
        await queueMessageLocally(localComment);
        return;
      }
      return toast.error(error.message);
    }

    if (files.length > 0) {
      try {
        for (const file of files) {
          const safeName =
            file.name
              .normalize("NFD")
              .replace(/[\u0300-\u036f]/g, "")
              .replace(/[^a-zA-Z0-9._-]+/g, "_")
              .replace(/_+/g, "_")
              .slice(-120) || "arquivo";
          const path = clientId
            ? `${clientId}/${user.id}/${crypto.randomUUID()}/${safeName}`
            : `${taskId}/comments/${data.id}/${crypto.randomUUID()}-${safeName}`;
          const contentType = file.type || "application/octet-stream";
          const { error: uploadError } = await supabase.storage
            .from(bucket)
            .upload(path, file, { contentType, upsert: false });
          if (uploadError) throw uploadError;
          const { error: attachmentError } = await (
            supabase.from(attachmentTable as "comment_attachments") as any
          ).insert({
            comment_id: data.id,
            [scopeColumn]: taskId,
            file_name: file.name,
            storage_path: path,
            mime_type: contentType,
            size_bytes: file.size,
            uploaded_by: user.id,
          });
          if (attachmentError) {
            await supabase.storage.from(bucket).remove([path]);
            throw attachmentError;
          }
        }
      } catch (attachmentError) {
        toast.error(
          `Mensagem enviada, mas um arquivo não foi anexado: ${
            attachmentError instanceof Error ? attachmentError.message : "tente anexá-lo novamente"
          }`,
        );
      }
    }

    if (!clientId) await notifyMentions(data.id, mentionedIds);
    setComments((current) =>
      current.some((item) => item.id === data.id) ? current : [...current, data as Comment],
    );
    setMessage("");
    setPendingFiles([]);
    setReplyingTo(null);
    // Quem manda mensagem obviamente tem a janela aberta agora — a faixa de
    // presença não pode mostrar "ainda não entrou" pra quem acabou de falar.
    void markConversationRead(taskId);
    onActivity?.();
  };

  const sendMessage = async () => {
    if (sendingMessageRef.current || sendingAudio || isRecordingAudio) return;
    sendingMessageRef.current = true;
    setSendingMessage(true);
    try {
      await sendMessageImpl();
    } finally {
      sendingMessageRef.current = false;
      setSendingMessage(false);
    }
  };

  const chooseFiles = (files: FileList | null) => {
    const chosen = Array.from(files ?? []);
    const oversized = chosen.find(isTaskAttachmentTooLarge);
    if (oversized) {
      toast.error(`"${oversized.name}" excede o limite de ${MAX_TASK_ATTACHMENT_LABEL}.`);
      return;
    }
    setPendingFiles(chosen);
  };

  const sendAudio = async () => {
    if (!audioBlob || !user || readOnly || sendingAudio) return;
    setSendingAudio(true);
    try {
      if (clientId && isOffline()) {
        const id = crypto.randomUUID();
        const extension = audioBlob.type.includes("wav") ? "wav" : "webm";
        const path = `${clientId}/${user.id}/${id}/audio.${extension}`;
        const localComment: Comment = {
          id,
          task_id: clientId,
          author_id: user.id,
          body: "🎤 Áudio",
          created_at: new Date().toISOString(),
          reply_to_id: null,
          edited_at: null,
        };
        await queueMessageLocally(localComment);
        const attachmentId = crypto.randomUUID();
        setMessage(message);
        setReplyingTo(replyingTo);
        await enqueueOfflineOperation({
          userId: user.id,
          entity: "attachment",
          action: "create",
          entityId: attachmentId,
          payload: {
            table: attachmentTable,
            bucket,
            blob: audioBlob,
            attachment: {
              id: attachmentId,
              comment_id: id,
              client_id: clientId,
              file_name: `Áudio.${extension}`,
              storage_path: path,
              mime_type: audioBlob.type,
              size_bytes: audioBlob.size,
              uploaded_by: user.id,
            },
          },
        });
        setAudioByComment((current) => ({
          ...current,
          [id]: [
            {
              id: `local-${id}`,
              comment_id: id,
              file_name: "Áudio",
              storage_path: path,
              mime_type: audioBlob.type,
              signed_url: URL.createObjectURL(audioBlob),
            },
          ],
        }));
        clearAudioPreview();
        return;
      }
      if (isOffline()) {
        const extension = audioBlob.type.includes("wav")
          ? "wav"
          : audioBlob.type.includes("ogg")
            ? "ogg"
            : "webm";
        const localComment: Comment = {
          id: crypto.randomUUID(),
          task_id: taskId,
          author_id: user.id,
          body: "ðŸŽ¤ Ãudio",
          created_at: new Date().toISOString(),
          reply_to_id: null,
          edited_at: null,
        };
        await enqueueOfflineOperation({
          userId: user.id,
          entity: clientId ? "record" : "comment",
          action: "create",
          entityId: localComment.id,
          payload: {
            comment: localComment,
            audio: {
              blob: audioBlob,
              extension,
              contentType: audioBlob.type || `audio/${extension}`,
              fileName: `Ãudio ${format(new Date(), "dd/MM HH:mm")}.${extension}`,
            },
          },
        });
        const localUrl = URL.createObjectURL(audioBlob);
        setAudioByComment((current) => ({
          ...current,
          [localComment.id]: [
            {
              id: `local-${localComment.id}`,
              comment_id: localComment.id,
              file_name: "Ãudio",
              storage_path: "",
              mime_type: audioBlob.type,
              signed_url: localUrl,
            },
          ],
        }));
        setComments((current) => [...current, localComment]);
        clearAudioPreview();
        onActivity?.();
        toast.success("Ãudio salvo neste aparelho. SerÃ¡ enviado ao reconectar.");
        return;
      }
      const { data: comment, error: commentError } = await (supabase as any)
        .from(messageTable)
        .insert({
          [scopeColumn]: taskId,
          author_id: user.id,
          body: "🎤 Áudio",
          ...(clientId ? {} : { title: null }),
          reply_to_id: null,
        })
        .select(select)
        .single();
      if (commentError) throw commentError;

      const extension = audioBlob.type.includes("wav")
        ? "wav"
        : audioBlob.type.includes("ogg")
          ? "ogg"
          : "webm";
      const path = clientId
        ? `${clientId}/${user.id}/${crypto.randomUUID()}/audio.${extension}`
        : `${taskId}/comments/${comment.id}/${Date.now()}-audio.${extension}`;
      const contentType = audioBlob.type || `audio/${extension}`;
      const { error: uploadError } = await supabase.storage
        .from(bucket)
        .upload(path, audioBlob, { contentType, upsert: false });
      if (uploadError) throw uploadError;

      const { data: attachment, error: attachmentError } = await (
        supabase.from(attachmentTable as "comment_attachments") as any
      )
        .insert({
          comment_id: comment.id,
          [scopeColumn]: taskId,
          file_name: `Áudio ${format(new Date(), "dd/MM HH:mm")}.${extension}`,
          storage_path: path,
          mime_type: contentType,
          size_bytes: audioBlob.size,
          uploaded_by: user.id,
        })
        .select("id, comment_id, file_name, storage_path, mime_type")
        .single();
      if (attachmentError) throw attachmentError;

      const { data: signed } = await supabase.storage.from(bucket).createSignedUrl(path, 60 * 60);

      setAudioByComment((current) => ({
        ...current,
        [comment.id]: [
          ...(current[comment.id] ?? []),
          {
            ...(attachment as Omit<AudioAttachment, "signed_url">),
            signed_url: signed?.signedUrl ?? URL.createObjectURL(audioBlob),
          },
        ],
      }));
      setComments((current) =>
        current.some((item) => item.id === comment.id) ? current : [...current, comment as Comment],
      );
      clearAudioPreview();
      void markConversationRead(taskId);
      onActivity?.();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Não foi possível enviar o áudio.");
    } finally {
      setSendingAudio(false);
    }
  };

  const saveEdit = async (id: string) => {
    const body = editDraft.trim();
    if (!body) return;
    const previousIds = new Set(mentionedProfileIds(comments.find((comment) => comment.id === id)?.body ?? ""));
    const mentionedIds = mentionedProfileIds(body).filter((id) => id !== user?.id && !previousIds.has(id));
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: clientId ? "record" : "comment",
        action: "update",
        entityId: id,
        payload: clientId
          ? { table: messageTable, patch: { body } }
          : { patch: { body }, mentionedIds },
      });
      setComments((current) =>
        current.map((item) =>
          item.id === id ? { ...item, body, edited_at: new Date().toISOString() } : item,
        ),
      );
      setEditingId(null);
      setEditDraft("");
      toast.success("EdiÃ§Ã£o salva neste aparelho. SerÃ¡ sincronizada ao reconectar.");
      return;
    }
    const { data, error } = await (supabase as any)
      .from(messageTable)
      .update({ body })
      .eq("id", id)
      .select(select)
      .single();
    if (error) return toast.error(error.message);
    if (!clientId) await notifyMentions(id, mentionedIds);
    setComments((current) => current.map((item) => (item.id === id ? (data as Comment) : item)));
    setEditingId(null);
    setEditDraft("");
  };

  const deleteMessage = async (id: string) => {
    if (user && isOffline()) {
      await enqueueOfflineOperation({
        userId: user.id,
        entity: clientId ? "record" : "comment",
        action: "delete",
        entityId: id,
        payload: clientId ? { table: messageTable } : {},
      });
      setComments((current) => current.filter((comment) => comment.id !== id));
      onActivity?.();
      toast.success("ExclusÃ£o salva neste aparelho. SerÃ¡ sincronizada ao reconectar.");
      return;
    }
    const { error } = await (supabase as any).from(messageTable).delete().eq("id", id);
    if (error) return toast.error(error.message);
    setComments((current) => current.filter((comment) => comment.id !== id));
    onActivity?.();
  };

  const startReply = (comment: Comment) => {
    setReplyingTo(comment);
    setEditingId(null);
    messageRef.current?.focus();
  };
  const startEdit = (comment: Comment) => {
    setEditingId(comment.id);
    setEditDraft(comment.body);
    setReplyingTo(null);
  };

  const mentionNames = mentionableProfiles
    .map((profile) => profile.full_name || profile.email)
    .filter((name): name is string => Boolean(name));

  const renderBody = (body: string, ownBubble: boolean) => {
    const parts = mentionNames.length
      ? body.split(
          new RegExp(`(${mentionNames.map((name) => `@${escapeRegExp(name)}`).join("|")})`, "gi"),
        )
      : [body];
    return parts.map((part, index) =>
      part.startsWith("@") ? (
        <span
          key={index}
          className={ownBubble ? "font-semibold underline" : "font-semibold text-primary"}
        >
          {part}
        </span>
      ) : (
        <LinkedText
          key={index}
          text={part}
          className={ownBubble ? "text-inherit" : "text-primary"}
        />
      ),
    );
  };

  return (
    <div
      onDragOver={(event) => {
        if (clientId && !readOnly) event.preventDefault();
      }}
      onDrop={(event) => {
        if (clientId && !readOnly) {
          event.preventDefault();
          chooseFiles(event.dataTransfer.files);
        }
      }}
      className={cn(
        "flex min-h-0 flex-1 flex-col [&_button:not(:disabled)]:cursor-pointer",
        className,
      )}
    >
      <div
        ref={commentsContainerRef}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto bg-muted/20 px-4 py-5 sm:px-6"
        onScroll={(event) => {
          if (event.currentTarget.scrollTop < 80) void loadOlderComments();
        }}
      >
        {clientId && loadError && (
          <div role="alert" className="text-sm">
            <p>Não foi possível carregar a conversa.</p>
            <Button variant="outline" onClick={() => void loadComments()}>
              Tentar novamente
            </Button>
          </div>
        )}
        {hasOlderComments && (
          <div className="flex justify-center pb-1">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 text-xs text-muted-foreground"
              disabled={isLoadingOlderComments}
              onClick={() => void loadOlderComments()}
            >
              {isLoadingOlderComments && (
                <LoaderCircle className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              )}
              Carregar mensagens anteriores
            </Button>
          </div>
        )}
        {comments.length === 0 && !loadError && (
          <p className="py-12 text-center text-sm text-muted-foreground">
            {clientId
              ? "Ainda não há mensagens nesta conversa."
              : "Ainda não há mensagens nesta tarefa."}
          </p>
        )}
        {comments.map((comment) => {
          const isOwnMessage = comment.author_id === user?.id;
          const authorName = isOwnMessage ? "Você" : nameOf(comment.author_id);
          const color = participantColor(comment.author_id);
          const quoted = comment.reply_to_id
            ? comments.find((item) => item.id === comment.reply_to_id)
            : null;
          const editing = editingId === comment.id;
          const receipt = whoSawMessage(
            participants,
            comment.author_id,
            clientId ? new Date(comment.created_at).toISOString() : comment.created_at,
          );
          return (
            <div
              key={comment.id}
              id={`msg-${comment.id}`}
              className={`flex gap-2 ${isOwnMessage ? "justify-end" : "justify-start"}`}
            >
              {!isOwnMessage && (
                <div
                  className={cn(
                    "mt-1 grid h-8 w-8 shrink-0 place-items-center self-start rounded-full text-[10px] font-semibold text-foreground/80",
                    color.avatar,
                  )}
                >
                  {clientId ? (
                    <Avatar className="h-8 w-8">
                      <AvatarImage
                        src={
                          profiles.find((p) => p.id === comment.author_id)?.avatar_url ?? undefined
                        }
                        alt={`Foto de ${authorName}`}
                      />
                      <AvatarFallback>{initialsOf(authorName)}</AvatarFallback>
                    </Avatar>
                  ) : (
                    authorName.slice(0, 2).toUpperCase()
                  )}
                </div>
              )}
              <div
                className={cn(
                  "group max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm",
                  isOwnMessage ? "bg-primary text-primary-foreground" : color.bubble,
                )}
              >
                <div className="mb-1 flex items-center gap-2 text-[11px] opacity-75">
                  {(!clientId || !isOwnMessage) && (
                    <span className="font-medium">{authorName}</span>
                  )}
                  <span>{format(new Date(comment.created_at), "dd/MM HH:mm")}</span>
                  {comment.edited_at && <span className="italic">editado</span>}
                  {!readOnly && !editing && (
                    <span className="ml-auto flex items-center gap-1.5 opacity-100 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100">
                      <button type="button" onClick={() => startReply(comment)} title="Responder">
                        <Reply className="h-3.5 w-3.5" />
                      </button>
                      {isOwnMessage && (
                        <button
                          type="button"
                          onClick={() => startEdit(comment)}
                          title="Editar mensagem"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                      {(isOwnMessage || isAdmin) && (
                        <button
                          type="button"
                          onClick={() => void deleteMessage(comment.id)}
                          title="Excluir mensagem"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </span>
                  )}
                </div>

                {quoted && (
                  <a
                    href={`#msg-${quoted.id}`}
                    className={cn(
                      "mb-1.5 block rounded-md border-l-2 px-2 py-1 text-xs",
                      isOwnMessage
                        ? "border-primary-foreground/50 bg-primary-foreground/10"
                        : "border-primary/40 bg-background/60",
                    )}
                  >
                    <span className="font-medium">
                      {quoted.author_id === user?.id ? "Você" : nameOf(quoted.author_id)}
                    </span>
                    <span className="ml-1.5 line-clamp-1 opacity-80">{quoted.body}</span>
                  </a>
                )}

                {editing ? (
                  <div className="space-y-1.5">
                    <Textarea
                      rows={2}
                      value={editDraft}
                      autoFocus
                      onChange={(event) => setEditDraft(event.target.value)}
                      onPaste={(event) => pastePlainDescription(event, setEditDraft)}
                      onKeyDown={(event) => {
                        if (
                          event.key === "Enter" &&
                          !event.shiftKey &&
                          !event.nativeEvent.isComposing
                        ) {
                          event.preventDefault();
                          if (!event.repeat) void saveEdit(comment.id);
                        }
                        if (event.key === "Escape") setEditingId(null);
                      }}
                      className="bg-background text-foreground"
                    />
                    <FieldLinks value={editDraft} />
                    <div className="flex justify-end gap-1.5">
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => setEditingId(null)}
                      >
                        Cancelar
                      </Button>
                      <Button
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={!editDraft.trim()}
                        onClick={() => void saveEdit(comment.id)}
                      >
                        <Check className="mr-1 h-3.5 w-3.5" /> Salvar
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="whitespace-pre-wrap break-words">
                    {renderBody(comment.body, isOwnMessage)}
                  </p>
                )}
                {(audioByComment[comment.id] ?? []).map((audio) => (
                  <audio
                    key={audio.id}
                    controls
                    preload="auto"
                    src={audio.signed_url}
                    onLoadedMetadata={(event) => {
                      const duration = event.currentTarget.duration;
                      if (!Number.isFinite(duration)) return;
                      setAudioDurationById((current) =>
                        current[audio.id] === duration
                          ? current
                          : { ...current, [audio.id]: duration },
                      );
                    }}
                    className="mt-2 h-8 max-w-full"
                    style={{ width: audioPlayerWidth(audioDurationById[audio.id]) }}
                  >
                    Seu navegador não suporta a reprodução de áudio.
                  </audio>
                ))}
                {(clientId || comment.body.startsWith("📎 ")) && (
                  <CommentAttachments
                    taskId={taskId}
                    clientId={clientId}
                    revision={attachmentRevision}
                    commentId={comment.id}
                    readOnly={readOnly || (!!clientId && !isOwnMessage && !isAdmin)}
                  />
                )}
                {(receipt.totalRecipients > 0 || (clientId && isOwnMessage)) && (
                  <div
                    className={cn(
                      "mt-1.5 flex items-center gap-1 text-[10px]",
                      isOwnMessage
                        ? "justify-end text-primary-foreground/70"
                        : "text-foreground/60",
                    )}
                    title={
                      [
                        receipt.seen.length > 0
                          ? `Visto por ${receipt.seen
                              .map(
                                (p) =>
                                  `${p.name} às ${format(new Date(p.lastReadAt as string), "HH:mm")}`,
                              )
                              .join(", ")}`
                          : null,
                        receipt.notSeen.length > 0
                          ? `Ainda não visto por ${receipt.notSeen.map((p) => p.name).join(", ")}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ") || undefined
                    }
                  >
                    <CheckCheck
                      className={cn(
                        "h-3 w-3 shrink-0",
                        receipt.seen.length === receipt.totalRecipients && "text-emerald-400",
                      )}
                    />
                    <span className="truncate">
                      {receipt.seen.length === 0
                        ? "Enviada"
                        : receipt.seen.length === receipt.totalRecipients
                          ? `Visto por ${receipt.seen.length === 1 ? receipt.seen[0].name : "todos"}`
                          : `Visto por ${receipt.seen.map((p) => p.name).join(", ")}`}
                    </span>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {clientId && (
        <p className="border-t px-3 py-2 text-[11px] text-muted-foreground">
          Recebem avisos apenas as pessoas que enviaram mensagens ou foram mencionadas com @ nesta conversa.
        </p>
      )}
      <ParticipantsLastSeen participants={participants} />

      {readOnly ? (
        <p className="border-t bg-background px-4 py-3 text-center text-xs text-muted-foreground">
          {readOnlyReason ?? "Tarefa concluída — conversa em modo leitura."}
        </p>
      ) : (
        <div className="relative border-t bg-card p-3 sm:px-4">
          {replyingTo && (
            <div className="mb-2 flex items-start gap-2 rounded-md border-l-2 border-primary bg-muted/40 px-2 py-1.5 text-xs">
              <div className="min-w-0 flex-1">
                <span className="font-medium">
                  Respondendo{" "}
                  {replyingTo.author_id === user?.id ? "você" : nameOf(replyingTo.author_id)}
                </span>
                <p className="line-clamp-1 text-muted-foreground">{replyingTo.body}</p>
              </div>
              <button type="button" onClick={() => setReplyingTo(null)} title="Cancelar resposta">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          {isRecordingAudio && (
            <div className="mb-2 flex items-center gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
              <span className="font-medium">Gravando áudio</span>
              <span className="text-muted-foreground">
                {String(Math.floor(recordingSeconds / 60)).padStart(2, "0")}:
                {String(recordingSeconds % 60).padStart(2, "0")} / 01:00
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto h-7 px-2 text-xs"
                onClick={stopRecordingAudio}
              >
                <Square className="mr-1 h-3 w-3 fill-current" /> Parar
              </Button>
            </div>
          )}
          {audioPreviewUrl && !isRecordingAudio && (
            <div className="mb-2 flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 px-3 py-2">
              <audio controls preload="metadata" src={audioPreviewUrl} className="h-9 max-w-full" />
              <span className="text-xs text-muted-foreground">
                Áudio de até 01:00{audioDuration ? ` · ${audioDuration}s gravados` : ""}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="ml-auto h-7 w-7"
                onClick={clearAudioPreview}
                title="Descartar áudio"
              >
                <X className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8"
                onClick={() => void sendAudio()}
                disabled={sendingAudio}
              >
                {sendingAudio ? (
                  <LoaderCircle className="mr-1 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-1 h-4 w-4" />
                )}
                Enviar áudio
              </Button>
            </div>
          )}
          {pendingFiles.length > 0 && (
            <div className="mb-2 flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-xs">
              <FileText className="h-4 w-4 shrink-0 text-primary" />
              <span className="min-w-0 flex-1 truncate">
                {pendingFiles.length === 1
                  ? pendingFiles[0].name
                  : `${pendingFiles.length} arquivos prontos para enviar`}
              </span>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => setPendingFiles([])}
                title="Remover arquivos selecionados"
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          )}
          <Textarea
            ref={messageRef}
            rows={3}
            placeholder="Escreva uma mensagem… Use @ para marcar alguém."
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            onPaste={(event) => pastePlainDescription(event, setMessage)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!event.repeat) void sendMessage();
              }
            }}
          />
          <FieldLinks value={message} />
          {mentionCandidates.length > 0 && (
            <div className="scrollbar-thin absolute bottom-[calc(100%+4px)] left-3 z-10 max-h-52 w-64 overflow-y-auto overscroll-contain rounded-md border bg-popover p-1 shadow-md">
              {mentionCandidates.map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => insertMention(profile)}
                >
                  <span className="grid h-6 w-6 place-items-center rounded-full bg-primary/10 text-[9px] font-semibold text-primary">
                    {(profile.full_name || profile.email || "U").slice(0, 2).toUpperCase()}
                  </span>
                  <span className="truncate">{profile.full_name || profile.email}</span>
                </button>
              ))}
            </div>
          )}
          <div className={clientId ? "mt-2 flex flex-wrap items-center justify-end gap-2" : "mt-2 flex flex-nowrap items-center justify-between gap-2 overflow-x-auto"}>
            <div className={clientId ? "flex min-w-0 max-w-full flex-1 basis-full items-center gap-1 overflow-x-auto whitespace-nowrap lg:basis-auto [&>button]:shrink-0" : "flex shrink-0 items-center gap-1 whitespace-nowrap"}>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => fileInputRef.current?.click()}
                disabled={isRecordingAudio || sendingAudio}
                title={`Anexar imagens, documentos, vídeos ou outros arquivos (até ${MAX_TASK_ATTACHMENT_LABEL} cada)`}
              >
                <Paperclip className="h-4 w-4" />
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  chooseFiles(event.target.files);
                  event.currentTarget.value = "";
                }}
              />
              <Button
                type="button"
                size="icon"
                variant={isRecordingAudio ? "destructive" : "ghost"}
                className="h-7 w-7"
                onClick={() =>
                  void (isRecordingAudio ? stopRecordingAudio() : startRecordingAudio())
                }
                disabled={sendingAudio || !!audioPreviewUrl}
                title={isRecordingAudio ? "Parar gravação" : "Gravar áudio (máximo de 1 minuto)"}
              >
                {isRecordingAudio ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Mic className="h-4 w-4" />
                )}
              </Button>
              <SmilePlus className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              {MESSAGE_EMOJIS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  className="rounded p-1 text-base leading-none hover:bg-muted"
                  onClick={() => setMessage((current) => `${current}${emoji}`)}
                  title={`Adicionar ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
            <span className="hidden text-[11px] text-muted-foreground sm:block">
              Use @ para marcar · Enter envia · Shift+Enter pula linha
            </span>
            <Button
              onClick={() => void sendMessage()}
              size="sm"
              disabled={
                sendingMessage ||
                sendingAudio ||
                isRecordingAudio ||
                (!message.trim() && pendingFiles.length === 0)
              }
            >
              {sendingMessage ? (
                <LoaderCircle className="mr-1 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-1 h-4 w-4" />
              )}{" "}
              Enviar
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
