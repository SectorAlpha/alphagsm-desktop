import { Download } from "lucide-react";
import { NavLink } from "react-router-dom";
import { useScreenshotScenario } from "../demo/scenarios";
import { activityAnchor, currentJobPercent, jobPhaseLabel } from "./activityPresentation";
import { useSharedJobs } from "./useJobStream";
import "./activity.css";

export function ActivityLink({ className = "" }: { className?: string }) {
  const { activeJobs } = useSharedJobs();
  const scenario = useScreenshotScenario();
  const current = activeJobs[0];
  const percent = current && currentJobPercent(current);
  const summary = activeJobs.length > 1 ? `${activeJobs.length} active`
    : current ? (percent != null ? `${percent}%` : jobPhaseLabel(current)) : "";
  const search = scenario ? `?scenario=${encodeURIComponent(scenario.name)}` : "";
  const hash = current ? `#${encodeURIComponent(activityAnchor(current))}` : "";
  return (
    <NavLink to={`/jobs${search}${hash}`} className={({isActive}) => `activity-link ${className}${isActive ? " nav-link-active" : ""}`}>
      <Download size={18} aria-hidden="true" />
      <span>Downloads &amp; Activity</span>
      {summary && <span className="activity-link-count">{summary}</span>}
    </NavLink>
  );
}
