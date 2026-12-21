import notices from "../../assets/game-art/NOTICES.txt?raw";

/** Original license texts stay available when the desktop is offline. */
export function ArtworkNotices() {
  return <details className="games-credits">
    <summary>Bundled artwork licences</summary>
    <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "24rem", overflow: "auto" }}>{notices}</pre>
  </details>;
}
