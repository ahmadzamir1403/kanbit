import { memo, type ReactNode } from 'react';

export const LOOP_MS = 10_000;
const width = 84;
const track = width + 26;
const tau = Math.PI * 2;
const ink = 'var(--text-primary)';
const hair = 'var(--accent-hover)';
const pink = '#f792b9';
const fur = '#ffc98e';
const grass = 'var(--text-muted)';

function smooth(t: number, start: number, end: number) {
  const x = Math.max(0, Math.min(1, (t - start) / (end - start)));
  return x * x * (3 - 2 * x);
}

// Integrate a smooth acceleration ramp, cruise, then brake to a stop.
function lap(time: number, start: number, end: number) {
  const t = Math.max(0, Math.min(1, (time - start) / (end - start)));
  const ramp = 0.15;
  const accelerate = (x: number) => (ramp * x ** 3 * (1 - x / 2)) / (1 - ramp);
  if (t < ramp) return accelerate(t / ramp);
  if (t > 1 - ramp) return 1 - accelerate((1 - t) / ramp);
  return (t - ramp / 2) / (1 - ramp);
}

// Move complete glyph groups between character cells, keeping the type sharp.
function Layer({
  x,
  y,
  color,
  opacity,
  children,
}: {
  x: number;
  y: number;
  color?: string;
  opacity?: number;
  children: ReactNode;
}) {
  return (
    <span
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        color,
        opacity,
        transform: 'translate3d(' + x + 'ch,' + y + 'em,0)',
      }}
    >
      {children}
    </span>
  );
}

const Ground = memo(function Ground() {
  return (
    <Layer x={1} y={18} color={grass}>
      {[
        '    (*)    ,                                                        (*)    ,',
        '  . \\|/ . \\/  .  .   . .    .    .   .   .  .   .   .  .   .    .  \\|/ . \\/   .',
      ].join('\n')}
    </Layer>
  );
});

const hairArt = [
  '       .-^^^^-.',
  '  .--./        \\.-.',
  ' /   /  /|  |\\  \\  \\',
  ' |  |__/ |_/  \\__| |',
  ' |  | (         )| |',
  ' /  |  \\       / | \\',
  "/_/\\|   '-----'  |\\_\\",
].join('\n');

const steps = [
  ['     /   |', '   _/    |_', "  '      '-"],
  ['    /    \\', '  _/      \\_', " '         '-"],
  ['   _/    \\_', "  /        '-", " '"],
  ['    /    |', '   /     |', "  '-     '-"],
  ['     |  /', '     | /', '     |/_'],
  ['    /   \\', '   /     \\_', "  '-      '-"],
  ['   _/    \\_', "  /        '-", " '"],
  ['    /    |', '   /     |_', "  '-      '-"],
].map((lines) => lines.join('\n'));

function Girl({ t }: { t: number }) {
  const distance = track * lap(t, 3.8, 9.15);
  const x = (23 + distance) % track;
  const running = t >= 3.8 && t < 9.15;
  const startled = t >= 3 && t < 3.95;
  const blink = (t > 1.35 && t < 1.52) || (t > 6.35 && t < 6.48);
  const stride = distance / 12;
  const step = Math.floor(stride * steps.length) % steps.length;
  const swing = Math.sin(tau * stride);
  const speed = smooth(t, 3.8, 4.35) - smooth(t, 8.6, 9.15);
  const lift = smooth(t, 2.83, 3.18) - smooth(t, 9.16, 9.62);
  const bob = speed * (0.2 + 0.52 * swing ** 2);
  const reach = 1 - smooth(t, 2.58, 3.02) + smooth(t, 9.26, 9.83);
  const rub = 1 - Math.cos(tau * t * 1.2);
  const hand = 1 + (3 + rub) * reach;
  return (
    <Layer x={x >= width ? x - track : x} y={6 - lift - bob} color={ink}>
      <Layer x={0} y={0.09 * Math.sin(tau * t) - bob * 0.12}>
        <Layer x={0} y={0} color={hair}>
          {hairArt}
        </Layer>
        <Layer x={1} y={1} color={pink}>
          {'><'}
        </Layer>
        <Layer x={8} y={4}>
          {blink
            ? ' -   -'
            : startled
              ? ' O   O'
              : running
                ? ' >   <'
                : ' ^   ^'}
        </Layer>
        <Layer x={9} y={5} color={pink}>
          {startled ? ': o :' : ': w :'}
        </Layer>
      </Layer>
      <Layer x={7} y={7} color={hair}>
        {'/|     |\\\n |     |'}
      </Layer>
      <Layer x={9} y={7} color={pink}>
        {'>o<'}
      </Layer>
      <Layer x={5} y={9} color={hair}>
        {' /_|_|_|_\\'}
      </Layer>
      <Layer x={5} y={10} color={hair}>
        (_________)
      </Layer>
      <Layer x={7} y={11} opacity={running ? 0 : lift}>
        {' /    |'}
      </Layer>
      {running ? (
        <>
          <Layer x={4 + swing * 0.55} y={7.2 + swing * 0.38}>
            {swing < 0 ? 'o--/' : ' o-/'}
          </Layer>
          <Layer x={16 - swing * 0.55} y={7.2 - swing * 0.38}>
            {swing < 0 ? '\\_o' : '\\--o'}
          </Layer>
          <Layer x={4} y={10 + lift}>
            {steps[step]}
          </Layer>
          <Layer x={-2} y={12 + lift} color={grass} opacity={speed}>
            {step % 4 < 2 ? ". ' " : ' .'}
          </Layer>
        </>
      ) : (
        <>
          <Layer x={4} y={8}>
            {' \\_o'}
          </Layer>
          <Layer x={4} y={11 + lift}>
            {'  /      /\n(_/    (_/'}
          </Layer>
          <Layer x={16} y={7}>
            <span
              style={{
                display: 'inline-block',
                transformOrigin: 'left',
                transform: 'scaleX(' + hand / 5 + ')',
              }}
            >
              -----
            </span>
            <Layer x={hand} y={-0.12 * rub * reach}>
              {'(_)'}
            </Layer>
          </Layer>
          {startled && (
            <Layer x={22} y={1} color={pink}>
              !!
            </Layer>
          )}
        </>
      )}
    </Layer>
  );
}

const paws = [
  '   / /  | |',
  '  / /    \\ \\',
  ' _/ /    \\ \\_',
  '   > >  / /',
  '    > > <<',
  '   / /  \\ \\',
  ' _/ /    \\ \\_',
  '  / /    | |',
];

function Kitten({ t }: { t: number }) {
  const distance = track * lap(t, 3, 8.1);
  const x = (34 + distance) % track;
  const stride = distance / 10;
  const speed = smooth(t, 3, 3.45) - smooth(t, 7.65, 8.1);
  const jump = Math.max(0, 1 - ((t - 6.85) / 0.53) ** 2) * 3;
  const bounce = 0.55 * Math.sin(tau * stride) ** 2 * speed;
  const curious = t >= 2.55 && t < 3;
  const rise = (t * 1.2 + 0.34) % 1;
  const pet = 1 - smooth(t, 2.35, 2.6) + smooth(t, 9.55, 9.93);
  if (t >= 3 && t < 8.1) {
    return (
      <Layer x={x >= width ? x - track : x} y={14 - jump - bounce} color={fur}>
        <Layer x={0} y={0}>
          {"          /\\_/\\\n ~. _____( o.o )\n  \\/      > ^ <\n   '------'"}
        </Layer>
        <Layer x={0} y={4}>
          {paws[Math.floor(stride * paws.length) % paws.length]}
        </Layer>
        <Layer x={-4} y={2} color={grass} opacity={speed}>
          {'--\n  -'}
        </Layer>
      </Layer>
    );
  }
  return (
    <Layer x={42} y={14} color={fur}>
      <Layer x={0} y={0.1 * Math.sin(t * tau * 1.2) * pet}>
        {'  /\\_/\\\n' + (curious ? ' ( O.O )' : ' ( -.- )') + '\n  > ^ <_'}
      </Layer>
      <Layer x={0} y={3}>
        {' /      \\\n(_|_|___/'}
      </Layer>
      <Layer x={9} y={4}>
        _/
      </Layer>
      <Layer x={10.6 + 0.55 * Math.sin(t * tau)} y={2}>
        {'.\n)'}
      </Layer>
      {curious && (
        <Layer x={9} y={-2} color={pink}>
          !
        </Layer>
      )}
      <Layer
        x={6 + 2 * rise}
        y={-4 - 4 * rise}
        color={pink}
        opacity={pet * Math.sin(Math.PI * rise)}
      >
        {rise < 0.85 ? '<3' : '*'}
      </Layer>
    </Layer>
  );
}

export function CatChase({ t }: { t: number }) {
  return (
    <pre
      className="relative m-0 h-[20em] w-[84ch] overflow-hidden whitespace-pre text-[min(1.82vw,3vh,20px)] leading-none"
      aria-label="A girl pets a kitten, then chases it around a meadow"
    >
      <Ground />
      {[
        [6, 8],
        [17, 3],
        [64, 5],
        [76, 10],
        [37, 1],
        [53, 3],
      ].map(([x, y]) => (
        <Layer
          key={x}
          x={x}
          y={y}
          color={grass}
          opacity={0.65 + 0.35 * Math.sin(x + t * Math.PI)}
        >
          {x % 2 ? '+' : '.'}
        </Layer>
      ))}
      <Girl t={t} />
      <Kitten t={t} />
    </pre>
  );
}
