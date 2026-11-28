import { extractText } from "unpdf";

/** Plain text of every page, joined with newlines. Throws on unreadable PDFs. */
export async function parsePdf(bytes: Uint8Array): Promise<string> {
  // pdf.js may detach the buffer it's given; hand it a copy.
  const { text } = await extractText(new Uint8Array(bytes), { mergePages: true });
  return text.replace(/\r\n?/g, "\n");
}
