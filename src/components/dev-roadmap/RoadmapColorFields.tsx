import { useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { neutralRoadmapColors, type RoadmapColors } from "@/lib/dev-roadmap";

export function RoadmapColorFields({
  colors,
  onChange,
}: {
  colors: RoadmapColors;
  onChange: (value: RoadmapColors) => void;
}) {
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {(
        [
          ["background", "Cor do fundo"],
          ["accent", "Cor de destaque"],
        ] as const
      ).map(([key, label]) => (
        <div className="space-y-1.5" key={key}>
          <Label htmlFor={id + key}>{label}</Label>
          <div className="flex items-center gap-2">
            <input
              type="color"
              aria-label={`Selecionar ${label.toLowerCase()}`}
              value={/^#[a-f\d]{6}$/i.test(colors[key]) ? colors[key] : neutralRoadmapColors[key]}
              className="h-9 w-10 shrink-0 cursor-pointer rounded-md border bg-background p-0.5"
              onChange={(e) => onChange({ ...colors, [key]: e.target.value })}
            />
            <Input
              id={id + key}
              value={colors[key]}
              required
              pattern="#[0-9A-Fa-f]{6}"
              maxLength={7}
              spellCheck={false}
              autoComplete="off"
              title="Use seis dígitos, por exemplo #345678"
              className="h-9 min-w-0 font-mono text-sm"
              onChange={(e) => onChange({ ...colors, [key]: e.target.value })}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
