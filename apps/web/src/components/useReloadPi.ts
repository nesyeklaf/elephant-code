import { useGT } from "gt-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { toastManager } from "./ui/toast";

export function useReloadPi() {
  const gt = useGT();
  const reload = useAtomCommand(serverEnvironment.reloadPi);
  return async (environmentId: EnvironmentId, threadId?: ThreadId) => {
    const result = await reload({
      environmentId,
      input: threadId ? { scope: "thread", threadId } : { scope: "all" },
    });
    if (result._tag === "Failure") return;
    const { reloaded, queued, failed } = result.value;
    toastManager.add({
      type: failed ? "error" : "success",
      title:
        reloaded + queued + failed === 0
          ? gt`No active Pi sessions`
          : gt`Pi sessions: ${{ reloaded }} reloaded, ${{ queued }} queued, ${{ failed }} failed`,
      ...(queued ? { description: gt`Busy sessions will reload after their current turn.` } : {}),
    });
  };
}
