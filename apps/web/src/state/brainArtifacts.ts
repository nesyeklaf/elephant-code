import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { createBrainArtifactsEnvironmentAtoms } from "@t3tools/client-runtime/state/brain-artifacts";
import { threadArtifactsOf } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ScopedThreadRef, ThreadArtifact } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadDetails } from "./threads";

export const brainArtifactsEnvironment =
  createBrainArtifactsEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_ARTIFACTS: ReadonlyArray<ThreadArtifact> = Object.freeze([]);
const EMPTY_ARTIFACTS_ATOM = Atom.make<ReadonlyArray<ThreadArtifact>>(EMPTY_ARTIFACTS);
const NO_PERMISSION_ATOM = Atom.make<boolean>(false);

const threadArtifactsAtomFamily = Atom.family((key: string) =>
  Atom.make((get): ReadonlyArray<ThreadArtifact> => {
    const ref = parseScopedThreadKey(key);
    if (ref === null) return EMPTY_ARTIFACTS;
    return threadArtifactsOf(get(environmentThreadDetails.quietThreadAtom(ref))?.projection);
  }).pipe(Atom.withLabel(`web-thread-artifacts:${key}`)),
);

export function useThreadArtifacts(ref: ScopedThreadRef | null): ReadonlyArray<ThreadArtifact> {
  return useAtomValue(
    ref === null ? EMPTY_ARTIFACTS_ATOM : threadArtifactsAtomFamily(scopedThreadKey(ref)),
  );
}

export function useCanApproveArtifacts(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? NO_PERMISSION_ATOM
      : brainArtifactsEnvironment.approveArtifact.permissionAtom(environmentId),
  );
}

export function useCanReadKnowledge(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? NO_PERMISSION_ATOM
      : brainArtifactsEnvironment.listKnowledge.permissionAtom(environmentId),
  );
}

export function useCanWriteKnowledge(environmentId: EnvironmentId | null): boolean {
  return useAtomValue(
    environmentId === null
      ? NO_PERMISSION_ATOM
      : brainArtifactsEnvironment.writeKnowledge.permissionAtom(environmentId),
  );
}
