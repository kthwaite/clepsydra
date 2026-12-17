import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MoonDisc } from "../MoonDisc";
import { deriveSky } from "../sky";
import { MoonFace } from "./MoonFace";
import type { MoonTexture } from "./projectMoon";

const loadMoonTexture = vi.fn<() => Promise<MoonTexture | null>>();
vi.mock("./moonTexture", () => ({
  loadMoonTexture: () => loadMoonTexture(),
}));

const DATE = new Date("2026-10-26T04:00:00Z"); // full moon

function flat(): MoonTexture {
  const data = new Uint8ClampedArray(8 * 4 * 4).fill(200);
  return { width: 8, height: 4, data };
}

describe("MoonFace", () => {
  beforeEach(() => {
    loadMoonTexture.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the CSS moon while the texture is unavailable", () => {
    loadMoonTexture.mockResolvedValue(null);
    const { container } = render(<MoonFace date={DATE} size={64} />);
    expect(screen.getByRole("img", { name: /Moon, 100% lit/ })).toBeVisible();
    expect(container.querySelector("canvas")).toBeNull();
    expect(container.querySelector("[data-css-moon]")).not.toBeNull();
  });

  it("keeps the CSS moon when canvas 2D is unavailable", async () => {
    loadMoonTexture.mockResolvedValue(flat());
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { container } = render(<MoonFace date={DATE} size={64} />);
    await waitFor(() => expect(loadMoonTexture).toHaveBeenCalled());
    await waitFor(() =>
      expect(container.querySelector("[data-css-moon]")).not.toBeNull(),
    );
    expect(container.querySelector("canvas")).toBeNull();
  });

  it.each([1, 2])(
    "reveals the same projected colour face on hover or focus at %d×",
    async (dpr) => {
      const user = userEvent.setup();
      const date = new Date("2026-12-17T09:42:00Z");
      const texture = flat();
      for (let i = 0; i < texture.data.length; i += 4) texture.data[i] = 165;
      loadMoonTexture.mockResolvedValue(texture);
      vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(dpr);
      const putImageData = vi.fn();
      const ctx = {
        createImageData: (width: number, height: number) => ({
          width,
          height,
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData,
      };
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
        ctx as unknown as CanvasRenderingContext2D,
      );
      render(
        <MoonDisc
          info={deriveSky(date, undefined).moon}
          date={date}
          onOpen={vi.fn()}
        />,
      );
      const disc = screen.getByRole("button", { name: "Moon details" });
      const lastFrame = () => putImageData.mock.calls.at(-1)?.[0] as ImageData;
      await waitFor(() => expect(putImageData).toHaveBeenCalled());
      const mono = lastFrame();
      const size = mono.width;
      expect(size).toBe(128 * dpr);
      await user.hover(disc);
      const colour = lastFrame();
      expect(colour).not.toBe(mono);
      expect(colour.data.filter((_, i) => i % 4 === 3)).toEqual(
        mono.data.filter((_, i) => i % 4 === 3),
      );
      const right = (size * (size / 2) + size * 0.75) * 4;
      const left = right - 2 * size;
      expect(colour.data[right]).toBeGreaterThan(colour.data[left]);
      expect(colour.data[right]).not.toBe(colour.data[right + 1]);
      expect(
        mono.data.every((v, i) => i % 4 === 3 || v === 0 || v === 255),
      ).toBe(true);
      await user.unhover(disc);
      expect(lastFrame()).toBe(mono);
      await user.tab();
      expect(disc).toHaveFocus();
      expect(lastFrame()).toBe(colour);
      await user.tab();
      expect(lastFrame()).toBe(mono);
      expect(colour.data[right]).not.toBe(colour.data[right + 1]);
      expect(loadMoonTexture).toHaveBeenCalledOnce();
    },
  );

  it("paints the projected moon into a canvas at device pixel ratio", async () => {
    loadMoonTexture.mockResolvedValue(flat());
    vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(2);
    const putImageData = vi.fn();
    const ctx = {
      createImageData: (w: number, h: number) => ({
        width: w,
        height: h,
        data: new Uint8ClampedArray(w * h * 4),
      }),
      putImageData,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
    const { container } = render(<MoonFace date={DATE} size={64} />);
    await waitFor(() => expect(putImageData).toHaveBeenCalledOnce());
    const canvas = container.querySelector("canvas");
    expect(canvas).toHaveAttribute("role", "img");
    expect(canvas).toHaveAttribute("aria-label", "Moon, 100% lit");
    expect(canvas?.width).toBe(128);
    expect(canvas?.style.width).toBe("64px");
    const image = putImageData.mock.calls[0][0] as { data: Uint8ClampedArray };
    // Centre pixel of a full moon is lit and opaque.
    const i = (64 * 128 + 64) * 4;
    expect(image.data[i + 3]).toBe(255);
    expect(image.data[i]).toBeGreaterThan(120);
  });
});
