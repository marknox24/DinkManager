import { resultTag } from '../../utils/match';
import { tvName } from '../../utils/tvFit';
import PlayoffLadderView from './PlayoffLadderView';

// Visual bracket tree — round columns connected by elbow lines, matching
// the classic tournament-bracket diagram (Challonge/DEUCE-style) rather
// than the flat lists the rest of the app uses for round robin. Pure
// presentation: all the "what goes in each box" logic lives in
// utils/bracketTree.js, this file only lays boxes out and draws lines.
//
// Layout math: round r's match boxes sit in slots of height
// (round1Count / matchCount(r)) * matchH, stacked with no gaps — so every
// round's total column height comes out identical (round1Count * matchH)
// and rounds naturally line up without any flex/justify tricks. This is a
// ratio, not a flat doubling (matchH * 2^r): that only happens to be the
// same thing when round sizes halve cleanly every round, which utils/
// bracketTree.js's projectShape does NOT guarantee for a Round 1 count that
// isn't a power of two (its one-bye-per-round carry can leave a round that
// isn't exactly half the previous one) — doubling blindly in that case
// inflates a late round to many times taller than it needs, which is
// exactly the kind of overflow a TV with no scrolling can't absorb. A
// connector between round r and r+1 is exactly one slot-height(r+1) tall,
// split top/bottom so its shared right border meets the centers of the two
// round-r matches it connects and hands off to round r+1's match, which
// sits centered in that same span.
//
// Sizing: a Single Elimination tree fits itself to whatever width it's given —
// round columns are flex children (capped by a max width, not a fixed one)
// instead of a fixed px column that forces overflow-x-auto, and box padding/
// text/row-height step down across three density tiers keyed off how many
// Round 1 boxes there are, so a 20-player bracket doesn't blow out a TV card
// the way a flat constant would. A playoff ladder (key 'PO') has its own
// layout, see PlayoffLadderView.jsx.

// Single Elimination tiers, chosen by Round 1's box count (byes collapse to
// one box each, so this is entrants-rounded-up-to-a-power-of-two / 2, not
// raw entrant count). Compact and dense also drop the match-code header bar
// (a Live pill still shows regardless — see MatchBox — operational status
// matters at any size) to buy back the ~20px/box that costs a big bracket
// the most: it's the difference between a 10-match Round 1 fitting a TV's
// available height or not.
const COMFORTABLE = {
  matchH: 108,
  connectorW: 22,
  pad: 'px-3 py-2',
  headerPad: 'px-2.5 py-1',
  nameSize: 'text-sm',
  scoreSize: 'text-sm',
  headerMb: 'mb-2.5',
  headerText: 'text-[11px]',
  wrap: true,
  showHeader: true,
};
const COMPACT = {
  matchH: 62,
  connectorW: 18,
  pad: 'px-2.5 py-1.5',
  headerPad: 'px-2 py-0.5',
  nameSize: 'text-xs',
  scoreSize: 'text-xs',
  headerMb: 'mb-1.5',
  headerText: 'text-[10px]',
  wrap: false,
  showHeader: false,
};
const DENSE = {
  matchH: 50,
  connectorW: 14,
  pad: 'px-2 py-0.5',
  headerPad: 'px-1.5 py-0.5',
  nameSize: 'text-[11px]',
  scoreSize: 'text-[11px]',
  headerMb: 'mb-1',
  headerText: 'text-[9px]',
  wrap: false,
  showHeader: false,
};

// The venue TV (see BracketTreeSlides): scaled to the screen as a whole, so
// boxes carry larger names for their height than on a page someone reads up
// close.
const TV = {
  matchH: 86,
  connectorW: 22,
  pad: 'px-3 py-1',
  headerPad: 'px-3 py-px',
  nameSize: 'text-base leading-snug',
  scoreSize: 'text-base leading-snug',
  headerMb: 'mb-2',
  headerText: 'text-xs',
  wrap: false,
  showHeader: true,
  tv: true,
};
// More than 8 matches in a column: the match code moves beside the names
// instead of above them, which keeps the names big enough to read.
const TV_DENSE = { ...TV, matchH: 48, pad: 'px-2.5 py-0', nameSize: 'text-base leading-tight', scoreSize: 'text-base leading-tight', codeBeside: true };

function densityFor(tree) {
  const round1Count = tree.rounds[0]?.matches.length || 1;
  if (round1Count <= 6) return COMFORTABLE;
  if (round1Count <= 12) return COMPACT;
  return DENSE;
}

function slotHeight(round, round1Count, matchH) {
  return (round1Count * matchH) / round.matches.length;
}

// "Jasper Susada & Zeth Mansing" → "Jasper" — first name of the first
// player only, so a box stays compact regardless of how long real names
// run. With bothPlayers (the Double Elimination tree, which scrolls sideways
// and has room) it's "Jasper & Zeth", so player 2 of a random-partner pair
// can find their own name too. A placeholder like "Winner of R1 Match 2" is
// left untouched, see the isPlaceholder check at the call site.
function briefName(label, bothPlayers = false) {
  if (!label) return label;
  const players = label.split('&').map((p) => p.trim()).filter(Boolean);
  if (!players.length) return label;
  const firsts = players.map((p) => p.split(' ')[0] || p);
  return bothPlayers ? firsts.join(' & ') : firsts[0];
}

const tvLabel = (label, density) => (density.firstNames ? (label.length <= 18 ? label : briefName(label, true)) : tvName(label));

function TeamRow({ team, score, isWinner, isLoser, isLive, fullNames, wrap, density }) {
  const isBye = Boolean(team?.isBye);
  const name = isBye ? 'BYE' : team ? (team.isPlaceholder ? team.label : density.tv ? tvLabel(team.label, density) : fullNames ? team.label : briefName(team.label, density.bothPlayers)) : '—';
  return (
    <div className={`flex min-w-0 items-center justify-between gap-2 ${density.pad} transition-colors duration-150 ${isWinner ? 'bg-brand-50' : ''}`}>
      <span
        className={`min-w-0 ${density.nameSize} ${wrap ? 'break-words' : 'truncate'} ${
          isBye
            ? 'italic text-ink-300'
            : isWinner
              ? 'font-bold text-brand-700'
              : isLoser
                ? density.noStrike ? 'text-ink-500' : 'text-ink-400 line-through decoration-ink-300'
                : team?.isPlaceholder
                  ? density.tv ? 'italic text-ink-500' : 'italic text-ink-300'
                  : isLive
                    ? 'font-semibold text-ink-900'
                    : 'font-semibold text-ink-700'
        }`}
      >
        {name}
      </span>
      {!isBye && score != null && <span className={`shrink-0 ${density.scoreSize} font-bold tabular-nums ${isWinner ? 'text-brand-700' : 'text-ink-400'}`}>{score}</span>}
    </div>
  );
}

// A bye never gets a 2-row "vs BYE" box — just its recipient's name,
// advancing straight through to whichever Round 2 box already knows it.
function BareByeBox({ match, fullNames, density }) {
  const name = density.tv && !match.teamA?.isPlaceholder ? tvLabel(match.teamA?.label, density) : fullNames || match.teamA?.isPlaceholder ? match.teamA?.label : briefName(match.teamA?.label, density.bothPlayers);
  return (
    <div className={`w-full overflow-hidden rounded-xl border border-dashed border-ink-100 bg-ink-50/40 ${density.pad}`}>
      <span
        className={`block min-w-0 ${density.nameSize} ${density.wrap && fullNames ? 'break-words' : 'truncate'} ${match.teamA?.isPlaceholder ? 'italic text-ink-300' : 'font-semibold text-ink-700'}`}
      >
        {name}
      </span>
    </div>
  );
}

function MatchBox({ match, fullNames, density }) {
  if (match.isEmpty) return null;
  if (match.isBareBye) return <BareByeBox match={match} fullNames={fullNames} density={density} />;
  const hasResult = match.winnerSide != null;
  const isLive = match.status === 'in_progress';
  const wrap = density.wrap && fullNames;
  const tag = resultTag(match.resultType);
  const rows = (
    <div className="min-w-0 flex-1 divide-y divide-ink-50">
      {['a', 'b'].map((s) => (
        <TeamRow
          key={s}
          team={s === 'a' ? match.teamA : match.teamB}
          score={s === 'a' ? match.scoreA : match.scoreB}
          isWinner={hasResult && match.winnerSide === s}
          isLoser={hasResult && match.winnerSide !== s}
          isLive={isLive}
          fullNames={fullNames}
          wrap={wrap}
          density={density}
        />
      ))}
    </div>
  );
  if (density.codeBeside) {
    return (
      <div className={`flex w-full overflow-hidden rounded-lg border bg-white ${isLive ? 'border-emerald-400 ring-2 ring-emerald-400' : 'border-ink-200'} ${match.status === 'projected' ? 'border-dashed' : ''}`}>
        <div className={`flex w-10 shrink-0 flex-col items-center justify-center text-[11px] font-bold leading-tight ${isLive ? 'bg-emerald-600 text-white' : 'bg-ink-50 text-ink-500'}`}>
          <span>{match.matchCode || ''}</span>
          {isLive && <span className="text-[9px]">{match.court ? `Ct ${match.court}` : 'LIVE'}</span>}
          {tag && <span className="text-[9px]">W/O</span>}
        </div>
        {rows}
      </div>
    );
  }
  return (
    <div
      className={`w-full overflow-hidden rounded-xl border bg-white shadow-sm ${
        isLive ? (density.tv ? 'border-emerald-400 ring-2 ring-emerald-400' : 'border-rose-200 ring-1 ring-rose-100') : density.tv ? 'border-ink-200' : 'border-ink-100'
      } ${match.status === 'projected' ? 'border-dashed' : ''}`}
    >
      {(isLive || tag || (match.matchCode && density.showHeader)) && (
        <div className={`flex items-center justify-between border-b border-ink-50 ${density.headerPad} text-[10px] font-bold uppercase tracking-wide`}>
          <span className="text-ink-400">{density.showHeader ? match.matchCode || '' : ''}</span>
          {isLive && (
            <span className={`rounded-full px-1.5 py-px ${density.tv ? 'bg-emerald-600 text-white' : 'bg-rose-100 text-rose-700'}`}>
              Live{match.court ? ` · Court ${match.court}` : ''}
            </span>
          )}
          {tag && <span className="text-ink-500">{tag}</span>}
        </div>
      )}
      {rows}
    </div>
  );
}

// One elbow: the shared right border's top half meets round r's upper match,
// the bottom half meets its lower match, and a stub reaches across the gap
// to round r+1's match, centered in this same span.
function ConnectorElbow({ height, width, hidden = false }) {
  const stubW = Math.max(6, Math.round(width * 0.6));
  return (
    <div className={`relative flex shrink-0 flex-col ${hidden ? 'invisible' : ''}`} style={{ height, width }}>
      {/* The two matches it joins sit centered in the top and bottom half. */}
      <div className="mt-auto h-1/4 rounded-tr-lg border-r-2 border-t-2 border-ink-200" />
      <div className="mb-auto h-1/4 rounded-br-lg border-r-2 border-b-2 border-ink-200" />
      <div className="absolute top-1/2 h-0.5 -translate-y-1/2 bg-ink-200" style={{ right: -stubW, width: stubW }} />
    </div>
  );
}

// As tall as a round's title, so the lines start level with its boxes.
function HeaderSpace({ density }) {
  return (
    <div aria-hidden="true" className={`invisible w-0 ${density.headerMb} ${density.headerText}`}>
      &nbsp;
    </div>
  );
}

// A round transition needs one elbow per match in the NEXT round (each
// pairing two of the current round's matches into one) — not a single
// elbow for the whole column — so every pair gets its own connecting line,
// stacked to fill the same total column height as the rounds either side.
function Connector({ nextRound, round1Count, density, prevRound }) {
  const height = slotHeight(nextRound, round1Count, density.matchH);
  // Double Elimination's losers bracket has rounds where the count doesn't
  // halve (losers from the winners bracket drop in 1-to-1): a straight line
  // per match there instead of an elbow per pair.
  if (prevRound && prevRound.matches.length === nextRound.matches.length) {
    return (
      <div className="flex shrink-0 flex-col">
        <HeaderSpace density={density} />
        {nextRound.matches.map((m, i) => (
          <div key={m.key} className={`flex items-center ${prevRound.matches[i]?.isEmpty || m.isEmpty ? 'invisible' : ''}`} style={{ height, width: density.connectorW }}>
            <div className="h-0.5 w-full bg-ink-200" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div className="flex shrink-0 flex-col">
      <HeaderSpace density={density} />
      {nextRound.matches.map((m, i) => (
        <ConnectorElbow
          key={m.key}
          height={height}
          width={density.connectorW}
          hidden={Boolean(prevRound && prevRound.matches[2 * i]?.isEmpty && prevRound.matches[2 * i + 1]?.isEmpty)}
        />
      ))}
    </div>
  );
}

function RoundColumn({ round, round1Count, density, fullNames, minWidth = 0 }) {
  const height = slotHeight(round, round1Count, density.matchH);
  return (
    <div className="flex min-w-0 flex-1 flex-col" style={{ maxWidth: density.tv ? 330 : fullNames ? 280 : 224, minWidth }}>
      <div className={`${density.headerMb} text-center font-bold uppercase tracking-wide text-ink-500 ${density.headerText}`}>{round.label}</div>
      <div className="flex flex-1 flex-col">
        {round.matches.map((m) => (
          <div key={m.key} className="flex items-center justify-center px-1" style={{ height }}>
            <MatchBox match={m} fullNames={fullNames} density={density} />
          </div>
        ))}
      </div>
    </div>
  );
}

// tree: one entry of buildBracketTreesForCategory(...).trees — { key,
// title, rounds, thirdPlace? }.
// One side of a Double Elimination bracket: round columns joined by
// connectors, the same layout as a Single Elimination tree.
function SideColumns({ rounds, density, fullNames, trailing = null }) {
  const round1Count = rounds[0]?.matches.length || 1;
  const columns = [];
  rounds.forEach((round, i) => {
    columns.push(<RoundColumn key={round.id} round={round} round1Count={round1Count} density={density} fullNames={fullNames} minWidth={fullNames ? 140 : 132} />);
    if (i < rounds.length - 1) columns.push(<Connector key={`${round.id}-c`} prevRound={round} nextRound={rounds[i + 1]} round1Count={round1Count} density={density} />);
  });
  return (
    <div className="flex min-w-0 items-start gap-0">
      {columns}
      {trailing}
    </div>
  );
}

function SideTitle({ children, density }) {
  return <div className={`mb-2 px-1 font-display font-bold uppercase tracking-wide text-ink-700 ${density.headerText}`}>{children}</div>;
}

// Double Elimination (tree.kind 'double', see utils/doubleElimination.js):
// the winners bracket on top with the finals to its right, the losers
// bracket underneath — the classic layout. Wider than a Single Elimination
// tree (the losers side has twice the rounds), so it scrolls sideways
// rather than squeezing boxes past legibility.
// `side` ('upper' | 'lower') draws just one half, for screens that show the
// two brackets one at a time (BracketTreeSlides); leave it out for both.
function DoubleEliminationTree({ tree, fullNames, side, tv }) {
  // Always show match codes here: placeholders point at them ("Loser of A5").
  // Showing the code line costs ~22px a box, so the slot grows to fit it.
  const slots = Math.max(tree.rounds[0]?.matches.length || 0, tree.losers[0]?.matches.length || 0);
  const base = tv ? (slots > 8 ? TV_DENSE : TV) : densityFor(tree);
  const density = {
    ...base,
    showHeader: true,
    bothPlayers: true,
    matchH: base.showHeader ? base.matchH : base.matchH + 22,
    // Many rounds side by side leave room for first names only.
    firstNames: Boolean(tv) && (side === 'lower' ? tree.losers : tree.rounds).length >= 6,
  };
  if (tree.style === 'split') return <SplitTree tree={tree} density={density} fullNames={fullNames} side={side} />;
  const showUpper = side !== 'lower';
  const showLower = side !== 'upper' && tree.losers.length > 0;
  const finals = <FinalsColumn tree={tree} density={density} fullNames={fullNames} />;
  return (
    <div className="w-full overflow-x-auto pb-2">
      <div className="flex min-w-full flex-col gap-6 px-1 pt-1">
        {showUpper && (
          <div>
            {!side && <SideTitle density={density}>Upper bracket</SideTitle>}
            <SideColumns rounds={tree.rounds} density={density} fullNames={fullNames} trailing={finals} />
          </div>
        )}
        {showLower && (
          <div className={showUpper ? 'border-t border-ink-100 pt-4' : ''}>
            {!side && (
              <SideTitle density={density}>
                Lower bracket <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold normal-case tracking-normal text-amber-700 ring-1 ring-amber-200">1 life left</span>
              </SideTitle>
            )}
            <SideColumns rounds={tree.losers} density={density} fullNames={fullNames} />
          </div>
        )}
      </div>
    </div>
  );
}

// Grand Final (and Grand Final 2 when it may be needed), then the champion
// once decided. Sits to the right of the Upper bracket.
function FinalsColumn({ tree, density, fullNames }) {
  return (
    <div className="ml-4 flex shrink-0 flex-col justify-center gap-4 self-center" style={{ width: density.tv ? 270 : fullNames ? 200 : 160 }}>
      {tree.finals.map((f) => (
        <div key={f.label}>
          <div className={`${density.headerMb} text-center font-bold uppercase tracking-wide text-ink-500 ${density.headerText}`}>{f.label}</div>
          <MatchBox match={f.match} fullNames={fullNames} density={density} />
        </div>
      ))}
      {tree.champion && (
        <div className="rounded-xl bg-amber-50 px-3 py-2 text-center ring-1 ring-amber-200">
          <div className={`font-bold uppercase tracking-wide text-amber-700 ${density.headerText}`}>Champion</div>
          <div className={`font-display font-bold text-amber-900 ${density.nameSize}`}>{tree.champion}</div>
        </div>
      )}
    </div>
  );
}

// The end of one split tree: its champion (or the Lower prize winner).
function ChampionTile({ label, name, density, tone = 'amber' }) {
  const tones = {
    amber: ['bg-amber-50 ring-amber-200', 'text-amber-700', 'text-amber-900'],
    sky: ['bg-sky-50 ring-sky-200', 'text-sky-700', 'text-sky-900'],
  }[tone];
  return (
    <div className={`ml-4 shrink-0 self-center rounded-xl px-3 py-2 text-center ring-1 ${tones[0]}`} style={{ width: density.tv ? 220 : 160 }}>
      <div className={`font-bold uppercase tracking-wide ${tones[1]} ${density.headerText}`}>{label}</div>
      <div className={`font-display font-bold ${tones[2]} ${density.nameSize}`}>{name || 'To be decided'}</div>
    </div>
  );
}

// Split Double Elimination: the placement round first, then who it sent where
// (once it's all in), then the Upper bracket and the Lower bracket (its own
// prize), each a plain knockout tree. With a Grand Final (tree.grandFinal)
// the two champions meet in the finals to the right of the Upper bracket;
// without one, the Upper champion takes the title (optional 3rd place).
// With `side`, only that bracket's tree: the slides come after the placement
// round, which has its own screen (PlacementBoard), and name themselves.
function SplitTree({ tree, density, fullNames, side }) {
  const showUpper = side !== 'lower';
  const showLower = side !== 'upper' && tree.losers.length > 0;
  const showPlacement = !side && tree.placement.length > 0;
  const showResults = !side && Boolean(tree.placementResults);
  const upperTrailing = tree.grandFinal ? (
    <FinalsColumn tree={tree} density={density} fullNames={fullNames} />
  ) : (
    <div className="flex shrink-0 flex-col gap-4 self-center">
      <ChampionTile label="Champion" name={tree.champion} density={density} />
      {tree.thirdPlace && (
        <div className="ml-4" style={{ width: fullNames ? 200 : 160 }}>
          <div className={`${density.headerMb} text-center font-bold uppercase tracking-wide text-ink-500 ${density.headerText}`}>3rd Place</div>
          <MatchBox match={tree.thirdPlace} fullNames={fullNames} density={density} />
        </div>
      )}
    </div>
  );
  return (
    <div className="w-full overflow-x-auto pb-2">
      <div className="flex min-w-full flex-col gap-6 px-1 pt-1">
        {showPlacement && (
          <div>
            <SideTitle density={density}>Placement round</SideTitle>
            <div className="flex flex-wrap gap-3">
              {tree.placement[0].matches
                .filter((m) => !m.isEmpty)
                .map((m) => (
                  <div key={m.key} style={{ width: fullNames ? 220 : 180 }}>
                    {/* Nobody is out yet: the loser plays on in the Lower bracket. */}
                    <MatchBox match={m} fullNames={fullNames} density={{ ...density, noStrike: true }} />
                  </div>
                ))}
            </div>
            <p className="mt-2 px-1 text-xs text-ink-500">Winners go to the Upper bracket, losers to the Lower bracket.</p>
          </div>
        )}
        {showResults && (
          <div className="grid gap-2 sm:grid-cols-2" aria-label="Placement results">
            {[
              ['Upper bracket', tree.placementResults.upper, 'bg-emerald-50 ring-emerald-200 text-emerald-800'],
              ['Lower bracket', tree.placementResults.lower, 'bg-sky-50 ring-sky-200 text-sky-800'],
            ].map(([title, names, tone]) => (
              <div key={title} className={`rounded-xl px-3 py-2 ring-1 ${tone}`}>
                <div className="text-[11px] font-extrabold uppercase tracking-wide">
                  {title} · {names.length}
                </div>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {names.map((n) => (
                    <li key={n} className="rounded-full bg-white/80 px-2.5 py-0.5 text-xs font-semibold text-ink-800 ring-1 ring-black/5">
                      {n}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
        {showUpper && tree.rounds.length > 0 && (
          <div className={showPlacement || showResults ? 'border-t border-ink-100 pt-4' : ''}>
            {!side && <SideTitle density={density}>{tree.grandFinal ? 'Upper bracket' : 'Upper bracket · for the title'}</SideTitle>}
            <SideColumns rounds={tree.rounds} density={density} fullNames={fullNames} trailing={upperTrailing} />
          </div>
        )}
        {showLower && (
          <div className={showUpper ? 'border-t border-ink-100 pt-4' : ''}>
            {!side && <SideTitle density={density}>
              Lower bracket · {tree.lowerPrize}
              {tree.grandFinal && (
                <span className="ml-2 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-bold normal-case tracking-normal text-amber-700 ring-1 ring-amber-200">
                  Winner plays the Grand Final
                </span>
              )}
            </SideTitle>}
            <SideColumns
              rounds={tree.losers}
              density={density}
              fullNames={fullNames}
              trailing={<ChampionTile label={tree.lowerPrize} name={tree.lowerChampion} density={density} tone="sky" />}
            />
          </div>
        )}
      </div>
    </div>
  );
}

export default function BracketTreeView({ tree, fullNames = false, side, tv = false }) {
  if (tree.key === 'PO') return <PlayoffLadderView tree={tree} />;
  if (tree.kind === 'double') return <DoubleEliminationTree tree={tree} fullNames={fullNames} side={side} tv={tv} />;

  const density = densityFor(tree);
  const round1Count = tree.rounds[0]?.matches.length || 1;

  const columns = [];
  tree.rounds.forEach((round, i) => {
    columns.push(<RoundColumn key={round.id} round={round} round1Count={round1Count} density={density} fullNames={fullNames} />);
    if (i < tree.rounds.length - 1) columns.push(<Connector key={`${round.id}-c`} nextRound={tree.rounds[i + 1]} round1Count={round1Count} density={density} />);
  });

  return (
    <div className="w-full pb-1">
      <div className="flex w-full items-start gap-0 px-1 pt-1">
        {columns}
        {tree.thirdPlace && (
          <div className="ml-6 flex shrink-0 flex-col self-center">
            <div className={`${density.headerMb} text-center font-bold uppercase tracking-wide text-ink-500 ${density.headerText}`}>3rd Place</div>
            <MatchBox match={tree.thirdPlace} fullNames={fullNames} density={density} />
          </div>
        )}
      </div>
    </div>
  );
}
