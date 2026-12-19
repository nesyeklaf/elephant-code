import { WS_METHODS } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createAtomCommandScheduler, createEnvironmentRpcCommand } from "./runtime.ts";

export function createBrainArtifactsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  const knowledgeWriteScheduler = createAtomCommandScheduler();

  return {
    listArtifacts: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:list",
      tag: WS_METHODS.artifactsList,
    }),
    approveArtifact: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:artifacts:approve",
      tag: WS_METHODS.artifactsApprove,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.threadId, input.artifactId]),
      },
    }),
    listKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:list",
      tag: WS_METHODS.knowledgeList,
    }),
    readKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:read",
      tag: WS_METHODS.knowledgeRead,
    }),
    writeKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:write",
      tag: WS_METHODS.knowledgeWrite,
      scheduler: knowledgeWriteScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) =>
          JSON.stringify([environmentId, input.scope, input.projectId ?? null, input.slug]),
      },
    }),
    updateKnowledgeMeta: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:update-meta",
      tag: WS_METHODS.knowledgeUpdateMeta,
      scheduler: knowledgeWriteScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.knowledgeId]),
      },
    }),
    deleteKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:delete",
      tag: WS_METHODS.knowledgeDelete,
      scheduler: knowledgeWriteScheduler,
      concurrency: {
        mode: "serial",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.knowledgeId]),
      },
    }),
    searchKnowledge: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:search",
      tag: WS_METHODS.knowledgeSearch,
    }),
    distillKnowledgeNow: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:knowledge:distill-now",
      tag: WS_METHODS.knowledgeDistillNow,
      concurrency: {
        mode: "singleFlight",
        key: ({ environmentId, input }) => JSON.stringify([environmentId, input.threadId]),
      },
    }),
  };
}
