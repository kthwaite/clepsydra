import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Section } from "#/components/codex/Section";

describe("Section", () => {
  it("sets the eyebrow at a caller-chosen heading level", () => {
    render(
      <Section label="Mode" headingLevel={4}>
        <p>body</p>
      </Section>,
    );
    expect(
      screen.getByRole("heading", { level: 4, name: "Mode" }),
    ).toBeVisible();
  });

  it("renders the eyebrow as a heading, caption and children", () => {
    render(
      <Section label="Recent" caption="2 of 2">
        <p>body</p>
      </Section>,
    );
    const heading = screen.getByRole("heading", { name: "Recent" });
    expect(heading).toBeVisible();
    expect(screen.getByText("2 of 2")).toBeInTheDocument();
    expect(screen.getByText("body")).toBeInTheDocument();
  });

  it("omits the caption node when none is given", () => {
    const { container } = render(<Section label="Sky">x</Section>);
    expect(container.querySelector("[data-section-caption]")).toBeNull();
  });
});
