import {
  composeRenderProps,
  Switch as RACSwitch,
  type SwitchProps as RACSwitchProps,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export type SwitchProps = RACSwitchProps;

export function Switch({ className, children, ...props }: SwitchProps) {
  return (
    <RACSwitch
      {...props}
      className={composeRenderProps(className, (prev) =>
        cn(
          "group flex min-h-8 cursor-pointer items-center gap-2 text-[13px] font-[650] text-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45 max-md:min-h-11",
          FOCUS_RING,
          prev,
        ),
      )}
    >
      {composeRenderProps(children, (kids) => (
        <>
          <span
            aria-hidden
            className="relative block h-[18px] w-[30px] shrink-0 border border-keyline bg-ground group-data-[hovered]:border-ink group-data-[selected]:border-ink group-data-[selected]:bg-ink"
          >
            <span className="absolute top-0.5 left-0.5 size-3 bg-ink group-data-[selected]:translate-x-3.5 group-data-[selected]:bg-ground motion-safe:transition-transform forced-colors:bg-[ButtonText] forced-colors:group-data-[selected]:bg-[ButtonText] forced-colors:forced-color-adjust-none" />
          </span>
          {kids}
        </>
      ))}
    </RACSwitch>
  );
}
