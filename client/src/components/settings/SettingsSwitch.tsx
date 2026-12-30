type Props = {
  label: string;
  /** Shown on hover, as every short explanation in the app. */
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
};

/** An on/off setting of the account. */
export default function SettingsSwitch({ label, hint, on, onChange }: Props) {
  return (
    <div className="settings-field">
      <label className="settings-toggle-row settings-field-toggle" title={hint}>
        <span className="settings-label">{label}</span>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-description={hint}
          className={`ub-switch${on ? " active" : ""}`}
          onClick={() => onChange(!on)}
        >
          <span className="ub-switch-thumb" />
        </button>
      </label>
    </div>
  );
}
