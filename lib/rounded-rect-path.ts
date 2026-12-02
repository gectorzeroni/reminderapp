/** SVG outline matching the CSS round or squircle corner geometry. */
export function roundedRectPath(width: number, height: number, radius: number, squircle: boolean): string {
  const left = 1;
  const top = 1;
  const right = Math.max(left, width - 1);
  const bottom = Math.max(top, height - 1);
  const r = Math.max(0, Math.min(radius, (right - left) / 2, (bottom - top) / 2));
  const commands = [`M ${left + r} ${top}`, `H ${right - r}`];

  if (!squircle) {
    return [...commands,
      `A ${r} ${r} 0 0 1 ${right} ${top + r}`, `V ${bottom - r}`,
      `A ${r} ${r} 0 0 1 ${right - r} ${bottom}`, `H ${left + r}`,
      `A ${r} ${r} 0 0 1 ${left} ${bottom - r}`, `V ${top + r}`,
      `A ${r} ${r} 0 0 1 ${left + r} ${top}`, "Z"
    ].join(" ");
  }

  // CSS squircle uses a fourth-power superellipse. Sampling only the corners
  // keeps the dash path in step with the native border at every button size.
  const signedRoot = (value: number) => Math.abs(value) < 1e-10 ? 0 : Math.sign(value) * Math.sqrt(Math.abs(value));
  function corner(cx: number, cy: number, start: number) {
    for (let step = 1; step <= 32; step++) {
      const angle = start + step / 32 * Math.PI / 2;
      const x = cx + r * signedRoot(Math.cos(angle));
      const y = cy + r * signedRoot(Math.sin(angle));
      commands.push(`L ${x.toFixed(3)} ${y.toFixed(3)}`);
    }
  }
  corner(right - r, top + r, -Math.PI / 2);
  commands.push(`V ${bottom - r}`);
  corner(right - r, bottom - r, 0);
  commands.push(`H ${left + r}`);
  corner(left + r, bottom - r, Math.PI / 2);
  commands.push(`V ${top + r}`);
  corner(left + r, top + r, Math.PI);
  commands.push("Z");
  return commands.join(" ");
}
