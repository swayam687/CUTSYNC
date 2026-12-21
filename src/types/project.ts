export type CutSensitivity = 'low' | 'medium' | 'high';

export type AppPhase = 'upload' | 'analyzing' | 'studio';

export interface VideoMetadata {
  name: string;
  size: number;
  type: string;
  duration: number;
  width: number;
  height: number;
  aspectRatioLabel: string;
  hasAudio: boolean;
}

export interface TimelineSlot {
  id: string;
  index: number;
  startTime: number;
  endTime: number;
  duration: number;
  sourceType: 'original' | 'video' | 'photo';
  replacementFile?: File;
  replacementUrl?: string;
  replacementName?: string;
  replacementDuration?: number;
  thumbnailUrl: string;
  cropMode: 'fill' | 'fit';
  panX: number; // -1 to 1
  panY: number; // -1 to 1
  zoom: number; // 1 to 3
  trimOffset: number; // start point inside replacement video
  shortClipMode?: 'freeze' | 'loop'; // behavior when replacement video is shorter than slot
  alignedToBeat: boolean;
}

export interface MediaAsset {
  id: string;
  name: string;
  kind: 'video' | 'photo' | 'audio';
  file: File;
  url: string;
  size: number;
  duration?: number;
  thumbnailUrl?: string;
}

export interface BeatAnalysis {
  bpm: number;
  beats: number[]; // timestamps in seconds
  confidence: number; // 0..1
  energyEnvelope: number[]; // normalized 0..1 samples across track
  source: 'reference' | 'custom' | 'none';
  audioName?: string;
}

export interface CutSampleCache {
  sampleRate: number;
  duration: number;
  chiSquares: number[];
  lumDeltas: number[];
  times: number[];
}

export interface ExportOptions {
  resolution: '720p' | '1080p';
  aspect: '9:16' | '16:9' | '1:1' | '4:5' | 'source';
  fps: 30 | 60;
  bitrateMbps: number; // 6 to 8 Mbps default
  includeAudio: boolean;
}

export interface SavedProjectRecord {
  id: string;
  name: string;
  updatedAt: number;
  metadata: VideoMetadata;
  sensitivity: CutSensitivity;
  customAudioBlobKey?: string;
  slots: Array<
    Omit<TimelineSlot, 'replacementFile' | 'replacementUrl' | 'thumbnailUrl'> & {
      thumbnailDataUrl?: string;
      replacementBlobKey?: string;
    }
  >;
  beats: BeatAnalysis;
}
