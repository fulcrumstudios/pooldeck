import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import coords from '../capture-coords.json';
import { Cursor } from '../components/Cursor';

export const Beat4SessionAwareness: React.FC<{ durationFrames: number }> = ({ durationFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const clickFrame = Math.round(durationFrames * 0.31);
  const wired = frame >= clickFrame;
  const briefZoomStart = Math.round(durationFrames * 0.54);

  // Cursor glides cleanly onto the violet "Make Sessions Aware (1 Click)" button
  const moveSpring = spring({ frame: Math.max(0, frame - 6), fps, config: { damping: 16, stiffness: 86 } });
  const cursorX = interpolate(moveSpring, [0, 1], [1180, coords.oneClickBtn.cx]);
  const cursorY = interpolate(moveSpring, [0, 1], [620, coords.oneClickBtn.cy]);
  const cursorOpacity = interpolate(frame, [0, 8, clickFrame + 16, clickFrame + 28], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const wiredSpring = spring({
    frame: Math.max(0, frame - clickFrame),
    fps,
    config: { damping: 16, stiffness: 88 },
  });

  const briefZoom = spring({
    frame: Math.max(0, frame - briefZoomStart),
    fps,
    config: { damping: 18, stiffness: 65 },
  });

  // Push smoothly onto the live Turn-0 Capability Brief box in the final 44% while staying well above CaptionBar
  const scale = interpolate(briefZoom, [0, 1], [1.0, 1.16]);
  const panX = interpolate(briefZoom, [0, 1], [0, -110]);
  const panY = interpolate(briefZoom, [0, 1], [0, -115]);

  // Highlight pulse across the 5 newly green client cards right after click
  const cardsGlowOpacity = interpolate(
    frame,
    [clickFrame + 2, clickFrame + 12, briefZoomStart - 6, briefZoomStart + 10],
    [0, 1, 1, 0],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Highlight pulse on the live Turn-0 Brief box during zoom
  const briefGlowOpacity = interpolate(
    frame,
    [briefZoomStart, briefZoomStart + 14],
    [0, 1],
    { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }
  );

  // Pre-click pulse on the violet 1-click button
  const btnPulseOpacity = interpolate(frame, [10, 22, clickFrame - 2, clickFrame + 4], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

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
          src={staticFile(wired ? 'ui/06-session-awareness-wired.png' : 'ui/05-session-awareness-unwired.png')}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />

        {/* Pre-click violet halo on the 1-click setup button */}
        {!wired && btnPulseOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: coords.oneClickBtn.left - 4,
              top: coords.oneClickBtn.top - 4,
              width: coords.oneClickBtn.width + 8,
              height: coords.oneClickBtn.height + 8,
              borderRadius: 14,
              border: '2.5px solid #A78BFA',
              boxShadow: '0 0 34px rgba(139, 92, 246, 0.65)',
              opacity: btnPulseOpacity,
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Post-click emerald glow across the 5 newly wired coding clients */}
        {wired && cardsGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: 454,
              top: 322,
              width: 1316,
              height: 132,
              borderRadius: 18,
              border: '2.5px solid #34D399',
              boxShadow: '0 0 42px rgba(16, 185, 129, 0.45)',
              opacity: cardsGlowOpacity * interpolate(wiredSpring, [0, 1], [0.4, 1]),
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -46,
                right: 12,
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
              <span style={{ color: '#34D399', marginRight: 8 }}>✓</span>
              5 Clients Wired · SessionStart Hook + MCP + Skills
            </div>
          </div>
        )}

        {/* Emerald spotlight around the live Turn-0 Capability Brief box */}
        {wired && briefGlowOpacity > 0.01 && (
          <div
            style={{
              position: 'absolute',
              left: coords.briefBox.left - 6,
              top: 518,
              width: coords.briefBox.width + 12,
              height: 304,
              borderRadius: 18,
              border: '2.5px solid #34D399',
              boxShadow: '0 0 46px rgba(16, 185, 129, 0.42)',
              opacity: briefGlowOpacity,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: -42,
                left: 330,
                padding: '6px 14px',
                borderRadius: 10,
                background: '#090E1A',
                border: '1.5px solid #34D399',
                color: '#A7F3D0',
                fontSize: 15,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
              }}
            >
              <span style={{ color: '#34D399', marginRight: 8 }}>⚡</span>
              Injected at Turn 0 (~258 tokens · Zero Credentials)
            </div>
          </div>
        )}

        <Cursor
          x={cursorX}
          y={cursorY}
          opacity={cursorOpacity}
          clickAtFrame={clickFrame}
          accentColor="#A78BFA"
        />
      </div>

      {/* Top pill nestled cleanly in empty header gap; fades out smoothly during deep Turn-0 brief zoom */}
      <div
        style={{
          position: 'absolute',
          top: 16,
          left: '47%',
          transform: 'translateX(-50%)',
          opacity: interpolate(briefZoom, [0, 0.4], [1, 0], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          }),
          padding: '8px 18px',
          borderRadius: 999,
          background: 'rgba(9, 14, 26, 0.88)',
          border: `1px solid ${wired ? 'rgba(52, 211, 153, 0.5)' : 'rgba(167, 139, 250, 0.5)'}`,
          color: wired ? '#34D399' : '#C4B5FD',
          fontSize: 15,
          fontWeight: 700,
          whiteSpace: 'nowrap',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        {wired
          ? 'NEW · Coding Sessions Know Your Google Plan Tools'
          : 'NEW · One-Click Session Awareness'}
      </div>
    </div>
  );
};
