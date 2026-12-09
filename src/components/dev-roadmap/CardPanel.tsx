import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CardFiles } from "./CardFiles";
import { DevTasks } from "./DevTasks";
import type { RoadmapFile } from "@/lib/dev-roadmap";

export type OpenCardPanel = {
  nodeId: string;
  title: string;
  panel: "files" | "tasks" | "detached-files";
};
export function CardPanel({
  target,
  readOnly,
  project,
  workspace,
  userId,
  files,
  loading,
  failed,
  refresh,
  close,
}: {
  target: OpenCardPanel;
  readOnly?: boolean;
  project: string;
  workspace: string;
  userId: string;
  files: RoadmapFile[];
  loading: boolean;
  failed: boolean;
  refresh: () => Promise<unknown>;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="dev-card-panel-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[min(32rem,94vw)] overflow-auto rounded-xl border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/35"
    >
      <header className="mb-4 flex items-start justify-between gap-2">
        <div>
          <h2 id="dev-card-panel-title" className="text-lg font-semibold">
            {target.panel === "detached-files"
              ? "Arquivos de balões removidos"
              : target.panel === "files"
                ? "Arquivos do balão"
                : "Tarefas do balão"}
          </h2>
          <p className="break-words text-sm text-muted-foreground">{target.title}</p>
        </div>
        <Button size="sm" variant="ghost" disabled={busy} onClick={close}>
          Fechar
        </Button>
      </header>
      {target.panel !== "tasks" ? (
        <CardFiles
          project={project}
          node={target.panel === "files" ? target.nodeId : undefined}
          files={files}
          loading={loading}
          failed={failed}
          refresh={refresh}
          onBusy={setBusy}
          readOnly={readOnly}
        />
      ) : (
        <DevTasks
          workspace={workspace}
          userId={userId}
          card={{ project, node: target.nodeId }}
          onBusy={setBusy}
          readOnly={readOnly}
        />
      )}
    </dialog>
  );
}
