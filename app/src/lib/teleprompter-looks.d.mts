export interface Gaze { text: string; image: string }
export function gazes(text: string): Gaze[];
export function withImage(text: string, index: number, image: string): string;
export function imageFor(text: string, index: number, target: Gaze, image: string): string | null;
