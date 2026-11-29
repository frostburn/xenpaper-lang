import { describe, expect, it } from 'vitest'
import { Fraction } from 'xen-dev-utils/fraction'
import { parse, type Expression, type PitchContextChange } from '../parser.js'
import { applyPitchContextChange } from '../runtime/pitches.js'
import { evaluateProgramShape, evaluateScoreShape } from '../runtime/score-shape.js'
import type { ParallelShape, ScoreShape, SequenceShape } from '../runtime/types.js'
import { Value } from '../value.js'
import { parseVal, valMapping } from '../runtime/val.js'

function shape(source: string, pulse: Fraction | number = 1): ScoreShape {
  const program = parse(source)
  const result =
    program.body.length === 1
      ? evaluateScoreShape(program.body[0]!, { pulse })
      : evaluateProgramShape(program, { pulse })
  expect(result.diagnostics).toEqual([])
  if (!('shape' in result)) throw new Error('Expected a score shape.')
  return result.shape
}

describe('score-shape timing', () => {
  it.each([
    ['0', 0],
    ['2', 200],
    ['-2', -200],
    ['+2', 200],
    ['2d', 200],
    ['2/1', 1200],
    ['2 * 3', 1200 * Math.log2(6)],
  ])('plays a variable initialized with %s like the same score literal', (value, cents) => {
    const score = shape(`let note <- ${value} $ note`) as SequenceShape
    const notes = score.children.filter((child) => child.kind === 'attack')
    expect(notes).toHaveLength(1)
    expect(notes[0]!.pitch.value.valueOf()).toBeCloseTo(cents)
  })

  it('evaluates local degree variables in the active tuning', () => {
    const score = shape('{24edo} fn phrase() { let note <- 2 ret note } phrase()') as SequenceShape
    const collect = (current: ScoreShape): number[] => {
      if (current.kind === 'attack') return [current.pitch.value.valueOf()]
      if (current.kind === 'sequence') return current.children.flatMap(collect)
      if (current.kind === 'parallel') return current.branches.flatMap(collect)
      return []
    }
    expect(collect(score)).toEqual([100])
  })

  it.each([
    ['sort([2 1])', '[1 2]'],
    ['flat((5::6, 2/1))', '5:6:10'],
    ['sort((2,1))', '(1,2)'],
    ['arrayMap((note) => note, [0 1])', '[0 1]'],
    ['arrayMap((note) => note, (0,1))', '(0,1)'],
    ['let notes <- (0 1) $ notes==', '(0 1)=='],
    ['let notes <- (0,1) $ notes==', '(0,1)=='],
    ['let notes <- sort((1 0)) $ notes==', '(0 1)=='],
    ['let notes <- arrayMap((note) => note, (0 1)) $ notes==', '(0 1)=='],
  ])('preserves musical structure in %s', (source, reference) => {
    const snapshot = (score: ScoreShape): unknown => {
      if (score.kind === 'attack')
        return ['attack', score.duration.toFraction(), score.pitch.value.valueOf()]
      if (score.kind === 'sequence') {
        const children = score.children.filter((child) => child.duration.compare(0) > 0)
        if (children.length === 1) return snapshot(children[0]!)
        return ['sequence', score.duration.toFraction(), children.map(snapshot)]
      }
      if (score.kind === 'parallel')
        return ['parallel', score.duration.toFraction(), score.branches.map(snapshot)]
      return [score.kind, score.duration.toFraction()]
    }
    expect(snapshot(shape(source))).toEqual(snapshot(shape(reference)))
  })

  it('stores bare scale degrees separately from explicit scalar ratios', () => {
    const score = shape('let second <- 2 $ let octave <- 2/1 $ second octave') as SequenceShape
    const notes = score.children.filter((child) => child.kind === 'attack')
    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual([200, 1200])
  })

  it.each([
    ['[0 1 2]', 1, [0, 100, 200]],
    ['[0,1,2]', 1, [0, 100, 200]],
    ['(0 1 2)', 3, [0, 100, 200]],
    ['(0,1,2)', 1, [0, 100, 200]],
    ['[[0 1] 2]', 1, [0, 100, 200]],
    ['[]', 1, []],
  ])('plays a container variable initialized with %s', (container, duration, cents) => {
    const score = shape(`let tuplet <- ${container} $ tuplet`)
    const notes: Extract<ScoreShape, { kind: 'attack' }>[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') notes.push(current)
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(score)
    expect(score.duration.equals(duration)).toBe(true)
    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual(cents)
  })

  it('resolves stored container degrees under the current tuning and timing', () => {
    const score = shape('let tuplet <- [0 1 2] $ {24edo} @2 tuplet tuplet[1]')
    const notes: Extract<ScoreShape, { kind: 'attack' }>[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') notes.push(current)
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(score)
    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual([0, 50, 100, 50])
    expect(notes.slice(0, 3).every((note) => note.duration.equals(new Fraction(1, 6)))).toBe(true)
  })

  it('plays explicit degrees and their square roots in the active tuning', () => {
    const score = shape('1d sqrt(2d) {24edo} 1d sqrt(2d)') as SequenceShape
    const attacks = score.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.value.valueOf())).toEqual([100, 100, 50, 50])
    expect(attacks[0]!.displayLabel).toBe('1d')

    const custom = shape('{9/8 3/2 2/1} 2d sqrt(2d) pitch(2d)') as SequenceShape
    const customAttacks = custom.children.filter((child) => child.kind === 'attack')
    expect(customAttacks[0]!.pitch.value.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)
    expect(customAttacks[1]!.pitch.value.valueOf()).toBeCloseTo(
      customAttacks[0]!.pitch.value.valueOf() / 2,
    )
    expect(customAttacks[2]!.pitch.value.equals(customAttacks[0]!.pitch.value)).toBe(true)
  })

  it('evaluates zero-duration lexical declarations before musical calls', () => {
    const score = shape(
      'let interval <- 3/2 fn transpose(note) { let shifted <- note * interval ret shifted } transpose(1/1)',
    )
    const attacks: Extract<ScoreShape, { kind: 'attack' }>[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') attacks.push(current)
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(score)
    expect(score.duration.equals(1)).toBe(true)
    expect(attacks).toHaveLength(1)
    expect(attacks[0]!.pitch.value.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)
  })

  it('inherits lexical bindings in nested score constructs and directives', () => {
    for (const source of [
      'let interval <- 3/2 $ (interval)',
      'let interval <- 3/2 $ [interval]',
      'let interval <- 3/2 $ (interval,interval)',
      'let interval <- 3/2 $ |: interval :|',
      'let interval <- 3/2 $ interval?',
    ]) {
      try {
        shape(source)
      } catch (error) {
        throw new Error(`Failed to inherit bindings in ${source}`, { cause: error })
      }
    }

    const directed = shape('let subdivision <- 1/2 $ @subdivision(subdivision) C')
    expect(directed.duration.equals(2)).toBe(true)
  })

  it('allows a local function to shadow an active caller with the same name', () => {
    const score = shape('fn transform() { fn transform() { ret 3/2 } ret transform() } transform()')
    const attack =
      score.kind === 'sequence' && score.children.find((child) => child.kind === 'attack')
    expect(
      attack && attack.kind === 'attack' && attack.pitch.value.equals(Value.pitch(3 / 2)),
    ).toBe(true)
  })

  it('returns complete musical sequences from functions', () => {
    const score = shape(`fn LICC() {
  ret @2 D E F G E= C D==
}
LICC()`)
    const returnedAttacks: Extract<ScoreShape, { kind: 'attack' }>[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') returnedAttacks.push(current)
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(score)

    expect(returnedAttacks).toHaveLength(7)
    expect(score.duration.equals(5)).toBe(true)
  })

  it('isolates pitch-context changes in groups, normalized slots, and parallel branches', () => {
    const score = shape(`{12edo}
0 ({19edo} 6) 7
[{31edo} 10] 9
{19edo} 6, {31edo} 10 ||`) as SequenceShape
    const pitches: number[] = []
    const collectPitches = (current: ScoreShape) => {
      if (current.kind === 'attack') pitches.push(current.pitch.value.valueOf())
      else if (current.kind === 'sequence') current.children.forEach(collectPitches)
      else if (current.kind === 'parallel') current.branches.forEach(collectPitches)
    }
    collectPitches(score)

    expect(pitches.map(Math.round)).toEqual([0, 379, 700, 387, 900, 379, 387])
  })

  it('applies custom and key signatures while explicit naturals cancel them', () => {
    const custom = shape('{sig <- C# ^D E^5 /Ad} C C_ D E A') as SequenceShape
    const attacks = custom.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.spelling)).toMatchObject([
      { nominal: 'C', accidentals: ['#'] },
      { nominal: 'C', accidentals: ['_'] },
      { nominal: 'D', modifiers: ['up'] },
      { nominal: 'E', inflections: [{ prime: 5n }] },
      { nominal: 'A', accidentals: ['d'], modifiers: ['lift'] },
    ])
    expect(attacks[0]!.pitch.value.valueOf()).not.toBeCloseTo(attacks[1]!.pitch.value.valueOf())

    const gMajor = shape('{key <- G} C D E F G A B') as SequenceShape
    const gAttacks = gMajor.children.filter((child) => child.kind === 'attack')
    expect(gAttacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([
      [],
      [],
      [],
      ['#'],
      [],
      [],
      [],
    ])

    const modeKeys = [
      ['Lydian', ['#', '#', '#']],
      ['Ionian', ['#', '#']],
      ['Major', ['#', '#']],
      ['Mixolydian', ['#']],
      ['Dorian', []],
      ['Aeolian', ['b']],
      ['Minor', ['b']],
      ['Phrygian', ['b', 'b']],
      ['Locrian', ['b', 'b', 'b']],
    ] as const
    for (const [mode, expectedAccidentals] of modeKeys) {
      const score = shape(`{key <- D ${mode}} C D E F G A B`) as SequenceShape
      const accidentals = score.children
        .filter((child) => child.kind === 'attack')
        .flatMap((attack) => attack.pitch.spelling.accidentals)
      expect(accidentals).toEqual(expectedAccidentals)
    }

    const upF = shape('{key <- ^F} C D E F G A B') as SequenceShape
    const upFAttacks = upF.children.filter((child) => child.kind === 'attack')
    expect(upFAttacks.map((attack) => attack.pitch.spelling.modifiers)).toEqual(
      Array.from({ length: 7 }, () => ['up']),
    )
    expect(upFAttacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([
      [],
      [],
      [],
      [],
      [],
      [],
      ['b'],
    ])

    const halfFlatC = shape('{key <- Cd} C D E F G A B') as SequenceShape
    const halfFlatAttacks = halfFlatC.children.filter((child) => child.kind === 'attack')
    expect(halfFlatAttacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual(
      Array.from({ length: 7 }, () => ['d']),
    )
  })

  it('preserves a key signature and realizes its accidentals in each EDO', () => {
    const score = shape('{12edo}{key <- G} F {12edo} F {19edo} F F# F_') as SequenceShape
    const notes = score.children.filter((child) => child.kind === 'attack')
    const step = 1200 / 19

    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual([
      600,
      600,
      expect.closeTo(9 * step),
      expect.closeTo(9 * step),
      expect.closeTo(8 * step),
    ])
  })

  it('ties Greek signature defaults to their corresponding Latin nominals', () => {
    const latin = shape('{sig <- C#} C Gam') as SequenceShape
    const greek = shape('{sig <- Gam#} C Gam') as SequenceShape
    for (const score of [latin, greek]) {
      const attacks = score.children.filter((child) => child.kind === 'attack')
      expect(attacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([['#'], ['#']])
    }
    const greekKey = shape('{key <- Eta} F Zet') as SequenceShape
    const attacks = greekKey.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([['#'], ['#']])
  })

  it('applies signatures declared inside Diamond-MOS blocks', () => {
    const custom = shape('MOS{5L2s; sig <- J& L@} J K L') as SequenceShape
    const attacks = custom.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([['&'], [], ['@']])

    const keyed = shape('MOS{5L2s; key <- K} J K L M N O P') as SequenceShape
    const keyedAttacks = keyed.children.filter((child) => child.kind === 'attack')
    expect(keyedAttacks.some((attack) => attack.pitch.spelling.accidentals.length)).toBe(true)

    const udp = shape('MOS{5L2s; key <- K 2|4} J') as SequenceShape
    const udpAttack = udp.children.find((child) => child.kind === 'attack')
    expect(udpAttack?.pitch.mos?.context.pattern).toBe('LsLLsLL')
  })

  it('uses MOS naturals to undo signature accidentals', () => {
    const score = shape('MOS{5L2s; sig <- J& K@} J J_ J♮ K K_ K♮') as SequenceShape
    const attacks = score.children.filter((child) => child.kind === 'attack')

    expect(attacks.map((attack) => attack.pitch.spelling.accidentals)).toEqual([
      ['&'],
      ['_'],
      ['♮'],
      ['@'],
      ['_'],
      ['♮'],
    ])
    expect(attacks[1]!.pitch.value.valueOf()).toBeCloseTo(attacks[2]!.pitch.value.valueOf())
    expect(attacks[4]!.pitch.value.valueOf()).toBeCloseTo(attacks[5]!.pitch.value.valueOf())
    expect(attacks[0]!.pitch.value.valueOf()).not.toBeCloseTo(attacks[1]!.pitch.value.valueOf())
    expect(attacks[3]!.pitch.value.valueOf()).not.toBeCloseTo(attacks[4]!.pitch.value.valueOf())
  })

  it('selects a keyed MOS mode using the current step counts', () => {
    const score = shape(`MOS{4L 1s 3|1}
J K L M N j=
MOS{key <- K 1|3}
K L M N j k=`) as SequenceShape
    const attacks = score.children.filter((child) => child.kind === 'attack')

    expect(attacks.map((attack) => attack.pitch.mos?.context.pattern)).toEqual([
      ...Array(5).fill('LLLsL'),
      ...Array(5).fill('LLLsL'),
    ])
    expect(attacks[7]?.pitch.spelling).toMatchObject({ nominal: 'M', accidentals: ['@'] })

    const setter = shape('MOS{4L 1s 3|1} MOS{key <- K 1|3; ^ <- 2} J ^J') as SequenceShape
    const setAttacks = setter.children.filter((child) => child.kind === 'attack')
    const setOffset = setAttacks[1]!.pitch.value.valueOf() - setAttacks[0]!.pitch.value.valueOf()
    expect(setOffset).toBeCloseTo(Value.equalDivision(2, 9, new Value(2)).valueOf())
  })

  it('installs Diamond-MOS absolute pitches and relative mossteps', () => {
    const score = shape('MOS{5L2s} J K L M N O P') as SequenceShape
    const cents = score.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())
    expect(cents).toHaveLength(7)
    expect(cents.map((value) => Math.round(value))).toEqual([0, 200, 400, 600, 700, 900, 1100])

    const relative = shape('MOS{5L2s} P0ms m1ms M1ms') as SequenceShape
    const offsets = relative.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => Math.round(attack.pitch.value.valueOf()))
    expect(offsets).toEqual([0, 100, 200])

    const perfect = shape('MOS{5L2s} P3ms P4ms') as SequenceShape
    const perfectOffsets = perfect.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => Math.round(attack.pitch.value.valueOf()))
    expect(perfectOffsets).toEqual([500, 700])
  })

  it('uses the preset for numbered degrees and keeps the Diamond-MOS pitches and modifiers', () => {
    const score = shape('MOS{3L 2s <3>} {5ed3} 1 K j ^0 ^K') as SequenceShape
    const notes = score.children.filter((child) => child.kind === 'attack')
    const tritave = 1200 * Math.log2(3)

    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual([
      expect.closeTo(tritave / 5),
      expect.closeTo((2 * tritave) / 8),
      expect.closeTo(tritave),
      expect.closeTo(tritave / 5),
      expect.closeTo((3 * tritave) / 8),
    ])
  })

  it('keeps the Diamond-MOS root association across a temperament preset', () => {
    const score = shape('MOS{5L2s; ^ <- 150c} {K as root} K {12edo} K ^K ^C') as SequenceShape
    const notes = score.children.filter((child) => child.kind === 'attack')

    expect(notes.map((note) => note.pitch.value.valueOf())).toEqual([0, 0, 150, 100])
  })

  it('associates and transposes Diamond-MOS pitches by their written rank', () => {
    const associated = shape('MOS{5L2s} {K as root} K') as SequenceShape
    expect(associated.children.find((child) => child.kind === 'attack')).toMatchObject({
      pitch: { value: expect.any(Value) },
    })

    const transposed = shape("MOS{5L2s} J + M1ms J + 'M1ms J + A1ms J& + M1ms") as SequenceShape
    const attacks = transposed.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.mos?.rank)).toEqual([1, 8, 1, 1])
    expect(attacks.map((attack) => attack.pitch.spelling)).toMatchObject([
      { nominal: 'K', system: 'mos', derived: true, accidentals: [] },
      { nominal: 'K', system: 'mos', derived: true, modifiers: ['equaveUp'], accidentals: [] },
      { nominal: 'K', system: 'mos', derived: true, accidentals: ['&'] },
      { nominal: 'K', system: 'mos', derived: true, accidentals: ['&'] },
    ])

    const naturalTransposed = shape('MOS{5L2s; sig <- J&} J_ + M1ms J♮ + M1ms') as SequenceShape
    const naturalAttacks = naturalTransposed.children.filter((child) => child.kind === 'attack')
    expect(naturalAttacks.map((attack) => attack.pitch.spelling)).toMatchObject([
      { nominal: 'K', system: 'mos', derived: true, accidentals: [] },
      { nominal: 'K', system: 'mos', derived: true, accidentals: [] },
    ])

    const reassociated = shape('MOS{5L2s} {K as root} J + M1ms') as SequenceShape
    const reassociatedAttack = reassociated.children.find((child) => child.kind === 'attack')
    expect(reassociatedAttack?.pitch.spelling).toMatchObject({
      nominal: 'K',
      accidentals: [],
    })
  })

  it.each(['{12edo}', 'MOS{5L2s <5/1>}'])(
    'uses a stored MOS configuration for pitch modifiers after %s',
    (tuning) => {
      const score = shape(
        `MOS{5L2s <3/1>; ^ <- 150c} let tone <- J $ let step <- P0ms $ let difference <- J - J
${tuning} 'tone ^tone 'step ^step 'difference ^difference`,
      ) as SequenceShape
      const attacks = score.children.filter((child) => child.kind === 'attack')
      const equave = Value.pitch(new Value(3))
      expect(attacks).toHaveLength(6)
      for (const [index, attack] of attacks.entries()) {
        expect(attack.pitch.value.equals(index % 2 ? Value.cents(150) : equave)).toBe(true)
      }
      expect(attacks[0]!.pitch).toMatchObject({
        kind: 'absolutePitch',
        formula: new Map([[3, new Fraction(1)]]),
        mos: { rank: 7 },
      })
    },
  )

  it('aligns MOS and conventional nominal groups through root associations', () => {
    const score = shape(`MOS{5L2s 5|1; L<-9/8} {K as root} J K L M
{D as root} C D E F`) as SequenceShape
    const cents = score.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())
    expect(cents.slice(0, 4)).toEqual(cents.slice(4))
  })

  it('supports explicit MOS modes, hardness, equaves, and step setters', () => {
    const ordered = shape('MOS{5L2s 3:2 2|4} J K') as SequenceShape
    const reordered = shape('MOS{2|4 3:2 5L2s} J K') as SequenceShape
    const attackCents = (score: SequenceShape) =>
      score.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf())
    expect(attackCents(reordered)).toEqual(attackCents(ordered))

    const hard = shape('MOS{5L 2s 3:1} J K') as SequenceShape
    const attacks = hard.children.filter((child) => child.kind === 'attack')
    expect(Math.round(attacks[1]!.pitch.value.valueOf())).toBe(212)

    const tritave = shape('MOS{4L5s<3>} J j') as SequenceShape
    const tritaveAttacks = tritave.children.filter((child) => child.kind === 'attack')
    expect(tritaveAttacks[1]!.pitch.value.equals(Value.pitch(new Value(3)))).toBe(true)

    const tritaveEquaves = shape("MOS{4L 5s <3/1> 4|4} [J, j] [J, 'J] [0, '0]") as SequenceShape
    const tritaveEquaveCents = tritaveEquaves.children.flatMap((child) =>
      child.kind === 'parallel'
        ? child.branches
            .filter((branch) => branch.kind === 'attack')
            .map((attack) => attack.pitch.value.valueOf())
        : [],
    )
    expect(tritaveEquaveCents).toEqual([
      0,
      1200 * Math.log2(3),
      0,
      1200 * Math.log2(3),
      0,
      1200 * Math.log2(3),
    ])

    const latinOctave = shape("MOS{5L4s <3/1>} 'C") as SequenceShape
    const latinAttack = latinOctave.children.find((child) => child.kind === 'attack')
    expect(latinAttack?.pitch.value.equals(Value.pitch(new Value(2)))).toBe(true)

    const set = shape('MOS{5L2s} MOS{^ <- 1\\24} ^J') as SequenceShape
    const setAttack = set.children.find((child) => child.kind === 'attack')
    expect(setAttack?.pitch.value.equals(Value.equalDivision(1, 24, new Value(2)))).toBe(true)

    const integerSet = shape('MOS{5L2s; ^ <- 2} ^J') as SequenceShape
    const integerSetAttack = integerSet.children.find((child) => child.kind === 'attack')
    expect(integerSetAttack?.pitch.value.equals(Value.equalDivision(2, 12, new Value(2)))).toBe(
      true,
    )

    const unhosted = evaluateScoreShape(parse('MOS{5L 2s; L<-9/8} ^J').body[0] as Expression)
    expect(unhosted.diagnostics[0]?.message).toContain('no equal-temperament host')

    const unhostedRegisters = shape("MOS{10L 2s; L <- 17/16} 'J `J") as SequenceShape
    const registerCents = unhostedRegisters.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())
    expect(registerCents).toEqual([1200, -1200])

    const multiperiod = shape('MOS{4L2s} P3ms') as SequenceShape
    const periodAttack = multiperiod.children.find((child) => child.kind === 'attack')
    expect(Math.round(periodAttack!.pitch.value.valueOf())).toBe(600)

    const inconsistent = evaluateScoreShape(
      parse('MOS{5L2s; L <- 300c; s <- 100c} J').body[0] as Expression,
    )
    expect(inconsistent.diagnostics[0]?.message).toContain('accumulate to the MOS equave')

    const centsEquave = shape('MOS{5L2s; L <- 300c; s <- 100c; <1700c>} J j') as SequenceShape
    const centsEquaveAttacks = centsEquave.children.filter((child) => child.kind === 'attack')
    expect(Math.round(centsEquaveAttacks[1]!.pitch.value.valueOf())).toBe(1700)
  })
  it("treats ṽ as the unambiguous spelling of 'V", () => {
    const score = shape("MOS{14L5s} 'V v ṽ") as SequenceShape
    const pitches = score.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())

    expect(pitches).toHaveLength(3)
    expect(pitches[1]).toBeCloseTo(pitches[0]!)
    expect(pitches[2]).toBeCloseTo(pitches[0]!)
  })

  it('broadcasts unary pitch operators over score constructions', () => {
    const pitches = (source: string) =>
      (shape(source) as SequenceShape).children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf())
    expect(pitches("'[C D E]")).toEqual(pitches("['C 'D 'E]"))
  })
  it('tempers enumerated major and minor chords through the active mapping', () => {
    const pitches = (source: string) => {
      const result = shape(source)
      const collect = (score: ScoreShape): number[] => {
        if (score.kind === 'attack') return [score.pitch.value.valueOf()]
        if (score.kind === 'sequence') return score.children.flatMap(collect)
        if (score.kind === 'parallel') return score.branches.flatMap(collect)
        return []
      }
      return collect(result)
    }

    expect(pitches('{12edo}~4::6')).toEqual([0, 400, 700])
    expect(pitches('{12edo}~/6:5:4')).toEqual([0, 300, 700])
  })

  it('converts untempered enumerated chords to pitches before arithmetic', () => {
    const result = shape('3/2 + ~4::7') as ParallelShape
    const pitches = result.branches.map((branch) => branch.pitch.value.valueOf())
    ;[
      1200 * Math.log2(3 / 2),
      1200 * Math.log2(15 / 8),
      1200 * Math.log2(9 / 4),
      1200 * Math.log2(21 / 8),
    ].forEach((expected, index) => expect(pitches[index]).toBeCloseTo(expected))
  })

  it('uses middle C below A4 = 440 Hz as the default frequency root', () => {
    const result = shape('440Hz')
    if (result.kind !== 'attack') throw new Error('Expected an attack.')

    expect(result.pitch.kind).toBe('frequency')
    if (result.pitch.kind !== 'frequency') throw new Error('Expected a frequency pitch.')
    expect(result.pitch.frequency.strictEquals(Value.hertz(440))).toBe(true)
    expect(result.pitch.frequency.dimensions.equals({ seconds: -1 })).toBe(true)
    expect(result.pitch.notationValue?.valueOf()).toBeCloseTo(900)
    expect(result.pitch.value.valueOf()).toBeCloseTo(900)
  })

  it('treats frequency quantities as notes relative to the current root frequency', () => {
    const result = shape('{root <- 220Hz} 220Hz 0.44kHz (1 / 0.001s)') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    const notationCents = attacks.map((attack) => attack.pitch.notationValue?.valueOf())
    const soundingCents = attacks.map((attack) => attack.pitch.value.valueOf())
    ;[0, 1200, 1200 * Math.log2(1000 / 220)].forEach((expected, index) =>
      expect(notationCents[index]).toBeCloseTo(expected),
    )
    const middleC = 440 / 2 ** (3 / 4)
    ;[
      1200 * Math.log2(220 / middleC),
      1200 * Math.log2(440 / middleC),
      1200 * Math.log2(1000 / middleC),
    ].forEach((expected, index) => expect(soundingCents[index]).toBeCloseTo(expected))
  })

  it('applies equave shifts to frequency quantities', () => {
    const result = shape("{root <- 220Hz} '220Hz `220Hz") as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks.map((attack) => attack.pitch.notationValue?.valueOf())).toEqual([1200, -1200])
  })

  it('keeps playback dynamics and velocity out of abstract notation attacks', () => {
    const result = shape('@p C @velocity(4/5) D') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks).toHaveLength(2)
    expect(attacks.every((attack) => !('dynamic' in attack) && !('velocity' in attack))).toBe(true)
    expect(result.children).toContainEqual(expect.objectContaining({ kind: 'dynamic', mark: 'p' }))
  })

  it('assigns explicit equal-division intervals to degrees and loops at the equave', () => {
    const result = shape(String.raw`{3\12 5\12 7\12 10\12 12\12} 0 1 2 3 4 5 6 -1`) as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')
    expect(attacks.map((attack) => attack.pitch.value.valueOf())).toEqual([
      0, 300, 500, 700, 1000, 1200, 1500, -200,
    ])
  })

  it('flattens sequence and parallel expressions into degree mappings', () => {
    const result = shape('{3/2 5/4, 2/1} 0 1 2 3') as SequenceShape
    const pitches = result.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())

    ;[1, 3 / 2, 5 / 4, 2].forEach((ratio, index) =>
      expect(pitches[index]).toBeCloseTo(1200 * Math.log2(ratio)),
    )
  })

  it.each(['{root <- 220Hz; scale <- 275Hz 3/2 0.66kHz}', '{root <- 220Hz}{275Hz 3/2 0.66kHz}'])(
    'plays frequency-based degrees from %s and transposes them after a root change',
    (tuning) => {
      const result = shape(`${tuning} 0 1 2 3 4 {root <- 440Hz} 0 1 2 3 4`) as SequenceShape
      const attacks = result.children.filter((child) => child.kind === 'attack')
      const middleC = 440 / 2 ** (3 / 4)
      const frequencies = [220, 275, 330, 660, 825, 440, 550, 660, 1320, 1650]

      expect(attacks).toHaveLength(frequencies.length)
      frequencies.forEach((frequency, index) => {
        expect(attacks[index]!.pitch.value.valueOf()).toBeCloseTo(
          1200 * Math.log2(frequency / middleC),
        )
      })
    },
  )

  it('exposes frequency-based scale entries and the equave as exact pitch offsets', () => {
    const source = `
{root <- 220Hz; scale <- 275Hz 330Hz 660Hz}
let [third, fifth, last] <- currentScale() $
let period <- currentEquave() $
{root <- 440Hz; equave <- 2/1}
third fifth last period currentScale()[0] currentScale()[-1] currentEquave()
`
    const notes = (shape(source) as SequenceShape).children.filter(
      (child) => child.kind === 'attack',
    )
    const ratios = [5 / 4, 3 / 2, 3, 3, 5 / 4, 3, 2]

    expect(notes).toHaveLength(ratios.length)
    notes.forEach(({ pitch }, index) => {
      expect(pitch.kind).toBe('pitchOffset')
      expect(pitch.notationValue?.strictEquals(Value.pitch(ratios[index]!))).toBe(true)
    })
  })

  it.each(['0Hz', '-275Hz', '275ms'])('rejects %s as a scale entry', (entry) => {
    const result = evaluateProgramShape(parse(`{root <- 220Hz; scale <- ${entry} 440Hz} 0 1`))

    expect(result.diagnostics).toMatchObject([{ code: 'XP_CONTEXT', severity: 'error' }])
    expect(result).not.toHaveProperty('shape')
  })

  it('rejects non-pitches inside degree mapping expressions at runtime', () => {
    const node = parse('{3/2 @p 2/1} 0').body[0] as Expression
    const result = evaluateScoreShape(node)

    expect(result.diagnostics).toEqual([
      expect.objectContaining({ message: 'Degree assignments require pitch intervals.' }),
    ])
    expect(result).not.toHaveProperty('shape')
  })

  it('evaluates a single integer as a degree in the current mapping', () => {
    const result = shape('{19edo}{2} 0 1 2') as SequenceShape
    const pitches = result.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())

    ;[0, 2, 4].forEach((degree, index) => expect(pitches[index]).toBeCloseTo((degree * 1200) / 19))
  })

  it('defines future scales with degrees from the current scale', () => {
    const result = shape(`{19edo}{3 6 8 11 14 17 19}
0 1 2 3 4 5 6 7=`) as SequenceShape
    const collectPitches = (score: ScoreShape): number[] => {
      if (score.kind === 'attack') return [score.pitch.value.valueOf()]
      if (score.kind === 'sequence') return score.children.flatMap(collectPitches)
      if (score.kind === 'parallel') return score.branches.flatMap(collectPitches)
      return []
    }
    const pitches = collectPitches(result)
    const expected = [
      0,
      (3 * 1200) / 19,
      (6 * 1200) / 19,
      (8 * 1200) / 19,
      (11 * 1200) / 19,
      (14 * 1200) / 19,
      (17 * 1200) / 19,
      1200,
    ]

    expect(pitches).toHaveLength(expected.length)
    expected.forEach((pitch, index) => expect(pitches[index]).toBeCloseTo(pitch))
  })

  it('defines scales with absolute Latin pitches', () => {
    const result = shape('{D E F♯ G A B C♯ 2/1} 0 1 2 3 4 5 6 7 8') as SequenceShape
    const pitches = result.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())

    ;[1, 9 / 8, 81 / 64, 729 / 512, 3 / 2, 27 / 16, 243 / 128, 2187 / 2048, 2].forEach(
      (ratio, index) => expect(pitches[index]).toBeCloseTo(1200 * Math.log2(ratio)),
    )
  })

  it('rounds the active EDO scale to exact harmonics', () => {
    const result = shape('{12edo}{scale <- currentScale() @to 1/16} 0 1 4 7 12 13') as SequenceShape
    const notes = result.children.filter((child) => child.kind === 'attack')
    expect(notes).toHaveLength(6)
    const ratios = [1, 17 / 16, 5 / 4, 3 / 2, 2, 17 / 8]
    notes.forEach((note, index) => {
      expect(note.pitch.value.strictEquals(Value.pitch(ratios[index]!))).toBe(true)
    })
  })

  it('rounds a scale set earlier in the same context block to exact EDO steps', () => {
    const source = String.raw`{scale <- 9/8 5/4 3/2 2/1; scale <- currentScale() by 1\31} 0 1 2 3 4`
    const notes = (shape(source) as SequenceShape).children.filter(
      (child) => child.kind === 'attack',
    )
    expect(notes).toHaveLength(5)
    const steps = [0, 5, 10, 18, 31]
    notes.forEach((note, index) => {
      expect(note.pitch.value.strictEquals(Value.equalDivision(steps[index]!, 31))).toBe(true)
    })
  })

  it('reads a separate equave and retains captured degrees after changing the scale', () => {
    const source = `
{scale <- 9/8 2/1; equave <- 3/1}
let period <- currentEquave() $
let degrees <- currentScale() $
{scale <- degrees[0]; equave <- period}
0d 1d 2d currentEquave() degrees[-1]
`
    const notes = (shape(source) as SequenceShape).children.filter(
      (child) => child.kind === 'attack',
    )
    expect(notes).toHaveLength(5)
    const ratios = [1, 9 / 8, 27 / 8, 3, 2]
    notes.forEach((note, index) => {
      expect(note.pitch.value.strictEquals(Value.pitch(ratios[index]!))).toBe(true)
    })
  })

  it('moves the root to a scale degree', () => {
    const result = shape('{200c 400c 700c 1200c}{root <- 3} 0 1') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks[0]?.pitch.value.valueOf()).toBeCloseTo(700)
    expect(attacks[1]?.pitch.value.valueOf()).toBeCloseTo(900)
  })

  it('moves the root to an equave-shifted scale degree expression', () => {
    const result = shape("{root <- '0} 0 1") as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks[0]?.pitch.value.valueOf()).toBeCloseTo(1200)
    expect(attacks[1]?.pitch.value.valueOf()).toBeCloseTo(1300)
  })

  it('rotates scale modes while preserving the equave', () => {
    const attacksIn = (score: ScoreShape): Extract<ScoreShape, { kind: 'attack' }>[] =>
      score.kind === 'attack'
        ? [score]
        : score.kind === 'sequence'
          ? score.children.flatMap(attacksIn)
          : score.kind === 'parallel'
            ? score.branches.flatMap(attacksIn)
            : []
    const pitches = attacksIn(shape('{4/3 3/2 2/1}{mode <- 1} 0 1 2 3') as SequenceShape).map(
      (attack) => attack.pitch.value,
    )

    ;[1, 9 / 8, 3 / 2, 2].forEach((ratio, index) =>
      expect(pitches[index]!.equals(Value.pitch(new Value(ratio)))).toBe(true),
    )
  })

  it('supports zero, negative, and wrapping mode rotations', () => {
    const pitchRatios = (source: string) => {
      const result = shape(source) as SequenceShape
      return result.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => 2 ** (attack.pitch.value.valueOf() / 1200))
    }

    ;[0, 3].forEach((mode) => {
      const unrotated = pitchRatios(`{4/3 3/2 2/1}{mode <- ${mode}} 0 1 2 3`)
      ;[1, 4 / 3, 3 / 2, 2].forEach((ratio, index) => expect(unrotated[index]).toBeCloseTo(ratio))
    })
    const negative = pitchRatios('{4/3 3/2 2/1}{mode <- -1} 0 1 2 3')
    ;[1, 4 / 3, 16 / 9, 2].forEach((ratio, index) => expect(negative[index]).toBeCloseTo(ratio))
  })

  it('assigns an equave independently of the scale degrees', () => {
    const result = shape('{4/3 3/2 2/1}{equave <- 3/1} 0 1 2 3 4') as SequenceShape
    const pitches = result.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value)

    ;[1, 4 / 3, 3 / 2, 2, 4].forEach((ratio, index) =>
      expect(pitches[index]!.valueOf()).toBeCloseTo(1200 * Math.log2(ratio)),
    )
  })

  it('rotates non-monotonic scales without changing their equave', () => {
    const result = shape('{3/2 4/3 2/1}{equave <- 3/1}{mode <- 1} 0 1 2 3') as SequenceShape
    const pitches = result.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value)

    ;[
      [1n, 1n],
      [8n, 9n],
      [2n, 1n],
      [3n, 1n],
    ].forEach(([numerator, denominator], index) =>
      expect(pitches[index]!.equals(Value.pitch(new Value(numerator!, denominator!)))).toBe(true),
    )
  })

  it('accepts every numeric interval literal and respects explicit degree equaves', () => {
    const mixed = shape(String.raw`{123c 3/2 1201c} 0 1 2 3 4`) as SequenceShape
    const mixedPitches = mixed.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())
    ;[0, 123, 1200 * Math.log2(3 / 2), 1201, 1324].forEach((expected, index) =>
      expect(mixedPitches[index]).toBeCloseTo(expected),
    )

    const tritave = shape(String.raw`{1\12<3> 12\12<3>} 0 1 2`) as SequenceShape
    const tritavePitches = tritave.children
      .filter((child) => child.kind === 'attack')
      .map((attack) => attack.pitch.value.valueOf())
    ;[0, (1200 * Math.log2(3)) / 12, 1200 * Math.log2(3)].forEach((expected, index) =>
      expect(tritavePitches[index]).toBeCloseTo(expected),
    )
  })

  it.each([
    [
      '{12:14:16:18:21:24}\n0 1 2 3 4 5 6 7=',
      [1, 14 / 12, 16 / 12, 18 / 12, 21 / 12, 2, 28 / 12, 32 / 12],
    ],
    ['{4::8}\n0 1 2 3 4==', [1, 5 / 4, 6 / 4, 7 / 4, 2]],
    ['{/6::3}\n0 1 2 3==', [1, 6 / 5, 6 / 4, 2]],
  ])('uses enumerated chords as scales without a redundant unison degree: %s', (source, ratios) => {
    const result = shape(source) as SequenceShape
    const collectPitches = (score: ScoreShape): number[] => {
      if (score.kind === 'attack') return [score.pitch.value.valueOf()]
      if (score.kind === 'sequence') return score.children.flatMap(collectPitches)
      if (score.kind === 'parallel') return score.branches.flatMap(collectPitches)
      return []
    }
    const pitches = collectPitches(result)

    expect(pitches).toHaveLength(ratios.length)
    ratios.forEach((expected, index) =>
      expect(pitches[index]).toBeCloseTo(1200 * Math.log2(expected)),
    )
  })

  it('supports patent vals, arbitrary warts, and non-octave equal divisions', () => {
    expect(parseVal('17c').mapping.mapPrime(5).valueOf()).not.toBe(
      parseVal('17cc').mapping.mapPrime(5).valueOf(),
    )
    const wartDegrees = shape('{17c} 0 1 2') as SequenceShape
    expect(
      wartDegrees.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf()),
    ).toEqual([0, 1200 / 17, 2400 / 17])

    const tritave = shape('{b13} 0 1 13') as SequenceShape
    expect(
      tritave.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf()),
    ).toEqual([0, (1200 * Math.log2(3)) / 13, 1200 * Math.log2(3)])

    const explicitTritave = shape("{13ed3} '0") as SequenceShape
    const shifted = explicitTritave.children.find((child) => child.kind === 'attack')
    expect(shifted?.kind === 'attack' ? shifted.pitch.value.valueOf() : undefined).toBeCloseTo(
      1200 * Math.log2(3),
    )

    expect(() => shape('{13ed3} C')).not.toThrow()
    expect(() => shape('{7ed3/2} C')).not.toThrow()
    expect(() => shape('{17oooooooooooo} C')).not.toThrow()
  })

  it('applies custom prime mappings and leaves omitted primes at their default values', () => {
    const change = parse('{map <- <1199.559c 1903.939c 2784.414c]}').body[0] as PitchContextChange
    const edo = applyPitchContextChange(parse('{12edo}').body[0] as PitchContextChange)
    let context = edo
    for (let index = 0; index < 20_000; index++) context = applyPitchContextChange(change, context)

    expect(context.mapping.mapPrime(2).valueOf()).toBeCloseTo(1199.559)
    expect(context.mapping.mapPrime(3).valueOf()).toBeCloseTo(1903.939)
    expect(context.mapping.mapPrime(5).valueOf()).toBeCloseTo(2784.414)
    expect(context.mapping.mapPrime(7).valueOf()).toBeCloseTo(1200 * Math.log2(7))
    expect(context.mapping.mapPrime(7).equals(edo.mapping.mapPrime(7))).toBe(false)
  })

  it('stretches scales, prime mappings, and notation operators in pitch-space', () => {
    const base = applyPitchContextChange(parse('{12edo}').body[0] as PitchContextChange)
    const stretched = applyPitchContextChange(
      parse('{tuning *<- 102%}').body[0] as PitchContextChange,
      base,
    )

    expect(stretched.degrees[0]!.valueOf()).toBeCloseTo(102)
    expect(stretched.degreeEquave.valueOf()).toBeCloseTo(1224)
    expect(stretched.mapping.mapPrime(2).valueOf()).toBeCloseTo(1224)
    expect(stretched.mapping.mapPrime(3).valueOf()).toBeCloseTo(
      base.mapping.mapPrime(3).valueOf() * 1.02,
    )
    expect(stretched.up.valueOf()).toBeCloseTo(base.up.valueOf() * 1.02)
    expect(stretched.lift.valueOf()).toBeCloseTo(base.lift.valueOf() * 1.02)

    const score = shape('{12edo} {tuning *<- 102%} 1') as SequenceShape
    const attack = score.children.find((child) => child.kind === 'attack')
    expect(attack?.kind === 'attack' ? attack.pitch.value.valueOf() : undefined).toBeCloseTo(102)
  })

  it('stretches active MOS intervals and rejects invalid stretch factors', () => {
    const mos = applyPitchContextChange(parse('MOS{5L2s}').body[0] as PitchContextChange)
    const stretched = applyPitchContextChange(
      parse('{tuning *<- 3/2}').body[0] as PitchContextChange,
      mos,
    )
    expect(stretched.mos!.large.valueOf()).toBeCloseTo(mos.mos!.large.valueOf() * 1.5)
    expect([...stretched.mos!.nominals.values()][1]!.valueOf()).toBeCloseTo(
      [...mos.mos!.nominals.values()][1]!.valueOf() * 1.5,
    )
    for (const source of ['{tuning *<- 0%}', '{tuning *<- 1s}'])
      expect(() => applyPitchContextChange(parse(source).body[0] as PitchContextChange)).toThrow(
        /positive dimensionless factor/,
      )
  })

  it('preserves an active MOS root association while stretching', () => {
    for (const factor of ['100%', '3/2']) {
      const score = shape(`MOS{5L2s} {K as root} {tuning *<- ${factor}} K`) as SequenceShape
      const attack = score.children.find((child) => child.kind === 'attack')
      expect(attack?.kind === 'attack' ? attack.pitch.value.valueOf() : undefined).toBeCloseTo(0)
    }

    let context = applyPitchContextChange(parse('MOS{5L2s}').body[0] as PitchContextChange)
    context = applyPitchContextChange(parse('{K as root}').body[0] as PitchContextChange, context)
    const originalRootOffset = context.rootPitch.rootOffset.valueOf()
    context = applyPitchContextChange(
      parse('{tuning *<- 3/2}').body[0] as PitchContextChange,
      context,
    )
    expect(context.rootPitch.rootOffset.valueOf()).toBeCloseTo(originalRootOffset * 1.5)
    expect(context.rootPitch.mos?.context).toBe(context.mos)
  })

  it.each(['Pythagorean', 'JustIntonation', 'JI', 'Untempered'])(
    'uses %s to restore the original prime mapping',
    (preset) => {
      const result = shape(`{12edo} E {${preset}} E`) as SequenceShape
      const attacks = result.children.filter((child) => child.kind === 'attack')

      expect(attacks[0]!.pitch.value.equals(Value.cents(400))).toBe(true)
      expect(attacks[1]!.pitch.value.equals(Value.pitch(new Value(81n, 64n)))).toBe(true)
    },
  )

  it('resolves repeated warts at the safe-integer boundary', () => {
    const divisions = 5_682_910_006_162_749
    const mapped = valMapping(divisions, 2, 'bbb').mapPrime(3)

    expect(mapped.equals(Value.equalDivision(9_007_199_254_740_989, divisions, 2))).toBe(true)
  })

  it('treats decimal cent temperaments as single-entry scales and integer c as a wart', () => {
    const cents = shape('{88.0c} 0 1 14') as SequenceShape
    expect(
      cents.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf()),
    ).toEqual([0, 88, 1232])
    const centsPitch = shape('{88.0c} E') as SequenceShape
    const e = centsPitch.children.find((child) => child.kind === 'attack')
    expect(e?.kind === 'attack' ? e.pitch.value.valueOf() : undefined).toBeCloseTo(
      1200 * Math.log2(81 / 64),
    )

    const wart = shape('{88c} 0 1 88') as SequenceShape
    expect(
      wart.children
        .filter((child) => child.kind === 'attack')
        .map((attack) => attack.pitch.value.valueOf()),
    ).toEqual([0, 1200 / 88, 1200])
  })
  it('uses 12-EDO degrees by default and updates their division with EDO presets', () => {
    const defaults = shape("0 1 2 11 '0 `0") as SequenceShape
    const attacksIn = (score: ScoreShape): Extract<ScoreShape, { kind: 'attack' }>[] =>
      score.kind === 'attack'
        ? [score]
        : score.kind === 'sequence'
          ? score.children.flatMap(attacksIn)
          : score.kind === 'parallel'
            ? score.branches.flatMap(attacksIn)
            : []
    const defaultAttacks = attacksIn(defaults)
    expect(defaultAttacks.map((attack) => attack.pitch.value.valueOf())).toEqual([
      0, 100, 200, 1100, 1200, -1200,
    ])

    const tenEdo = shape('{10edo} 0= 1 2 3 4 5 6 7 9 9 10=') as SequenceShape
    const attacks = attacksIn(tenEdo)
    expect(attacks.map((attack) => attack.pitch.value.valueOf())).toEqual([
      0, 120, 240, 360, 480, 600, 720, 840, 1080, 1080, 1200,
    ])
    expect(tenEdo.children.filter((child) => child.kind === 'sequence')).toHaveLength(2)
  })
  it('uses a downward EDO step for the down operator', () => {
    const result = shape('{16edo} [C, vE, G]') as SequenceShape
    const chord = result.children.find((child) => child.kind === 'parallel')
    if (!chord || chord.kind !== 'parallel') throw new Error('Expected a chord.')

    expect(
      chord.branches.map((branch) => {
        if (branch.kind !== 'attack') throw new Error('Expected an attack.')
        return branch.pitch.value.valueOf()
      }),
    ).toEqual([0, 225, 675])
  })
  it('applies stacked downs and broadcasts down over grouped scores', () => {
    const result = shape('{12edo} vvC v[0, 5, 7] v(0, 7)') as SequenceShape
    const attacks = result.children.flatMap((child) =>
      child.kind === 'attack'
        ? [child]
        : child.kind === 'parallel'
          ? child.branches.filter((branch) => branch.kind === 'attack')
          : [],
    )

    expect(attacks.map((attack) => attack.pitch.value.valueOf())).toEqual([
      -200, -100, 400, 600, -100, 600,
    ])
  })
  it('uses five EDO steps for the lift and drop operators', () => {
    const result = shape(String.raw`{16edo} [/E, \E]`) as SequenceShape
    const chord = result.children.find((child) => child.kind === 'parallel')
    if (!chord || chord.kind !== 'parallel') throw new Error('Expected a chord.')

    expect(
      chord.branches.map((branch) => {
        if (branch.kind !== 'attack') throw new Error('Expected an attack.')
        return branch.pitch.value.valueOf()
      }),
    ).toEqual([675, -75])
  })
  it('uses the equal temperament equave for sensible inflections', () => {
    const result = shape('{19ed3} [^C, /C]') as SequenceShape
    const chord = result.children.find((child) => child.kind === 'parallel')
    if (!chord || chord.kind !== 'parallel') throw new Error('Expected a chord.')
    const step = (1200 * Math.log2(3)) / 19

    expect(
      chord.branches.map((branch) => {
        if (branch.kind !== 'attack') throw new Error('Expected an attack.')
        return branch.pitch.value.valueOf()
      }),
    ).toEqual([expect.closeTo(step), expect.closeTo(5 * step)])
  })
  it('accepts pitch expressions in up and lift assignments', () => {
    const result = shape('{^ <- 200c; / <- 3 * 100c} [^C, /C]') as SequenceShape
    const chord = result.children.find((child) => child.kind === 'parallel')
    if (!chord || chord.kind !== 'parallel') throw new Error('Expected a chord.')

    expect(
      chord.branches.map((branch) => {
        if (branch.kind !== 'attack') throw new Error('Expected an attack.')
        return branch.pitch.value.valueOf()
      }),
    ).toEqual([200, 300])
  })
  it('assigns equaves with the register-shift operator', () => {
    const standard = shape("{' <- 3/2} '0") as SequenceShape
    const mos = shape("MOS{5L2s} MOS{' <- 4/3} [j, '0]") as SequenceShape
    const attackValues = (score: SequenceShape) =>
      score.children.flatMap((child) =>
        child.kind === 'attack'
          ? [child.pitch.value.valueOf()]
          : child.kind === 'parallel'
            ? child.branches.flatMap((branch) =>
                branch.kind === 'attack' ? [branch.pitch.value.valueOf()] : [],
              )
            : [],
      )

    expect(attackValues(standard)).toEqual([expect.closeTo(1200 * Math.log2(3 / 2))])
    expect(attackValues(mos)).toEqual([
      expect.closeTo(1200 * Math.log2(4 / 3)),
      expect.closeTo(1200 * Math.log2(4 / 3)),
    ])
  })
  it('flows root reassociation through an ordinary sequence', () => {
    const result = shape('{A as root} A B') as SequenceShape
    expect(result.children).toHaveLength(3)
    expect(result.children[0]).toMatchObject({ kind: 'annotation', text: 'A as root' })
    expect(result.children[1]).toMatchObject({ kind: 'attack' })
    expect(result.children[2]).toMatchObject({ kind: 'attack' })
    if (result.children[1]?.kind !== 'attack' || result.children[2]?.kind !== 'attack')
      throw new Error('Expected attacks.')
    expect(result.children[1].pitch.value.equals(Value.cents(0))).toBe(true)
    expect(result.children[2].pitch.value.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
  })
  it('moves the root frequency without reassociating its pitch spelling', () => {
    const result = shape('{root <- D} C 1/1 D') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks).toHaveLength(3)
    expect(attacks[0]!.pitch.value.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
    expect(attacks[1]!.pitch.value.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
    expect(attacks[2]!.pitch.value.equals(Value.pitch(new Value(81n, 64n)))).toBe(true)
  })
  it('sequences atoms in exact pulse-sized beats', () => {
    const result = shape('3/2 4/3 5/4', new Fraction(1, 4)) as SequenceShape

    expect(result.duration.equals(new Fraction(3, 4))).toBe(true)
    expect(result.children.every((child) => child.duration.equals(new Fraction(1, 4)))).toBe(true)
  })

  it('plays enumerated and inverted range chords in parallel', () => {
    const harmonic = shape('4::7') as ParallelShape
    expect(harmonic.branches.map((branch) => branch.kind)).toEqual([
      'attack',
      'attack',
      'attack',
      'attack',
    ])

    const minor = shape('/6::4') as ParallelShape
    const pitches = minor.branches.map((branch) => {
      if (branch.kind !== 'attack') throw new Error('Expected an attack.')
      return branch.pitch.value
    })
    expect(pitches[0]!.equals(Value.pitch(new Value(1)))).toBe(true)
    expect(pitches[1]!.equals(Value.pitch(new Value(6n, 5n)))).toBe(true)
    expect(pitches[2]!.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)

    const expressions = shape('3/2 * 4:(4 + 1):6') as ParallelShape
    const expressionPitches = expressions.branches.map((branch) => {
      if (branch.kind !== 'attack') throw new Error('Expected an attack.')
      return branch.pitch.value
    })
    expect(expressionPitches[0]!.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)
    expect(expressionPitches[1]!.equals(Value.pitch(new Value(15n, 8n)))).toBe(true)
    expect(expressionPitches[2]!.equals(Value.pitch(new Value(9n, 4n)))).toBe(true)
  })

  it('reports enumerated ranges over the runtime expansion limit', () => {
    const result = evaluateScoreShape(parse('1::10001').body[0] as Expression)
    expect(result).toMatchObject({ diagnostics: [{ code: 'XP_EXPANSION_LIMIT' }] })
  })

  it('reports an uneven outer continuation when building a score shape', () => {
    const result = evaluateProgramShape(parse('(C, D E) = F'))
    expect(result).toEqual({
      diagnostics: [expect.objectContaining({ code: 'XP_UNEVEN_PARALLEL_CONTINUATION' })],
    })
  })

  it('treats positive irrational scalar expressions as playable ratios', () => {
    const result = shape('sqrt(2)')

    expect(result).toMatchObject({ kind: 'attack' })
    if (result.kind !== 'attack') throw new Error('Expected an attack.')
    expect(result.pitch.value.equals(Value.pitch(new Value(2).pow(new Value(1n, 2n))))).toBe(true)
  })

  it('normalizes a square-bracketed sequence to one slot', () => {
    const result = shape('[3/2 4/3 5/4]') as SequenceShape

    expect(result.duration.equals(1)).toBe(true)
    expect(result.children.every((child) => child.duration.equals(new Fraction(1, 3)))).toBe(true)
  })

  it('broadcasts equave shifts over score constructions', () => {
    const result = shape("'[0 1]") as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks.map((attack) => attack.pitch.value.valueOf())).toEqual([1200, 1300])
  })

  it.each([
    ['2 * [3/2 4/3]', [3, 8 / 3]],
    ['[3/2 4/3] * 2', [3, 8 / 3]],
  ])('broadcasts scalar operations over slots from either side: %s', (source, ratios) => {
    const result = shape(source) as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(result.duration.equals(1)).toBe(true)
    attacks.forEach((attack, index) =>
      expect(attack.pitch.notationValue?.valueOf()).toBeCloseTo(1200 * Math.log2(ratios[index]!)),
    )
  })

  it.each([
    ['3/1 / (2/1, 4/1)', [3 / 2, 3 / 4]],
    ['(2/1, 4/1) / 3/1', [2 / 3, 4 / 3]],
  ])(
    'broadcasts scalar operations over parenthesized parallels from either side: %s',
    (source, ratios) => {
      const result = shape(source) as ParallelShape
      const attacks = result.branches.filter((branch) => branch.kind === 'attack')

      attacks.forEach((attack, index) =>
        expect(attack.pitch.notationValue?.valueOf()).toBeCloseTo(1200 * Math.log2(ratios[index]!)),
      )
    },
  )

  it('preserves structural score items while broadcasting', () => {
    const result = shape('[3/2 . @ff 4/3] * 2') as SequenceShape

    expect(result.children.map((child) => child.kind)).toEqual([
      'attack',
      'rest',
      'dynamic',
      'attack',
    ])
    const attacks = result.children.filter((child) => child.kind === 'attack')
    ;[3, 8 / 3].forEach((ratio, index) =>
      expect(attacks[index]!.pitch.notationValue?.valueOf()).toBeCloseTo(1200 * Math.log2(ratio)),
    )
  })

  it('combines matching score constructions elementwise', () => {
    const result = shape('[3/2 4/3] * [5/4 6/5]') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    ;[15 / 8, 8 / 5].forEach((ratio, index) =>
      expect(attacks[index]!.pitch.notationValue?.valueOf()).toBeCloseTo(1200 * Math.log2(ratio)),
    )
  })

  it('rejects broadcasting between differently shaped score constructions', () => {
    const result = evaluateScoreShape(parse('[3/2 4/3] * (5/4, 6/5)').body[0] as Expression)

    expect(result.diagnostics).not.toHaveLength(0)
    expect(result.diagnostics.every((diagnostic) => diagnostic.code === 'XP_TYPE_MISMATCH')).toBe(
      true,
    )
  })

  it('broadcasts nested scalar arithmetic before transposing a construction', () => {
    const result = shape('G + [P1 M2, M3, P5] / 2') as ParallelShape

    expect(result.branches).toHaveLength(3)
    expect(result.branches.map((branch) => branch.kind)).toEqual([
      'sequence',
      'sequence',
      'sequence',
    ])
    expect(
      result.branches.map(
        (branch) =>
          (branch as SequenceShape).children.filter((child) => child.kind === 'attack').length,
      ),
    ).toEqual([2, 1, 1])
  })

  it.each([
    ['G + ([P1, P5] + [P4, M2])', 'parallel'],
    ['G + ([P1 P5] + [P4 M2])', 'sequence'],
  ])('broadcasts construction arithmetic nested in an explicit group: %s', (source, kind) => {
    const result = shape(source)

    expect(result.kind).toBe(kind)
    const branches =
      result.kind === 'parallel'
        ? result.branches
        : result.kind === 'sequence'
          ? result.children
          : []
    expect(branches.filter((branch) => branch.kind === 'attack')).toHaveLength(2)
  })

  it('applies subdivision directives to following notes', () => {
    const result = shape('C @2 D E @1 F G') as SequenceShape
    const attacks = result.children.filter((child) => child.kind === 'attack')

    expect(attacks.map((attack) => attack.duration.valueOf())).toEqual([1, 0.5, 0.5, 1, 1])
    expect(result.duration.equals(4)).toBe(true)
  })

  it('stacks subdivisions inside explicit groups', () => {
    const result = shape('@2 1 2 3 4 (@3 5 6 7 8)')
    const durations: number[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') durations.push(current.duration.valueOf())
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(result)

    expect(durations).toEqual([0.5, 0.5, 0.5, 0.5, 1 / 6, 1 / 6, 1 / 6, 1 / 6])
  })

  it('scales function subdivisions relative to the call site', () => {
    const result = shape('fn LICC() { ret @2 D E F G } @2 LICC()')
    const durations: number[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') durations.push(current.duration.valueOf())
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(result)

    expect(durations).toEqual([0.25, 0.25, 0.25, 0.25])
  })

  it('propagates subdivision state through and beyond repeats', () => {
    const result = shape('|: C @2 D :| E') as SequenceShape
    const repeat = result.children[0] as SequenceShape
    const repeatedSequence = repeat.children[1] as SequenceShape
    const repeatedAttacks = repeatedSequence.children.filter((child) => child.kind === 'attack')
    const following = result.children[1]

    expect(repeatedAttacks.map((attack) => attack.duration.valueOf())).toEqual([1, 0.5])
    expect(following).toMatchObject({ kind: 'attack' })
    expect(following!.duration.valueOf()).toBe(0.5)
  })

  it('preserves the surrounding subdivision base through repeat postfix marks', () => {
    const result = shape('@2 |: @3 C :|=')
    const attacks: Extract<ScoreShape, { kind: 'attack' }>[] = []
    const collect = (current: ScoreShape) => {
      if (current.kind === 'attack') attacks.push(current)
      else if (current.kind === 'sequence') current.children.forEach(collect)
      else if (current.kind === 'parallel') current.branches.forEach(collect)
    }
    collect(result)

    expect(attacks).toHaveLength(1)
    expect(attacks[0]!.duration.equals(new Fraction(1, 3))).toBe(true)
  })

  it('renders alternate endings with the same subdivision timing as naive expansion', () => {
    const repeated = shape('@2 |: @3 C |@^1 D :|@^2 E ||')
    const expanded = shape('@2 @3 C D @3 C E')
    const durations = (result: ScoreShape) => {
      const values: number[] = []
      const collect = (current: ScoreShape) => {
        if (current.kind === 'attack') values.push(current.duration.valueOf())
        else if (current.kind === 'sequence') current.children.forEach(collect)
        else if (current.kind === 'parallel') current.branches.forEach(collect)
      }
      collect(result)
      return values
    }

    expect(durations(repeated)).toEqual([1 / 3, 1 / 3, 1 / 3])
    expect(durations(expanded)).toEqual([1 / 3, 1 / 3, 1 / 3, 1 / 3])
  })

  it.each([
    ['0 |¹ 1 :|² 2 ||', 7],
    [`0 |¹ 1 :|\n    |² 2 ||`, 14],
  ])('locates aligned ending markers in %s', (source, secondMarkerOffset) => {
    const evaluated = evaluateScoreShape(parse(source).body[0]!)
    expect(evaluated).toHaveProperty('shape')
    const serialized = JSON.stringify('shape' in evaluated ? evaluated.shape : undefined)
    expect(serialized).toBeDefined()

    const origins: Array<{ location: { start: { offset: number } } }> = []
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return
      if ('origins' in value && Array.isArray(value.origins)) origins.push(...value.origins)
      for (const child of Object.values(value)) visit(child)
    }
    visit('shape' in evaluated ? evaluated.shape : undefined)
    expect(origins).toContainEqual(
      expect.objectContaining({
        location: expect.objectContaining({
          start: expect.objectContaining({ offset: secondMarkerOffset }),
        }),
      }),
    )
  })

  it.each(['|:@x100001 C :|', `|:@x${'1' + '0'.repeat(400)} C :|`])(
    'rejects an unsafe repeat without iterating it',
    (source) => {
      const node = parse(source).body[0] as Expression
      const result = evaluateScoreShape(node)

      expect(result).not.toHaveProperty('shape')
      expect(result.diagnostics).toEqual([
        expect.objectContaining({ code: 'XP_REPEAT_COUNT', severity: 'error' }),
      ])
    },
  )

  it('normalizes attached continuation as part of the complete fragment', () => {
    const result = shape('[3/2= 4/3]') as SequenceShape

    expect(result.duration.equals(1)).toBe(true)
    expect(result.children[0]!.duration.equals(new Fraction(2, 3))).toBe(true)
    expect(result.children[1]!.duration.equals(new Fraction(1, 3))).toBe(true)
    expect(result.tuplet).toBe(3)
  })

  it('shifts a grouped continued pitch like an ungrouped continued pitch', () => {
    const ungrouped = shape("'a=")
    const grouped = shape("'(a=)")
    const collectPitches = (score: ScoreShape): number[] => {
      if (score.kind === 'attack') return [score.pitch.value.valueOf()]
      if (score.kind === 'sequence') return score.children.flatMap(collectPitches)
      if (score.kind === 'parallel') return score.branches.flatMap(collectPitches)
      return []
    }

    expect(grouped.duration.equals(ungrouped.duration)).toBe(true)
    expect(collectPitches(grouped)).toEqual(collectPitches(ungrouped))
  })

  it('adds a complete pulse for every continuation on a normalized slot', () => {
    const result = shape('[0 2 7] [0 2 7]= [0 2 7]===') as SequenceShape
    const groups = result.children as SequenceShape[]

    expect(groups.map((group) => group.duration.valueOf())).toEqual([1, 2, 4])
  })

  it('makes an empty slot one authored pulse of rest', () => {
    expect(shape('[]')).toMatchObject({ kind: 'rest', generated: false })
    expect(shape('[]').duration.equals(1)).toBe(true)
  })

  it.each(['^(C [] E)', 'M2 + (C [] E)', '(C [] E) - (D [] F)'])(
    'preserves the authored empty slot when applying score arithmetic to %s',
    (source) => {
      const result = shape(source)
      const start = source.indexOf('[]')
      expect(result.duration.equals(3)).toBe(true)
      expect(result).toMatchObject({
        kind: 'sequence',
        children: [
          { kind: 'attack' },
          {
            kind: 'rest',
            duration: new Fraction(1),
            generated: false,
            origins: [{ location: { start: { offset: start }, end: { offset: start + 2 } } }],
          },
          { kind: 'attack' },
        ],
      })
    },
  )

  it('uses the cluster length as the authored rest duration', () => {
    expect(shape('..')).toMatchObject({ kind: 'rest', generated: false })
    expect(shape('..').duration.equals(2)).toBe(true)
    expect(shape('...').duration.equals(3)).toBe(true)
  })

  it('uses the maximum branch duration and pads shorter branches', () => {
    const result = shape('3/2 4/3, 5/4 6/5 7/6') as ParallelShape
    const shortBranch = result.branches[0] as SequenceShape

    expect(result.duration.equals(3)).toBe(true)
    expect(result.branches.every((branch) => branch.duration.equals(3))).toBe(true)
    expect(shortBranch.children.at(-1)).toMatchObject({
      kind: 'rest',
      duration: new Fraction(1),
      generated: true,
      origins: [],
    })
  })

  it('normalizes a parallel chord without changing simultaneity', () => {
    const result = shape('[3/2, 5/4]') as ParallelShape

    expect(result.duration.equals(1)).toBe(true)
    expect(result.branches.every((branch) => branch.duration.equals(1))).toBe(true)
  })

  it('retains exact nested slot scaling', () => {
    const result = shape('3/2 [4/3 [5/4 6/5]]') as SequenceShape
    const outerSlot = result.children[1] as SequenceShape
    const innerSlot = outerSlot.children[1] as SequenceShape

    expect(result.duration.equals(2)).toBe(true)
    expect(outerSlot.children.every((child) => child.duration.equals(new Fraction(1, 2)))).toBe(
      true,
    )
    expect(innerSlot.children.every((child) => child.duration.equals(new Fraction(1, 4)))).toBe(
      true,
    )
  })
})
