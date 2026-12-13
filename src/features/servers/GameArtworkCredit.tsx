import type { ModuleArtwork } from "./moduleArtwork";

export function GameArtworkCredit({ artwork }: { artwork: ModuleArtwork }) {
  return <>
    {artwork.sourceLabel === "Unsplash" && <>Photo by <a href={artwork.photographerUrl} target="_blank" rel="noreferrer">{artwork.photographerName}</a>
    {" · "}<a href={artwork.sourceUrl} target="_blank" rel="noreferrer">{artwork.sourceLabel}</a>
    {" · "}<a href={artwork.licenseUrl} target="_blank" rel="noreferrer">{artwork.licenseLabel}</a></>}
    {artwork.officialLogoSourceUrl && <>{artwork.sourceLabel === "Unsplash" && " · "}<a href={artwork.officialLogoSourceUrl} target="_blank" rel="noreferrer">Logo via {artwork.officialLogoSourceLabel}</a></>}
  </>;
}
