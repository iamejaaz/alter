import { IS_MAC } from "./store";

export const speechRate = 16000;
export const dictationKeys = IS_MAC ? "⇧⌘D" : "Ctrl+Shift+D";
export const dictationWords = (text = "") =>
  [...new Set(text.split(/[,\n]/).map((word) => word.trim()).filter(Boolean))].slice(0, 100);

export class DictationAudio {
  private bytes = new Uint8Array(44 + 120 * speechRate * 2);
  private view = new DataView(this.bytes.buffer);
  private offset = 44;

  add(samples: Float32Array) {
    for (const sample of samples) {
      this.view.setInt16(this.offset, Math.max(-32768, Math.min(32767, sample * 32768)), true);
      this.offset += 2;
      if (this.offset === this.bytes.length) return true;
    }
    return false;
  }

  wav() {
    if (this.offset === 44) throw new Error("No microphone audio. Check your input device.");
    const encoder = new TextEncoder();
    this.bytes.set(encoder.encode("RIFF"), 0);
    this.view.setUint32(4, this.offset - 8, true);
    this.bytes.set(encoder.encode("WAVEfmt "), 8);
    this.view.setUint32(16, 16, true);
    this.view.setUint16(20, 1, true);
    this.view.setUint16(22, 1, true);
    this.view.setUint32(24, speechRate, true);
    this.view.setUint32(28, speechRate * 2, true);
    this.view.setUint16(32, 2, true);
    this.view.setUint16(34, 16, true);
    this.bytes.set(encoder.encode("data"), 36);
    this.view.setUint32(40, this.offset - 44, true);
    return this.bytes.slice(0, this.offset);
  }
}
