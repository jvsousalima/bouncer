import { review, type SourceFile } from '../engine/attack.js';
import { speak, type Language } from '../language.js';

self.onmessage = ({ data }: MessageEvent<{ id: number; files: SourceFile[]; language: Language }>) => {
  speak(data.language);
  self.postMessage({ id: data.id, report: review(data.files) });
};
