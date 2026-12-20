import { addressText } from '@/shared/address';

/**
 * A page's address as the overlay and browser:// pages show and search it: a local file as its
 * path, `~` for the home folder (addressText), with the home folder from main.
 */
export const pageAddress = (url: string): string => addressText(url, window.browserAPI?.homeDir?.());
