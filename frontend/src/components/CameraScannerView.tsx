import React, { useEffect, useRef, useState } from 'react';
import { Camera, X, ImagePlus, RotateCcw, AlertCircle, Crop } from 'lucide-react';
import {
  AutoCutResult,
  NormalizedRect,
  autoCutDocumentFile,
  captureAndAutoCutVideoFrame,
  detectDocumentFromCanvas,
} from '../utils/documentCrop';

interface CameraScannerViewProps {
  onCaptureResult: (result: AutoCutResult) => void;
  onFallbackUpload: () => void;
  onClose: () => void;
}

interface OverlayBoxPx {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const CameraScannerView: React.FC<CameraScannerViewProps> = ({
  onCaptureResult,
  onFallbackUpload,
  onClose,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const viewfinderRef = useRef<HTMLDivElement>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraState, setCameraState] = useState<'starting' | 'active' | 'error'>('starting');
  const [errorText, setErrorText] = useState<string>('');
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [autoCutEnabled, setAutoCutEnabled] = useState<boolean>(true);
  const [isCapturing, setIsCapturing] = useState<boolean>(false);
  const [liveDocDetected, setLiveDocDetected] = useState<boolean>(false);
  const [captureWarning, setCaptureWarning] = useState<string | null>(null);
  const [detectedRect, setDetectedRect] = useState<NormalizedRect | null>(null);
  const [overlayBox, setOverlayBox] = useState<OverlayBoxPx | null>(null);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    let cancelled = false;

    const startCamera = async () => {
      stopStream();
      setCameraState('starting');
      setErrorText('');

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraState('error');
        setErrorText('Live camera preview is not supported in this browser. Use device camera or upload instead.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }
        setCameraState('active');
      } catch {
        if (!cancelled) {
          setCameraState('error');
          setErrorText(
            'Camera permission was denied or unavailable. Tap "Open Device Camera" or upload a photo/PDF.'
          );
        }
      }
    };

    startCamera();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [facingMode]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        stopStream();
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // Live lightweight document presence & boundary detection inside viewfinder
  useEffect(() => {
    if (cameraState !== 'active') {
      setLiveDocDetected(false);
      setDetectedRect(null);
      setOverlayBox(null);
      return;
    }

    const probeCanvas = document.createElement('canvas');
    const interval = window.setInterval(() => {
      const video = videoRef.current;
      const container = viewfinderRef.current;
      if (!video || !container || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const scale = Math.min(1, 180 / Math.max(vw, vh));
      probeCanvas.width = Math.max(24, Math.round(vw * scale));
      probeCanvas.height = Math.max(24, Math.round(vh * scale));
      const pctx = probeCanvas.getContext('2d');
      if (!pctx) return;

      pctx.drawImage(video, 0, 0, probeCanvas.width, probeCanvas.height);
      const res = detectDocumentFromCanvas(probeCanvas);

      setLiveDocDetected(res.detected);
      if (res.detected) {
        setCaptureWarning(null);
      }

      if (!res.detected || !res.needsCrop || !autoCutEnabled) {
        setDetectedRect(null);
        setOverlayBox(null);
        return;
      }

      setDetectedRect(res.rect);

      // Map video-normalized box into object-cover viewport coordinates
      const cw = container.clientWidth;
      const ch = container.clientHeight;
      if (!cw || !ch) return;

      const coverScale = Math.max(cw / vw, ch / vh);
      const renderedW = vw * coverScale;
      const renderedH = vh * coverScale;
      const offsetX = (cw - renderedW) / 2;
      const offsetY = (ch - renderedH) / 2;

      const left = Math.max(8, offsetX + res.rect.x * renderedW);
      const top = Math.max(8, offsetY + res.rect.y * renderedH);
      const right = Math.min(cw - 8, offsetX + (res.rect.x + res.rect.width) * renderedW);
      const bottom = Math.min(ch - 8, offsetY + (res.rect.y + res.rect.height) * renderedH);

      if (right - left > 48 && bottom - top > 48) {
        setOverlayBox({
          left,
          top,
          width: right - left,
          height: bottom - top,
        });
      } else {
        setOverlayBox(null);
      }
    }, 280);

    return () => window.clearInterval(interval);
  }, [cameraState, autoCutEnabled]);

  const handleCapturePhoto = async () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0 || video.videoHeight === 0 || isCapturing) return;

    setCaptureWarning(null);
    setIsCapturing(true);
    try {
      const result = await captureAndAutoCutVideoFrame(video, autoCutEnabled);
      if (!result) return;

      if (!result.documentDetected) {
        setCaptureWarning('Please insert the document — no hospital bill or printed sheet detected.');
        return;
      }

      stopStream();
      onCaptureResult(result);
    } finally {
      setIsCapturing(false);
    }
  };

  const handleNativeCameraFile = async (file: File) => {
    setCaptureWarning(null);
    setIsCapturing(true);
    try {
      const result = await autoCutDocumentFile(file, {
        autoCrop: autoCutEnabled,
        autoResize: true,
      });

      if (!result.documentDetected) {
        setCaptureWarning('Please insert the document — no hospital bill or printed sheet detected in that photo.');
        return;
      }

      stopStream();
      onCaptureResult(result);
    } finally {
      setIsCapturing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Camera document scanner"
      className="fixed inset-0 z-[65] bg-black text-white flex flex-col justify-between"
    >
      {/* Hidden native Android/iOS camera capture input fallback */}
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) {
            void handleNativeCameraFile(file);
          }
          e.target.value = '';
        }}
        className="hidden"
      />

      {/* Top Android-style Camera Bar */}
      <div className="relative z-20 flex items-center justify-between gap-2 px-4 pt-4 pb-3 bg-gradient-to-b from-black/80 to-transparent">
        <button
          type="button"
          onClick={() => {
            stopStream();
            onClose();
          }}
          aria-label="Close camera"
          className="w-10 h-10 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center text-white active:scale-95 transition-transform cursor-pointer shrink-0"
        >
          <X className="w-5 h-5" />
        </button>

        <div
          className={`px-3 py-1.5 rounded-full backdrop-blur-md border text-[11px] font-medium transition-colors truncate ${
            captureWarning
              ? 'bg-amber-950/90 border-amber-400/70 text-amber-200'
              : liveDocDetected
              ? 'bg-emerald-950/80 border-emerald-400/60 text-emerald-200'
              : 'bg-black/65 border-amber-300/40 text-amber-100'
          }`}
        >
          {isCapturing
            ? 'Validating & resizing document...'
            : captureWarning
            ? 'Please insert the document'
            : liveDocDetected
            ? detectedRect && autoCutEnabled
              ? 'Document detected • Auto-Cut & Resize ready'
              : 'Document detected • Ready to scan'
            : 'Please insert the document'}
        </div>

        <button
          type="button"
          onClick={() => setAutoCutEnabled((prev) => !prev)}
          aria-pressed={autoCutEnabled}
          aria-label="Toggle automatic document cropping"
          className={`px-2.5 h-9 rounded-full backdrop-blur-md border flex items-center gap-1.5 text-[11px] font-semibold active:scale-95 transition-all cursor-pointer shrink-0 ${
            autoCutEnabled
              ? 'bg-emerald-600/90 border-emerald-300/60 text-white'
              : 'bg-white/15 border-white/20 text-slate-300'
          }`}
        >
          <Crop className="w-3.5 h-3.5" />
          <span>{autoCutEnabled ? 'Auto' : 'Full'}</span>
        </button>
      </div>

      {/* Live Camera Viewfinder + Detected Document Overlay */}
      <div
        ref={viewfinderRef}
        className="relative flex-1 flex items-center justify-center overflow-hidden bg-black"
      >
        <video
          ref={videoRef}
          playsInline
          muted
          autoPlay
          className={`w-full h-full object-cover ${
            cameraState === 'active' ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {cameraState === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-xs text-slate-300">
            <div className="w-7 h-7 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
            <span>Opening camera...</span>
          </div>
        )}

        {cameraState === 'error' && (
          <div className="absolute inset-x-5 max-w-sm mx-auto bg-slate-900/95 border border-white/15 rounded-2xl p-5 text-center space-y-4">
            <AlertCircle className="w-8 h-8 text-amber-400 mx-auto" />
            <p className="text-xs text-slate-200 leading-relaxed">{errorText}</p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => nativeCameraInputRef.current?.click()}
                className="w-full py-2.5 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
              >
                <Camera className="w-4 h-4" />
                <span>Open Device Camera</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  stopStream();
                  onFallbackUpload();
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold cursor-pointer"
              >
                Upload Photo / PDF Instead
              </button>
            </div>
          </div>
        )}

        {/* Live Detected Document Boundary Box OR Static Frame Guides */}
        {cameraState === 'active' && (
          overlayBox && autoCutEnabled ? (
            <div
              aria-hidden="true"
              style={{
                left: `${overlayBox.left}px`,
                top: `${overlayBox.top}px`,
                width: `${overlayBox.width}px`,
                height: `${overlayBox.height}px`,
              }}
              className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/10 rounded-xl shadow-[0_0_0_9999px_rgba(0,0,0,0.28)] transition-all duration-200 ease-out"
            >
              <span className="absolute -top-0.5 -left-0.5 w-5 h-5 border-t-[3px] border-l-[3px] border-white rounded-tl-lg" />
              <span className="absolute -top-0.5 -right-0.5 w-5 h-5 border-t-[3px] border-r-[3px] border-white rounded-tr-lg" />
              <span className="absolute -bottom-0.5 -left-0.5 w-5 h-5 border-b-[3px] border-l-[3px] border-white rounded-bl-lg" />
              <span className="absolute -bottom-0.5 -right-0.5 w-5 h-5 border-b-[3px] border-r-[3px] border-white rounded-br-lg" />
            </div>
          ) : (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-6 sm:inset-12 max-w-md mx-auto my-auto aspect-[3/4] max-h-[68vh]"
            >
              <span className="absolute top-0 left-0 w-8 h-8 border-t-[3px] border-l-[3px] border-emerald-400 rounded-tl-xl" />
              <span className="absolute top-0 right-0 w-8 h-8 border-t-[3px] border-r-[3px] border-emerald-400 rounded-tr-xl" />
              <span className="absolute bottom-0 left-0 w-8 h-8 border-b-[3px] border-l-[3px] border-emerald-400 rounded-bl-xl" />
              <span className="absolute bottom-0 right-0 w-8 h-8 border-b-[3px] border-r-[3px] border-emerald-400 rounded-br-xl" />
            </div>
          )
        )}

        {/* Live Document Prompt Banner Inside Viewfinder */}
        {captureWarning && (
          <div
            role="alert"
            className="absolute bottom-4 inset-x-4 max-w-sm mx-auto z-30 bg-amber-950/95 border border-amber-400/60 text-amber-100 rounded-2xl px-4 py-3 text-center shadow-lg flex items-center justify-center gap-2 text-xs font-semibold"
          >
            <AlertCircle className="w-4 h-4 text-amber-300 shrink-0" />
            <span>{captureWarning}</span>
          </div>
        )}

        {!captureWarning && cameraState === 'active' && !liveDocDetected && (
          <div className="pointer-events-none absolute bottom-4 inset-x-4 max-w-xs mx-auto z-20 bg-black/70 backdrop-blur-md border border-white/15 text-slate-100 rounded-full px-3.5 py-1.5 text-center text-[11px] font-medium">
            Please insert the document clearly inside the frame
          </div>
        )}
      </div>

      {/* Bottom Android-style Capture Controls */}
      <div className="relative z-20 px-6 pt-4 pb-8 bg-gradient-to-t from-black/85 via-black/60 to-transparent flex items-center justify-between max-w-md mx-auto w-full">
        {/* Upload / Gallery shortcut */}
        <button
          type="button"
          onClick={() => {
            stopStream();
            onFallbackUpload();
          }}
          className="flex flex-col items-center gap-1 text-slate-200 hover:text-white active:scale-95 transition-transform cursor-pointer w-16"
        >
          <span className="w-11 h-11 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center">
            <ImagePlus className="w-5 h-5" />
          </span>
          <span className="text-[10px] font-medium">Upload</span>
        </button>

        {/* Big Android Camera Shutter Button */}
        <button
          type="button"
          disabled={isCapturing}
          onClick={
            cameraState === 'active'
              ? () => void handleCapturePhoto()
              : () => nativeCameraInputRef.current?.click()
          }
          aria-label="Capture bill photo"
          className="w-18 h-18 rounded-full border-4 border-white p-1 flex items-center justify-center active:scale-90 transition-transform cursor-pointer shadow-[0_0_24px_rgba(16,185,129,0.45)] disabled:opacity-60"
        >
          <span className="w-full h-full rounded-full bg-emerald-500 hover:bg-emerald-400 flex items-center justify-center transition-colors">
            <Camera className="w-6 h-6 text-white" />
          </span>
        </button>

        {/* Flip Camera button */}
        <button
          type="button"
          onClick={() =>
            setFacingMode((prev) => (prev === 'environment' ? 'user' : 'environment'))
          }
          className="flex flex-col items-center gap-1 text-slate-200 hover:text-white active:scale-95 transition-transform cursor-pointer w-16"
        >
          <span className="w-11 h-11 rounded-full bg-white/15 backdrop-blur-md flex items-center justify-center">
            <RotateCcw className="w-5 h-5" />
          </span>
          <span className="text-[10px] font-medium">Flip</span>
        </button>
      </div>
    </div>
  );
};
