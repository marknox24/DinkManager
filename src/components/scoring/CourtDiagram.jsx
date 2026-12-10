import { useRef, useState } from 'react';
import { playerName, shortName } from '../../utils/liveScoring';
import { TEAM_STYLE } from './teamStyle';

// Bird's-eye pickleball court from the umpire's chair, drawn to scale
// (44 × 20 ft, 7 ft kitchens): the net runs down the middle, one team per end
// (the ends flip on Switch ends). Every player stands in the service court
// the rules put them in, so whatever stacking a team does, the umpire sees
// who must serve (yellow ring + ball), from where, and to whom (dotted arrow).
// The star marks each team's base player.
//
// Stacking: the umpire drags a player into their partner's box (the screen
// confirms first). A stacking team is then drawn where it really plays, with
// a STACK tag; if the server or receiver isn't standing in the court the
// rules require for this score, a dashed ring marks where they must be.
//
// Facing the net from the left end, a player's right-hand court is the
// bottom box; from the right end it is the top box.

const W = 480;
const H = 240;
const M = 20; // green surround
const NET = W / 2;
const KITCHEN = 70; // 7 ft at 10 units per foot
const MID = H / 2;
const LIME = '#e4f14a';
const INK = '#0f172a';

const initials = (name) => {
  const n = (name || '').trim();
  const numbered = n.match(/^player\s*(\d+)$/i);
  if (numbered) return `P${numbered[1]}`;
  const words = n.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words[1][0] : n.slice(0, 2)).toUpperCase() || '?';
};
const clip = (s, n = 12) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Centre of a service box: `end` is where the team stands, `court` is the
// player's right/left court from their own point of view.
function boxCentre(end, court) {
  const top = end === 'left' ? court === 'left' : court === 'right';
  const x = end === 'left' ? (M + NET - KITCHEN) / 2 : (NET + KITCHEN + W - M) / 2;
  return { x, y: top ? (M + MID) / 2 : (MID + H - M) / 2 };
}

function Star({ x, y }) {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 4.2 : 9.5;
    const a = (Math.PI / 5) * i - Math.PI / 2;
    return `${x + r * Math.cos(a)},${y + r * Math.sin(a)}`;
  }).join(' ');
  return <polygon points={pts} fill="white" stroke={INK} strokeWidth="1.6" strokeLinejoin="round" />;
}

function Ball({ x, y }) {
  return (
    <g>
      <circle cx={x} cy={y} r="8" fill={LIME} stroke={INK} strokeWidth="1.6" />
      <circle cx={x - 2.6} cy={y - 1.8} r="1.4" fill={INK} />
      <circle cx={x + 2.4} cy={y - 0.6} r="1.4" fill={INK} />
      <circle cx={x - 0.4} cy={y + 2.8} r="1.4" fill={INK} />
    </g>
  );
}

// Dashed outline of the service box a stacking player must serve or receive
// from at this score (their partner may be standing in it right now).
function Ghost({ x, y, label }) {
  const bw = NET - KITCHEN - M;
  const bh = MID - M;
  return (
    <g aria-hidden="true">
      <rect x={x - bw / 2 + 6} y={y - bh / 2 + 6} width={bw - 12} height={bh - 12} rx="8" fill="none" stroke={LIME} strokeWidth="2.5" strokeDasharray="7 5" />
      <text x={x} y={y - bh / 2 + 19} textAnchor="middle" fontSize="11" fontWeight="800" fill={LIME}>
        {label}
      </text>
    </g>
  );
}

export default function CourtDiagram({ setup, state, onPickServer, onStack, className = '' }) {
  const svgRef = useRef(null);
  const [drag, setDragState] = useState(null); // { key, sx, sy, dx, dy, moved }
  // Mirrored in a ref so a fast tap (down + up before a re-render) still counts.
  const dragRef = useRef(null);
  const setDrag = (d) => {
    dragRef.current = d;
    setDragState(d);
  };
  const doubles = setup.type === 'doubles';
  const leftTeam = state.endsSwapped ? 'B' : 'A';
  const endOf = (team) => (team === leftTeam ? 'left' : 'right');
  const live = !state.gameOver;

  const players = [];
  for (const team of ['A', 'B']) {
    const end = endOf(team);
    const idxs = doubles ? [0, 1] : [0];
    for (const idx of idxs) {
      const ruleCourt = doubles ? (state.positions[team][0] === idx ? 'right' : 'left') : state.side;
      const stackRight = doubles ? state.stack?.[team] : null;
      const court = stackRight == null ? ruleCourt : stackRight === idx ? 'right' : 'left';
      const c = boxCentre(end, court);
      players.push({
        key: `${team}${idx}`,
        team,
        idx,
        end,
        ...c,
        court,
        ruleCourt,
        name: playerName(setup, team, idx),
        serving: live && state.servingTeam === team && state.serverPlayer === idx,
        receiving: live && state.receivingTeam === team && state.receiverPlayer === idx,
        base: doubles && state.base?.[team] === idx,
        pickable: Boolean(onPickServer) && doubles && live && state.servingTeam === team,
        draggable: Boolean(onStack) && doubles && live,
      });
    }
  }

  const server = players.find((p) => p.serving);
  const receiver = players.find((p) => p.receiving);
  // The serve always goes from the court the rules require to the one
  // diagonal from it, even when a stacking player stands elsewhere.
  const serveFrom = server && boxCentre(server.end, server.ruleCourt);
  const serveTo = receiver && boxCentre(receiver.end, receiver.ruleCourt);
  const ghosts = [];
  if (server && server.court !== server.ruleCourt) ghosts.push({ key: 'srv', ...serveFrom, label: `${clip(server.name.split(' ')[0], 9)} serves from here` });
  if (receiver && receiver.court !== receiver.ruleCourt) ghosts.push({ key: 'rcv', ...serveTo, label: `${clip(receiver.name.split(' ')[0], 9)} receives here` });
  let arrow = null;
  if (server && receiver) {
    const a = { x: serveFrom.x, y: serveFrom.y - 10 };
    const b = { x: serveTo.x, y: serveTo.y - 10 };
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const start = { x: a.x + ux * 28, y: a.y + uy * 28 };
    const end = { x: b.x - ux * 30, y: b.y - uy * 30 };
    // Bow the flight path a little so it reads as a serve, not a line.
    const ctrl = { x: (start.x + end.x) / 2 + uy * 16, y: (start.y + end.y) / 2 - ux * 16 };
    const ang = Math.atan2(end.y - ctrl.y, end.x - ctrl.x);
    // Triangle: tip at `end`, base 14 back along the flight, 16 wide.
    const bx = end.x - 14 * Math.cos(ang);
    const by = end.y - 14 * Math.sin(ang);
    const px = -Math.sin(ang) * 8;
    const py = Math.cos(ang) * 8;
    const head = `${end.x},${end.y} ${bx + px},${by + py} ${bx - px},${by - py}`;
    arrow = { d: `M${start.x},${start.y} Q${ctrl.x},${ctrl.y} ${end.x},${end.y}`, head };
  }

  const scale = () => W / (svgRef.current?.getBoundingClientRect().width || W);
  const dropCourt = (p, dx, dy) => {
    const x = p.x + dx;
    const y = p.y + dy;
    if (p.end === 'left' ? x > NET : x < NET) return null; // left their half
    const top = y < MID;
    return p.end === 'left' ? (top ? 'left' : 'right') : top ? 'right' : 'left';
  };
  const onDown = (e, p) => {
    if (!p.draggable && !p.pickable) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag({ key: p.key, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, moved: false });
  };
  const onMove = (e, p) => {
    const drag = dragRef.current;
    if (!drag || drag.key !== p.key || !p.draggable) return;
    const k = scale();
    const dx = (e.clientX - drag.sx) * k;
    const dy = (e.clientY - drag.sy) * k;
    const moved = drag.moved || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 8;
    setDrag({ ...drag, dx, dy, moved });
  };
  const onUp = (p) => {
    const d = dragRef.current;
    if (!d || d.key !== p.key) return;
    setDrag(null);
    if (!d.moved) {
      if (p.pickable && !p.serving) onPickServer(p.idx);
      return;
    }
    const target = dropCourt(p, d.dx, d.dy);
    if (target && target !== p.court) onStack(p.team, target === 'right' ? p.idx : 1 - p.idx);
  };
  const dragging = drag?.moved ? players.find((p) => p.key === drag.key) : null;
  const dropTarget = dragging && dropCourt(dragging, drag.dx, drag.dy);
  const dropBox = dropTarget && dropTarget !== dragging.court ? boxCentre(dragging.end, dropTarget) : null;
  const stackTags = ['A', 'B'].filter((t) => doubles && state.stack?.[t] != null);

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className={`block h-auto w-full max-h-full select-none ${className}`}
      role="img"
      aria-label="Court positions"
      ref={svgRef}
      style={onStack ? { touchAction: 'none' } : undefined}
    >
      <rect x="0" y="0" width={W} height={H} rx="22" fill="#4a7a55" />
      {/* Service courts + kitchens */}
      <rect x={M} y={M} width={W - 2 * M} height={H - 2 * M} fill="#36618a" />
      <rect x={NET - KITCHEN} y={M} width={KITCHEN * 2} height={H - 2 * M} fill="#4677a3" />
      <g stroke="white" strokeWidth="4" fill="none">
        <rect x={M} y={M} width={W - 2 * M} height={H - 2 * M} />
        <line x1={NET - KITCHEN} y1={M} x2={NET - KITCHEN} y2={H - M} />
        <line x1={NET + KITCHEN} y1={M} x2={NET + KITCHEN} y2={H - M} />
        <line x1={M} y1={MID} x2={NET - KITCHEN} y2={MID} />
        <line x1={NET + KITCHEN} y1={MID} x2={W - M} y2={MID} />
      </g>
      {/* Net and posts */}
      <line x1={NET} y1={M - 2} x2={NET} y2={H - M + 2} stroke={INK} strokeWidth="5" strokeLinecap="round" />
      <circle cx={NET} cy={M - 2} r="5.5" fill={INK} />
      <circle cx={NET} cy={H - M + 2} r="5.5" fill={INK} />

      {ghosts.map((g) => (
        <Ghost key={g.key} {...g} />
      ))}
      {dropBox && (
        <rect
          x={dropBox.x - (NET - KITCHEN - M) / 2 + 4}
          y={dropBox.y - (MID - M) / 2 + 4}
          width={NET - KITCHEN - M - 8}
          height={MID - M - 8}
          rx="8"
          fill="rgba(255,255,255,0.14)"
          stroke="white"
          strokeWidth="2.5"
          strokeDasharray="7 5"
        />
      )}

      {arrow && (
        <g aria-hidden="true">
          <path d={arrow.d} fill="none" stroke={LIME} strokeWidth="4.5" strokeLinecap="round" strokeDasharray="0.1 10" />
          <polygon points={arrow.head} fill={LIME} />
        </g>
      )}

      {players.map((p) => {
        const d = drag?.key === p.key && drag.moved ? drag : null;
        const tapToServe = p.pickable && !p.serving;
        return (
        <g
          key={p.key}
          className={d ? '' : 'motion-safe:transition-transform motion-safe:duration-[240ms] motion-safe:ease-[cubic-bezier(0.77,0,0.175,1)]'}
          style={{ transform: `translate(${p.x + (d?.dx || 0)}px, ${p.y + (d?.dy || 0)}px) scale(${d ? 1.12 : 1})` }}
          onPointerDown={(e) => onDown(e, p)}
          onPointerMove={(e) => onMove(e, p)}
          onPointerUp={() => onUp(p)}
          onPointerCancel={() => setDrag(null)}
          onKeyDown={tapToServe ? (e) => (e.key === 'Enter' || e.key === ' ') && onPickServer(p.idx) : undefined}
          tabIndex={tapToServe ? 0 : undefined}
          role={tapToServe ? 'button' : undefined}
          aria-label={tapToServe ? `Move serve to ${p.name}` : undefined}
          cursor={p.draggable ? (d ? 'grabbing' : 'grab') : tapToServe ? 'pointer' : undefined}
        >
          {(p.pickable || p.draggable) && <rect x="-60" y="-42" width="120" height="84" fill="transparent" />}
          {p.serving && <circle cx="0" cy="-10" r="23" fill={LIME} />}
          <circle cx="0" cy="-10" r="17" className={TEAM_STYLE[p.team].fill} stroke="white" strokeWidth={p.serving ? 0 : 3} />
          <text x="0" y="-10" dy="0.36em" textAnchor="middle" fontSize="14" fontWeight="800" fill="white">
            {initials(p.name)}
          </text>
          {p.base && <Star x={15} y={-27} />}
          {p.serving && <Ball x={p.end === 'left' ? -36 : 36} y={-10} />}
          <text
            x="0"
            y="27"
            textAnchor="middle"
            fontSize="16"
            fontWeight="800"
            fill="white"
            stroke="rgba(15,23,42,0.35)"
            strokeWidth="3"
            paintOrder="stroke"
          >
            {clip(shortName(p.name))}
          </text>
        </g>
        );
      })}

      {stackTags.map((t) => {
        const cx = endOf(t) === 'left' ? (M + NET) / 2 : (NET + W - M) / 2;
        return (
          <g
            key={`stack-${t}`}
            onClick={onStack && live ? () => onStack(t, null) : undefined}
            role={onStack && live ? 'button' : undefined}
            aria-label={onStack && live ? `Stop stacking for ${setup.teams[t].name}` : `${setup.teams[t].name} stacking`}
            cursor={onStack && live ? 'pointer' : undefined}
          >
            <rect x={cx - 44} y="1" width="88" height="18" rx="9" fill={LIME} stroke={INK} strokeWidth="1.5" />
            <text x={cx} y="14" textAnchor="middle" fontSize="11" fontWeight="900" fill={INK} letterSpacing="0.06em">
              ⇅ STACKING
            </text>
          </g>
        );
      })}
    </svg>
  );
}
