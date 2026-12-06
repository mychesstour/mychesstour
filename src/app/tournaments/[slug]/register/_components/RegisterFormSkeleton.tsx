const SUMMARY_ROWS = ["entry", "processing"];

export default function RegisterFormSkeleton() {
  return (
    <div
      className="mx-auto max-w-lg"
      role="status"
      aria-busy="true"
      aria-live="polite"
    >
      <span className="sr-only">Loading registration…</span>

      <div className="bg-border mb-4 h-7 w-2/3 animate-pulse rounded" />

      <div className="flex flex-col gap-4">
        <div className="card card--featured flex flex-col gap-3 p-6">
          <div className="bg-border h-3 w-1/3 animate-pulse rounded" />
          <div className="bg-border h-10 w-full animate-pulse rounded-md" />
        </div>

        <div className="card flex flex-col gap-2 p-6">
          <div className="bg-border mb-1 h-3 w-1/4 animate-pulse rounded" />
          {SUMMARY_ROWS.map((row) => (
            <div key={row} className="flex justify-between">
              <div className="bg-border h-4 w-1/3 animate-pulse rounded" />
              <div className="bg-border h-4 w-16 animate-pulse rounded" />
            </div>
          ))}
          <div className="border-border mt-1 flex justify-between border-t pt-2">
            <div className="bg-border h-4 w-1/5 animate-pulse rounded" />
            <div className="bg-border h-4 w-20 animate-pulse rounded" />
          </div>
        </div>

        <div className="bg-border mx-auto h-3 w-3/4 animate-pulse rounded" />
        <div className="bg-border h-11 w-full animate-pulse rounded-md" />
        <div className="bg-border mx-auto h-4 w-32 animate-pulse rounded" />
      </div>
    </div>
  );
}
