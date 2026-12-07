import { createFileRoute } from "@tanstack/react-router";

import { OrchestratorGraphPage } from "../components/graph/OrchestratorGraphPage";

export const Route = createFileRoute("/_chat/graph")({
  component: OrchestratorGraphPage,
});
