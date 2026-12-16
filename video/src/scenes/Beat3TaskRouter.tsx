import React from 'react';
import { Img, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import coords from '../capture-coords.json';
import { Cursor } from '../components/Cursor';

const QUERY_TEXT = 'veo';

export const Beat3TaskRouter: React.FC<{ durationFrames: number }> = ({ durationFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const clickFrame = 22;
  const typeStart = 28;
  const typeEnd = 52;
  const veoRevealFrame = 58;
  const colabCutFrame = Math.round(durationFrames * 0.48);

  // Cursor moves smoothly to the FeatureFinder search input
  const cursorMove = spring({ frame: Math.max(0, frame - 4), fps, config: { damping: 16, stiffness: 88 } });
  const cursorX = interpolate(cursorMove, [0, 1], [1160, coords.searchInput.left + 210]);
  const cursorY = interpolate(cursorMove, [0, 1], [520, coords.searchInput.cy]);
  const cursorOpacity = interpolate(frame, [0, 8, typeEnd + 10, typeEnd + 22], [0, 1, 1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const typedChars = Math.floor(
    interpolate(frame, [typeStart, typeEnd], [0, QUERY_TEXT.length], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    })
  );
  const typedSlice = QUERY_TEXT.slice(0, typedChars);

  const revealSpring = spring({
    frame: Math.max(0, frame - veoRevealFrame),
    fps,
    config: { damping: 16, stiffness: 90 },
  });
  const colabSpring = spring({
    frame: Math.max(0, frame - colabCutFrame),
    fps,
    config: { damping: 16, stiffness: 85 },
  });

  const inVeo = frame >= veoRevealFrame && frame < colabCutFrame;
  const inColab = frame >= colabCutFrame;

  // Gentle zoom on the recommendation strip + filtered card without clipping captions
  const zoomScale = inColab
    ? interpolate(colabSpring, [0, 1], [1.08, 1.11])
    : interpolate(revealSpring, [0, 1], [1.0, 1.1]);
  const panX = inColab
    ? interpolate(colabSpring, [0, 1], [-55, -24])
    : interpolate(revealSpring, [0, 1], [0, -68]);
  const panY = inColab
    ? interpolate(colabSpring, [0, 1], [48, 12])
    : interpolate(revealSpring, [0, 1], [0, 62]);

  const activeImage = inColab
    ? 'ui/04b-task-router-colab.png'
    : inVeo
      ? 'ui/04-task-router-veo.png'
      : 'ui/03-task-router-empty.png';

  return (
    <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden', background: '#070B14' }}>
      <div
        style={{
          width: '100%',
          height: '100%',
          position: 'relative',
          transform: `translate(${panX}px, ${panY}px) scale(${zoomScale})`,
          transformOrigin: 'center center',
        }}
      >
        <Img src={staticFile(activeImage)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />

        {/* Animated typing overlay inside search input before Veo result image swaps in */}
        {!inVeo && !inColab && frame >= clickFrame && (
          <div
            style={{
              position: 'absolute',
              left: coords.searchInput.left,
              top: coords.searchInput.top,
              width: coords.searchInput.width,
              height: coords.searchInput.height,
              borderRadius: 12,
              background: '#0F172A',
              border: '2px solid #3B82F6',
              boxShadow: '0 0 24px rgba(59,130,246,0.38)',
              display: 'flex',
              alignItems: 'center',
              paddingLeft: 44,
              color: '#F8FAFC',
              fontSize: 18,
              fontWeight: 500,
            }}
          >
            <span>{typedSlice}</span>
            <span
              style={{
                display: 'inline-block',
                width: 2,
                height: 22,
                background: '#60A5FA',
                marginLeft: 2,
                opacity: frame % 16 < 10 ? 1 : 0,
              }}
            />
          </div>
        )}

        {/* Glowing emerald accent frame around Best Open Pool recommendation strip (Veo) */}
        {inVeo && (
          <div
            style={{
              position: 'absolute',
              left: coords.routeResult.left - 3,
              top: coords.routeResult.top - 3,
              width: coords.routeResult.width + 6,
              height: coords.routeResult.height + 6,
              borderRadius: 14,
              border: '2.5px solid #34D399',
              boxShadow: '0 0 38px rgba(16, 185, 129, 0.45)',
              opacity: interpolate(revealSpring, [0, 0.5, 1], [0, 1, 0.95]),
              pointerEvents: 'none',
            }}
          />
        )}

        {/* Glowing sky-blue accent frame around Colab MCP recommendation + filtered Colab GPU card */}
        {inColab && (
          <>
            <div
              style={{
                position: 'absolute',
                left: coords.routeResult.left - 3,
                top: coords.routeResult.top - 3,
                width: coords.routeResult.width + 6,
                height: coords.routeResult.height + 6,
                borderRadius: 14,
                border: '2.5px solid #38BDF8',
                boxShadow: '0 0 38px rgba(56, 189, 248, 0.45)',
                opacity: interpolate(colabSpring, [0, 0.5, 1], [0, 1, 0.95]),
                pointerEvents: 'none',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: 430,
                top: 654,
                width: 444,
                height: 226,
                borderRadius: 22,
                border: '2.5px solid #FBBF24',
                boxShadow: '0 0 36px rgba(251, 191, 36, 0.38)',
                opacity: interpolate(colabSpring, [0.15, 0.7, 1], [0, 1, 0.95], {
                  extrapolateLeft: 'clamp',
                  extrapolateRight: 'clamp',
                }),
                pointerEvents: 'none',
              }}
            >
              <div
                style={{
                  position: 'absolute',
                  top: 86,
                  left: 462,
                  padding: '8px 16px',
                  borderRadius: 12,
                  background: 'rgba(9, 14, 26, 0.92)',
                  border: '1.5px solid #38BDF8',
                  color: '#E0F2FE',
                  fontSize: 16,
                  fontWeight: 700,
                  whiteSpace: 'nowrap',
                  boxShadow: '0 10px 26px rgba(0,0,0,0.55)',
                }}
              >
                <span style={{ color: '#38BDF8', marginRight: 8 }}>●</span>
                Colab MCP Offload · 1,985 CU Ready (L4 / A100)
              </div>
            </div>
          </>
        )}

        <Cursor x={cursorX} y={cursorY} opacity={cursorOpacity} clickAtFrame={clickFrame} accentColor="#3B82F6" />
      </div>

      {/* Centered top pill nestled in the empty header gap */}
      <div
        style={{
          position: 'absolute',
          top: 16,
          left: '47%',
          transform: 'translateX(-50%)',
          padding: '8px 18px',
          borderRadius: 999,
          background: 'rgba(9, 14, 26, 0.88)',
          border: `1px solid ${inColab ? 'rgba(56, 189, 248, 0.5)' : 'rgba(52, 211, 153, 0.45)'}`,
          color: inColab ? '#38BDF8' : '#34D399',
          fontSize: 15,
          fontWeight: 700,
          whiteSpace: 'nowrap',
          boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
        }}
      >
        {inColab
          ? 'Cloud GPU Routing · Google Colab via colab-mcp'
          : 'Live Task Router · “Which pool right now?”'}
      </div>
    </div>
  );
};
