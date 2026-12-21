import { useState } from "react";
import { optimizeBannerImageFile } from "./serverVisuals";
import { saveGameLogo, saveGamePicture, useGameArtwork } from "./gamePictures";
import { MinecraftNotice } from "./MinecraftNotice";

type Layer = "picture" | "logo";

export function GamePictureControls({ id, title }: { id: string; title: string }) {
  const art = useGameArtwork({ id, namespace: null });
  if (!id || art.label === "Placeholder Visual") return null;
  return <ImageChoices key={id} id={id} title={title} picture={art.custom} logo={art.personalLogo} />;
}

function ImageChoices({ id, title, picture, logo }: {
  id: string; title: string; picture?: boolean; logo?: boolean;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<Layer | null>(null);

  async function update(layer: Layer, file: File | null) {
    if (file && (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024)) {
      setMessage("Choose a PNG, JPEG or WebP up to 10 MB.");
      return;
    }
    setBusy(layer);
    setMessage("");
    try {
      const save = layer === "picture" ? saveGamePicture : saveGameLogo;
      save(id, file ? await optimizeBannerImageFile(file, layer) : null);
      setMessage(!file ? `Default game ${layer} restored.` : layer === "picture"
        ? "Game picture saved on this device. Servers with their own picture keep it."
        : "Logo saved on this device for all servers of this game.");
    } catch {
      setMessage(`Could not save the ${layer}. Try a smaller image or check device storage.`);
    } finally {
      setBusy(null);
    }
  }

  return <div className="game-picture-controls">
    {(["picture", "logo"] as const).map(layer => <div key={layer} className="game-picture-choice">
      <label className={layer === "picture" ? "game-picture-upload" : "game-logo-upload"}>
        {busy === layer ? "Saving…" : `Choose game ${layer}`}
        <input aria-label={`Choose game ${layer} for ${title}`} type="file" accept="image/png,image/jpeg,image/webp"
          disabled={busy !== null} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void update(layer, file);
          }} />
      </label>
      {(layer === "picture" ? picture : logo) && <button type="button" className="games-inline-button"
        disabled={busy !== null} onClick={() => void update(layer, null)}>Reset game {layer}</button>}
    </div>)}
    {message && <small role="status">{message}</small>}
    <MinecraftNotice ids={[id]} />
  </div>;
}
