import { GameArtworkCredit, GameLogoCredit } from "./GameArtworkCredit";
import { Link } from "react-router-dom";
import { useGameArtwork } from "./gamePictures";
import { serverIdentity, type ServerSource } from "./serverTargets";
import {
  getServerLogoFallbackText,
  optimizeBannerImageFile,
  serverBannerStyleOptions,
  updateServerBannerOverride,
  type ServerBannerOverride,
  type ServerBannerOverrides,
  type ServerBannerStyle,
} from "./serverVisuals";

export type LibraryInstance = {
  id: string;
  name: string;
  source: ServerSource;
  machine: string;
  machineKey: string;
  status: string;
  runtimeRunning?: boolean;
  playerCount?: number | null;
  maxPlayers?: number | null;
  map?: string | null;
  checkedAt?: number;
  statusError?: string | null;
  definitionUnreadable?: boolean;
  moduleId: string | null;
  game: string | null;
  search: string;
  href: string;
};

export function LibraryServerCard({ instance, overrides, onNotice }: {
  instance: LibraryInstance;
  overrides: ServerBannerOverrides;
  onNotice: (message: string, error?: boolean) => void;
}) {
  const { source, id, moduleId, name } = instance;
  const identity = serverIdentity(source, id);
  const legacy = source.transport === "ssh" ? undefined : overrides[id];
  const override = overrides[identity] ?? legacy;
  const style = override?.kind === "preset" ? override.style : "default";
  const custom = override?.kind === "custom" ? override : undefined;
  const artwork = useGameArtwork({ id: moduleId ?? "", namespace: moduleId?.split(".")[0] ?? null });
  const mark = getServerLogoFallbackText(instance);
  const defaultCover = !custom && style === "default";
  const showPhoto = defaultCover && Boolean(artwork.src);
  const showLogo = Boolean(artwork.logoSrc);

  function save(value: ServerBannerOverride) {
    updateServerBannerOverride(identity, value);
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      onNotice(`Custom banners for ${id} must be image files.`, true);
      return;
    }
    try {
      const imageDataUrl = await optimizeBannerImageFile(file);
      save({ kind: "custom", imageDataUrl, fileName: file.name });
      onNotice(`Saved custom banner for ${id}.`);
    } catch {
      onNotice(`Custom banner processing failed for ${id}.`, true);
    }
  }

  return <article className="library-card">
    <Link className="library-card-main" to={instance.href} aria-label={`Open server ${name} on ${instance.machine}`}>
      <div className={`library-card-cover${style === "default" ? "" : ` fleet-card-media-gradient fleet-card-media-gradient-${style}`}`}>
        {showPhoto || custom ? <img alt={custom ? `Custom banner for ${name}.` : ""} loading="lazy"
          src={custom?.imageDataUrl ?? artwork.src} style={{ objectPosition: artwork.objectPosition }} /> : null}
        {showLogo
          ? <img className={artwork.officialLogoLightBackground ? "library-card-logo game-logo-light" : "library-card-logo"} alt="" src={artwork.logoSrc} />
          : artwork.label !== "Placeholder Visual" ? <span className="game-title-mark" aria-hidden="true">{artwork.label}</span>
          : <span className="library-card-mark" aria-hidden="true">{mark}</span>}
      </div>
      <div className="library-card-body">
        <span className="library-card-machine">{instance.machine}</span>
        <h3 className="library-card-title">{name}</h3>
        <div className="library-card-meta">{instance.game && <span>{instance.game}</span>}
          <span title={instance.statusError ?? (instance.checkedAt ? `Checked ${new Date(instance.checkedAt).toLocaleTimeString()}` : undefined)} className={`library-status library-status-${instance.status.toLowerCase().replace(/ /g, "-")}`}>{instance.status}</span>
          {instance.definitionUnreadable && <span className="library-status library-status-unavailable">Definition can't be read</span>}
          {instance.status === "Unavailable" && instance.runtimeRunning && <span>Runtime running</span>}
          {instance.status === "Online" && instance.playerCount != null && <span>{instance.playerCount}{instance.maxPlayers != null ? ` / ${instance.maxPlayers}` : ""} players</span>}
          {instance.status === "Online" && instance.map && <span>{instance.map}</span>}
        </div>
      </div>
    </Link>
    <details className="library-card-options fleet-card-customization">
      <summary>Customize banner</summary>
      <div className="fleet-card-controls">
        <label className="fleet-card-select">Banner style
          <select className="fleet-card-select-input" value={style}
            onChange={(event) => save({ kind: "preset", style: event.target.value as ServerBannerStyle })}>
            {serverBannerStyleOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="fleet-card-upload">Custom banner
          <input type="file" className="fleet-card-file-input" accept="image/*" onChange={(event) => {
            void upload(event.target.files?.[0]);
            event.currentTarget.value = "";
          }} />
        </label>
        {custom && <>
          <p className="panel-copy">Custom banner override active{custom.fileName ? `: ${custom.fileName}` : "."}</p>
          <button type="button" className="action-button action-button-secondary" onClick={() => {
            save({ kind: "preset", style: "default" });
            onNotice(`Restored preset banner art for ${id}.`);
          }}>Use Preset Art</button>
        </>}
        {(showPhoto || showLogo) && <p className="fleet-card-credit">
          {custom || style !== "default" ? <GameLogoCredit artwork={artwork} /> : <GameArtworkCredit artwork={artwork} />}
        </p>}
      </div>
    </details>
  </article>;
}
