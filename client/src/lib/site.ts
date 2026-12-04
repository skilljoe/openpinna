// Site-wide constants: one place for contact addresses and brand asset paths.
export const SITE_URL = "https://openpinna.ca";
export const CONTACT_EMAIL = "hello@openpinna.ca";
export const SUPPORT_EMAIL = "support@openpinna.ca";
export const PRIVACY_EMAIL = "privacy@openpinna.ca";
export const SECURITY_EMAIL = "security@openpinna.ca";
export const FILM_URL = "https://vimeo.com/946742789";
export const FILM_EMBED_URL = "https://player.vimeo.com/video/946742789?dnt=1";
export const LINKEDIN_URL = "https://www.linkedin.com/company/openpinna";

// Brand and photography files, served from client/public/brand/.
// They replace the former /manus-storage/ paths, which only exist on Manus hosting.
export const ASSETS = {
  logo: "/brand/openpinna-logo.png",
  hero: "/brand/openpinna-hero.webp",
  community: "/brand/openpinna-community.webp",
  evidence: "/brand/openpinna-evidence.webp",
} as const;
