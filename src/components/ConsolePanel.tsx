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
    </div>
  );
}
