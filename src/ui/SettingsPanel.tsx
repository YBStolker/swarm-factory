import "./settings-panel.css";

interface SettingsPanelProps {
  open: boolean;
  colorblind: boolean;
  scale: number;
  autosave: boolean;
  onColorblind(enabled: boolean): void;
  onScale(scale: number): void;
  onAutosave(enabled: boolean): void;
  onClose(): void;
}

/** Small modal for presentation and save preferences. */
export function SettingsPanel({
  open,
  colorblind,
  scale,
  autosave,
  onColorblind,
  onScale,
  onAutosave,
  onClose,
}: SettingsPanelProps) {
  if (!open) {
    return null;
  }
  return (
    <div className="settings-modal" role="dialog" aria-label="settings">
      <header>
        <h2>settings</h2>
        <button type="button" onClick={onClose}>
          close
        </button>
      </header>
      <label className="setting-row">
        <input
          type="checkbox"
          checked={colorblind}
          onChange={(event) => onColorblind(event.target.checked)}
        />
        colorblind-safe robot palette
      </label>
      <label className="setting-row">
        <input
          type="checkbox"
          checked={autosave}
          onChange={(event) => onAutosave(event.target.checked)}
        />
        autosave every 30 seconds
      </label>
      <label className="setting-row">
        UI scale
        <input
          type="range"
          min="0.8"
          max="1.2"
          step="0.05"
          value={scale}
          onChange={(event) => onScale(Number(event.target.value))}
        />
        <span>{Math.round(scale * 100)}%</span>
      </label>
      <section className="keybinds">
        <h3>keybinds</h3>
        <dl>
          <dt>R</dt>
          <dd>rotate build ghost</dd>
          <dt>Escape</dt>
          <dd>cancel build or tool</dd>
          <dt>Shift + click</dt>
          <dd>add or remove one robot</dd>
          <dt>Middle drag / right click</dt>
          <dd>pan / move selection</dd>
          <dt>Mod + Enter</dt>
          <dd>deploy script</dd>
        </dl>
      </section>
    </div>
  );
}
