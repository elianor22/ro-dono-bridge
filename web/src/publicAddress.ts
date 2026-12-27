/** Donation platforms and live games can only reach the app through HTTPS, never through localhost. */
export const isPublic = window.location.protocol === 'https:';
