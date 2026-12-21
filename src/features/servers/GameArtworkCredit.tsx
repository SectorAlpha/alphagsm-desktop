import type { ModuleArtwork } from "./moduleArtwork";

/** Image and logo retain independent credits, including with a personal background. */
export function GameArtworkCredit({ artwork }: { artwork: ModuleArtwork }) {
  return <>
    {artwork.custom ? <>Game picture saved locally on this device.</> : <>
      Artwork by <a href={artwork.photographerUrl} target="_blank" rel="noreferrer">{artwork.photographerName}</a>
      {" · "}<a href={artwork.sourceUrl} target="_blank" rel="noreferrer">{artwork.sourceLabel}</a>
      {" · "}<a href={artwork.licenseUrl} target="_blank" rel="noreferrer">{artwork.licenseLabel}</a>
      {artwork.photographerName === "Xbox México"
        ? <> · Base Minecraft gameplay from <a href="https://www.youtube.com/watch?v=T1Ua2SVUhYw" target="_blank" rel="noreferrer">Xbox Masterclass</a>, fitted to frame.</>
        : artwork.sourceLabel === "Game artwork" && <> · Original image, fitted to frame.</>}
    </>}
    <GameLogoCredit artwork={artwork} />
  </>;
}

export function GameLogoCredit({ artwork }: { artwork: ModuleArtwork }) {
  if (artwork.personalLogo) return <> · Your logo is saved on this device.</>;
  return <>
    {artwork.officialLogoSourceUrl && <> · <a href={artwork.officialLogoSourceUrl} target="_blank" rel="noreferrer">Logo via {artwork.officialLogoSourceLabel}</a>
      {artwork.officialLogoLicenseUrl ? <> · <a href={artwork.officialLogoLicenseUrl} target="_blank" rel="noreferrer">{artwork.officialLogoLicenseLabel}</a></> : <> · {artwork.officialLogoLicenseLabel}</>}
    </>}
  </>;
}
