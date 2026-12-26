/**
 * Shared frame state derivation from ScriptFrame timeline.
 * Used by both Remotion preview (StepScene.tsx) and Canvas export (export-branded-video.ts).
 */

import { mousePointer } from '../../../utils';
import type { ScriptFrame } from './frame-calculator';

export interface CameraState {
  left: number;
  top: number;
  width: number;
  pointerLeft: number;
  pointerTop: number;
}

export interface InsightOverlay {
  highlightElement?: ScriptFrame['highlightElement'];
  searchArea?: ScriptFrame['searchArea'];
  alpha: number;
}

export interface FrameState {
  img: string;
  imageWidth: number;
  imageHeight: number;
  prevImg: string | null;
  camera: CameraState;
  prevCamera: CameraState;
  insights: InsightOverlay[];
  spinning: boolean;
  spinningElapsedMs: number;
  currentPointerImg: string;
  pointerVisible: boolean;
  title: string;
  subTitle: string;
  taskId: string | undefined;
  frameInScript: number;
  scriptIndex: number;
  imageChanged: boolean;
  pointerMoved: boolean;
  rawProgress: number;
}

/** Mutable accumulator used during frame state derivation */
interface Acc {
  img: string;
  imgW: number;
  imgH: number;
  camera: CameraState;
  prevCamera: CameraState;
  prevImg: string | null;
  insights: InsightOverlay[];
  spinning: boolean;
  spinnerStart?: number;
  pointerImg: string;
  pointerVisible: boolean;
  title: string;
  subTitle: string;
  taskId: string | undefined;
  frameInScript: number;
  scriptIndex: number;
  imageChanged: boolean;
  pointerMoved: boolean;
  rawProgress: number;
}

function createDefaultCameraState(
  imageWidth: number,
  imageHeight: number,
): CameraState {
  return {
    left: 0,
    top: 0,
    width: imageWidth,
    pointerLeft: Math.round(imageWidth / 2),
    pointerTop: Math.round(imageHeight / 2),
  };
}

// ── Per-type handlers ──

function updateImage(
  acc: Acc,
  sf: ScriptFrame,
  baseW: number,
  baseH: number,
): void {
  if (!sf.img) return;
  if (acc.img && sf.img !== acc.img) {
    acc.prevImg = acc.img;
    acc.imageChanged = true;
  }
  const nextImgW = sf.imageWidth || baseW;
  const nextImgH = sf.imageHeight || baseH;
  const dimensionsChanged = acc.imgW !== nextImgW || acc.imgH !== nextImgH;

  acc.img = sf.img;
  acc.imgW = nextImgW;
  acc.imgH = nextImgH;

  if (dimensionsChanged) {
    const resetCamera = createDefaultCameraState(nextImgW, nextImgH);
    acc.camera = { ...resetCamera };
    acc.prevCamera = { ...resetCamera };
    acc.pointerMoved = false;
  }
}

function checkPointerMoved(prev: CameraState, cur: CameraState): boolean {
  return (
    Math.abs(prev.pointerLeft - cur.pointerLeft) > 1 ||
    Math.abs(prev.pointerTop - cur.pointerTop) > 1
  );
}

export function shouldRenderCursor(
  pointerVisible: boolean,
  camera: CameraState,
  prevCamera: CameraState,
  imageWidth: number,
  imageHeight: number,
): boolean {
  const centerX = Math.round(imageWidth / 2);
  const centerY = Math.round(imageHeight / 2);
  return (
    pointerVisible ||
    Math.abs(camera.pointerLeft - centerX) > 1 ||
    Math.abs(camera.pointerTop - centerY) > 1 ||
    Math.abs(prevCamera.pointerLeft - centerX) > 1 ||
    Math.abs(prevCamera.pointerTop - centerY) > 1
  );
}

function handleImg(
  acc: Acc,
  sf: ScriptFrame,
  frame: number,
  baseW: number,
  baseH: number,
): void {
  updateImage(acc, sf, baseW, baseH);
  const sfEnd = sf.startFrame + sf.durationInFrames;
  if (sf.cameraTarget) {
    acc.prevCamera = { ...acc.camera };
    acc.camera = { ...sf.cameraTarget };
    acc.pointerMoved = checkPointerMoved(acc.prevCamera, acc.camera);
  } else if (frame >= sfEnd) {
    acc.pointerMoved = false;
    acc.imageChanged = false;
  }
  acc.spinning = false;
}

function handleInsight(
  acc: Acc,
  sf: ScriptFrame,
  frame: number,
  baseW: number,
  baseH: number,
): void {
  updateImage(acc, sf, baseW, baseH);

  const alreadyAdded = acc.insights.some(
    (ai) =>
      ai.highlightElement === sf.highlightElement &&
      ai.searchArea === sf.searchArea,
  );
  if (!alreadyAdded) {
    acc.insights.push({
      highlightElement: sf.highlightElement,
      searchArea: sf.searchArea,
      alpha: 1,
    });
  }

  if (sf.cameraTarget && sf.insightPhaseFrames !== undefined) {
    const cameraStartFrame = sf.startFrame + sf.insightPhaseFrames;
    if (frame >= cameraStartFrame) {
      acc.prevCamera = { ...acc.camera };
      acc.camera = { ...sf.cameraTarget };
      const cameraFrameIn = frame - cameraStartFrame;
      const cameraDur = sf.cameraPhaseFrames || 1;
      acc.rawProgress = Math.min(cameraFrameIn / cameraDur, 1);
      acc.pointerMoved = checkPointerMoved(acc.prevCamera, acc.camera);
    }
  }
  acc.spinning = false;
}

function handleClearInsight(acc: Acc, sf: ScriptFrame, frame: number): void {
  const sfEnd = sf.startFrame + sf.durationInFrames;
  const alpha = 1 - acc.rawProgress;
  acc.insights = acc.insights.map((ai) => ({ ...ai, alpha }));
  if (frame >= sfEnd) {
    acc.insights = [];
  }
  acc.spinning = false;
}

// A reader owns one checkpoint, just before the active script. The camera
// and overlays can be modified by the caller without touching this checkpoint.
export interface PlaybackCursor {
  checkpoint?: { index: number; state: Acc };
}

function copyState(acc: Acc): Acc {
  return {
    ...acc,
    camera: { ...acc.camera },
    prevCamera: { ...acc.prevCamera },
    insights: acc.insights.map((overlay) => ({ ...overlay })),
  };
}

export function deriveFrameState(
  scriptFrames: ScriptFrame[],
  frame: number,
  baseW: number,
  baseH: number,
  fps: number,
  cursor?: PlaybackCursor,
): FrameState {
  const defaultCamera = createDefaultCameraState(baseW, baseH);

  const checkpoint = cursor?.checkpoint;
  const resume =
    checkpoint && frame >= scriptFrames[checkpoint.index].startFrame
      ? checkpoint
      : undefined;
  const acc: Acc = resume
    ? copyState(resume.state)
    : {
        img: '',
        imgW: baseW,
        imgH: baseH,
        camera: { ...defaultCamera },
        prevCamera: { ...defaultCamera },
        prevImg: null,
        insights: [],
        spinning: false,
        pointerImg: mousePointer,
        pointerVisible: false,
        title: '',
        subTitle: '',
        taskId: undefined,
        frameInScript: 0,
        scriptIndex: 0,
        imageChanged: false,
        pointerMoved: false,
        rawProgress: 0,
      };

  for (let i = resume?.index ?? 0; i < scriptFrames.length; i++) {
    const sf = scriptFrames[i];
    const sfEnd = sf.startFrame + sf.durationInFrames;

    if (sf.durationInFrames === 0) {
      if (sf.startFrame <= frame) {
        if (sf.type === 'pointer' && sf.pointerImg) {
          acc.pointerImg = sf.pointerImg;
          acc.pointerVisible = true;
        }
        acc.title = sf.title || acc.title;
        acc.subTitle = sf.subTitle || acc.subTitle;
        acc.taskId = sf.taskId ?? acc.taskId;
        acc.scriptIndex = i;
      }
      continue;
    }

    if (frame < sf.startFrame) break;

    // calculateFrameMap produces consecutive scripts. A backward seek before
    // this script restarts from the beginning, then saves a new checkpoint.
    if (cursor && frame < sfEnd && i !== resume?.index) {
      cursor.checkpoint = { index: i, state: copyState(acc) };
    }

    acc.title = sf.title || acc.title;
    acc.subTitle = sf.subTitle || acc.subTitle;
    acc.taskId = sf.taskId ?? acc.taskId;
    acc.scriptIndex = i;
    acc.frameInScript = frame - sf.startFrame;
    acc.rawProgress = Math.min(acc.frameInScript / sf.durationInFrames, 1);

    switch (sf.type) {
      case 'img':
        handleImg(acc, sf, frame, baseW, baseH);
        break;
      case 'insight':
        handleInsight(acc, sf, frame, baseW, baseH);
        break;
      case 'clear-insight':
        handleClearInsight(acc, sf, frame);
        break;
      case 'spinning-pointer':
        acc.spinning = true;
        acc.spinnerStart = sf.startFrame;
        break;
      case 'sleep':
        acc.spinning = false;
        break;
    }

    if (frame >= sfEnd) {
      if (sf.type !== 'clear-insight') acc.imageChanged = false;
      acc.pointerMoved = false;
      acc.rawProgress = 1;
      if (sf.cameraTarget) {
        acc.prevCamera = { ...acc.camera };
      }
    }
  }

  if (!acc.img) {
    const firstImgScript = scriptFrames.find(
      (sf) => sf.type === 'img' && sf.img,
    );
    if (firstImgScript) {
      acc.img = firstImgScript.img!;
      acc.imgW = firstImgScript.imageWidth || baseW;
      acc.imgH = firstImgScript.imageHeight || baseH;
    }
  }

  return {
    img: acc.img,
    imageWidth: acc.imgW,
    imageHeight: acc.imgH,
    prevImg: acc.imageChanged ? acc.prevImg : null,
    camera: acc.camera,
    prevCamera: acc.prevCamera,
    insights: acc.insights,
    spinning: acc.spinning,
    spinningElapsedMs:
      acc.spinnerStart === undefined
        ? 0
        : ((frame - acc.spinnerStart) / fps) * 1000,
    currentPointerImg: acc.pointerImg,
    pointerVisible: acc.pointerVisible,
    title: acc.title,
    subTitle: acc.subTitle,
    taskId: acc.taskId,
    frameInScript: acc.frameInScript,
    scriptIndex: acc.scriptIndex,
    imageChanged: acc.imageChanged,
    pointerMoved: acc.pointerMoved,
    rawProgress: acc.rawProgress,
  };
}
