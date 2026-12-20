/**
 * The description of an extension's omnibox suggestion (chrome.omnibox, src/main/extensionOmnibox.ts):
 * text with Chrome's `<url>`, `<match>` and `<dim>`, which nest, and XML entities (`&amp;`, `&lt;`…).
 * Parsed as XML, as Chrome does, into runs of text for the omnibar to draw; never put into the DOM
 * as markup. Unknown tags keep their text and add no style.
 */
export interface DescriptionPart {
  text: string;
  url?: boolean;
  match?: boolean;
  dim?: boolean;
}

const STYLES = ['url', 'match', 'dim'] as const;

/** Text without markup, for a description that is not well-formed XML. */
function plainText(description: string): string {
  return description
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

const escapeXml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Runs of styled text. `typed`, when given, takes the place of every `%s`, as in the default
 * suggestion's description (setDefaultSuggestion).
 */
export function parseDescription(description: string, typed?: string): DescriptionPart[] {
  const source = typed === undefined ? description : description.split('%s').join(escapeXml(typed));
  const doc = new DOMParser().parseFromString(`<d>${source}</d>`, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return [{ text: plainText(source) }];

  const parts: DescriptionPart[] = [];
  const walk = (node: Node, style: Omit<DescriptionPart, 'text'>) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        const text = (child as CharacterData).data;
        if (text) parts.push({ text, ...style });
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const name = child.nodeName.toLowerCase();
        walk(child, (STYLES as readonly string[]).includes(name) ? { ...style, [name]: true } : style);
      }
    }
  };
  walk(doc.documentElement, {});
  return parts;
}

/** The description as one line of plain text (a tooltip). */
export const descriptionText = (parts: DescriptionPart[]) => parts.map((p) => p.text).join('');
