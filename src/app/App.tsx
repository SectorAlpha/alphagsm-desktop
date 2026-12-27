import { Activity, Archive, BookOpen, Boxes, Compass, Globe2, HardDrive, Menu, Monitor, MonitorCog, Moon, Network, Settings2, ShieldCheck, Sun, X } from "lucide-react";
import sectorAlphaMark from "../assets/brand/sector-alpha-mark.png";
import { ActivityLink } from "../features/jobs/ActivityLink";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation, useRoutes } from "react-router-dom";
import { useScreenshotScenario } from "../features/demo/scenarios";
import { useServerFleetScope } from "../platform/serverFleetScope";
import { useRemoteAccessState } from "../platform/useRemoteAccessState";
import { isTauriRuntime } from "../platform/runtime";
import { AppThemeContext, ThemeActionsContext, saveThemePreference, type AppTheme } from "./theme";
import { appRoutes } from "./router";

import { DesktopUpdates } from "../features/updates/DesktopUpdates";
import { errorMessage } from "../platform/errors";

const THEME_STORAGE_KEY = "alphagsm.theme";

function readStoredTheme(): AppTheme {
  return localStorage.getItem(THEME_STORAGE_KEY) === "light" ? "light" : "dark";
}

function applyTheme(theme: AppTheme) {
  if (theme === "light") {
    document.documentElement.dataset.theme = "light";
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    return;
  }

  delete document.documentElement.dataset.theme;
  localStorage.removeItem(THEME_STORAGE_KEY);
}

const management = [
  { path: "/settings", label: "General settings", icon: Settings2 },
  { path: "/setup", label: "Computer setup", icon: MonitorCog },
  { path: "/nodes", label: "Machines", icon: Network },
  { path: "/overview", label: "Overview", icon: Activity },
  { path: "/backups", label: "Backups", icon: Archive },
  { path: "/mods", label: "Mods & Plugins", icon: Boxes },
  { path: "/config", label: "Runtime & Config", icon: Settings2 },
  { path: "/session", label: "Session & Auth", icon: ShieldCheck },
];

export default function App() {
  const content = useRoutes(appRoutes);
  const location = useLocation();
  const screenshotScenario = useScreenshotScenario();
  const { controllerConfigured } = useRemoteAccessState();
  const { scope: fleetScope } = useServerFleetScope();
  const scenarioSearch = screenshotScenario
    ? `?scenario=${encodeURIComponent(screenshotScenario.name)}`
    : "";
  const remotePreferencePending = fleetScope === "remote" && !controllerConfigured;
  const effectiveFleetScope = remotePreferencePending ? "local" : fleetScope;
  const desktopRuntime = isTauriRuntime();

  const [menuOpen, setMenuOpen] = useState(false);
  const inLibrary = location.pathname === "/" || location.pathname === "/servers" ||
    (location.pathname.startsWith("/servers/") && location.pathname !== "/servers/create") ||
    location.pathname.startsWith("/nodes/ssh/");
  const inCatalog = location.pathname === "/games" || location.pathname === "/servers/create";
  const scopeTitle = !desktopRuntime ? "Browser · remote only"
    : effectiveFleetScope === "remote" ? "Remote active" : "Local active";

  const [theme, setTheme] = useState<AppTheme>(readStoredTheme);
  const [themeError, setThemeError] = useState<string | null>(null);
  const themeSaving = useRef(false);
  async function changeTheme(value: AppTheme) {
    if (themeSaving.current) return;
    themeSaving.current = true; setThemeError(null);
    try {
      await saveThemePreference(value, desktopRuntime && !screenshotScenario);
      setTheme(value);
    } catch (failure) {
      setThemeError(errorMessage(failure, String(failure)));
      throw failure;
    } finally { themeSaving.current = false; }
  }

  useLayoutEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useLayoutEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    let sectionId = location.hash.slice(1);
    try {
      sectionId = decodeURIComponent(sectionId);
    } catch {
      // A malformed fragment still gets a safe literal ID lookup.
    }
    const section = sectionId ? document.getElementById(sectionId) : null;
    if (section && typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ block: "start" });
    } else if (typeof window.scrollTo === "function") {
      window.scrollTo(0, 0);
    }
  }, [location.pathname, location.hash]);

  return (
    <AppThemeContext.Provider value={theme}>
      <ThemeActionsContext.Provider value={{ setTheme: changeTheme }}>
      <div className="app-shell workspace-shell">
        <a className="skip-to-content" href="#workspace-main">Skip to content</a>
        <aside className="workspace-sidebar">
          <div className="workspace-brand-row">
            <div className="workspace-brand" aria-label="AlphaGSM">
              <img className="workspace-brand-icon" src={sectorAlphaMark} alt="Sector Alpha" width={35} height={39} />
              <span>Alpha<span className="brand-accent">GSM</span></span>
            </div>
            <button type="button" className="workspace-menu" aria-controls="workspace-management" aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)} aria-label={menuOpen ? "Close management menu" : "Open management menu"}>
              {menuOpen ? <X size={19} aria-hidden="true" /> : <Menu size={19} aria-hidden="true" />}
            </button>
          </div>
          <nav aria-label="Primary" className="workspace-nav">
            <div className="workspace-primary">
              <Link aria-current={inLibrary ? "page" : undefined} className="workspace-nav-link" to={`/${scenarioSearch}`}>
                <BookOpen size={18} aria-hidden="true" />Library
              </Link>
              <Link aria-current={inCatalog ? "page" : undefined} className="workspace-nav-link" to={`/games${scenarioSearch}`}>
                <Compass size={18} aria-hidden="true" />Browse games
              </Link>
              <ActivityLink className="workspace-nav-link" />
            </div>
            <div id="workspace-management" className={`workspace-management${menuOpen ? " workspace-management-open" : ""}`}>
              <p className="workspace-group-label">Management</p>
              {management.map(({ path, label, icon: Icon }) => (
                <NavLink className="workspace-nav-link" key={path} to={`${path}${scenarioSearch}`} end
                  onClick={() => setMenuOpen(false)}>
                  <Icon size={18} aria-hidden="true" />{label}
                </NavLink>
              ))}
            </div>
          </nav>
          <div className={`workspace-footer${menuOpen ? " workspace-footer-open" : ""}`}>
            <button aria-label="Toggle colour theme" aria-pressed={theme === "light"} className="workspace-theme"
              onClick={() => { void changeTheme(theme === "dark" ? "light" : "dark").catch(() => undefined); }} type="button">
              {theme === "dark" ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
              {theme === "dark" ? "Light mode" : "Dark mode"}
            </button>
            {themeError && <p role="alert" className="install-hint">{themeError}</p>}
            <DesktopUpdates enabled={desktopRuntime && !screenshotScenario} />
            <section className="workspace-scope" aria-label="Operating scope">
              {screenshotScenario ? <Monitor size={19} aria-hidden="true" /> : desktopRuntime
                ? <HardDrive size={19} aria-hidden="true" /> : <Globe2 size={19} aria-hidden="true" />}
              <div>
                <strong>{screenshotScenario ? "Preview" : desktopRuntime ? "Desktop" : scopeTitle}</strong>
                <small>{screenshotScenario ? screenshotScenario.label : desktopRuntime
                  ? scopeTitle : "Local operations require the desktop app."}</small>
              </div>
            </section>
          </div>
        </aside>
        <main id="workspace-main" tabIndex={-1} className="workspace-main">
          <div className="content-stack">
            {screenshotScenario ? (
              <div className="workspace-preview" role="note">
                <span className="workspace-preview-dot" />
                <strong>Preview</strong><span>{screenshotScenario.label}</span>
                <Link to={location.pathname}>Exit preview</Link>
              </div>
            ) : null}
            {content}
          </div>
        </main>
      </div>
      </ThemeActionsContext.Provider>
    </AppThemeContext.Provider>
  );
}
