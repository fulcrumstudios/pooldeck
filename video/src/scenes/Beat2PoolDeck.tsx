import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import coords from '../capture-coords.json';
import { Cursor } from '../components/Cursor';

export const Beat2PoolDeck: React.FC<{ durationFrames: number }> = ({ durationFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const clickApiFrame = Math.round(durationFrames * 0.32);
  const apiModeActive = frame >= clickApiFrame;

  // Cursor glides cleanly from mid-deck up to the top-right "$ API $" pill and clicks it
  const moveSpring = spring({
    frame: Math.max(0, frame - Math.round(durationFrames * 0.14)),
    fps,
    config: { damping: 16, stiffness: 80 },
  });
  const cursorX = interpolate(moveSpring, [0, 1], [1160, coords.apiToggleBtn.cx]);
  const cursorY = interpolate(moveSpring, [0, 1], [460, coords.apiToggleBtn.cy]);
  const cursorOpacity = interpolate(
    frame,
    [Math.round(durationFrames * 0.12), Math.round(durationFrames * 0.18), clickApiFrame + 14, clickApiFrame + 24],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Gentle camera drift keeping top header completely unclipped
  const scale = interpolate(frame, [0, clickApiFrame, durationFrames], [1.0, 1.02, 1.05], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const panX = interpolate(frame, [0, clickApiFrame, durationFrames], [0, -14, -24], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const panY = interpolate(frame, [0, clickApiFrame, durationFrames], [0, 8, 16], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  // Spotlight 1 (32% - 53%): "$16.5K/mo" API Value header + live dollar bars on the pool cards
  const apiGlowOpacity = interpolate(
    frame,
    [
      clickApiFrame,
      clickApiFrame + 10,
      Math.round(durationFrames * 0.51),
      Math.round(durationFrames * 0.55),
    ],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Spotlight 2 (53% - 79%): Cycle Radar + 1-click "Claim $100" unclaimed monthly credits
  const claimGlowOpacity = interpolate(
    frame,
    [
      Math.round(durationFrames * 0.52),
      Math.round(durationFrames * 0.57),
      Math.round(durationFrames * 0.77),
      Math.round(durationFrames * 0.81),
    ],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Spotlight 3 (79% - 98%): Optional connected Claude & GPT pools alongside Google
  const multiLabGlowOpacity = interpolate(
    frame,
    [
      Math.round(durationFrames * 0.78),
      Math.round(durationFrames * 0.83),
      Math.round(durationFrames * 0.96),
      durationFrames,
    ],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  const badgeSpring = spring({ frame: Math.max(0, frame - 8), fps, config: { damping: 16 } });

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden', background: '#070B14' }}>
      <div
        style={{
          width: '100%',
          height: '100%',
          position: 'relative',
          transform: `translate(${panX}px, ${panY}px) scale(${scale})`,
          transformOrigin: 'center center',
        }}
      >
        <Img
          src={staticFile(apiModeActive ? 'ui/02-pool-deck-api-value.png' : 'ui/01-pool-deck.png')}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />

        {/* Amber glow around the toggled "$16.5K/mo" API Value button + live API dollar cards */}
        {apiModeActive && apiGlowOpacity > 0.01 && (
          <>
            <div
              style={{
                position: 'absolute',
                left: 1412,
                top: 10,
                width: 152,
                height: 48,
                borderRadius: 14,
                border: '2.5px solid #FBBF24',
                boxShadow: '0 0 36px rgba(245, 158, 11, 0.65)',
                opacity: apiGlowOpacity,
                pointerEvents: 'none',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: coords.poolCards.antigravity.left - 4,
                top: coords.poolCards.antigravity.top - 4,
                width:
                  coords.poolCards.codex.left +
                  coords.poolCards.codex.width -
                  coords.poolCards.antigravity.left +
                  8,
                height: 344,
                borderRadius: 24,
                border: '2.5px solid rgba(251, 191, 36, 0.85)',
                boxShadow: '0 0 44px rgba(245, 158, 11, 0.3)',
                opacity: apiGlowOpacity,
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: -44,
                  right: 16,
                  padding: '6px 15px',
                  borderRadius: 12,
                  background: '#090E1A',
                  border: '1.5px solid #FBBF24',
                  color: '#FDE68A',
                  fontSize: 16,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
                }}
              >
                <span style={{ color: '#FBBF24', marginRight: 8 }}>●</span>
                API $ Value Mode · Live Dollar Headroom &amp; Reset Timers
              </div>
            </div>
          </>
        )}

        {/* Emerald glow around Cycle Radar live timers + 1-click Claim $100 unclaimed credits */}
        {claimGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 430,
              top: 288,
              width: 1364,
              height: 66,
              borderRadius: 18,
              border: '2.5px solid #34D399',
              boxShadow: '0 0 38px rgba(16, 185, 129, 0.48), inset 0 0 18px rgba(16, 185, 129, 0.14)',
              opacity: claimGlowOpacity,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -44,
                right: 14,
                padding: '6px 15px',
                borderRadius: 12,
                background: '#090E1A',
                border: '1.5px solid #34D399',
                color: '#A7F3D0',
                fontSize: 16,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
              }}
            >
              <span style={{ color: '#34D399', marginRight: 8 }}>●</span>
              1-Click Claim · Monthly Credits You Might Not Know You Had
            </div>
          </div>
        )}

        {/* Violet/Blue glow highlighting optional connected Claude & GPT pools alongside Google */}
        {multiLabGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: coords.poolCards.partner.left - 4,
              top: coords.poolCards.partner.top - 4,
              width:
                coords.poolCards.codex.left +
                coords.poolCards.codex.width -
                coords.poolCards.partner.left +
                8,
              height: 344,
              borderRadius: 24,
              border: '2.5px solid #A78BFA',
              boxShadow: '0 0 42px rgba(139, 92, 246, 0.45)',
              opacity: multiLabGlowOpacity,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -44,
                right: 14,
                padding: '6px 15px',
                borderRadius: 12,
                background: '#090E1A',
                border: '1.5px solid #A78BFA',
                color: '#DDD6FE',
                fontSize: 16,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
              }}
            >
              <span style={{ color: '#A78BFA', marginRight: 8 }}>●</span>
              Optional · Connect Claude &amp; GPT Usage Pools Too
            </div>
          </div>
        )}

        <Cursor
          x={cursorX}
          y={cursorY}
          opacity={cursorOpacity}
          clickAtFrame={clickApiFrame}
          accentColor="#FBBF24"
        />
      </div>

      {/* Top subtle floating tag nestled cleanly in empty header center */}
      <div
        style={{
          position: 'absolute',
          top: 16,
          left: '47%',
          transform: `translateX(-50%) translateY(${interpolate(badgeSpring, [0, 1], [-18, 0])}px)`,
          opacity: badgeSpring,
          padding: '8px 18px',
          borderRadius: 999,
          background: 'rgba(9, 14, 26, 0.88)',
          border: '1px solid rgba(96, 165, 250, 0.35)',
          color: '#E2E8F0',
          fontSize: 15,
          fontWeight: 700,
          letterSpacing: '0.02em',
          whiteSpace: 'nowrap',
          boxShadow: '0 10px 28px rgba(0,0,0,0.45)',
        }}
      >
        <span style={{ color: '#34D399' }}>●</span> PoolDeck · Your Google AI Plan in One Calm View
      </div>
    </div>
  );
};
