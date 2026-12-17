import type { Preview } from "@storybook/react-vite";
import { createElement } from "react";
import "../src/main.css";

const preview: Preview = {
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i,
      },
    },
    backgrounds: {
      default: "light",
      values: [
        { name: "dark", value: "#101010" },
        { name: "light", value: "#ffffff" },
      ],
    },
  },
  decorators: [
    (Story, context) => {
      // Mirror the app: dark is the base palette; the "light" toolbar bg
      // also flips the document to light mode so components render in-context.
      const paper = context.globals.backgrounds?.value !== "#101010";
      document.documentElement.classList.toggle("paper", paper);
      return createElement(
        "div",
        {
          className: "cl-root",
          style: {
            background: "var(--ground)",
            color: "var(--ink)",
            padding: "24px",
            minHeight: "100vh",
          },
        },
        createElement(Story),
      );
    },
  ],
};

export default preview;
