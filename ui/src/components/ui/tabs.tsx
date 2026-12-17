import {
  composeRenderProps,
  Tab as RACTab,
  TabList as RACTabList,
  type TabListProps as RACTabListProps,
  TabPanel as RACTabPanel,
  type TabPanelProps as RACTabPanelProps,
  type TabProps as RACTabProps,
  Tabs as RACTabs,
  type TabsProps as RACTabsProps,
} from "react-aria-components";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export function Tabs({ className, ...props }: RACTabsProps) {
  return <RACTabs {...props} className={cn("flex flex-col", className)} />;
}

export function TabList<T extends object>({
  className,
  ...props
}: RACTabListProps<T>) {
  return (
    <RACTabList
      {...props}
      className={cn(
        "flex flex-wrap gap-x-5 border-b border-keyline",
        className,
      )}
    />
  );
}

export function Tab({ className, ...props }: RACTabProps) {
  return (
    <RACTab
      {...props}
      className={composeRenderProps(className, (prev) =>
        cn(
          "-mb-px flex min-h-[38px] cursor-pointer items-center gap-1.5 border-b-3 border-transparent pt-[3px] text-[14px] font-[650] max-md:min-h-11",
          "text-mute data-[hovered]:text-ink data-[disabled]:cursor-not-allowed data-[disabled]:opacity-45",
          "data-[selected]:border-ink data-[selected]:font-extrabold data-[selected]:text-ink",
          FOCUS_RING,
          prev,
        ),
      )}
    />
  );
}

export function TabPanel({ className, ...props }: RACTabPanelProps) {
  return <RACTabPanel {...props} className={cn(FOCUS_RING, className)} />;
}
