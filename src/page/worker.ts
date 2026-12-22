import { review, type SourceFile } from '../engine/attack.js';

self.onmessage = ({ data }: MessageEvent<{ id: number; files: SourceFile[] }>) => {
  self.postMessage({ id: data.id, report: review(data.files) });
};
