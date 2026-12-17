import type { KeyboardEventHandler, ReactNode } from "react";
import {
  Modal,
  ModalOverlay,
  Dialog as RACDialog,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

/** Shared modal width variants — the only sizes board modals use. */
export const BOARD_MODAL_WIDTHS = {
  task: "w-[660px]",
  cycle: "w-[600px]",
  confirm: "w-[460px]",
} as const;

/** The header Esc chip every board modal renders. */
export function ModalEscChip({
  onClose,
  testId,
}: {
  onClose: () => void;
  testId: string;
}) {
  return (
    <button
      type="button"
      className={cn(
        "ml-auto inline-flex h-7 cursor-pointer items-center border border-rule px-2 text-[12.5px] font-semibold text-mute hover:bg-hover hover:text-ink",
        FOCUS_RING_NATIVE,
      )}
      onClick={onClose}
      data-testid={testId}
    >
      Esc
    </button>
  );
}

export interface BoardModalFrameProps {
  ariaLabel: string;
  widthClassName: string;
  backdropTestId: string;
  modalTestId: string;
  onClose: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLFormElement>;
  constrainHeight?: boolean;
  isDismissable?: boolean;
  children: ReactNode;
}

export function BoardModalFrame({
  ariaLabel,
  widthClassName,
  backdropTestId,
  modalTestId,
  onClose,
  onKeyDown,
  constrainHeight = false,
  isDismissable = true,
  children,
}: BoardModalFrameProps) {
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={isDismissable}
      className="fixed inset-0 z-[9000] flex items-center justify-center overflow-y-auto bg-scrim py-4"
      data-testid={backdropTestId}
    >
      <Modal className={cn(widthClassName, "max-w-[94vw]")}>
        <RACDialog aria-label={ariaLabel} className="outline-none">
          <form
            onKeyDown={onKeyDown}
            onSubmit={(event) => event.preventDefault()}
            className={cn(
              "flex flex-col border border-keyline bg-raise text-ink",
              constrainHeight
                ? "max-h-[min(90dvh,920px)] overflow-hidden"
                : "max-h-[90dvh] overflow-y-auto",
            )}
            data-testid={modalTestId}
          >
            {children}
          </form>
        </RACDialog>
      </Modal>
    </ModalOverlay>
  );
}
