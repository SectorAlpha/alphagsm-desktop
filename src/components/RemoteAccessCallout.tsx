import { Link } from "react-router-dom";

type RemoteAccessCalloutProps = {
  title: string;
  message: string;
  to: string;
  actionLabel?: string;
};

export function RemoteAccessCallout({
  title,
  message,
  to,
  actionLabel = "Open Session & Auth",
}: RemoteAccessCalloutProps) {
  return (
    <article className="detail-card page-stack">
      <div>
        <p className="eyebrow">Remote Access</p>
        <h3>{title}</h3>
        <p className="panel-copy">{message}</p>
      </div>

      <div className="button-row">
        <Link className="action-button" to={to}>
          {actionLabel}
        </Link>
      </div>
    </article>
  );
}