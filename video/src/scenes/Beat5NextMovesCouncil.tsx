import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';

export const Beat5NextMovesCouncil: React.FC<{ durationFrames: number }> = ({ durationFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  // First 44%: Multi-Lab Council (Gemini 4 Neon High · GPT-6.3-Astra · Claude Opus 5.5)
  // Last 56%: Predictive Next Moves with expanded "Where it left off" & Open Decision #1 (Flow 1080p launch clip!)
  const movesCutFrame = Math.round(durationFrames * 0.46);
  const inMovesPhase = frame >= movesCutFrame;

  const councilZoom = spring({ frame: Math.max(0, frame - 6), fps, config: { damping: 18, stiffness: 60 } });
  const movesZoom = spring({
    frame: Math.max(0, frame - movesCutFrame),
    fps,
    config: { damping: 18, stiffness: 65 },
  });

  const scale = inMovesPhase
    ? interpolate(movesZoom, [0, 1], [1.02, 1.15])
    : interpolate(councilZoom, [0, 1], [1.0, 1.05]);
  const panX = inMovesPhase
    ? interpolate(movesZoom, [0, 1], [-20, -90])
    : interpolate(councilZoom, [0, 1], [0, -40]);
  const panY = inMovesPhase
    ? interpolate(movesZoom, [0, 1], [6, -42])
    : interpolate(councilZoom, [0, 1], [0, 14]);

  // Council Phase spotlight 1: 3 High-Effort Multi-Lab seats (6% - 27%)
  const seatsGlowOpacity = interpolate(
    frame,
    [10, 22, Math.round(durationFrames * 0.25), Math.round(durationFrames * 0.31)],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Council Phase spotlight 2: Synthesized 3-lab workflow proposal (26% - 43%)
  const synthesisGlowOpacity = interpolate(
    frame,
    [
      Math.round(durationFrames * 0.25),
      Math.round(durationFrames * 0.31),
      movesCutFrame - 6,
      movesCutFrame,
    ],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Moves Phase spotlight: Open Decision #1 ("Use idle Google Flow credits to generate a 1080p launch reveal clip?")
  const decisionGlowStart = Math.round(durationFrames * 0.68);
  const decisionGlowOpacity = interpolate(
    frame,
    [decisionGlowStart - 8, decisionGlowStart + 10],
    [0, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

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
          src={staticFile(inMovesPhase ? 'ui/07-next-moves-expanded.png' : 'ui/08-meta-council.png')}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />

        {/* Highlight the 3 High-Effort Multi-Lab Council seats */}
        {!inMovesPhase && seatsGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 448,
              top: 465,
              width: 1326,
              height: 102,
              borderRadius: 18,
              border: '2.5px solid #38BDF8',
              boxShadow: '0 0 42px rgba(56, 189, 248, 0.48)',
              opacity: seatsGlowOpacity,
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
                border: '1.5px solid #38BDF8',
                color: '#BAE6FD',
                fontSize: 16,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
              }}
            >
              <span style={{ color: '#38BDF8', marginRight: 8 }}>✦</span>
              3 Labs Deliberate · Gemini 4 Neon · GPT-6.3-Astra · Claude Opus 5.5
            </div>
          </div>
        )}

        {/* Highlight the synthesized 3-lab workflow proposal */}
        {!inMovesPhase && synthesisGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 448,
              top: 626,
              width: 1326,
              height: 256,
              borderRadius: 18,
              border: '2.5px solid #818CF8',
              boxShadow: '0 0 42px rgba(129, 140, 248, 0.42)',
              opacity: synthesisGlowOpacity,
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Highlight "Where it left off" + Open Decision #1 setting up the Beat 6 Meta Flow reveal! */}
        {inMovesPhase && decisionGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 466,
              top: 582,
              width: 1292,
              height: 82,
              borderRadius: 14,
              background: 'rgba(245, 158, 11, 0.14)',
              border: '2.5px solid rgba(251, 191, 36, 0.92)',
              boxShadow: '0 0 38px rgba(245, 158, 11, 0.42)',
              opacity: decisionGlowOpacity,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: 22,
                right: 138,
                padding: '6px 14px',
                borderRadius: 10,
                background: '#090E1A',
                border: '1.5px solid #FBBF24',
                color: '#FDE68A',
                fontSize: 15,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
              }}
            >
              <span style={{ color: '#FBBF24', marginRight: 8 }}>●</span>
              Open Decision · Put Idle Flow Credits to Work
            </div>
          </div>
        )}
      </div>

      {/* Centered top pill nestled in the empty header gap; fades smoothly during Next Moves zoom */}
      <div
        style={{
          position: 'absolute',
          top: 16,
          left: '47%',
          transform: 'translateX(-50%)',
          opacity: inMovesPhase
            ? interpolate(movesZoom, [0, 0.45], [1, 0], {
                extrapolateLeft: 'clamp',
                extrapolateRight: 'clamp',
              })
            : 1,
          padding: '8px 18px',
          borderRadius: 999,
          background: 'rgba(9, 14, 26, 0.88)',
          border: `1px solid ${inMovesPhase ? 'rgba(251, 191, 36, 0.5)' : 'rgba(56, 189, 248, 0.5)'}`,
          color: inMovesPhase ? '#FBBF24' : '#38BDF8',
          fontSize: 15,
          fontWeight: 700,
          whiteSpace: 'nowrap',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        {inMovesPhase
          ? 'Predictive Next Moves · Where-It-Left-Off Briefs'
          : 'High-Effort Multi-Lab Council · Gemini · Codex · Claude'}
      </div>
    </div>
  );
};
