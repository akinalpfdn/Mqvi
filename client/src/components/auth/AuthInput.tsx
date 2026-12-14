import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { isCapacitor } from "../../utils/constants";

const icons = {
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 7 0 0 1 16 0" /></>,
  name: <><rect x="2" y="4" width="20" height="16" rx="4" /><circle cx="8" cy="10" r="2" /><path d="M5 16a3 3 0 0 1 6 0m3-6h4m-4 4h3" /></>,
  email: <><rect x="2" y="4" width="20" height="16" rx="4" /><path d="m3 7 7 5a3 3 0 0 0 4 0l7-5" /></>,
  lock: <><rect x="4" y="10" width="16" height="11" rx="3" /><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v1" /></>,
};

type AuthInputProps = ComponentProps<"input"> & {
  icon: keyof typeof icons;
  onTogglePassword?: () => void;
};

export default function AuthInput({ icon, onTogglePassword, ...input }: AuthInputProps) {
  const { t } = useTranslation("auth");
  const visible = input.type === "text";

  return (
    <div className="auth-control">
      <svg className="auth-field-icon" viewBox="0 0 24 24" aria-hidden="true">{icons[icon]}</svg>
      <input {...input} autoFocus={input.autoFocus && !isCapacitor()} className="auth-input" />
      {onTogglePassword && (
        <button type="button" className="auth-password-toggle" onClick={onTogglePassword}
          aria-label={t(visible ? "hidePassword" : "showPassword")} aria-controls={input.id}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {visible ? (
              <path d="M3 3l18 18M10 5a11 11 0 0 1 12 7 18 18 0 0 1-3 4M6 6a17 17 0 0 0-4 6s4 7 10 7a10 10 0 0 0 5-1.4M9.9 9.9a3 3 0 0 0 4.2 4.2" />
            ) : (
              <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>
            )}
          </svg>
        </button>
      )}
    </div>
  );
}
