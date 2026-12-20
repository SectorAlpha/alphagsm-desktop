import { useLayoutEffect, useRef, useState } from "react";
type ConsolePanelProps = {
  output: string;
  connected: boolean;
  commandPreview?: string;
  height?: number;
  onHeightChange?: (height: number) => void;
};

export function ConsolePanel({
  output,
  connected,
  commandPreview,
  height = 240,
}: ConsolePanelProps) {
  const viewport = useRef<HTMLPreElement>(null);
  const previousViewport = useRef<HTMLPreElement | null>(null);
  const wasConnected = useRef(false);
  const follow = useRef(true);
  const [following, setFollowing] = useState(true);
  function latest() {
    const element = viewport.current;
    if (element) element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight);
    follow.current = true;
    setFollowing(true);
  }
  useLayoutEffect(() => {
    if (viewport.current !== previousViewport.current || (connected && !wasConnected.current)) {
      follow.current = true;
      setFollowing(true);
    }
    previousViewport.current = viewport.current;
    wasConnected.current = connected;
    if (follow.current) latest();
  }, [output, connected, height]);
  return (
    <div className="console-panel">
      {commandPreview ? (
        <p className="command-preview">{commandPreview}</p>
      ) : null}

      <div className="command-output-header">
        <p className="eyebrow">Console Output</p>
        <span className="panel-copy">
          {connected ? "Streaming live session" : "Disconnected"}
        </span>
      </div>

      {output ? (
        <pre
          ref={viewport}
          onScroll={(event) => {
            const element = event.currentTarget;
            const atEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 16;
            follow.current = atEnd;
            setFollowing(atEnd);
          }}
          aria-label="Console output"
          className="command-output-block command-output-block-live"
          style={{ height: `${height}px` }}
        >
          {output}
        </pre>
      ) : (
        <p className="panel-copy">
          {connected
            ? "Waiting for streamed terminal output..."
            : "No output available. Connect to the console to begin."}
        </p>
      )}
      {output && !following && <button type="button" className="action-button action-button-secondary" onClick={latest}>Jump to latest output</button>}
    </div>
  );
}
