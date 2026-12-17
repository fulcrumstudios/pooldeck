import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

const POOL_PILLS = [
  { label: 'Antigravity · Gemini', meta: '5h + weekly', color: '#34D399', x: -535, y: -255, delay: 4 },
  { label: 'Antigravity · Claude & GPT', meta: 'Separate pool', color: '#A78BFA', x: 515, y: -265, delay: 8 },
  { label: 'Google Flow', meta: 'Up to 25K cr/mo', color: '#FBBF24', x: -735, y: -45, delay: 12 },
  { label: 'Google Colab GPU', meta: 'Up to 2K CU/mo', color: '#38BDF8', x: 725, y: -40, delay: 16 },
  { label: 'AI Studio Cloud Credits', meta: '$10–$100/mo FIFO', color: '#10B981', x: -520, y: 195, delay: 20 },
  { label: 'NotebookLM', meta: 'Audio & Video', color: '#818CF8', x: 515, y: 195, delay: 24 },
  { label: 'Gemini App & Deep Research', meta: '5h rolling', color: '#3B82F6', x: -255, y: -335, delay: 28 },
  { label: 'Gemini CLI', meta: 'Daily UTC', color: '#22D3EE', x: 255, y: -335, delay: 32 },
  { label: 'Google One Storage', meta: '2–30 TB shared', color: '#C084FC', x: -265, y: 292, delay: 36 },
  { label: 'Top-Up AI Credits', meta: 'Overflow', color: '#F59E0B', x: 255, y: 292, delay: 40 },
  { label: 'Workspace & Perks', meta: 'Family sharing', color: '#FB7185', x: 0, y: 350, delay: 44 },
];

export const Beat1Hook: React.FC<{ durationFrames: number }> = ({ durationFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const collapseStart = Math.max(durationFrames - 42, 120);
  const collapseProgress = spring({
    frame: Math.max(0, frame - collapseStart),
    fps,
    config: { damping: 16, stiffness: 90 },
  });

  const headlineOpacity = interpolate(frame, [0, 18, collapseStart - 8, collapseStart + 8], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const deckRevealOpacity = interpolate(collapseProgress, [0.25, 0.95], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const deckRevealScale = interpolate(collapseProgress, [0.2, 1], [0.88, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  return (
    <div
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: 'hidden',
        background:
          'radial-gradient(circle at 25% 20%, rgba(59,130,246,0.22), transparent 48%), radial-gradient(circle at 80% 75%, rgba(16,185,129,0.16), transparent 48%), #070B14',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      {/* Floating pills representing Google AI Pro & Ultra separate usage pools */}
      {POOL_PILLS.map((pill, idx) => {
        const enter = spring({
          frame: Math.max(0, frame - pill.delay),
          fps,
          config: { damping: 14, stiffness: 110 },
        });
        const floatX = Math.sin((frame + idx * 17) * 0.045) * 10;
        const floatY = Math.cos((frame + idx * 23) * 0.04) * 8;
        const x = interpolate(collapseProgress, [0, 1], [pill.x + floatX, 0]);
        const y = interpolate(collapseProgress, [0, 1], [pill.y + floatY, 0]);
        const pillOpacity =
          enter *
          interpolate(collapseProgress, [0, 0.65], [1, 0], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
        const scale =
          interpolate(enter, [0, 1], [0.7, 1]) * interpolate(collapseProgress, [0, 1], [1, 0.45]);

        return (
          <div
            key={pill.label}
            style={{
              position: 'absolute',
              left: '50%',
              top: '50%',
              transform: `translate(-50%, -50%) translate(${x}px, ${y}px) scale(${scale})`,
              opacity: pillOpacity,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '12px 18px',
              borderRadius: 18,
              background: 'rgba(15, 23, 42, 0.86)',
              border: `1px solid ${pill.color}55`,
              boxShadow: `0 12px 32px rgba(0,0,0,0.45), 0 0 22px ${pill.color}1F`,
              whiteSpace: 'nowrap',
            }}
          >
            <div
              style={{
                width: 10,
                height: 10,
                borderRadius: '50%',
                background: pill.color,
                boxShadow: `0 0 12px ${pill.color}`,
              }}
            />
            <span style={{ color: '#F8FAFC', fontSize: 20, fontWeight: 700 }}>{pill.label}</span>
            <span
              style={{
                color: '#94A3B8',
                fontSize: 15,
                fontFamily: "'JetBrains Mono', monospace",
                background: 'rgba(30,41,59,0.85)',
                padding: '3px 9px',
                borderRadius: 8,
              }}
            >
              {pill.meta}
            </span>
          </div>
        );
      })}

      {/* Center Minimal Headline */}
      <div
        style={{
          position: 'relative',
          zIndex: 10,
          textAlign: 'center',
          opacity: headlineOpacity,
          transform: `scale(${interpolate(collapseProgress, [0, 1], [1, 0.9])})`,
          padding: '28px 46px',
          borderRadius: 28,
          background: 'rgba(7, 11, 20, 0.78)',
          border: '1px solid rgba(148, 163, 184, 0.18)',
          boxShadow: '0 24px 70px rgba(0, 0, 0, 0.6)',
        }}
      >
        <div
          style={{
            fontSize: 19,
            fontWeight: 700,
            letterSpacing: '0.16em',
            textTransform: 'uppercase',
            color: '#60A5FA',
            marginBottom: 12,
          }}
        >
          Google AI Pro &amp; Ultra
        </div>
        <div
          style={{
            fontSize: 60,
            fontWeight: 800,
            letterSpacing: '-0.03em',
            color: '#FFFFFF',
            lineHeight: 1.08,
          }}
        >
          1 plan.{' '}
          <span
            style={{
              background: 'linear-gradient(90deg, #60A5FA 0%, #34D399 52%, #FBBF24 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
          >
            12+ usage pools.
          </span>
        </div>
        <div style={{ fontSize: 24, color: '#94A3B8', marginTop: 14, fontWeight: 500 }}>
          Flow, Colab GPUs, NotebookLM, AI Studio &amp; more — all on different timers.
        </div>
      </div>

      {/* Smooth snap into the real PoolDeck overview at the end of Beat 1 */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          opacity: deckRevealOpacity,
          transform: `scale(${deckRevealScale})`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Img
          src={staticFile('ui/01-pool-deck.png')}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      </div>
    </div>
  );
};
