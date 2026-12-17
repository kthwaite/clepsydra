import { Search, X } from "lucide-react";
import {
  Button,
  Input,
  SearchField as RACSearchField,
  type SearchFieldProps as RACSearchFieldProps,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export interface SearchFieldProps extends RACSearchFieldProps {
  placeholder?: string;
}

export function SearchField({
  placeholder,
  className,
  ...props
}: SearchFieldProps) {
  return (
    <RACSearchField
      {...props}
      className={cn(
        "group flex h-7 min-w-0 items-center gap-2 border-b border-rule has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-ink has-[input:focus-visible]:outline-offset-2 data-[disabled]:opacity-45 max-md:h-11",
        className,
      )}
    >
      <Search className="size-4 shrink-0 text-ink" />
      <Input
        placeholder={placeholder}
        className="min-w-0 flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-mute max-md:text-[16px] [&::-webkit-search-cancel-button]:hidden"
      />
      <Button
        className={cn(
          "grid size-6 shrink-0 place-items-center text-ink data-[hovered]:bg-hover group-data-[empty]:hidden max-md:size-10",
          FOCUS_RING,
        )}
      >
        <X className="h-3 w-3" />
      </Button>
    </RACSearchField>
  );
}
