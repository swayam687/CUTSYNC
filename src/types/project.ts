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
  sourceUrl?: string;
}

export type SlotTransitionIn = 'none' | 'fade-black' | 'flash-white' | 'zoom-in';
export type SlotTransitionOut = 'none' | 'fade-black' | 'flash-white';
export type SlotFilterPreset = 'none' | 'moody' | 'warm' | 'bw' | 'contrast' | 'vintage';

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
  sourceStartTime?: number; // original reference video start time after ripple delete
  shortClipMode?: 'freeze' | 'loop'; // behavior when replacement video is shorter than slot
  transitionIn?: SlotTransitionIn;
  transitionOut?: SlotTransitionOut;
  transitionDuration?: number; // seconds (0.15 - 0.8), default 0.35
  filterPreset?: SlotFilterPreset;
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

export type ExportQualityPreset = 'studio-master' | 'instagram-best' | 'balanced' | 'mobile-fast';

export interface ExportOptions {
  qualityPreset: ExportQualityPreset;
  resolution: '720p' | '1080p';
  aspect: '9:16' | '16:9' | '1:1' | '4:5' | 'source';
  fps: 30 | 60;
  bitrateMbps: number; // 14 Mbps default for 1080p 30fps, 18 Mbps for 1080p 60fps, 8 Mbps for 720p
  includeAudio: boolean;
}

export type CaptionFontPreset = 'handwritten' | 'bold' | 'clean' | 'serif' | 'mono';
export type CaptionBgStyle = 'none' | 'pill' | 'shadow';
export type CaptionAnimation = 'none' | 'word-reveal' | 'pop';

export interface CaptionItem {
  id: string;
  text: string;
  startTime: number;
  endTime: number;
  fontPreset: CaptionFontPreset;
  color: string; // default '#FFFFFF'
  bgStyle: CaptionBgStyle; // 'none' or soft drop shadow for handwritten
  fontSize: number; // relative to 1080p canvas width (e.g. 56–110px)
  x: number; // 0 to 1 (0.5 = center)
  y: number; // 0 to 1 (0.5 = center)
  rotation: number; // -15 to 15 degrees
  animation: CaptionAnimation;
  visible?: boolean; // default true
  onlyOnReplaced?: boolean; // hide over kept original reference clips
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
  captions?: CaptionItem[];
  beats: BeatAnalysis;
}
