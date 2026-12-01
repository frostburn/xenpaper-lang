# xenpaper-lang

`xenpaper-lang` parses Xenpaper 3's microtonal score language and evaluates
scores for playback and notation. This standalone package started with the
[`xenpaper-lang/` directory in Xenpaper 3 at `0f63c46`](https://github.com/frostburn/xenpaper3/tree/0f63c461cc1c6163d9c6271ec48bc8a714a70cbe/xenpaper-lang).
The [history archive](https://github.com/frostburn/xenpaper-lang/tree/setup/import-language-history) contains the 130 earlier language commits with their original authors and dates.

## Processing a score

Install the current development version from GitHub.

```sh
npm install github:frostburn/xenpaper-lang
```

Import the public API from `xenpaper-lang` in an ES module. Parse a score and
expand it to events with exact beat positions and durations.

```ts
import { expandToBeatEvents, parse } from 'xenpaper-lang'

const program = parse('{31edo} C E^5 G')
const result = expandToBeatEvents(program)

if ('score' in result) {
  console.log(result.score.duration, result.score.events)
} else {
  console.error(result.diagnostics)
}
```

`parse()` collects source comments and throws a Peggy syntax error for invalid
source. Editors can use `tryParse(source, { grammarSource: file })`. On success,
the result contains `program` and an empty `diagnostics` array. A syntax error
returns a diagnostic with code `XP_SYNTAX`, severity `error`, and a source
range. Runtime stages use the same diagnostic format.
Staff notation and audio scheduling are separate projections of the parsed
source. `evaluateScoreShape()` produces an abstract, exact-duration notation
tree; dynamics remain zero-duration annotations and velocity never changes a
notation attack. `constructStaffNotationShape()` converts that tree to
renderer-independent staff data.

Staff nodes carry `origins` linking them to the source text. Each origin has
a role and a range with the source identity and start and end offsets.
Generated spacing may have an empty origin list. Meter and tempo keep their
display `text` on staff annotations. Narrow on `marker === 'time-signature'`
to read `numerator` and `denominator`, or `marker === 'tempo'` to read the
exact `bpm` fraction. Playback markers use the same fields alongside their
`label`. Barline markers expose `style` and dynamic markers expose `mark`.

`evaluateProgramSemantics()` expands repeats and evaluates the score once,
returning its exact-duration tree and prevailing context. `expandToBeatEvents()`
projects those semantics into notes and structural markers, including dynamics,
articulation and groove, still on a rational grid. Neither API schedules audio
or converts beats to seconds. `expandRepeats()` is also available for tooling
that needs source occurrences and their expansion paths.

Playback events inside repeats carry an `expansionPath` from the outermost
repeat to the innermost. Each step has a `repeatOffset`, a zero-based
`iteration`, and the repeat's `source` when supplied. For `C :|` both notes
refer to the written C, and their paths identify iterations 0 and 1. The path
describes the onset of a tied note. Code that walks a successful
`expandRepeats(program)` result can narrow each expanded node by its `type`.
Deferred code such as a function body retains its written syntax until execution
reaches it.

For AST consumers, `FunctionBody.statements` contains every statement in source
order, including a trailing `ReturnStatement`. Consecutive implicit repeats
share a `RepeatChain` whose `repeats` array contains each written `Repeat`
once. Runtime consumers can also read older trees with `returnStatement` or
`replayPrefix` fields. A repeat's `startMarkerLocation` points to the written
`|:` or is `null` for an implicit start. The opening barline generated for an
implicit start has a zero-width span.

## Development

From a fresh checkout, use a supported Node.js release (for example, Node 24.12
or newer in the 24.x line). Install the locked dependencies and run the language
tests, then build the JavaScript and TypeScript declarations.

```sh
npm ci
npm test
npm run build
```

`npm run check` checks formatting, lint, and types, runs the language tests,
and verifies the npm tarball. Use `npm run test:package` to run just the
tarball check from a separate consumer.

### Inspecting playback events

From the source checkout, run `npm run build` to pick up runtime changes, then
pass a score file to the event dumper.

```sh
node scripts/dump-events.mjs example.xp
node scripts/dump-events.mjs --json example.xp > example.events.json
```

Pass a short score directly with `--source` (`-e`).

```sh
node scripts/dump-events.mjs --json --source '[C D E] F='
```

The table shows notes and markers in playback order, with each event's first
source location as `line:column`. Pitched notes use cents relative to the default root
(C4), and explicitly authored frequencies display in Hz. When a score contains
glissandi, a second table shows each segment's performed start and end beats,
duration, pitches, and easing curve. The `Source` column identifies the owning
note's first source location.

```sh
node scripts/dump-events.mjs -e '@2 @gliss 0 7 12'
node scripts/dump-events.mjs -e '@groove([0=0]) @2 @gliss 0 7 12'
```

The glide ends at beat `1/2` on the straight grid and beat `2/3` with the groove.

JSON preserves all source spans and pitch automation. It writes exact beat
positions, durations, and dynamics as fraction strings for comparison across
runs. Diagnostics go to stderr. Syntax and evaluation errors exit with status 1.

For sample scores, repeat `--sample NAME` for each configured sample. The event
label identifies the sample, and the pitch reflects the runtime's degree-zero
placeholder. The dumper is available in the source checkout for development.

Add `--piano-roll` to see time flowing downward and pitch rising left to right.

```sh
node scripts/dump-events.mjs --piano-roll example.xp
node scripts/dump-events.mjs --piano-roll -e '{31edo} [C E G] (C, G)='
node scripts/dump-events.mjs --piano-roll --no-color example.xp
```

The piano roll uses ANSI colors by default. Use `--no-color` for plain Unicode output.
Rows are labeled with exact beats. The display adds guide rows between events
and spaces those guides farther apart for longer scores. Each attack is labeled
with its pitch, so notes sharing a column are still distinguishable. Glides
are drawn as straight segments between their pitch endpoints.

## Shared rhythm grammars

The pitched and sample languages share document sequencing, parallel branches,
normalized groups, repeats, rests, continuations, postfix marks, and directives.
Write `()` for an empty parallel, which takes no time, and `(C,)` for a
parallel with one branch. `(C)` groups a single expression.

Callers enumerate sample names when parsing. Without that option, `bd` retains
its pitched meaning as B half-flat.

```ts
import { parse } from 'xenpaper-lang'

parse('bd') // B half-flat
parse('|:@x2 [bd sd] :|, hh', { drumSamples: ['bd', 'sd', 'hh'] })
```

Pitch-context blocks also support `tuning *<- factor`. For example,
`{tuning *<- 102%}` stretches the active scale, prime mapping, equave, ups/lifts,
and MOS intervals to 102% of their current size in pitch-space while leaving the
root frequency fixed.

Temperament presets such as `{19edo}` change the numbered scale and prime
mapping while preserving the active key signature and Diamond-MOS notation.
Use `@clef(treble)` to switch from a Diamond-MOS staff to treble.

## Global grid context

`evaluateInitialization()` compiles an enclosing zero-duration source, or a
global timeline with `allowDuration: true`. Pass the returned `initialization`
to another initialization or to score evaluation. A clip's `beatOffset` is an
exact `Fraction`. Global context is selected at absolute grid positions. A
child initialization reports errors encountered under a timed parent state.
Local groups and function calls retain their scopes.

```ts
import { evaluateInitialization, expandToBeatEvents, parse } from 'xenpaper-lang'

const global = evaluateInitialization(parse('{19edo};{12edo}'), {
  allowDuration: true,
  timeSignature: { numerator: 4, denominator: 4 },
})
const result = expandToBeatEvents(parse('D D D D D D'), {
  initialization: global.initialization,
})
```

Global changes remain in force until another authored change. There is no
implicit looping or inferred final segment: write `|: {19edo};{12edo}; :|` to
repeat those two measures. This applies equally to tuning, meter, tempo, and
groove changes. A groove's own rhythmic template still cycles while active.

`evaluateTimeline()` enables global `@tempo` directives and exposes typed tempo
and meter changes at exact grid positions. Tempo only affects the renderer's
conversion to seconds. `gridMeasureBoundaries()` enumerates rational measure
positions without floating-point accumulation. Bar rests and barline checks
use the same prevailing meter during evaluation.

The entry beat of an outer normalized slot selects globally bound phrases,
function arguments, and control flow for that slot and its nested slots.
A timed reassignment can replace a phrase when a later slot or repeat
occurrence enters with the new binding. A single-note expression can read a
new note value at its final attack beat. Local declarations and assignments
take precedence in their lexical scope, and function closures retain their
captured bindings.

The global timeline applies to expanded note positions, including repeats and
stretched slots. For example, the continuation in `[. 1d]=` places `1d` at beat 1
relative to the clip. A global tuning change at that beat applies to the note.

The lower-level literal, expression, pitch, FJS, directive, and notation helpers
are exported for focused tooling and tests. There is not yet a single
`compile(source)` convenience API; consumers must call `parse()` themselves.

Arithmetic expressions provide `pitch(ratio)` to convert a positive scalar
ratio to a pitch displacement, `ratio(offset)` for the inverse conversion, and
`sqrt(quantity)` for a square root. `sqrt()` retains an exact monomial when the
value model is closed under the operation and halves the quantity's dimensions.
The built-in identifier `pi` evaluates to the dimensionless real constant π.

For a positive modulus `m`, `mod` wraps to `[0, m)` and `modc` wraps to
`(0, m]`. For positive ratios and an equave `e` greater than one, `rd` wraps
to `[1, e)` and `rdc` wraps to `(1, e]`. Reduction preserves exactness when
both operands are exact and also supports inexact ratios. All four operators
apply elementwise to containers.

`a @to b` rounds to the nearest multiple of `b` in linear space. It treats
pitch offsets as frequency ratios while rounding. The `@` distinguishes the
operator from the Diamond-MOS pitch `to`. `a by b` rounds in pitch space
using distance in cents. For ratios, that means rounding to the nearest power
of `b`. Both operators have multiplicative precedence, apply elementwise to
containers, and choose the higher value at a midpoint. `@to` requires a nonzero
step. `by` takes positive ratios or pitch offsets, with a non-unison step.

Built-in calls use the same contextual coercions as annotated function
parameters: a bare integer passed to `pitch()` is a scalar ratio, one passed to
`ratio()` is a scale degree, and the combination count in `kCombinations()` is
an integer. `sorted(container)`, `arrayMap(callback, container)`, and
`arrayReduce(callback, container, initial?)` require containers. `sorted`
returns a copy in ascending order. Existing scores can still use `sort`.

`flat(container)` returns a copy with one level of nesting removed. It opens
each immediate child container once, in order, and keeps the outer container's
musical structure. Comma groups keep their nesting unless you call `flat`
explicitly. For example, `items <- flat((items, value))` adds a scalar to a
flat container inside a function.

`asSequence(container)` plays the elements one after another.
`asParallel(container)` starts them together. Both preserve the elements
and their order, drop any slot wrapper on the outer container, and keep the
structure of nested elements.

`name <- expression` updates an existing score variable without consuming
time. Selected branches and loop bodies can update outer variables, including
accumulators. A `let` within a block still introduces a local binding. Updates
take effect at the assignment's position, so earlier notes and clips starting
earlier keep their original lexical values.

## Comparisons and control flow

Use `@eq`, `@ne`, `@lt`, `@le`, `@gt`, and `@ge` for equality,
inequality, and ordering. They are infix operators in the ordinary expression
grammar, so they work in bindings, function calls, and conditions. Arithmetic
binds first. Write one comparison per expression or use parentheses to group
comparisons explicitly.

```text
let selected <- 1 + 2 @eq 3
if(selected) {
  C E G
} elif(eq @lt e) {
  D F A
} else {
  C F G
}
```

The bare token `eq` still spells a pitch. Comparisons use the active tuning
for named pitches, compare quantities of compatible dimensions, and return the
same Boolean values used by `true` and `false`. A comparison result cannot be
played as a note. Bare integers in comparisons are scalars. Use the `d` suffix
to compare scale degrees, as in `12d @eq 2/1`.

Control keywords are bare and case-sensitive, like `fn` and `ret`.
An `if` block runs the first truthy branch. Both `elif` and `else` are
optional. Each branch uses braces, like a function body. Blocks can nest and
can contain pitch-context changes such as `{19edo}`. Indentation is optional.

```text
let melody <- [C E G]
for(index in melody) {
  melody[index]
}

for(note of melody) {
  note
}

let index <- 0/1
while(index @lt 3) {
  C D E
  let index <- index + 1
}
```

`for(name in expression)` visits a container's zero-based indices.
`for(name of expression)` visits its elements in order. Both evaluate the
container expression once before the loop. Empty containers run no iterations.
Xenpaper currently has positional containers. Use `|: ... :|` for musical repeats.

The prelude's `range(end)`, `range(start, end)`, and `range(start, end, step)`
return a sequence of integers with an exclusive end. The default start is
`0` and the default step is `1`. A positive step counts up and a negative
step counts down. A range is empty when its start is already at or past its
end in the direction of the step. A zero step is an error. The range uses
the harmonic segment expansion limit of 10,000 elements.

```text
let melody <- (C D E F G)
for(index of range(4, -1, -2)) {
  melody[index]
}
```

`while(condition)` tests the condition before each iteration. A `let` in the
body can shadow a binding for the next condition and iteration. Those bindings
are local to the loop. An initially false condition emits no music, and a loop
that never becomes false reports an expansion-limit error.

Names declared in an `if` branch or an `for` iteration stay in that scope,
including the `for` binding. Prevailing musical settings carry forward from any
executed block. Control flow shares an execution limit across nested blocks.

Both loops can have an optional `else { ... }` after the body. The else runs
once if a `for` exhausts its container or a `while` condition becomes false.
That includes zero iterations and completion after a `continue`. A
`break` exits the innermost loop and skips its else. A `continue` skips the
rest of the current iteration. Music already emitted by the iteration stays.

```text
for(note of [C D E]) {
  if(note @eq D) { continue }
  if(note @eq E) { break }
  note
} else {
  G
}
```

A loop's else runs outside that loop's body and local bindings. In a nested
loop, a jump in its else can target an enclosing loop body. Jumps can pass
through a sequential group, while functions, score templates, parallel
branches, and normalized slots need a loop of their own.

Use `@not value` to negate a truth value. Parenthesize arithmetic or a
comparison you want to negate as a unit, for example `@not (guide mod root)`.
Use `@and` and `@or` to combine conditions or select values. `x @and y`
returns `x` if `x` is falsy and `y` otherwise. `x @or y` returns `x` if `x`
is truthy and `y` otherwise. Both use the same truth test as `if` and
evaluate `y` only when it supplies the result. For example, `0/1 @or 3/2`
returns the ratio `3/2`, which can be played as a note. Comparisons bind
before `@and`, and `@and` binds before `@or`.

Use `try { ... } catch(message) { ... }` to recover from an evaluation error.
`throw(message)` raises an error with a string message. A handler can read
that message or omit the binding with `catch { ... }`. A failed `try`
discards its emitted score and binding updates, including when evaluation
of a `ret` operand fails. A successful `try` keeps them and skips the handler.
Expansion limits, recursion, invalid control flow, and invalid continuations
stop evaluation.

```text
try {
  throw(<<missing >> + «theme»)
} catch(message) {
  if(message @eq «missing theme») { C E G }
}
```

`print(...)` sends any number of evaluated arguments to `console.log`.
It displays containers in Xenpaper syntax, preserving their structure.
For example, `print((1 2), [1 2], [1, 2])` displays `(1 2)`, `[1 2]`, and `[1, 2]`.
`warn(message)` takes a string and adds an `XP_WARN` diagnostic with severity
`warning` and the source range of the call. Hosts receive it in the same
`diagnostics` array as errors. Both calls return `()` and take no score time.
They can be used on their own in a score or in a function body before `ret`.

```text
print(«Guide tone», 12)
warn(«Check the tuning of this chord.»)
C E G
```

Harmonic segments are iterable ratio containers in value expressions.
`for(harmonic of 1::5) { ... }` visits 1 through 5, while `5::8` supplies
`1/1`, `6/5`, `7/5`, and `8/5`. When played directly in a score, the
segment remains a chord.

Arithmetic between two harmonic chord values pairs their notes in order and
requires the same number of notes in each chord. This applies to written
chords, bindings, and function results. To multiply every pair of harmonics,
multiply each note of one chord by the whole second chord, flatten the result,
and play the products in parallel.

```text
let higher <- 6::8
asParallel(flat(arrayMap((note) => note * higher, 4::5)))
```

The fallback operator `al` uses the left operand whenever it has a value.
When the left operand is `niente`, Xenpaper evaluates and plays the right
operand. For example, `C al [D E]` plays a single C.

The prelude's scale builders `cps` and `eulerGenus` return plain sequences.
Play a result directly to hear one degree per current slot, or wrap the call
in brackets to fit the run into one slot. Use `asParallel(eulerGenus(45))`
to hear the degrees as a chord.

The prelude defines `eulerGenus(guide, root <- 1/1, equave <- 2/1)`. It derives
a scale from the guide tone's divisors, rotates it to the root, and reduces it
into the equave. The guide and root are positive integers, the root must
divide the guide, and the equave must exceed one. The result omits unison
and ends at the equave because a Xenpaper scale already has an implicit unison.
The reduced guide is subject to the harmonic segment limit of 10,000 members.

```text
{scale <- eulerGenus(45)}
0 1 2 3 4 5 6
```

`currentScale()` returns the prevailing scale as a sequence of realized pitch
offsets in degree order. The sequence includes the final scale entry and omits
implicit unison.
`currentEquave()` returns the pitch offset used when degrees wrap, which can
differ from the last scale entry. These values can be saved and used later.

Scale entries can mix pitch intervals and positive frequency quantities.
Xenpaper divides each frequency by the active root frequency when it assigns
the scale. The resulting pitch offsets follow later root changes.

```text
{root <- 220Hz; scale <- 275Hz 330Hz 440Hz}
0 1 2 3
```

Those degrees play 220, 275, 330, and 440 Hz. `currentScale()` returns pitch
offsets for `5/4`, `3/2`, and `2/1`. The final entry sets the equave, so
`currentEquave()` returns the octave.

```text
{12edo}
{scale <- currentScale() @to 1/16}
0 1 4 7 12

{scale <- eulerGenus(45)}
{scale <- currentScale() by 1\31}
0 1 2 3 4 5 6
```

A scale assignment sets the equave to its final entry. Save and restore the
equave explicitly to keep it when replacing or removing that entry.

```text
let period <- currentEquave()
{scale <- currentScale()[slice(0, -1)]; equave <- period}
```

## Note ties

The binary `->` operator sequences two operands and ties matching notes:

```text
(C, E, G) -> (C, F, A)
[C D E] -> [C F E]
```

Both operands must contain notes. A directive, rest, or empty group cannot
serve as an operand on its own. Directives can appear inside a musical operand,
such as `C -> (@p C)`, with their usual group scope.

Barlines may appear on either side of the operator: `C=== | -> C===` and
`C=== -> | C===` both sustain one C across the bar. The barline remains at
the join for notation and meter checks.

Every left-hand note is eligible, including earlier notes inside a tuplet.
Matching uses the evaluated sounding pitch, and searches the entire right
operand. Each matching left note keeps its attack and takes the latest end
of its matching right notes. All matched right attacks are deleted. Unmatched
notes, operand durations, and other attack positions stay intact. For example,
the second line sustains C from pulse 0 to 4/3 and E from 2/3 to 2, while D
and F retain their original subdivisions. Repeated matches on the right extend
the source to the latest matching endpoint.

After a tie with matches, `=` extends the notes that sound through the tie's
end at their existing onsets. A tie with zero matches behaves like a sequence.

Arithmetic and postfix marks bind tighter than `->`; sequencing and parallel
composition bind more loosely. Parenthesize multi-note or chord operands.
Chains associate to the left: `C -> C -> C` is one attack lasting three pulses.
`C= -> C=` is one attack lasting four pulses. Tuplets are normalized before
their note ends are tied, so tying does not stretch their other subdivisions.

## Local declarations and functions

Assignments use `<-`: `let name <- expression`, `{root <- 220Hz}`,
`{scale <- intervals}`, and `MOS{5L2s; L <- 9/8}`. Parameter defaults use
the same arrow, and tuning stretches use `{tuning *<- 102%}`. Whitespace around
the arrow is optional. Bare `=` continues a note; it is not an assignment alias.

Declarations are zero-duration score items:

```text
let fifth <- 3/2
fn transpose(interval, note) { ret note + interval }
transpose(fifth, C) transpose(fifth, D)
```

Use `$` to separate statements on the same line. It takes no time and creates
no notation. Both `let name <- value` and `name <- value` can take sequences
and comma-separated parallel branches. For example, `let chord <- C,E,G`
stores three simultaneous notes. A newline ends a complete value between
items. A comma at the end of a line continues the value onto the next line,
and parentheses allow a value to span multiple lines.

```text
let foo <- 1 $ let bar <- 2 3 $ foo bar
```

```text
let foo <- 1
let bar <- (
  2
  3
)
foo bar
```

Both scores play `1 2 3`.

The patterns `(foo, bar)`, `[foo, bar]`, `(foo bar)`, and `[foo bar]` bind a
container's top-level elements in order. Each name must be distinct, and
the container must have exactly as many elements as the pattern has names.
Write a singleton pattern as `(name,)`.
The elements keep their own rhythm and nesting.

With `<-` on its own, every name in the pattern must already be assignable.
The right-hand side is evaluated once using the previous bindings, and all
targets are updated together. A failed pattern leaves the bindings intact.
This works in scores and in function bodies.

```text
let (foo, bar) <- (0/1, 1/1)
for(index of range(8)) {
  print(foo)
  (foo, bar) <- (bar, foo + bar)
}
```

An implicit repeat starts after the last `$` or `||` in its scope.
`C $ D :|` plays `C D D`. An explicit repeat can span a statement boundary,
so `|: C $ D :|` plays `C D C D`.
In `C :| D :|` both repeat ends refer to the same start, so the score plays
`C C D C C D`.

Parameters may declare coercions and trailing defaults:

```text
fn power(value: ratio, exponent: integer <- 2/1) { ret value ** exponent }
power(3/2) power(3/2, 3/1)
```

The supported coercions are `ratio`, `pitch`, `integer`, `container`, and
`boolean`. Container element coercions may be nested, as in `container<ratio>`.
Coercions are applied while evaluating the argument; for example, bare integers
inside a `container<ratio>` argument are ratios rather than scale degrees.
`niente` passes through a coercion so it can be used as an optional default.
Required parameters cannot follow defaulted parameters.
For the otherwise ambiguous bare integer syntax in a call, `ratio`, `integer`,
and `boolean` parameters interpret the argument as an integer scalar, while an
unannotated or `pitch` parameter receives the active scale degree. Consequently,
`sqrt(4)` is always `2`, while an unannotated `identity(4)` receives degree 4.

The integer suffix `d` explicitly denotes a scale degree: `3d` is degree three,
while `3/1` is a scalar ratio. Unlike bare integers, these literals keep their
degree meaning in arithmetic and under parameter coercion. A `ratio` parameter
receives the degree's tuned frequency ratio, not its index. In the default
12-TET context, `sqrt(2d)` therefore produces the ratio corresponding to `1d`
(100 cents); `pitch(sqrt(2d))` converts it back to a pitch displacement.
Zero and signed degrees use the existing indexing and equave wrapping rules:
`0d`, `-1d`, and `+3d` are valid. Pitch modifiers retain their usual meaning,
as in `^1d`. The suffix is lowercase and must end the numeric token, just like
`e` and `r`. Degrees are integers; `1.5d` remains a sequence of degree 1, a rest,
and degree 5 rather than a fractional degree. Use spaces
around division (`3/1 / 2d`) to distinguish it from ratio and pitch-lift syntax.

`let name <- expression` evaluates the initializer once using the same rules as
score literals: `let second <- 2` stores scale degree two. Use an explicit ratio
for a scalar, such as `let octave <- 2/1` or `let subdivision <- 4/1`.
The `d` suffix remains useful to force degree meaning in arithmetic (`2d * 3/1`). Containers can also be stored and played:

```text
let tuplet <- [0 1 2]
tuplet tuplet
```

Each use retains the container's sequence or parallel structure and slot timing.
Stored scale degrees and their pitch modifiers resolve in the tuning where
they are used. Pitch arithmetic evaluates in the tuning where it runs. An
explicit conversion such as `pitch(2d)` stores the resulting pitch offset.
Stored Diamond-MOS pitches and MOS-step intervals keep their MOS configuration
for pitch modifiers, even after a later tuning preset or MOS declaration.

Bindings can also store fragments with rests, ties, repeats, or directives.

```text
let phrase <- C . D
let held <- C -> C
let refrain <- |: phrase held :|
refrain
```

A stored fragment captures its lexical bindings. It runs each time it is
played, using the caller's tuning, pulse, beat position, and prevailing
directives. Tuning changes, assignments, and directives within the
fragment are local to that playback. Repeats expand when played and count
toward the expansion limit. A fragment can be passed to or returned from a
function and composed with other scores.

Postfix `=` continues the active note after an ordinary sequence, including a
parenthesized or stored phrase: `(1 2 3)==` has note durations 1, 1, and 3.
A trailing rest clears the active note, so `(1 2 .)=` is an error. A continuation
after a normalized slot stretches the slot, including its barlines and
directives. `[1 2 3]==` stretches the tuplet to three slots.
An outer `=` continues a chord whose notes start together and whose rhythmic
spans reach the end of the parallel. In `(C, D)=`, both notes last two beats.
Use branch-local continuations for uneven parallels. In `(C, D E=) F`, `E`
starts at beat 1 and sustains until `F` starts at beat 3.

`!` holds every attack to the construction's end at its original onset.
Attached `!=` extends that end by one slot. Marks apply left to right.
Each `?` cuts one slot from the result of the preceding marks.
`[1 2 3]=!` first stretches the tuplet to two slots and then holds its notes
to that end. Binary `->` ties matching pitches into the following operand.

When arithmetic broadcasts a scalar over a score, the score supplies the
rhythm, continuations, and articulation. The scalar supplies the pitch
transformation. This also works with stored fragments and scores returned by
functions. For example, `phrase + P5` raises each note by a perfect fifth in
its prevailing tuning, and `phrase + 3/2` raises each note by the exact ratio.
Multiplication scales relative pitch intervals, so `intervals() * 3/2` stretches
each returned interval by a factor of 1.5.

### Fit music to a beat duration

`fit(music, span)` scales a note, rest, chord, or phrase to an exact duration in
beats. Use a positive beat quantity such as `0.5beat` or `3/2 * 1beat`. The
requested duration is independent of the current subdivision. Notes and rests
keep their rhythmic proportions, and directives inside the fragment stay local.

```text
{31edo}
let span <- 4beat
let subject <- (@4 D=== D=== . F=====)
fit(subject, span)
fit(subject - P4, 2 * span)
fit(., 0.25beat)
```

A fitted score can also be stored in a binding or returned from a function.

`fn name(parameters) { ... }` creates a lexical closure. The body can run `let`
and `fn` declarations, assignments, and control blocks. `ret expression`
exits the function immediately, including from a branch, loop, or handler.
Reaching the end without executing `ret` is an error. Use
`name <- expression` to update an existing local variable or parameter.
`ret` can produce a value or a score fragment. Commas separate parameters, and a trailing
comma is invalid. Keywords such as `let`, `fn`, `ret`, and `throw` are
case-sensitive and reserved.
Names that are valid musical pitch spellings are likewise unavailable for
declarations: music always wins and the meaning of a pitch token never depends
on lexical scope.

Every evaluation starts with a prelude written in Xenpaper itself. It currently
declares `pi` and defines helpers such as `sqrt`, `range`, `cps`, and `eulerGenus`.
Ordinary lexical shadowing can replace these names in a narrower scope.

Named `fn` declarations and lambdas can be stored in variables, passed as
arguments, and returned. Call a function-valued binding with `name(...)`, with
the opening parenthesis immediately after the name. Whitespace before the
parenthesis starts a separate score group, as in `bassline (i rd 2)`.
Adjacent score expressions within one argument form a sequence. For example,
`fit(C D, 2beat)` takes a two-note sequence and a duration. Use parentheses for
a parallel argument, as in `fit((C, D), 2beat)`.
Array helpers accept callable values with the appropriate number of arguments,
including any optional parameters on a named function.

```text
let raise <- (note) => note + 3/2
raise(C)

fn transpose(note, interval: ratio <- 3/2) { ret note + interval }
let shift <- transpose
arrayMap(shift, [C D E])
```

`ret` has lower precedence than score sequencing and parallel composition, so a
function may return an entire musical fragment:

```text
fn LICC() {
  ret @2 D E F G E= C D==
}
LICC()
```

Calling the function evaluates that returned fragment in the function's lexical
environment while inheriting the caller's current pitch, timing, and directive
contexts.

Scope is sequential and lexical: a declaration is visible only after its source
position. A function captures the environment at its declaration, arguments are
evaluated exactly once in left-to-right order at the call site, and parameters
are then bound in a child scope. A function name can be declared once per scope.
An inner scope can declare a function with the same name.
Groups, normalized groups, and each parallel branch isolate their local bindings;
hard boundaries retain the surrounding sequence's bindings. Repeats splice their
body and selected ending into that sequence, just like written-out copies.
Variable declarations are evaluated at each occurrence and can shadow earlier bindings;
explicit groups, slots, function calls, control-flow blocks, and parallel branches create scopes.

Parameter names must be unique. Functions are intentionally non-recursive (both
direct and mutual recursion are rejected). Declarations emit no
attack, rest, annotation, beat, duration, or staff symbol.

Key signatures may include a diatonic mode after the tonic, such as
`{key <- D minor}`. The supported names are Lydian, Ionian, Mixolydian, Dorian,
Aeolian, Phrygian, and Locrian; `major` aliases Ionian and `minor` aliases
Aeolian. Mode names are case-insensitive, and a key without a mode remains
Ionian.

## Container indexing

`notes[index]` selects one element by its zero-based integer index. Negative
indices count from the end. To select several elements, use a container of
indices. The result keeps the indexing container's composition, normalization,
and nesting. Each index selects from the same source, and repeated indices
repeat the selected element.

With `let notes <- (C D E)`, `notes[(2 0 2)]` gives `(E C E)` and
`notes[[2, 0, 2]]` gives `[E, C, E]`. Bare integers written directly in an
index container are scalar indices. Stored indices can be written as integer
ratios, such as `(2/1 0/1 2/1)`, or generated with `range`.

A Boolean mask is a flat container of Booleans with the same length as the
source. `true` keeps the corresponding top-level element and `false` skips it.
The result keeps the mask's composition and normalization.
`notes[[true, false, true]]` gives `[C, E]`. An all-false normalized mask
produces `[]`, a silent slot.

`len(value)` counts top-level elements in a container, fields in a record,
or Unicode code points in a string.

`slice(start, end, step)` creates a selector for containers and strings. The
end is exclusive, negative bounds count from the end, and bounds are clamped
to the target's length. The step defaults to `1` and must be nonzero. Use
`niente` for a default bound at the appropriate end of the target, depending
on the step direction. The shorthand `slice(end)` uses the default start and
step. `slice(niente, niente, -1)` reverses the target.

The same selector can be used on containers of different lengths. The result
keeps the source container's composition and normalization. An empty slice of
a normalized slot is silent for that slot. String slices use Unicode code points.

```text
let tail <- slice(-3, niente)
let melody <- (C D E F G)
melody[tail]
```

## Strings and records

Write string literals as `<<text>>` or `«text»`. Both forms can span lines and
preserve the line endings as written. They accept JSON escapes such as `\n`,
as well as `\>` and `\»` for literal closing characters. Double quotes inside
either form can be written directly.
Use `+` to concatenate strings, `@eq` to compare them, and `[index]` to
select a Unicode code point. String indices start at zero, with negative
indices counting from the end.

`record { ... }` stores fields under unique names. Write a bare or quoted key
in the literal and use a string in brackets to read a field. Strings and
records can be bound, passed to functions, and returned. The `string` and
`record` parameter annotations check these types.

```text
let preset <- record { title: «opening», <<lead phrase>>: (C . D) }
if(preset[<<title>>] @eq «opening») { preset[«lead phrase»] }
```

## Exact values

`Value` deliberately provides a small set of closed exact forms instead of a
general computer algebra system:

1. **Multiplicative monomials** represent rational numbers and products of prime
   factors raised to rational powers. This covers just-intonation ratios, EDO
   ratios, and large interval stacks.
2. **Rational dimensional quantities** represent beats, seconds, frequencies,
   decibels, and arbitrary sparse dimensions.
3. **Pitch displacements** use an additive canonical form containing rational
   cents and rational coefficients of `pitch(prime)` terms.

For example, these identities remain exact:

```text
pitch(2) = 1200 cents
7\12 = 700 cents
13 * (1\13<3>) = pitch(3)
ratio(13 * (1\13<3>)) = 3
```

Operations outside those closed forms, such as `sqrt(2) + sqrt(3)`, fall back to
a floating-point real magnitude while retaining dimensions. Exact equality does
not use an epsilon; approximate comparison is explicit.

## Generated parser

Edit the [Peggy grammar](src/xenpaper.peggy) and regenerate `parser.generated.js`
with the following command.

```sh
npm run generate
```

`src/parser.generated.d.ts` is maintained alongside the grammar and describes the
syntax tree returned to TypeScript callers.

## Directive extensions

Musical name restrictions apply to expression references, calls, and declarations.
Directive names, named argument keys, and explicitly enumerated drum samples use
plain identifiers; for example, `JJv5` can name a sample or directive argument even
though it is rejected as an unsupported FJS-inflected MOS pitch in a score.
Longer names such as `JJv5Gain` remain identifiers: a musical prefix alone does
not reserve the rest of a name.

Xenpaper parses named directive arguments without assigning synthesizer or real-time
meaning to them. Second-party runtimes can supply `DirectiveExtension` objects through
`ScoreShapeOptions.directiveExtensions`. An extension owns its initial and prevailing
state, interprets the directive arguments, and returns any source-located diagnostics.
Extension state follows the same sequencing, repeat, explicit-group, normalized-slot,
and parallel-branch isolation rules as core prevailing directives.

Every attack and `BeatTimedNoteEvent` contains a `directiveState` snapshot keyed by
extension name. Extensions should treat their state values as immutable; returning a new
value for each change ensures already-produced notes cannot be affected later. This lets
an audio engine implement ADSR, drum patches without sustain, or arbitrary patch
parameters without adding those concepts to Xenpaper itself.

## Tests

The unit tests in [`src/__test__/`](src/__test__/) cover the grammar, exact values,
literal and expression evaluation, repeat expansion, score shaping, directives,
beat events, and staff notation. The Xenpaper 3 repository also exercises the
language against the example scores in its DAW tutorial.

## Signal ramps

`@ramp` connects the next two occurrences of the same extension signal directive.
The duration between them defines the ramp; the target value then holds until
another change. It accepts the same curves as `@gliss`: `linear` (the default),
`ease`, `ease-in`, `ease-out`, and `ease-in-out`. Another `@ramp` before a target
chains the next segment, with its own curve. Ramps do not affect note pitches.

For example, on a ping-pong delay effect lane:

```text
@ramp(ease-in) @feedback(20%)
;;
@ramp(ease-out) @feedback(80%)
;
@feedback(40%)
```

This ramps feedback over eight beats to 80%, then over four beats to 40%.
`@delay`, `@wet`, and `@separation` can also be ramped. Intervening changes to
other parameters retain their usual discrete behavior. A ramp requires both
signal directives and a positive duration. Overlapping ramps for the same effect
parameter are rejected during compilation; parallel ramps for different
parameters are supported. Initialization exposes exact beat
segments in `directiveRamps`; audio consumers choose how to interpolate the
extension's state. The DAW samples curves in project beats through tempo changes
and resumes at the interpolated value when playback starts during a ramp.
