import type { Ref } from "react";
import {
  FieldError,
  Input,
  Label,
  TextField as RACTextField,
  type TextFieldProps as RACTextFieldProps,
  Text,
  type ValidationResult,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export interface TextFieldProps extends RACTextFieldProps {
  label: string;
  description?: string;
  errorMessage?: string | ((validation: ValidationResult) => string);
  placeholder?: string;
  inputRef?: Ref<HTMLInputElement>;
}

export function TextField({
  label,
  description,
  errorMessage,
  placeholder,
  inputRef,
  className,
  ...props
}: TextFieldProps) {
  return (
    <RACTextField {...props} className={cn("group flex flex-col", className)}>
      <Label className="text-[13px] font-[650] text-ink">{label}</Label>
      <Input
        ref={inputRef}
        placeholder={placeholder}
        className={cn(
          "mt-1 h-[38px] w-full min-w-0 border border-keyline bg-ground px-2.5 text-[14px] text-ink placeholder:text-mute data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 data-[invalid]:border-2 data-[invalid]:border-dashed data-[invalid]:border-ink max-md:h-11 max-md:text-[16px]",
          FOCUS_RING,
        )}
      />
      {description && (
        <Text slot="description" className="mt-1.5 text-[12.5px] text-mute">
          {description}
        </Text>
      )}
      <FieldError className="mt-1.5 text-[13px] font-bold text-ink">
        {errorMessage}
      </FieldError>
    </RACTextField>
  );
}
