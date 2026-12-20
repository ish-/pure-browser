import { Dynamic } from 'solid-js/web';
import { File, FileAudio, FileImage, FileText, FileVideo, Globe } from 'lucide-solid';
import { fileKind, type FileKind } from '@/shared/address';

const ICONS: Record<FileKind, typeof Globe> = {
  video: FileVideo,
  audio: FileAudio,
  image: FileImage,
  text: FileText,
  file: File,
};

/** The icon of a page without one of its own: a local file's kind (src/shared/address.ts), or a globe. */
export function PageKindIcon(props: { url: string; size: number }) {
  const kind = () => fileKind(props.url);
  return <Dynamic component={kind() ? ICONS[kind()!] : Globe} size={props.size} />;
}
