import type { ReactNode } from "react";
import { Dialog, Modal, ModalOverlay } from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

interface BottomSheetProps {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
  "aria-label": string;
  children: ReactNode;
  className?: string;
}

/** A sheet that rises from the bottom edge (mobile companion, spec §9 Q3).
 *  Scrim tap and Escape close it; there is no drag-to-dismiss. */
export function BottomSheet({
  isOpen,
  onOpenChange,
  "aria-label": ariaLabel,
  children,
  className,
}: BottomSheetProps) {
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="fixed inset-0 z-50 flex items-end bg-scrim"
    >
      <Modal
        className={cn(
          "flex max-h-[85dvh] w-full flex-col border-t border-keyline bg-raise pb-[max(34px,env(safe-area-inset-bottom))] text-ink",
          className,
        )}
      >
        <Dialog
          aria-label={ariaLabel}
          className="flex min-h-0 flex-1 flex-col px-4 outline-none"
        >
          {({ close }) => (
            <>
              <button
                type="button"
                onClick={close}
                className={cn(
                  "my-1 min-h-11 shrink-0 self-end px-2 text-[14px] font-bold hover:bg-hover",
                  FOCUS_RING_NATIVE,
                )}
              >
                Close
              </button>
              <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
            </>
          )}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
