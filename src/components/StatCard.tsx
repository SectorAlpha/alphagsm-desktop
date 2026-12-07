type StatCardProps = {
  label: string;
  value: string | number;
  tone?: "default" | "success" | "warning" | "error";
  detail?: string;
};

export function StatCard({ label, value, tone = "default", detail }: StatCardProps) {
  const toneClass =
    tone === "success"
      ? "stat-card-success"
      : tone === "warning"
        ? "stat-card-warning"
        : tone === "error"
          ? "stat-card-error"
          : "";

  return (
    <div className={`stat-card ${toneClass}`.trim()}>
      <p className="eyebrow">{label}</p>
      <p className="stat-card-value">{value}</p>
      {detail ? <p className="panel-copy">{detail}</p> : null}
    </div>
  );
}
