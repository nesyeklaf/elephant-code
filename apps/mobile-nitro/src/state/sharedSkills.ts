import { createSharedSkillsEnvironmentAtoms } from "@t3tools/client-runtime/state/shared-skills";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const sharedSkillsEnvironment = createSharedSkillsEnvironmentAtoms(connectionAtomRuntime);
