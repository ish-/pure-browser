/**
 * The colours a space can take (its right-click menu in the switcher's row, SpaceBar.tsx). A space
 * with one shows it on the title bar strip and the page border, in place of the colour settings
 * (windowControls.ts), and on its icon in the row. Mid tones: the strip picks dark or white text
 * on them by contrast.
 */
export const SPACE_COLORS: ReadonlyArray<{ name: string; hex: string }> = [
  { name: 'Red', hex: '#d9534f' },
  { name: 'Orange', hex: '#e0823d' },
  { name: 'Yellow', hex: '#d9b236' },
  { name: 'Green', hex: '#45a362' },
  { name: 'Teal', hex: '#2f9e9e' },
  { name: 'Blue', hex: '#3d7ede' },
  { name: 'Purple', hex: '#8a63d2' },
  { name: 'Pink', hex: '#d4589b' },
  { name: 'Grey', hex: '#7c828d' },
];

/** A colour as `#rrggbb` in lower case, or '' for none (anything else). */
export function cleanSpaceColor(color: unknown): string {
  const text = String(color ?? '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(text) ? text : '';
}
