"use client";

import { useEffect, useRef, useState, type ButtonHTMLAttributes } from "react";
import { roundedRectPath } from "@/lib/rounded-rect-path";

export function AuthSubmitButton({ children, ...props }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "type">) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const [outline, setOutline] = useState("");

  useEffect(() => {
    const frame = frameRef.current;
    const button = frame?.querySelector("button");
    if (!frame || !button) return;
    function updateOutline() {
      if (!frame || !button) return;
      const radius = parseFloat(getComputedStyle(button).borderTopLeftRadius) + 5;
      const squircle = getComputedStyle(button).getPropertyValue("corner-top-left-shape").trim() === "superellipse(2)";
      setOutline(roundedRectPath(frame.clientWidth + 12, frame.clientHeight + 12, radius, squircle));
    }
    updateOutline();
    const observer = new ResizeObserver(updateOutline);
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  return (
    <span className="sign-in-button-frame" ref={frameRef}>
      <button {...props} type="submit" className="sign-in-button sign-in-button--primary">{children}</button>
      <svg className="sign-in-button-stroke" aria-hidden="true" focusable="false">
        <path d={outline} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="2 6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
    </span>
  );
}
