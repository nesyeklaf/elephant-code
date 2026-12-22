import { type SharedSkill, WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { providerSkillSearchText } from "../providerSkills.ts";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

/** Skills whose name or description contains every word of the query. */
export function searchSharedSkills(
  skills: ReadonlyArray<SharedSkill>,
  query: string,
): ReadonlyArray<SharedSkill> {
  const words = providerSkillSearchText(query).split(/\s+/);
  return skills.filter((skill) => {
    const text = providerSkillSearchText(`${skill.name}\n${skill.description ?? ""}`);
    return words.every((word) => text.includes(word));
  });
}

export function createSharedSkillsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const scheduler = createAtomCommandScheduler();
  const concurrency = {
    mode: "serial",
    key: ({ environmentId }: { readonly environmentId: string }) => environmentId,
  } as const;

  return {
    /** The list, updated by the server after every change from any client. */
    list: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:shared-skills:list",
      tag: WS_METHODS.sharedSkillsSubscribe,
      // Reopening the page reads the folders again, which may have changed outside T3 Code.
      idleTtlMs: 0,
    }),
    read: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:shared-skills:read",
      tag: WS_METHODS.sharedSkillsRead,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    setEnabled: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:set-enabled",
      tag: WS_METHODS.sharedSkillsSetEnabled,
      scheduler,
      concurrency,
    }),
    repairLinks: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:repair-links",
      tag: WS_METHODS.sharedSkillsRepairLinks,
      scheduler,
      concurrency,
    }),
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:create",
      tag: WS_METHODS.sharedSkillsCreate,
      scheduler,
      concurrency,
    }),
    save: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:save",
      tag: WS_METHODS.sharedSkillsSave,
      scheduler,
      concurrency,
    }),
    readFile: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:shared-skills:read-file",
      tag: WS_METHODS.sharedSkillsReadFile,
      staleTimeMs: 0,
      idleTtlMs: 0,
    }),
    setAutoLoad: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:set-auto-load",
      tag: WS_METHODS.sharedSkillsSetAutoLoad,
      scheduler,
      concurrency,
    }),
    writeFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:write-file",
      tag: WS_METHODS.sharedSkillsWriteFile,
      scheduler,
      concurrency,
    }),
    renameFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:rename-file",
      tag: WS_METHODS.sharedSkillsRenameFile,
      scheduler,
      concurrency,
    }),
    deleteFile: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:delete-file",
      tag: WS_METHODS.sharedSkillsDeleteFile,
      scheduler,
      concurrency,
    }),
    delete: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:shared-skills:delete",
      tag: WS_METHODS.sharedSkillsDelete,
      scheduler,
      concurrency,
    }),
  };
}
