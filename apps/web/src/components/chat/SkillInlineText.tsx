import { collectComposerModelMentions } from "@t3tools/client-runtime/composer-model-mentions";
import type {
  EnvironmentId,
  SavedPromptEntry,
  ScopedThreadRef,
  ServerProviderSkill,
} from "@t3tools/contracts";
import {
  formatProviderSkillDisplayName,
  formatSavedPromptDisplayName,
  matchInlineSavedPrompts,
  matchInlineSkills,
} from "@t3tools/shared/inlineSkills";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { Children, cloneElement, isValidElement, type ReactNode } from "react";

import { useRightPanelStore } from "~/rightPanelStore";
import { PROMPT_CHIP_ICON_SVG, SKILL_CHIP_ICON_SVG } from "../composerInlineChip";
import { ContextChipPopover } from "../contextChipParts";
import { Button } from "../ui/button";
import { PopoverClose } from "../ui/popover";
import { ModelMentionChip } from "./ModelMentionChip";

const EMPTY_SAVED_PROMPTS: ReadonlyArray<SavedPromptEntry> = [];

function SkillInlineText(props: {
  text: string;
  skills: ReadonlyArray<ServerProviderSkill>;
  savedPrompts: ReadonlyArray<SavedPromptEntry>;
  threadRef: ScopedThreadRef | undefined;
  environmentId: EnvironmentId | null;
}) {
  const navigate = useNavigate();
  const chips: Array<{ start: number; end: number; node: ReactNode }> = [];
  for (const { start, end, skill, rawText } of matchInlineSkills(props.text, props.skills)) {
    chips.push({
      start,
      end,
      node: (
        <SkillChipPopover
          key={`${start}:skill:${skill.name}`}
          label={formatProviderSkillDisplayName(skill)}
          description={skillPopoverDescription(skill)}
          copyMarkdown={rawText}
          onViewInstructions={skillInstructionsOpener(props.threadRef, skill)}
        />
      ),
    });
  }
  for (const { start, end, prompt, rawText } of matchInlineSavedPrompts(
    props.text,
    props.savedPrompts,
  )) {
    chips.push({
      start,
      end,
      node: (
        <PromptChipPopover
          key={`${start}:prompt:${prompt.name}`}
          name={prompt.name}
          label={formatSavedPromptDisplayName(prompt)}
          description={prompt.description}
          body={prompt.body}
          copyMarkdown={rawText}
          onEditInSettings={() => {
            void navigate({ to: "/settings/prompts", hash: `prompt-${prompt.name}` });
          }}
        />
      ),
    });
  }
  for (const mention of collectComposerModelMentions(props.text)) {
    chips.push({
      start: mention.start,
      end: mention.end,
      node: (
        <ModelMentionChip
          key={`${mention.start}:model`}
          environmentId={props.environmentId}
          instanceId={mention.instanceId}
          model={mention.model}
          source={mention.source}
        />
      ),
    });
  }
  if (chips.length === 0) {
    return <>{props.text}</>;
  }

  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const chip of chips.toSorted((left, right) => left.start - right.start)) {
    if (chip.start < cursor) continue;
    if (chip.start > cursor) {
      nodes.push(props.text.slice(cursor, chip.start));
    }
    nodes.push(chip.node);
    cursor = chip.end;
  }
  if (cursor < props.text.length) {
    nodes.push(props.text.slice(cursor));
  }
  return <>{nodes}</>;
}

export function renderSkillInlineMarkdownChildren(
  children: ReactNode,
  skills: ReadonlyArray<ServerProviderSkill>,
  threadRef: ScopedThreadRef | undefined,
  environmentId: EnvironmentId | null,
  savedPrompts: ReadonlyArray<SavedPromptEntry> = EMPTY_SAVED_PROMPTS,
): ReactNode {
  return Children.map(children, (child) => {
    if (typeof child === "string") {
      return (
        <SkillInlineText
          text={child}
          skills={skills}
          savedPrompts={savedPrompts}
          threadRef={threadRef}
          environmentId={environmentId}
        />
      );
    }
    if (!isValidElement<{ children?: ReactNode; node?: { tagName?: string } }>(child)) {
      return child;
    }
    // Custom markdown components replace intrinsic types; check their hast tags.
    const markdownTagName = typeof child.type === "string" ? child.type : child.props.node?.tagName;
    if (markdownTagName === "code" || markdownTagName === "a") {
      return child;
    }
    if (!("children" in child.props)) {
      return child;
    }
    return cloneElement(
      child,
      undefined,
      renderSkillInlineMarkdownChildren(
        child.props.children,
        skills,
        threadRef,
        environmentId,
        savedPrompts,
      ),
    );
  });
}

export function skillPopoverDescription(
  skill: Pick<ServerProviderSkill, "description" | "shortDescription">,
) {
  return skill.description?.trim() || skill.shortDescription?.trim() || null;
}

export function skillInstructionsOpener(
  threadRef: ScopedThreadRef | null | undefined,
  skill: Pick<ServerProviderSkill, "path"> | undefined,
) {
  if (!threadRef || !skill?.path) return undefined;
  return () => useRightPanelStore.getState().openFile(threadRef, skill.path);
}

export function SkillChipPopover(props: {
  label: string;
  description: string | null | undefined;
  copyMarkdown?: string | undefined;
  onViewInstructions: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <ContextChipPopover
      kind="skill"
      icon={<SkillChipIcon />}
      label={props.label}
      accessibleLabel={gt`Skill ${{ label: props.label }}`}
      copyMarkdown={props.copyMarkdown}
    >
      <div className="space-y-3 p-2 text-sm">
        <p className="font-medium">{props.label}</p>
        <p>{props.description || gt`No description is available for this skill.`}</p>
        {props.onViewInstructions ? (
          <PopoverClose
            render={<Button variant="outline" size="sm" />}
            onClick={props.onViewInstructions}
          >
            <T>View instructions</T>
          </PopoverClose>
        ) : null}
      </div>
    </ContextChipPopover>
  );
}

export function PromptChipPopover(props: {
  name: string;
  label: string;
  description?: string | null | undefined;
  body?: string | null | undefined;
  copyMarkdown?: string | undefined;
  onEditInSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const preview = props.body?.trim();
  return (
    <ContextChipPopover
      kind="prompt"
      icon={<PromptChipIcon />}
      label={props.label}
      accessibleLabel={gt`Prompt ${{ label: props.label }}`}
      copyMarkdown={props.copyMarkdown}
    >
      <div className="space-y-2.5 p-2 text-sm">
        <div className="space-y-0.5">
          <p className="font-medium">{props.label}</p>
          <p className="font-mono text-xs text-secondary-label">{`$prompt:${props.name}`}</p>
        </div>
        {props.description ? <p className="text-secondary-label">{props.description}</p> : null}
        {preview ? (
          <p className="line-clamp-6 whitespace-pre-wrap rounded-md bg-muted/50 px-2.5 py-2 font-mono text-xs text-foreground">
            {preview}
          </p>
        ) : null}
        {props.onEditInSettings ? (
          <PopoverClose
            render={<Button variant="outline" size="sm" />}
            onClick={props.onEditInSettings}
          >
            <T>Edit in Settings</T>
          </PopoverClose>
        ) : null}
      </div>
    </ContextChipPopover>
  );
}

export function SkillChipIcon() {
  return (
    <span
      aria-hidden="true"
      className="contents"
      dangerouslySetInnerHTML={{ __html: SKILL_CHIP_ICON_SVG }}
    />
  );
}

export function PromptChipIcon() {
  return (
    <span
      aria-hidden="true"
      className="contents"
      dangerouslySetInnerHTML={{ __html: PROMPT_CHIP_ICON_SVG }}
    />
  );
}
