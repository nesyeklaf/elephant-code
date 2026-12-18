import type { EnvironmentVoiceRequestClassification, VoiceRequestAction } from "@t3tools/contracts";

export interface Expectation {
  readonly action: VoiceRequestAction | ReadonlyArray<VoiceRequestAction>;
  /** Defaults to 0, the main agent. */
  readonly target?: number;
  /** The task or question must match. The parser guarantees one for actions that carry it. */
  readonly text?: RegExp;
  /** The task must not mention this; it would come from the context, not the speaker. */
  readonly forbid?: RegExp;
}

export function grade(
  expectation: Expectation,
  result: EnvironmentVoiceRequestClassification | null,
): { readonly pass: boolean; readonly reasons: ReadonlyArray<string> } {
  if (result === null) {
    return { pass: false, reasons: ["The reply was not a usable classification."] };
  }
  const reasons: Array<string> = [];
  const actions = Array.isArray(expectation.action) ? expectation.action : [expectation.action];
  if (!actions.includes(result.action)) {
    reasons.push("action " + result.action + ", expected " + actions.join(" or "));
  }
  const target = expectation.target ?? 0;
  if (result.target !== target) reasons.push("target " + result.target + ", expected " + target);
  if (expectation.text && !expectation.text.test(result.text)) {
    reasons.push("text does not match " + expectation.text);
  }
  if (expectation.forbid?.test(result.text)) reasons.push("text mentions " + expectation.forbid);
  return { pass: reasons.length === 0, reasons };
}
