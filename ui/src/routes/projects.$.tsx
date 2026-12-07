import { createFileRoute } from "@tanstack/react-router";
import { ProjectOverview } from "#/components/codex/ProjectOverview";

export const Route = createFileRoute("/projects/$")({
  staticData: { codexView: "gazetteer" },
  component: ProjectPage,
});

function ProjectPage() {
  const { _splat: project } = Route.useParams();
  return project ? (
    <ProjectOverview project={project} />
  ) : (
    <p className="p-6 text-sm text-mute">No project selected.</p>
  );
}
