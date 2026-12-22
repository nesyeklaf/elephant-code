import {
  PROVIDER_DISPLAY_NAMES,
  SHARED_SKILL_NAME_MAX_LENGTH,
  SharedSkillError,
  type SharedSkill,
  type SharedSkillAgentPath,
} from "@t3tools/contracts";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as Schema from "effect/Schema";
import { msg, plural, part as gtPart, type M } from "gt-i18n";

const isSharedSkillError = Schema.is(SharedSkillError);

/** Why a shared skills request failed, in the user's words. */
export function sharedSkillErrorMessage(error: unknown, m: M): string {
  if (isSharedSkillError(error)) {
    switch (error.reason) {
      case "invalid-name":
        return m(msg("Use lowercase letters, digits and single hyphens, up to 64 characters."));
      case "invalid-input":
        return m(msg("Enter a description and instructions."));
      case "not-found":
        return m(msg("This skill no longer exists."));
      case "already-exists":
        return m(msg("A skill with this name already exists."));
      case "conflict":
        return m(msg`Nothing was changed. These are in the way:
${{ paths: (error.paths ?? []).join("\n") }}`);
      case "changed":
        return m(msg("This skill changed on disk since you opened it."));
      case "auto-load-partial":
        return m(
          msg`Changed for every agent except Codex. ${{ path: (error.paths ?? []).join(", ") }} could not be saved.`,
        );
      case "invalid-skill-md":
        return m(msg("The header of SKILL.md is broken."));
      // Only the file editor asks for these, and the mobile apps have none.
      case "invalid-path":
      case "file-not-found":
      case "file-exists":
      case "file-too-large":
      case "failed":
        return error.detail ?? m(msg("The change failed."));
    }
  }
  // A server from before shared skills rejects the method itself, as a defect.
  if (String(error instanceof Error ? error.message : error).startsWith("Unknown request tag")) {
    return m(msg("Update this environment's server to manage skills."));
  }
  return errorDisplayMessage(error, m) ?? m(msg("The request did not go through. Try again."));
}

function agentNames(agents: ReadonlyArray<SharedSkillAgentPath>): string {
  return [...new Set(agents.map(({ driver }) => PROVIDER_DISPLAY_NAMES[driver] ?? driver))].join(
    ", ",
  );
}

/** What needs attention about a skill, one line each. A healthy local skill has none. */
export function sharedSkillNotes(skill: SharedSkill, m: M): ReadonlyArray<string> {
  const notes: string[] = [];
  switch (skill.problem) {
    case "missing-skill-md":
      notes.push(m(msg("SKILL.md is missing.")));
      break;
    case "invalid-frontmatter":
      notes.push(m(msg("The header of SKILL.md is broken.")));
      break;
    case "unreadable":
      notes.push(m(msg("SKILL.md can't be read.")));
      break;
  }
  if (skill.conflicts.length > 0) {
    const paths = [skill.path, ...skill.conflicts].join("\n");
    notes.push(
      m(msg`Move or remove one of these before switching:
${{ paths }}`),
    );
  }
  if (skill.enabled && skill.autoLoad && skill.autoLoad.skillMd !== skill.autoLoad.codex) {
    notes.push(
      skill.autoLoad.codex
        ? m(
            msg(
              "Auto-load is off, but Codex still loads this skill by itself. Switch auto-load off to match.",
            ),
          )
        : m(msg("Auto-load is off for Codex only. Switch it off to match.")),
    );
  }
  if (skill.missingLinks.length > 0) {
    notes.push(m(msg`Not linked for ${{ agents: agentNames(skill.missingLinks) }}.`));
  }
  if (skill.ownCopies.length > 0) {
    notes.push(
      m(msg`Still available to ${{ agents: agentNames(skill.ownCopies) }} from a separate copy.`),
    );
  }
  if (skill.source) notes.push(m(msg`Installed from ${{ source: skill.source.name }}.`));
  return notes;
}

export function sharedSkillsMissingLinksMessage(count: number, m: M): string {
  return m(
    msg`${plural(
      { count },
      {
        one: gtPart`${{ count }} skill is missing links.`,
        other: gtPart`${{ count }} skills are missing links.`,
      },
    )}`,
  );
}

/** The question to confirm before deleting; says how much goes with the folder. */
export function sharedSkillDeleteMessage(skill: SharedSkill, m: M): string {
  const { name } = skill;
  const count = skill.files.length;
  if (skill.filesTruncated) {
    return m(
      msg`This deletes the whole ${{ name }} folder, including more than ${{ count }} other files, and its links.`,
    );
  }
  if (count === 0) return m(msg`This deletes the ${{ name }} folder and its links.`);
  return m(
    msg`${plural(
      { count },
      {
        one: gtPart`This deletes the whole ${{ name }} folder, including ${{ count }} other file, and its links.`,
        other: gtPart`This deletes the whole ${{ name }} folder, including ${{ count }} other files, and its links.`,
      },
    )}`,
  );
}

/** A saved prompt's name as a skill name, which allows no underscores or repeated hyphens. */
export function sharedSkillNameFromPrompt(promptName: string): string {
  return promptName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, SHARED_SKILL_NAME_MAX_LENGTH)
    .replace(/^-|-$/g, "");
}
