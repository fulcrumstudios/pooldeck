import React from 'react';
import { Audio, Sequence, interpolate, staticFile, useCurrentFrame } from 'remotion';
import { CaptionBar } from './components/CaptionBar';
import { Beat1Hook } from './scenes/Beat1Hook';
import { Beat2PoolDeck } from './scenes/Beat2PoolDeck';
import { Beat3TaskRouter } from './scenes/Beat3TaskRouter';
import { Beat4SessionAwareness } from './scenes/Beat4SessionAwareness';
import { Beat5NextMovesCouncil } from './scenes/Beat5NextMovesCouncil';
import { Beat6MetaFlowReveal } from './scenes/Beat6MetaFlowReveal';
import { Beat7PhoneAndCta } from './scenes/Beat7PhoneAndCta';
import type { TimingConfig } from './types';

export const PoolDeckExplainer: React.FC<{ timing: TimingConfig }> = ({ timing }) => {
  const frame = useCurrentFrame();

  // Gentle background music envelope: duck softly under narration, swell gracefully on Beat 6 visual savor & outro
  const beat6 = timing.beats.find((b) => b.id === 'beat-6');
  const musicVolume = (f: number) => {
    const fadeIn = interpolate(f, [0, 30], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
    const fadeOut = interpolate(f, [timing.totalFrames - 45, timing.totalFrames], [1, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    let baseVol = 0.13;
    if (beat6) {
      const swellStart = beat6.startFrame + beat6.audioStartFrame + beat6.audioFrames - 6;
      const swellEnd = beat6.startFrame + beat6.durationFrames;
      if (f >= swellStart && f <= swellEnd && swellEnd > swellStart + 20) {
        baseVol = interpolate(
          f,
          [swellStart, swellStart + 18, swellEnd - 14, swellEnd],
          [0.13, 0.3, 0.3, 0.14],
          {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          }
        );
      }
    }
    return baseVol * fadeIn * fadeOut;
  };

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        background: '#070B14',
        fontFamily: "'Plus Jakarta Sans', 'Segoe UI', system-ui, -apple-system, sans-serif",
        position: 'relative',
      }}
    >
      {/* Subtle Background Instrumental Track */}
      {timing.hasMusic && timing.musicFile && (
        <Audio src={staticFile(timing.musicFile)} volume={musicVolume} loop />
      )}

      {/* 7 Sequenced Story Beats */}
      {timing.beats.map((beat) => (
        <Sequence key={beat.id} from={beat.startFrame} durationInFrames={beat.durationFrames}>
          {beat.id === 'beat-1' && <Beat1Hook durationFrames={beat.durationFrames} />}
          {beat.id === 'beat-2' && <Beat2PoolDeck durationFrames={beat.durationFrames} />}
          {beat.id === 'beat-3' && <Beat3TaskRouter durationFrames={beat.durationFrames} />}
          {beat.id === 'beat-4' && <Beat4SessionAwareness durationFrames={beat.durationFrames} />}
          {beat.id === 'beat-5' && <Beat5NextMovesCouncil durationFrames={beat.durationFrames} />}
          {beat.id === 'beat-6' && (
            <Beat6MetaFlowReveal
              durationFrames={beat.durationFrames}
              hasMetaVideo={timing.hasMetaVideo}
              metaVideoFile={timing.metaVideoFile}
            />
          )}
          {beat.id === 'beat-7' && <Beat7PhoneAndCta durationFrames={beat.durationFrames} />}

          {/* Per-Beat Narrator Audio synced cleanly inside its Sequence */}
          {beat.audioFile && (
            <Sequence from={beat.audioStartFrame}>
              <Audio src={staticFile(beat.audioFile)} volume={1} />
            </Sequence>
          )}

          {/* Crisp Frosted-Glass Captions */}
          <CaptionBar
            captions={beat.captions}
            audioStartFrame={beat.audioStartFrame}
            audioFrames={beat.audioFrames}
          />
        </Sequence>
      ))}

      {/* Subtle 3px Progress Bar at Very Top Edge */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          height: 3,
          width: `${Math.min(100, (frame / Math.max(1, timing.totalFrames)) * 100)}%`,
          background: 'linear-gradient(90deg, #3B82F6, #34D399, #F59E0B)',
          opacity: 0.75,
          zIndex: 60,
        }}
      />
    </div>
  );
};
