// Crisp inline agent brand marks aligned with Plannotator Inbox's AgentIcons & icons.
// Zero external image requests — adapts cleanly to both light and dark Liveboard themes.

import type { AgentHarnessId } from "@liveboard/core";

export function AgentIcon({
  agent,
  size = 16,
  className = "",
}: {
  agent: AgentHarnessId;
  size?: number;
  className?: string;
}) {
  const props = {
    width: size,
    height: size,
    className: `lb-agent-icon ${className}`.trim(),
    "aria-hidden": true as const,
    focusable: false as const,
  };

  switch (agent) {
    case "claude":
      return (
        <svg {...props} viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
          <path
            d="m6.283 21.28 6.293-3.531.106-.306-.106-.171h-.307l-1.051-.065-3.596-.097-3.118-.13-3.021-.162-.761-.161-.712-.94.073-.469.639-.429.916.08 2.023.138 3.037.209 2.203.13 3.263.339h.518l.073-.21-.177-.129-.138-.13-3.142-2.129-3.401-2.25-1.782-1.296-.963-.656-.486-.616-.21-1.343.875-.963 1.175.08.3.08 1.19.915 2.542 1.967 3.319 2.445.486.404.194-.138.024-.097-.218-.365-1.806-3.263-1.926-3.32-.857-1.375-.227-.825c-.08-.339-.138-.624-.138-.972L8.384.177 8.935 0l1.328.177.56.486.824 1.887 1.337 2.972 2.073 4.04.607 1.199.324 1.11.121.339h.21v-.194l.17-2.276.315-2.795.307-3.596.106-1.012.501-1.214.995-.657.778.372.639.916-.088.591-.381 2.471-.745 3.87-.485 2.591h.282l.324-.324 1.311-1.74 2.203-2.754.972-1.093 1.133-1.207.728-.574h1.376l1.013 1.505-.454 1.555-1.416 1.797-1.175 1.522-1.685 2.268-1.051 1.814.097.144.25-.023 3.805-.81 2.056-.372 2.454-.421 1.11.518.12.527-.436 1.078-2.624.648-3.077.615-4.582 1.084-.057.041.065.08 2.065.195.883.047h2.162l4.025.3 1.052.696.63.851-.106.647-1.619.825-2.186-.518-5.1-1.214-1.75-.436h-.242v.145l1.458 1.425 2.671 2.412 3.346 3.11.17.769-.43.607-.453-.065-2.939-2.211-1.134-.996-2.568-2.162h-.17v.227l.591.866 3.125 4.697.162 1.441-.226.468-.81.283-.89-.162-1.829-2.568-1.888-2.891-1.522-2.592-.186.106-.898 9.677-.421.495-.972.371-.81-.615-.43-.996.43-1.967.518-2.568.422-2.041.38-2.535.226-.842-.015-.056-.185.023-1.912 2.624-2.906 3.928-2.3 2.462-.551.218-.954-.494.088-.883.533-.787 3.184-4.049 1.919-2.509 1.24-1.449-.009-.21h-.073l-8.455 5.49-1.505.194-.648-.607.08-.995.307-.324 2.542-1.749-.009.008z"
            fill="#d97757"
          />
        </svg>
      );
    case "codex":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M12 2.5a4.5 4.5 0 0 1 4.16 2.79 4.5 4.5 0 0 1 3.74 6.6 4.5 4.5 0 0 1-1.66 6.21 4.5 4.5 0 0 1-6.24 1.4 4.5 4.5 0 0 1-4.16-2.79 4.5 4.5 0 0 1-3.74-6.6 4.5 4.5 0 0 1 1.66-6.21A4.5 4.5 0 0 1 12 2.5Z"
            stroke="currentColor"
            strokeWidth="1.6"
          />
          <path
            d="M8.7 9.8 12 7.9l3.3 1.9v3.8L12 15.5l-3.3-1.9V9.8Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "cursor":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M12 2.5 20.5 7.25v9.5L12 21.5 3.5 16.75v-9.5Z M12 12l8.5-4.75 M12 12v9.5 M12 12 3.5 7.25"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "opencode":
      return (
        <svg {...props} viewBox="0 0 32 32" xmlns="http://www.w3.org/2000/svg">
          <path d="M3 32V0h26v32zM22 7H10v18h12z" fill="currentColor" />
          <path d="M10 13h12v12H10z" fill="currentColor" opacity={0.4} />
        </svg>
      );
    case "antigravity":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M5 19.5C7.6 13.4 9.7 5.5 12 5.5s4.4 7.9 7 14c-2.6-2.5-4.8-3.8-7-3.8s-4.4 1.3-7 3.8Z"
            fill="currentColor"
          />
        </svg>
      );
    case "pi":
      return (
        <svg {...props} viewBox="130 130 540 540" xmlns="http://www.w3.org/2000/svg">
          <path fill="#F09082" d="M165.29 165.29H517.36V400H400V282.65H165.29Z" />
          <path fill="#4D9ABF" d="M165.29 282.65H282.65V400H400V517.36H282.65V634.72H165.29Z" />
          <path fill="#F1BE58" d="M517.36 400H634.72V634.72H517.36Z" />
        </svg>
      );
    case "gemini":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M12 2.5c.9 5 3.6 8.6 9.5 9.5-5.9.9-8.6 4.5-9.5 9.5-.9-5-3.6-8.6-9.5-9.5 5.9-.9 8.6-4.5 9.5-9.5Z"
            fill="currentColor"
          />
        </svg>
      );
    case "vscode":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M17 3.5 7.5 12l9.5 8.5 3.5-1.7V5.2Z M17 3.5v17 M7.5 12 3.5 9 M7.5 12 3.5 15"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "windsurf":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M4 17c2.5-6 5.5-10 10-11-1.5 3.8-1.2 6.8 1.5 8.5 1.8 1.1 3.2 1.2 4.5.8-2.2 2.5-5.5 3.7-9.2 3.2-2.6-.3-4.8-1-6.8-1.5Z"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "qwen":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M12 2.5 20.23 7.25v9.5L12 21.5 3.77 16.75v-9.5Z M8.97 10.25h6.06L12 15.5Z M8.97 10.25 12 2.5 M15.03 10.25l5.2 6.5 M12 15.5l-8.23 1.25"
            stroke="currentColor"
            strokeWidth="1.45"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "zed":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M4 4h16v16H4Z M8 8.5h8l-8 7h8"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "kiro":
      return (
        <svg {...props} viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path
            d="M6.5 19V10a5.5 5.5 0 0 1 11 0v9l-2.75-2-2.75 2-2.75-2L6.5 19Z"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
          <circle cx="10" cy="10.5" r="1" fill="currentColor" />
          <circle cx="14" cy="10.5" r="1" fill="currentColor" />
        </svg>
      );
    default:
      return (
        <svg {...props} viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
          <circle cx="6" cy="12" r="1.6" />
          <circle cx="12" cy="12" r="1.6" />
          <circle cx="18" cy="12" r="1.6" />
        </svg>
      );
  }
}
