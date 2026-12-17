import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import ReactDOM from "react-dom/client";
import { ThemeProvider } from "#/components/ThemeProvider";
import { EncryptionProvider } from "#/crypto/EncryptionProvider";
import { queryClient } from "#/lib/queryClient";
import { routeTree } from "./routeTree.gen";
import "katex/dist/katex.min.css";
import "./main.css";
import { registerSW } from "virtual:pwa-register";

if (import.meta.env.PROD) {
  registerSW({ immediate: true });
}

const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  defaultStaleTime: 5000,
  scrollRestoration: true,
  // CodexFrame owns the route entrance, including reduced motion. A second
  // document-wide crossfade would superimpose the previous screen on it.
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error(
    'Cannot mount Clepsydra: missing root element with id "root".',
  );
}
if (!rootElement.innerHTML) {
  const root = ReactDOM.createRoot(rootElement);
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <EncryptionProvider>
          <ThemeProvider>
            <RouterProvider router={router} />
          </ThemeProvider>
        </EncryptionProvider>
      </QueryClientProvider>
    </StrictMode>,
  );
}
