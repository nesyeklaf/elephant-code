import { describe, expect, it } from "vite-plus/test";

import { cases } from "./cases.ts";
import { grade, type Expectation } from "./grade.ts";

type Row = readonly [string, Expectation, Parameters<typeof grade>[1], boolean];

describe("grade", () => {
  it.each<Row>([
    [
      "right action and target",
      { action: "stop", target: 2 },
      { action: "stop", text: "", target: 2 },
      true,
    ],
    [
      "any listed action",
      { action: ["work", "delegate"] },
      { action: "delegate", text: "x", target: 0 },
      true,
    ],
    ["unusable reply", { action: "status" }, null, false],
    ["wrong action", { action: "status" }, { action: "work", text: "x", target: 0 }, false],
    [
      "wrong target",
      { action: "stop", target: 2 },
      { action: "stop", text: "", target: -1 },
      false,
    ],
    [
      "text must match",
      { action: "work", text: /health/i },
      { action: "work", text: "Add auth.", target: 0 },
      false,
    ],
    [
      "forbidden words",
      { action: "work", forbid: /auth/i },
      { action: "work", text: "Add auth.", target: 0 },
      false,
    ],
  ])("%s", (_name, expectation, result, pass) => {
    expect(grade(expectation, result).pass).toBe(pass);
  });
});

describe("cases", () => {
  it("have unique ids", () => {
    expect(new Set(cases.map((fixture) => fixture.id)).size).toBe(cases.length);
  });
});
