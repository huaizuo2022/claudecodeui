type AntigravityLogoProps = {
  className?: string;
};

/** Rendered by the shared LLMProviderLogo when the provider is Antigravity. */
const AntigravityLogo = ({ className = 'w-5 h-5' }: AntigravityLogoProps) => (
  <svg
    viewBox="0 0 24 24"
    role="img"
    aria-label="Antigravity"
    className={className}
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <rect x="2.5" y="2.5" width="19" height="19" rx="5" className="fill-emerald-600 dark:fill-emerald-500" />
    <path
      d="M12 6.5 17 17.2h-2.5l-1-2.3h-3l-1 2.3H7L12 6.5Zm0 4.3-0.9 2.2h1.8L12 10.8Z"
      className="fill-white"
    />
  </svg>
);

export default AntigravityLogo;
