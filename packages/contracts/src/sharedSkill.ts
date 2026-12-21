import * as Schema from "effect/Schema";

import { ProviderDriverKind } from "./providerInstance.ts";

/**
 * The shared skills folder `~/.agents/skills` and its off folder `~/.agents/skills-off`.
 * The file system is the only record of which skills are on.
 */
export const SHARED_SKILL_NAME_MAX_LENGTH = 64;
export const SHARED_SKILL_DESCRIPTION_MAX_LENGTH = 1024;

/** Whether a new skill may use this name. Existing folders may be named differently. */
export function isValidSharedSkillName(name: string): boolean {
  return name.length <= SHARED_SKILL_NAME_MAX_LENGTH && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(name);
}

/** A path inside one agent's own skill folders. */
export const SharedSkillAgentPath = Schema.Struct({
  driver: ProviderDriverKind,
  path: Schema.String,
});
export type SharedSkillAgentPath = typeof SharedSkillAgentPath.Type;

/** Where an installed skill came from, as `~/.agents/.skill-lock.json` records it. */
export const SharedSkillSource = Schema.Struct({
  name: Schema.String,
  url: Schema.optionalKey(Schema.String),
});
export type SharedSkillSource = typeof SharedSkillSource.Type;

export const SharedSkill = Schema.Struct({
  /** Folder name; identifies the skill in every request. */
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  enabled: Schema.Boolean,
  /** The skill folder. */
  path: Schema.String,
  source: Schema.optionalKey(SharedSkillSource),
  /** Files besides SKILL.md, relative with forward slashes. */
  files: Schema.Array(Schema.String),
  filesTruncated: Schema.Boolean,
  problem: Schema.optionalKey(
    Schema.Literals(["missing-skill-md", "invalid-frontmatter", "unreadable"]),
  ),
  /** Agents that need a link to this skill and have none. `repairLinks` creates them. */
  missingLinks: Schema.Array(SharedSkillAgentPath),
  /**
   * Other folders or links that hold this name: a second copy in the other shared folder, or an
   * entry in an agent's folder that does not point here. They block switching until removed.
   */
  conflicts: Schema.Array(Schema.String),
  /** For a skill that is off: agents that still have their own copy of it. */
  ownCopies: Schema.Array(SharedSkillAgentPath),
});
export type SharedSkill = typeof SharedSkill.Type;

export const SharedSkillList = Schema.Struct({
  skills: Schema.Array(SharedSkill),
  /** Shared folders that exist but could not be read. */
  unreadableDirectories: Schema.Array(Schema.String),
});
export type SharedSkillList = typeof SharedSkillList.Type;

export const SharedSkillContent = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** The SKILL.md file. */
  path: Schema.String,
  /** The Markdown body of SKILL.md, without the frontmatter. */
  instructions: Schema.String,
  /** Changes whenever SKILL.md changes; send it back with `save`. */
  revision: Schema.String,
  source: Schema.optionalKey(SharedSkillSource),
});
export type SharedSkillContent = typeof SharedSkillContent.Type;

export const SharedSkillNameInput = Schema.Struct({ name: Schema.String });
export type SharedSkillNameInput = typeof SharedSkillNameInput.Type;

export const SharedSkillSetEnabledInput = Schema.Struct({
  name: Schema.String,
  enabled: Schema.Boolean,
});
export type SharedSkillSetEnabledInput = typeof SharedSkillSetEnabledInput.Type;

export const SharedSkillCreateInput = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
});
export type SharedSkillCreateInput = typeof SharedSkillCreateInput.Type;

export const SharedSkillSaveInput = Schema.Struct({
  name: Schema.String,
  instructions: Schema.String,
  revision: Schema.String,
  /** Save even though SKILL.md changed since `revision` was read. */
  overwrite: Schema.optionalKey(Schema.Boolean),
});
export type SharedSkillSaveInput = typeof SharedSkillSaveInput.Type;

export class SharedSkillError extends Schema.TaggedError<SharedSkillError>()("SharedSkillError", {
  reason: Schema.Literals([
    "invalid-name",
    "invalid-input",
    "not-found",
    "already-exists",
    /** Something is in the way; `paths` names both places. Nothing was changed. */
    "conflict",
    /** SKILL.md changed since it was read; `save` with `overwrite` to replace it. */
    "changed",
    "failed",
  ]),
  skill: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  detail: Schema.optionalKey(Schema.String),
}) {
  override get message(): string {
    const subject = this.skill === undefined ? "Shared skills" : `Skill '${this.skill}'`;
    switch (this.reason) {
      case "invalid-name":
        return `${subject} is not a valid skill name.`;
      case "invalid-input":
        return `${subject} needs a description and instructions.`;
      case "not-found":
        return `${subject} was not found.`;
      case "already-exists":
        return `${subject} already exists.`;
      case "conflict":
        return `${subject} is blocked by: ${(this.paths ?? []).join(", ")}`;
      case "changed":
        return `${subject} changed on disk since it was opened.`;
      case "failed":
        return `${subject}: ${this.detail ?? "the change failed."}`;
    }
  }
}
