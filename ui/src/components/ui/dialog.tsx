import { X } from "lucide-react";
import { type ReactNode, useId } from "react";
import {
  Heading,
  Modal,
  ModalOverlay,
  Dialog as RACDialog,
  Text,
} from "react-aria-components";
import { IconButton } from "#/components/ui/icon-button";
import { cn } from "#/lib/cn";

type DialogSize = "sm" | "md" | "lg" | "xl" | "full";

export interface DialogProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  title: string;
  description?: string;
  ariaDescribedBy?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: DialogSize;
  isDismissable?: boolean;
  isCloseDisabled?: boolean;
  className?: string;
}

const sizeClasses: Record<DialogSize, string> = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-lg",
  xl: "max-w-xl",
  full: "max-w-5xl",
};

export function Dialog({
  isOpen,
  onOpenChange,
  title,
  description,
  ariaDescribedBy,
  children,
  footer,
  size = "md",
  isDismissable = true,
  isCloseDisabled = false,
  className,
}: DialogProps) {
  const descriptionId = useId();
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable={isDismissable}
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
    >
      <Modal
        className={cn(
          "flex max-h-[calc(100dvh-2rem)] w-full flex-col border border-keyline bg-raise text-ink",
          sizeClasses[size],
          className,
        )}
      >
        <RACDialog
          aria-describedby={
            [description ? descriptionId : undefined, ariaDescribedBy]
              .filter(Boolean)
              .join(" ") || undefined
          }
          className="flex min-h-0 flex-1 flex-col outline-none"
        >
          {({ close }) => (
            <>
              <div className="flex max-h-[35dvh] shrink-0 items-start justify-between gap-3 overflow-y-auto border-b border-rule px-4 py-3 md:px-5">
                <div className="min-w-0 wrap-anywhere">
                  <Heading
                    slot="title"
                    className="text-[25px] leading-[1.2] font-[850] tracking-[-0.04em] text-ink"
                  >
                    {title}
                  </Heading>
                  {description && (
                    <Text
                      id={descriptionId}
                      slot="description"
                      className="mt-1.5 block text-[13.5px] text-mute"
                    >
                      {description}
                    </Text>
                  )}
                </div>
                <IconButton
                  className="shrink-0"
                  isDisabled={isCloseDisabled}
                  onPress={close}
                  aria-label="Close dialog"
                >
                  <X />
                </IconButton>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[14px] text-ink-2 md:p-5">
                {children}
              </div>
              {footer && (
                <div className="flex max-h-[35dvh] shrink-0 flex-wrap items-center justify-end gap-2 overflow-y-auto border-t border-rule px-4 py-3 md:px-5">
                  {footer}
                </div>
              )}
            </>
          )}
        </RACDialog>
      </Modal>
    </ModalOverlay>
  );
}
