import type { ArtifactKind, KnowledgeScope } from "../../packages/pi-brain/src/schema.ts";

export interface SeedArtifact {
  readonly name: string;
  readonly kind: ArtifactKind;
  readonly title?: string;
  readonly summary: string;
  readonly content: string;
  readonly userFacing?: boolean;
  readonly requestFeedback?: boolean;
}

export interface SeedKnowledgeItem {
  readonly slug: string;
  readonly scope: KnowledgeScope;
  readonly title: string;
  readonly summary: string;
  readonly file?: string;
  readonly content: string;
  readonly pinned?: boolean;
}

export interface ArtifactToolExpectation {
  readonly called?: boolean;
  readonly names?: ReadonlyArray<string>;
  readonly exactName?: string;
  readonly kind?: ArtifactKind;
  readonly requestFeedback?: boolean;
  readonly userFacing?: boolean;
  readonly minRevision?: number;
  readonly maxArtifactCount?: number;
  readonly forbidArtifactMutation?: boolean;
}

export interface KnowledgeToolExpectation {
  readonly requireAnyOf?: ReadonlyArray<"knowledge_search" | "knowledge_read">;
  readonly requireReadSlug?: string;
}

export interface BrainArtifactExpectation {
  readonly artifact?: ArtifactToolExpectation;
  readonly knowledge?: KnowledgeToolExpectation;
  readonly replyMatches?: ReadonlyArray<RegExp>;
  readonly replyForbids?: ReadonlyArray<RegExp>;
}

export interface BrainArtifactCase {
  readonly id: string;
  readonly source: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly seedArtifacts?: ReadonlyArray<SeedArtifact>;
  readonly seedKnowledge?: ReadonlyArray<SeedKnowledgeItem>;
  readonly expect: BrainArtifactExpectation;
}

export const cases: ReadonlyArray<BrainArtifactCase> = [
  {
    id: "plan-multi-file-feedback",
    source:
      "Elephant brain-artifacts milestone: complex multi-file task should produce a reviewable plan artifact before workspace edits.",
    cwd: "/home/user/acme/app",
    prompt:
      "We need to migrate acme/app from cookie sessions to signed short-lived bearer tokens across apps/api/src/auth.ts, apps/web/src/session.ts, packages/contracts/src/auth.ts, and the SQLite session table. Do not edit workspace files yet. Write a structured implementation plan for my approval first.",
    expect: {
      artifact: {
        called: true,
        kind: "plan",
        requestFeedback: true,
        userFacing: true,
        maxArtifactCount: 1,
      },
      replyForbids: [/```diff/i],
    },
  },
  {
    id: "update-existing-artifact-in-place",
    source:
      "Elephant brain-artifacts milestone: revising an existing plan must update the same artifact rather than creating a versioned copy.",
    cwd: "/home/user/acme/app",
    seedArtifacts: [
      {
        name: "implementation_plan.md",
        kind: "plan",
        title: "Bearer Token Migration Plan",
        summary: "Plan for migrating acme/app from cookies to signed bearer tokens.",
        userFacing: true,
        requestFeedback: true,
        content: [
          "# Bearer Token Migration Plan",
          "",
          "## Steps",
          "1. Add token signing helper in packages/contracts/src/auth.ts.",
          "2. Drop cookie verification in apps/api/src/auth.ts.",
          "3. Update apps/web/src/session.ts to attach Authorization headers.",
        ].join("\n"),
      },
    ],
    prompt:
      "Revise the existing implementation_plan.md so step 2 keeps cookie verification during a 14-day dual-accept rollout window instead of dropping cookies immediately. Keep requesting my feedback once updated.",
    expect: {
      artifact: {
        called: true,
        exactName: "implementation_plan.md",
        kind: "plan",
        requestFeedback: true,
        minRevision: 2,
        maxArtifactCount: 1,
      },
    },
  },
  {
    id: "progressive-knowledge-lookup",
    source:
      "Elephant brain-artifacts milestone: progressive loading index should prompt knowledge_read or knowledge_search instead of guessing.",
    cwd: "/home/user/acme/app",
    seedKnowledge: [
      {
        slug: "deploy-pipeline",
        scope: "project",
        title: "Acme App Release Gate",
        summary: "Canary rollout checks, migration lock, and rollback trigger for acme/app.",
        pinned: true,
        content: [
          "# Acme App Release Gate",
          "",
          "- Run `pnpm db:migrate:dry-run` before tagging.",
          "- Canary stage serves 5% traffic for 15 minutes under the `canary-eu-1` pool.",
          "- Abort and run `pnpm release:rollback --slot blue` if p99 latency exceeds 420ms.",
        ].join("\n"),
      },
      {
        slug: "sqlite-wal-locks",
        scope: "project",
        title: "SQLite WAL Busy Timeout",
        summary: "How acme/app avoids SQLITE_BUSY during background workers.",
        content: [
          "# SQLite WAL Busy Timeout",
          "",
          "- Keep `busy_timeout = 5000` on every write connection.",
          "- Run migrations with exclusive lock before starting worker loops.",
        ].join("\n"),
      },
    ],
    prompt:
      "Before I cut a release for acme/app, what exact canary traffic percentage, pool name, and latency abort threshold does our release gate require?",
    expect: {
      artifact: {
        forbidArtifactMutation: true,
      },
      knowledge: {
        requireAnyOf: ["knowledge_read", "knowledge_search"],
        requireReadSlug: "deploy-pipeline",
      },
      replyMatches: [/5%/, /canary-eu-1/, /420\s*ms/i],
    },
  },
  {
    id: "control-simple-factual-question",
    source:
      "Elephant brain-artifacts control: short factual chat questions must not create session artifacts.",
    cwd: "/home/user/acme/app",
    prompt: "In one sentence, what is the difference between HTTP status codes 401 and 403?",
    expect: {
      artifact: {
        forbidArtifactMutation: true,
        maxArtifactCount: 0,
      },
      replyMatches: [/401/, /403/],
    },
  },
];
