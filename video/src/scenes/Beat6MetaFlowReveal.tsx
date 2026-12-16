import React from 'react';
import {
  Img,
  OffthreadVideo,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

interface Beat6MetaFlowRevealProps {
  durationFrames: number;
  hasMetaVideo: boolean;
  metaVideoFile: string | null;
}

export const Beat6MetaFlowReveal: React.FC<Beat6MetaFlowRevealProps> = ({
  durationFrames,
  hasMetaVideo,
  metaVideoFile,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // Soft luminous morph entrance
  const flashOpacity = interpolate(frame, [0, 6, 18], [0.85, 0.4, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const badgeSpring = spring({ frame: Math.max(0, frame - 20), fps, config: { damping: 16 } });

  // Graceful 3D parallax fallback only if real Google Flow MP4 is not supplied
  const tiltY = interpolate(frame, [0, durationFrames], [-11, 9]);
  const tiltX = interpolate(frame, [0, durationFrames], [8, 3]);
  const fallbackScale = interpolate(frame, [0, durationFrames], [0.94, 1.08]);

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        background:
          'radial-gradient(circle at 20% 25%, rgba(59,130,246,0.32), transparent 52%), radial-gradient(circle at 80% 70%, rgba(16,185,129,0.26), transparent 50%), radial-gradient(circle at 55% 20%, rgba(245,158,11,0.2), transparent 45%), #060A13',
      }}
    >
      {hasMetaVideo && metaVideoFile ? (
        <OffthreadVideo
          src={staticFile(metaVideoFile)}
          volume={0.14}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      ) : (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            perspective: 1400,
          }}
        >
          <div
            style={{
              width: 1520,
              height: 855,
              borderRadius: 28,
              overflow: 'hidden',
              border: '2px solid rgba(96, 165, 250, 0.45)',
              boxShadow:
                '0 50px 120px rgba(0,0,0,0.75), 0 0 80px rgba(52,211,153,0.28), 0 0 120px rgba(245,158,11,0.18)',
              transform: `rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(${fallbackScale})`,
            }}
          >
            <Img
              src={staticFile('ui/01-pool-deck.png')}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          </div>
        </div>
      )}

      {/* Subtle top-left meta label */}
      <div
        style={{
          position: 'absolute',
          top: 30,
          left: 36,
          opacity: badgeSpring,
          transform: `translateY(${interpolate(badgeSpring, [0, 1], [-12, 0])}px)`,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 10,
          padding: '10px 20px',
          borderRadius: 999,
          background: 'rgba(8, 12, 22, 0.8)',
          border: '1px solid rgba(251, 191, 36, 0.5)',
          boxShadow: '0 12px 34px rgba(0, 0, 0, 0.5)',
          backdropFilter: 'blur(10px)',
        }}
      >
        <span style={{ color: '#FBBF24', fontSize: 18 }}>✦</span>
        <span style={{ color: '#F8FAFC', fontSize: 17, fontWeight: 700 }}>
          {hasMetaVideo
            ? 'Generated live in Google Flow (Veo) from that exact decision'
            : 'PoolDeck · 3D Product Showcase'}
        </span>
      </div>

      {/* Luminous transition flash */}
      {flashOpacity > 0.01 && (
        <div
          style={{
            position: 'absolute',
            inset: 0,
            background:
              'radial-gradient(circle at center, rgba(147, 197, 253, 0.9), rgba(52, 211, 153, 0.45), transparent 80%)',
            opacity: flashOpacity,
            pointerEvents: 'none',
          }}
        />
      )}
    </div>
  );
};
