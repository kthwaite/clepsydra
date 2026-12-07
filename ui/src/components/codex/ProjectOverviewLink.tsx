import { Link } from "@tanstack/react-router";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

export function ProjectOverviewLink({ project }: { project: string }) {
  return (
    <Link
      to="/projects/$"
      params={{ _splat: project }}
      aria-label={`Project overview: ${project}`}
      className={cn("rounded text-sm text-accent hover:underline", FOCUS_RING_NATIVE)}
    >
      Project overview
    </Link>
  );
}
