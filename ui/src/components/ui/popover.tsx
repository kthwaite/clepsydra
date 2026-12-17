import { composeRenderProps } from "react-aria-components/composeRenderProps";
import {
  Popover as AriaPopover,
  type PopoverProps as AriaPopoverProps,
  OverlayArrow,
} from "react-aria-components/Popover";
import { cn } from "#/lib/cn";

export interface PopoverProps extends Omit<AriaPopoverProps, "children"> {
  children: React.ReactNode;
  hideArrow?: boolean;
}

export function Popover({
  children,
  hideArrow = true,
  ...props
}: PopoverProps) {
  return (
    <AriaPopover
      {...props}
      className={composeRenderProps(props.className, (className) =>
        cn(
          "react-aria-Popover max-w-[calc(100vw-16px)] border border-keyline bg-raise text-ink",
          hideArrow && "overflow-auto",
          className,
        ),
      )}
    >
      {({ trigger }) => (
        <>
          {!hideArrow &&
            trigger !== "MenuTrigger" &&
            trigger !== "SubmenuTrigger" && (
              <OverlayArrow>
                <svg
                  aria-hidden="true"
                  className="fill-raise stroke-keyline"
                  focusable="false"
                  width={12}
                  height={12}
                  viewBox="0 0 12 12"
                >
                  <path d="M0 0 L6 6 L12 0" />
                </svg>
              </OverlayArrow>
            )}
          {children}
        </>
      )}
    </AriaPopover>
  );
}
