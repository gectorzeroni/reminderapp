import type { ButtonHTMLAttributes } from "react";

export function AuthSubmitButton({ children, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "type">) {
  return (
    <span className="sign-in-button-frame">
      <button {...props} type="submit" className="sign-in-button sign-in-button--primary">{children}</button>
      <svg className="sign-in-button-stroke" aria-hidden="true" focusable="false">
        <rect x="1" y="1" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="2 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}
