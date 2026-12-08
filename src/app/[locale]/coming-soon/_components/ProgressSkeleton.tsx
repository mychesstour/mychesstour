export default function ProgressSkeleton() {
  return (
    <div className="w-full" aria-hidden="true">
      <div className="text-text-muted mb-2 flex items-center justify-between text-xs">
        <span className="text--ui-label text-gold-bright">Build Progress</span>
        <span className="text-gold-bright">…</span>
      </div>
      <div className="bg-bg-raised h-1 w-full overflow-hidden rounded-full">
        <div className="progress-fill h-full w-0 rounded-full" />
      </div>
    </div>
  );
}
