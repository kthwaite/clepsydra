interface StatCardProps {
  label: string;
  value: number;
}

export function StatCard({ label, value }: StatCardProps) {
  return (
    <div className="flex min-w-0 flex-col gap-1 border-t border-rule py-3">
      <p className="truncate text-[13px] text-mute">{label}</p>
      <p className="font-black tracking-[-0.04em] text-[46px] leading-none tabular-nums text-ink">
        {value.toLocaleString("en-US")}
      </p>
    </div>
  );
}
