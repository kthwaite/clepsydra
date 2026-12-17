import { Check, CircleAlert } from "lucide-react";
import { Toaster as SonnerToaster } from "sonner";
import { useTheme } from "#/components/ThemeProvider";

export function Toaster() {
  const { resolvedTheme } = useTheme();

  return (
    <SonnerToaster
      theme={resolvedTheme}
      position="bottom-right"
      gap={8}
      offset={16}
      icons={{
        success: <Check size={16} aria-hidden />,
        error: <CircleAlert size={16} aria-hidden />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "flex w-full items-center gap-3 border border-keyline bg-raise px-4 py-3 text-[13.5px] text-ink",
          content: "flex min-w-0 flex-col gap-0.5 wrap-anywhere",
          title: "font-bold",
          description: "text-[12.5px] text-mute",
          icon: "flex shrink-0 items-center",
        },
      }}
    />
  );
}
