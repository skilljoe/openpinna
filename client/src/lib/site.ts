// Site-wide constants: one place for contact addresses and brand asset paths.
export const SITE_URL = "https://openpinna.com";
export const CONTACT_EMAIL = "hello@openpinna.com";
export const SUPPORT_EMAIL = "support@openpinna.com";
export const PRIVACY_EMAIL = "privacy@openpinna.com";
export const SECURITY_EMAIL = "security@openpinna.com";
export const FILM_URL = "https://vimeo.com/946742789";
export const FILM_EMBED_URL = "https://player.vimeo.com/video/946742789?dnt=1";
export const LINKEDIN_URL = "https://www.linkedin.com/company/openpinna";

// Brand and photography files, served from client/public/brand/.
// They replace the former /manus-storage/ paths, which only exist on Manus hosting.
export const ASSETS = {
  logo: "/brand/openpinna-logo.png",
  hero: "/brand/openpinna-hero.jpg",
  community: "/brand/openpinna-community.jpg",
  evidence: "/brand/openpinna-evidence.jpg",
  northAmerica: "/brand/north-america-outline.svg",
} as const;
