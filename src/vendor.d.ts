declare module "simple-audio-recorder" {
  export default class AudioRecorder {
    static preload(url: string): void;
    constructor(options: object);
    start(): Promise<void>;
    stop(): Promise<void>;
    pause(): void;
    resume(): void;
    time: number;
    sourceNode: MediaStreamAudioSourceNode;
    audioContext: AudioContext;
    stream: MediaStream;
    ondataavailable: (data: Uint8Array<ArrayBuffer>) => void;
  }
}
