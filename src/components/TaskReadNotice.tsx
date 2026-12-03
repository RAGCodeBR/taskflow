import { Button } from "@/components/ui/button";

type ReadState = { isError: boolean; refetch: () => Promise<unknown> };

export function TaskReadNotice({ queries }: { queries: ReadState[] }) {
  const failed = queries.filter((query) => query.isError);
  if (!failed.length) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
      Algumas tarefas ou atribuições podem estar faltando. Não foi possível carregar todos os dados.
      <Button type="button" size="sm" variant="outline" onClick={() => void Promise.all(failed.map((query) => query.refetch()))}>
        Tentar novamente
      </Button>
    </div>
  );
}
