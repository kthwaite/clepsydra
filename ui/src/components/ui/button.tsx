import { LoaderCircle, TriangleAlert } from "lucide-react";
import {
  composeRenderProps,
  Button as RACButton,
  type ButtonProps as RACButtonProps,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING, FOCUS_RING_NATIVE } from "#/lib/focusRing";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "sm" | "md" | "icon";

export interface ButtonProps extends RACButtonProps {
  ref?: React.Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
}

const base = cn(
  "inline-flex cursor-pointer items-center justify-center gap-2 font-bold tracking-[-0.01em] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-[pending]:cursor-wait",
  FOCUS_RING,
  FOCUS_RING_NATIVE,
);

const variantClasses: Record<ButtonVariant, string> = {
  primary: "bg-ink text-ground hover:bg-ink/85 active:bg-ink/75",
  secondary:
    "border border-keyline bg-ground text-ink hover:bg-hover active:bg-rule",
  ghost: "text-ink hover:bg-hover active:bg-rule",
  danger:
    "border-2 border-ink bg-ink text-ground hover:bg-ground hover:text-ink",
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: "h-8 px-3 text-[13px]",
  md: "h-[38px] px-[15px] text-[14px] max-md:h-11",
  icon: "h-8 w-8 p-0",
};

/** Shared visual contract for buttons and router links presented as buttons. */
export function buttonStyles(
  variant: ButtonVariant = "secondary",
  size: ButtonSize = "md",
  className?: string,
) {
  return cn(base, variantClasses[variant], sizeClasses[size], className);
}

export function Button({
  variant = "secondary",
  size = "md",
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <RACButton
      {...props}
      className={composeRenderProps(className, (prev) =>
        buttonStyles(variant, size, prev),
      )}
    >
      {composeRenderProps(children, (content, { isPending }) => (
        <>
          {isPending ? (
            <LoaderCircle
              aria-hidden
              className="size-4 shrink-0 motion-safe:animate-spin"
            />
          ) : variant === "danger" && size !== "icon" ? (
            <TriangleAlert aria-hidden className="size-4 shrink-0" />
          ) : null}
          {size !== "icon" || !isPending ? content : null}
        </>
      ))}
    </RACButton>
  );
}
