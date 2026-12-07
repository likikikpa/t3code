// Adaptive inline SVG AGY logo mark (keeps T3AppIcon export name for existing imports).
export function T3AppIcon(props: { readonly className?: string }) {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={props.className}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M17 2H47C55.2843 2 62 8.71573 62 17V47C62 55.2843 55.2843 62 47 62H17C8.71573 62 2 55.2843 2 47V17C2 8.71573 8.71573 2 17 2ZM32 14L50 48H42.5L38.2 39.5H25.8L21.5 48H14L32 14ZM32 24.5L27.5 34.5H36.5L32 24.5Z"
        fill="currentColor"
      />
    </svg>
  );
}
