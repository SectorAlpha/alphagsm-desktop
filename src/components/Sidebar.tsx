import { NavLink } from "react-router-dom";

type SidebarSection = {
  path: string;
  navLabel: string;
};

type SidebarProps = {
  sections: SidebarSection[];
  scenarioSearch?: string;
};

export function Sidebar({ sections, scenarioSearch = "" }: SidebarProps) {
  return (
    <aside className="sidebar">
      <div className="brand-mark">
        <p className="eyebrow">Operations Console</p>
        <h1>alphagsm-desktop</h1>
      </div>

      <nav aria-label="Primary">
        {sections.map((section) => (
          <NavLink
            key={section.path}
            className={({ isActive }) =>
              isActive ? "nav-link nav-link-active" : "nav-link"
            }
            end={section.path === "/"}
            to={`${section.path}${scenarioSearch}`}
          >
            {section.navLabel}
          </NavLink>
        ))}
      </nav>
    </aside>
  );
}
