import type { ReactNode } from "react";
import {
  composeRenderProps,
  Label,
  Radio as RACRadio,
  RadioGroup as RACRadioGroup,
  type RadioGroupProps as RACRadioGroupProps,
  type RadioProps as RACRadioProps,
  Text,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export interface RadioGroupProps extends RACRadioGroupProps {
  label?: string;
  optionsClassName?: string;
  /** Group options inside a single continuous keyline. */
  segmented?: boolean;
  description?: string;
  children?: ReactNode;
}

export function RadioGroup({
  label,
  description,
  className,
  optionsClassName,
  segmented = false,
  children,
  ...props
}: RadioGroupProps) {
  return (
    <RACRadioGroup
      {...props}
      className={cn("flex flex-col gap-1.5", className)}
    >
      {label && (
        <Label className="text-[13px] font-[650] text-ink">{label}</Label>
      )}
      <div
        data-slot={segmented ? "segment-track" : undefined}
        className={cn(
          segmented
            ? "flex w-fit max-w-full flex-wrap border border-keyline"
            : "flex",
          optionsClassName,
        )}
      >
        {children}
      </div>
      {description && (
        <Text slot="description" className="text-[13px] text-mute">
          {description}
        </Text>
      )}
    </RACRadioGroup>
  );
}

export function Radio({ className, ...props }: RACRadioProps) {
  return (
    <RACRadio
      {...props}
      className={composeRenderProps(className, (prev) =>
        cn(
          "flex min-h-[30px] cursor-pointer items-center gap-1.5 px-3 py-1 text-[13px] font-[650] text-ink max-md:min-h-11",
          "data-[hovered]:bg-hover data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
          "data-[selected]:bg-ink data-[selected]:text-ground data-[selected]:data-[hovered]:bg-ink data-[selected]:forced-colors:underline",
          FOCUS_RING,
          prev,
        ),
      )}
    />
  );
}
