import { createFileRoute } from "@tanstack/react-router";

import { PromptsSettingsPanel } from "../components/settings/PromptsSettingsPanel";

export const Route = createFileRoute("/_chat/settings/prompts")({
  component: PromptsSettingsPanel,
});
