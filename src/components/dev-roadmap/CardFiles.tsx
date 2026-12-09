import { useRef, useState } from "react";
import { Download, Paperclip, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import type { RoadmapFile } from "@/lib/dev-roadmap";

export const roadmapFileBucket = "dev-roadmap-files";

export function CardFiles({
  project,
  readOnly,
  node,
  files,
  loading,
  failed,
  refresh,
  onBusy,
}: {
  project: string;
  readOnly?: boolean;
  node?: string;
  files: RoadmapFile[];
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<unknown>;
  onBusy: (busy: boolean) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  function lock(value: boolean) {
    working.current = value;
    setBusy(value);
    onBusy(value);
  }
  async function upload(batch: File[]) {
    if (readOnly || !node || !batch.length || working.current) return;
    lock(true);
    const problems: string[] = [];
    try {
      for (const file of batch) {
        if (file.size > 25 * 1024 * 1024) {
          problems.push(file.name + " excede 25 MB.");
          continue;
        }
        setMessage("Anexando " + file.name + "…");
        try {
          const { error } = await supabase.storage
            .from(roadmapFileBucket)
            .upload(project + "/" + node + "/" + crypto.randomUUID(), file, {
              contentType: "application/octet-stream",
              metadata: { name: file.name },
              upsert: false,
            });
          if (error) throw error;
        } catch {
          problems.push("Falha ao anexar " + file.name + ".");
        }
      }
      await refresh();
      setMessage(problems.join(" ") || "Arquivos anexados.");
    } finally {
      lock(false);
    }
  }
  async function act(file: RoadmapFile, remove: boolean) {
    if (
      (readOnly && remove) ||
      working.current ||
      (remove && !window.confirm("Remover " + file.file_name + " deste balão?"))
    )
      return;
    lock(true);
    setMessage("");
    try {
      const storage = supabase.storage.from(roadmapFileBucket);
      if (remove) {
        const { error } = await storage.remove([file.object_key]);
        if (error) throw error;
        await refresh();
      } else {
        const { data, error } = await storage.download(file.object_key);
        if (error) throw error;
        const url = URL.createObjectURL(data);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = file.file_name;
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch {
      setMessage(
        remove
          ? "Falha ao remover o arquivo. Tente novamente."
          : "Falha ao baixar o arquivo. Tente novamente.",
      );
    } finally {
      lock(false);
    }
  }
  return (
    <div className="space-y-3">
      {node && !readOnly && (
        <>
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(e) => {
              const batch = Array.from(e.currentTarget.files ?? []);
              e.currentTarget.value = "";
              void upload(batch);
            }}
          />
          <div className="flex items-center gap-2">
            <Button disabled={busy} onClick={() => picker.current?.click()}>
              <Paperclip size={16} />
              Anexar arquivos
            </Button>
            <small className="text-muted-foreground">Até 25 MB por arquivo</small>
          </div>
        </>
      )}
      {failed ? (
        <Button variant="outline" onClick={() => void refresh()}>
          Tentar carregar os arquivos
        </Button>
      ) : loading ? (
        <p>Carregando arquivos…</p>
      ) : !files.length ? (
        <p className="text-sm text-muted-foreground">Nenhum arquivo neste balão.</p>
      ) : (
        <ul className="divide-y">
          {files.map((file) => (
            <li key={file.object_key} className="flex items-center gap-2 py-1">
              <span className="min-w-0 flex-1 break-words text-sm">{file.file_name}</span>
              <Button
                size="sm"
                variant="outline"
                aria-label={"Baixar " + file.file_name}
                disabled={busy}
                onClick={() => void act(file, false)}
              >
                <Download size={16} /> Baixar
              </Button>
              {!readOnly && (
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={"Remover " + file.file_name}
                  disabled={busy}
                  onClick={() => void act(file, true)}
                >
                  <Trash2 size={16} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className="text-sm">
          {message}
        </p>
      )}
    </div>
  );
}
