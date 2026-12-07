import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { supabase } from "@/integrations/supabase/client";

export function useDevRoadmapAccess() {
  const { user, activeWorkspace, isClient } = useAuth();
  const workspace = activeWorkspace?.id;
  const enabled = !!user && !!workspace && !isClient && activeWorkspace.slug === "consultoria";
  const query = useQuery({
    queryKey: ["dev_roadmaps", user?.id, workspace, "access"],
    enabled,
    staleTime: 60_000,
    retry: 1,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("can_use_dev_roadmaps", {
        target_workspace: workspace!,
      });
      if (error) throw error;
      return data === true;
    },
  });
  return {
    allowed: enabled && query.data === true,
    checking: enabled && query.isLoading,
    error: enabled && query.isError,
    retry: query.refetch,
  };
}
