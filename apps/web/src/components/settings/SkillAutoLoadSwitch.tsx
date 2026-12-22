import type { SharedSkill } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { Switch } from "../ui/switch";

/** Whether agents may load the skill by themselves; half on when only some of them may. */
export function SkillAutoLoadSwitch({
  skill,
  disabled,
  onChange,
}: {
  readonly skill: SharedSkill;
  readonly disabled: boolean;
  readonly onChange: (autoLoad: boolean) => void;
}) {
  const gt = useGT();
  if (skill.autoLoad === undefined) return null;
  const { skillMd, codex } = skill.autoLoad;
  return (
    <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
      <T>Auto-load</T>
      <Switch
        size="sm"
        checked={skillMd || codex}
        mixed={skillMd !== codex}
        disabled={disabled || !skill.enabled}
        aria-label={gt`Load ${{ name: skill.name }} automatically`}
        onCheckedChange={onChange}
      />
    </label>
  );
}
