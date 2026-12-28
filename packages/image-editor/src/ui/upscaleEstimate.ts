import type { GenAiStage } from '../workers/genAiProtocol';

/** Ignore startup and first-tile compilation. A backend change starts a new sample. */
export function upscaleEstimate(t: (message: string) => string) {
  let first: { progress: number; now: number } | undefined;
  return (stage: GenAiStage, progress: number, now = performance.now()): string => {
    if (stage !== 'processing' || progress >= 1) { first = undefined; return ''; }
    if (!first || progress <= first.progress) { first = { progress, now }; return ''; }
    const seconds = Math.max(1, Math.round((now - first.now) * (1 - progress) / (progress - first.progress) / 1000));
    if (seconds < 60) return seconds === 1 ? t('about 1 second left') : t('about {n} seconds left').replace('{n}', String(seconds));
    const minutes = Math.round(seconds / 60);
    return minutes === 1 ? t('about 1 minute left') : t('about {n} minutes left').replace('{n}', String(minutes));
  };
}
