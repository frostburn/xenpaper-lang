import { describe, expect, it } from 'vitest'
import { Fraction } from 'xen-dev-utils/fraction'
import { parse } from '../parser.js'
import { expandToBeatEvents } from '../runtime/beat-events.js'
import type { BeatTimedNoteEvent } from '../runtime/types.js'

const compile = (source: string) => expandToBeatEvents(parse(source))
const notes = (source: string) => {
  const result = compile(source)
  expect(result.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([])
  if (!('score' in result)) throw new Error('Expected score.')
  return result.score.events.filter((event): event is BeatTimedNoteEvent => event.kind === 'note')
}

describe('directive runtime', () => {
  it('emits exact tempo markers when explicitly enabled for a DAW global source', () => {
    const result = expandToBeatEvents(parse(';;;;@tempo(200bpm);;;;@tempo(120bpm)'), {
      allowTempoDirective: true,
      timeSignature: { numerator: 4, denominator: 4 },
    })
    expect(result.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([])
    if (!('score' in result)) throw new Error('Expected score.')
    expect(
      result.score.events
        .filter((event) => event.kind === 'marker' && event.marker === 'tempo')
        .map((event) => [event.start.valueOf(), event.label]),
    ).toEqual([
      [16, '200'],
      [32, '120'],
    ])
  })

  it.each([
    ['@tempo(1beat/100ms)', '600'],
    ['@tempo(2beats/1s)', '120'],
  ])('accepts a beats-over-time tempo expression: %s', (source, expectedBpm) => {
    const result = expandToBeatEvents(parse(source), { allowTempoDirective: true })
    expect(result.diagnostics.filter(({ severity }) => severity === 'error')).toEqual([])
    if (!('score' in result)) throw new Error('Expected score.')
    expect(result.score.events).toContainEqual(
      expect.objectContaining({ kind: 'marker', marker: 'tempo', label: expectedBpm }),
    )
  })

  it('rejects tempo directives outside a DAW global source', () => {
    expect(compile('@tempo(123bpm) C').diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_TEMPO_SCOPE', severity: 'error' }),
    )
  })

  it.each(['@tempo(120)', '@tempo(120Hz)', '@tempo(0bpm)', '@tempo(-1bpm)'])(
    'rejects invalid tempo %s',
    (source) => {
      const result = expandToBeatEvents(parse(source), { allowTempoDirective: true })
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'XP_DIRECTIVE', severity: 'error' }),
      )
    },
  )

  it('warns when structural barlines do not align with the prevailing time signature', () => {
    const result = compile('@time(10/8) C D E F G | A |')
    expect(result.diagnostics.filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')).toHaveLength(1)
    expect(
      result.diagnostics.find(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')?.locations[0],
    ).toMatchObject({ start: { offset: 26 }, end: { offset: 27 } })
  })

  it.each(['=', ' =', '=!'] as const)(
    'places and checks a barline on the continued slot grid with %s',
    (continuation) => {
      const result = compile(`@time(1/4) [C | D]${continuation}`)
      expect(result.diagnostics).toEqual([])
      if (!('score' in result)) throw new Error('Expected score.')
      expect(
        result.score.events
          .find((event) => event.kind === 'marker' && event.marker === 'barline')
          ?.start.toFraction(),
      ).toBe('1')
      expect(result.score.events.find((event) => event.label === 'D')?.start.toFraction()).toBe('1')
    },
  )

  it('restarts measure cycles at each time directive', () => {
    const result = compile('C @time(3/4) D E F | @time(2/4) G A |')
    expect(result.diagnostics.filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')).toEqual([])
  })

  it('locates off-cycle repeat and alternate-ending markers', () => {
    const source = '@time(4/4) C |: D |¹ E :|² F G ||'
    const result = compile(source)
    const highlighted = result.diagnostics
      .filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')
      .flatMap(({ locations }) => locations)
      .map(({ start, end }) => source.slice(start.offset, end.offset))

    expect(highlighted).toEqual(expect.arrayContaining(['|:', '|¹', ':|²', '||']))
  })

  it('deduplicates repeated warnings with an opaque source identity', () => {
    const file = { name: 'part.xp', inode: 1n }
    const source = '@time(4/4) |: C | D :|'
    const result = expandToBeatEvents(parse(source, { grammarSource: file }))
    const warnings = result.diagnostics.filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')
    const atWrittenBar = warnings.filter(
      ({ locations }) => locations[0]?.start.offset === source.indexOf('| D'),
    )
    expect(atWrittenBar).toHaveLength(1)
    expect(atWrittenBar[0]?.locations[0]?.source).toBe(file)
    expect(result).toHaveProperty('score')
  })

  it('locates both off-cycle boundaries of an empty repeat', () => {
    const source = '@time(4/4) C |: :|'
    const result = compile(source)
    const highlighted = result.diagnostics
      .filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')
      .flatMap(({ locations }) => locations)
      .map(({ start, end }) => source.slice(start.offset, end.offset))

    expect(highlighted).toEqual(['|:', ':|'])
  })

  it('validates empty repeat boundaries once regardless of the repeat count', () => {
    const source = '@time(4/4) C |:@x50001 :|'
    const result = compile(source)
    const highlighted = result.diagnostics
      .filter(({ code }) => code === 'XP_BARLINE_OFF_CYCLE')
      .flatMap(({ locations }) => locations)
      .map(({ start, end }) => source.slice(start.offset, end.offset))

    expect(result).toHaveProperty('score')
    expect(result.diagnostics).not.toContainEqual(
      expect.objectContaining({ code: 'XP_REPEAT_EXPANSION_LIMIT' }),
    )
    expect(highlighted).toEqual(['|:', ':|'])
  })

  it('uses an absolute offset when checking DAW clips', () => {
    const result = expandToBeatEvents(parse('@time(4/4) C D |'), {
      beatOffset: new Fraction(1),
    })
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_BARLINE_OFF_CYCLE' }),
    )
  })

  it('checks against an inherited time signature without an explicit directive', () => {
    const result = expandToBeatEvents(parse('C D |'), {
      beatOffset: new Fraction(1),
      timeSignature: { numerator: 4, denominator: 4 },
    })
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_BARLINE_OFF_CYCLE' }),
    )
  })

  it('rejects signed-negative time signatures', () => {
    expect(compile('@time(-3/4) C').diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_DIRECTIVE', severity: 'error' }),
    )
  })

  it.each(['@clef()', '@clef(alto)', '@clef(bass, treble)'])(
    'diagnoses invalid clef directive %s',
    (source) => {
      const result = compile(`${source} C`)
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'XP_DIRECTIVE', severity: 'error' }),
      )
    },
  )

  it('shortens sounding notes without changing their rhythmic spacing', () => {
    const result = compile('@art(50%) 0 1 2 3')
    if (!('score' in result)) throw new Error('Expected score.')
    const events = result.score.events.filter(
      (event): event is BeatTimedNoteEvent => event.kind === 'note',
    )
    expect(events.map(({ start }) => start.valueOf())).toEqual([0, 1, 2, 3])
    expect(events.map(({ duration }) => duration.valueOf())).toEqual([0.5, 0.5, 0.5, 0.5])
    expect(result.score.duration.valueOf()).toBe(4)
  })

  it.each([
    ["@'", 0.25],
    ['@staccatissimo', 0.25],
    ['@.', 0.5],
    ['@staccato', 0.5],
    ['@:', 0.85],
    ['@portato', 0.85],
    ['@-', 1],
    ['@tenuto', 1],
    ['@_', 1.1],
    ['@legato', 1.1],
  ])('resolves articulation %s', (directive, duration) => {
    expect(notes(`${directive} C`)[0]!.duration.valueOf()).toBe(duration)
  })

  it.each([
    ['M2 + [@. P1 M2 P5]', ['1/6', '1/6', '1/6']],
    ['(@. M2) + [P1 M2 P5]', ['1/3', '1/3', '1/3']],
    ['(@art(50%) M2) + [P1 M2 P5]', ['1/3', '1/3', '1/3']],
    ['(@_ M2) + [P1 M2 P5]', ['1/3', '1/3', '1/3']],
    ['[@. P1 M2 P5] + (@_ M2)', ['1/6', '1/6', '1/6']],
    ['@. M2 + (P1, P5)', ['1/2', '1/2']],
  ])('uses the constructed score articulation while broadcasting: %s', (source, durations) => {
    expect(notes(source).map((note) => note.duration.toFraction())).toEqual(durations)
  })

  it.each([
    ['(M2=) + [P1 M2 P5]', 'M2 + [P1 M2 P5]'],
    ['[P1 M2 P5] + (M2 =)', '[P1 M2 P5] + M2'],
    ['(M2==) + (P1, P5)', 'M2 + (P1, P5)'],
  ])('uses the constructed score timing in %s', (source, reference) => {
    const timing = (score: string) =>
      notes(score).map((note) => [note.start.toFraction(), note.duration.toFraction()])
    expect(timing(source)).toEqual(timing(reference))
  })

  it.each([
    ['(M2=) + [P1= M2== P5]', ['1/3', '1/2', '1/6']],
    ['([P1 M2 P5]=) + (M2==)', ['2/3', '2/3', '2/3']],
  ])('retains continuations on the constructed score in %s', (source, durations) => {
    expect(notes(source).map((note) => note.duration.toFraction())).toEqual(durations)
  })

  it('steals time for a grace cluster', () => {
    const events = notes('@4?? B c# c=')
    expect(events.map((event) => event.duration.valueOf())).toEqual([0.25, 0.25, 1.5])
  })

  it('can resize a zero-duration grace attack without division', () => {
    expect(notes('@4? C? D').map((event) => event.duration.valueOf())).toEqual([0.25, 0.75])
  })

  it('gives the first attack of a fully trimmed grace group its allotted time', () => {
    const events = notes('@4? [C D]? E')
    expect(
      events.map((event) => [event.label, event.start.toFraction(), event.duration.toFraction()]),
    ).toEqual([
      ['C', '0', '1/4'],
      ['D', '1/4', '0'],
      ['E', '1/4', '3/4'],
    ])
  })

  it('resolves dynamics and consumes velocity once', () => {
    const events = notes('@p C @velocity(80%) D E')
    expect(events.map(({ dynamic }) => dynamic.valueOf())).toEqual([0.3, 0.8, 0.3])
  })

  it('keeps dynamics as zero-duration events at their authored offsets', () => {
    const result = compile('@ff . C')
    if (!('score' in result)) throw new Error('Expected score.')
    expect(result.score.events).toContainEqual(
      expect.objectContaining({ kind: 'marker', marker: 'dynamic', label: 'ff' }),
    )
    const dynamic = result.score.events.find(
      (event) => event.kind === 'marker' && event.marker === 'dynamic',
    )
    expect(dynamic?.start.valueOf()).toBe(0)
  })

  it('cycles groove timing from the directive origin', () => {
    const events = notes('[1 2] [3 4] @groove([0= 0]) [5 6] [7 8]')
    expect(events.map(({ start }) => start.toFraction())).toEqual([
      '0',
      '1/2',
      '1',
      '3/2',
      '2',
      '8/3',
      '3',
      '11/3',
    ])
    expect(events.slice(4).map(({ duration }) => duration.toFraction())).toEqual([
      '2/3',
      '1/3',
      '2/3',
      '1/3',
    ])
  })

  it('keeps a clip-local groove in phase when beatOffset is set', () => {
    const source = '[A B] @groove([@f @. C= @p C]) [D E]'
    const result = expandToBeatEvents(parse(source), { beatOffset: new Fraction(1, 2) })

    expect(result).toEqual(compile(source))
  })

  it('accepts a plain sequence as the groove template', () => {
    const plain = notes('@groove(C== C) C C C C')
    const normalized = notes('@groove([C== C]===) C C C C')
    expect(plain.map(({ start, duration }) => [start.toFraction(), duration.toFraction()])).toEqual(
      normalized.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    )
  })

  it('turns a groove off with an empty directive', () => {
    expect(
      notes('@groove([0= 0]) [1 2] @groove [3 4]').map(({ start }) => start.toFraction()),
    ).toEqual(['0', '2/3', '1', '3/2'])
  })

  it('holds a drone until it is replaced or the snippet ends', () => {
    const events = notes('@drone(C) D E @drone([F, A]) G @drone A')
    expect(
      events.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    ).toEqual([
      ['0', '2'],
      ['0', '1'],
      ['1', '1'],
      ['2', '1'],
      ['2', '1'],
      ['2', '1'],
      ['3', '1'],
    ])
  })

  it('stops a drone with empty parentheses', () => {
    const events = notes('@drone(C) D @drone() E')
    expect(
      events.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    ).toEqual([
      ['0', '1'],
      ['0', '1'],
      ['1', '1'],
    ])
  })

  it('holds drones in parallel branches until the parallel span ends', () => {
    const events = notes('[@drone(C) D, E E] F')
    expect(
      events.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    ).toEqual([
      ['0', '1'],
      ['0', '1/2'],
      ['0', '1/2'],
      ['1/2', '1/2'],
      ['1', '1'],
    ])
  })

  it('realigns beats immediately when a groove is turned off mid-cycle', () => {
    const events = notes('@groove(C== C) C @groove C C')
    // The first note remains stretched to the groove, so it overlaps the next note.
    // Resetting immediately is intentional: subsequent attacks return to integer beats.
    expect(
      events.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    ).toEqual([
      ['0', '3/2'],
      ['1', '1'],
      ['2', '1'],
    ])
  })

  it('isolates grooves in groups and parallel branches', () => {
    expect(notes('(@groove([0= 0]) [1 2]) [3 4]').map(({ start }) => start.toFraction())).toEqual([
      '0',
      '2/3',
      '1',
      '3/2',
    ])
    expect(notes('[@groove([0= 0]) [1 2], [3 4]]').map(({ start }) => start.toFraction())).toEqual([
      '0',
      '0',
      '1/2',
      '2/3',
    ])
  })

  it('isolates grooves in a returned function phrase', () => {
    const events = notes('fn phrase() { ret @groove([C= C]) [D E] } phrase() [F G]')

    expect(events.map(({ start }) => start.toFraction())).toEqual(['0', '2/3', '1', '3/2'])
  })

  it('ends a drone started by a function at the end of its phrase', () => {
    const events = notes('fn phrase() { ret @drone(C) D E } phrase() F')

    expect(
      events.map(({ label, start, duration }) => [
        label,
        start.toFraction(),
        duration.toFraction(),
      ]),
    ).toEqual([
      ['C', '0', '2'],
      ['D', '0', '1'],
      ['E', '1', '1'],
      ['F', '2', '1'],
    ])
  })

  it('warps normalized attacks after continuation rescaling', () => {
    expect(notes('@groove([0= 0]) [1 2]=').map(({ start }) => start.toFraction())).toEqual([
      '0',
      '1',
    ])
  })

  it('rejects playback-invalid groove templates', () => {
    const result = compile('@groove([= 0 0]) 1')
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_CONTINUE_WITHOUT_ATTACK', severity: 'error' }),
    )
    expect('score' in result).toBe(false)
  })

  it('multiplies interpolated groove dynamics and articulation', () => {
    const events = notes('@p @groove([@f @. 0 0]) [1 2 3]')
    expect(events[0]!.dynamic.valueOf()).toBeCloseTo(0.39)
    expect(events[0]!.duration.valueOf()).toBeCloseTo(1 / 6)
  })

  it('isolates dynamic state in lexical groups', () => {
    expect(notes('@p C (@f D) E').map(({ dynamic }) => dynamic.toFraction())).toEqual([
      '3/10',
      '13/20',
      '3/10',
    ])
  })

  it('matches scalar and parallel gliss shapes after tail elimination', () => {
    const scalar = notes('@gliss(linear) F= C?')
    expect(scalar).toHaveLength(1)
    expect(scalar[0]!.automation?.curve).toBe('linear')
    expect(scalar[0]!.automation?.duration.valueOf()).toBe(2)
    const parallel = notes('@gliss [F, C]= [E, D]?')
    expect(parallel).toHaveLength(2)
    expect(parallel.every(({ automation }) => automation?.curve === 'linear')).toBe(true)
  })

  it.each(['linear', 'ease', 'ease-in', 'ease-out', 'ease-in-out'])(
    'supports the %s gliss curve',
    (curve) => {
      const automation = notes(`@gliss(${curve}) C D`)[0]!.automation
      expect(automation?.curve).toBe(curve)
      expect(automation?.segments?.[0]?.curve).toBe(curve)
    },
  )

  it('preserves distinct curves on chained gliss segments', () => {
    const segments = notes('@gliss(ease-in) E @gliss(ease-out) F G')[0]!.automation?.segments
    expect(segments?.map(({ curve }) => curve)).toEqual(['ease-in', 'ease-out'])
  })

  it('diagnoses unsupported gliss curve names', () => {
    const result = compile('@gliss(bounce-in) C D')
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_DIRECTIVE', severity: 'error' }),
    )
  })

  it('keeps gliss automation separate from a continued normalized target', () => {
    const events = notes('@gliss [C D E]= [D E F]')

    expect(events.map((event) => event.duration.valueOf())).toEqual([1, 1, 1])
    expect(events.map((event) => event.automation?.duration.toFraction())).toEqual([
      '2/3',
      '2/3',
      '2/3',
    ])
  })

  it('holds a duration-bearing gliss target and rejects mismatched trees', () => {
    const held = notes('@gliss F= C')
    expect(held).toHaveLength(1)
    expect(held[0]!.duration.valueOf()).toBe(3)
    const mismatch = compile('@gliss (F C)= [E, D]?')
    expect(mismatch.diagnostics).toContainEqual(expect.objectContaining({ code: 'XP_GLISS_SHAPE' }))
  })

  it('reports an uneven outer continuation on a glissando target', () => {
    const result = compile('@gliss (C, D E) (F, G A)=')
    expect(result.diagnostics).toMatchObject([{ code: 'XP_UNEVEN_PARALLEL_CONTINUATION' }])
    expect('score' in result).toBe(false)
  })

  it.each([
    ['@art(25%) @gliss 0 7 12', '5/4', [['0', '1/4']], ['0', '2']],
    ['@gliss 0 @art(50%) 7 12', '3/2', [['0', '1']], ['0', '2']],
    ['@art(25%) @gliss 0 7?', '1', [['0', '1/4']], ['0']],
    ['@art(25%) @gliss 0 7 = 12', '3/2', [['0', '1/4']], ['0', '3']],
    ['[@art(25%) @gliss 0 7] 12', '5/8', [['0', '1/8']], ['0', '1']],
    ['@gliss (@art(50%) 0 -> 0) 7', '3', [['0', '3/2']], ['0']],
    ['@art(200%) @gliss 0 @art(0%) 7', '2', [['0', '2']], ['0']],
    ['@groove(C C) @art(200%) @gliss 0 @art(0%) 7', '2', [['0', '2']], ['0']],
    ['@groove(C C) (@art(200%) @gliss 0= @art(0%) 7)?? 12', '1', [['0', '4']], ['0', '1']],
    [
      '@art(25%) @gliss 0 @art(50%) @gliss 7 @art(75%) 12 0',
      '11/4',
      [
        ['0', '1/4'],
        ['1', '1/2'],
      ],
      ['0', '3'],
    ],
  ] as const)(
    'articulates each glide and its held target in %s',
    (source, end, segments, starts) => {
      const playback = notes(source)
      const slide = playback[0]!
      expect(playback.map(({ start }) => start.toFraction())).toEqual(starts)
      expect(slide.duration.toFraction()).toBe(end)
      expect(slide.automation?.duration.toFraction()).toBe(segments[0][1])
      expect(
        slide.automation?.segments?.map(({ start, duration }) => [
          start.toFraction(),
          duration.toFraction(),
        ]),
      ).toEqual(segments)
    },
  )

  it('sustains a glide through its performed endpoint under swing', () => {
    const [slide] = notes('@groove([0=0]) @2 @art(150%) @gliss 0 @art(0%) 7')
    const segment = slide?.automation?.segments?.[0]
    expect(segment?.duration.compare(new Fraction(2, 3))).toBeGreaterThan(0)
    expect(slide?.duration.toFraction()).toBe(segment?.duration.toFraction())
  })

  it('uses the release articulation of each glissando target voice', () => {
    const events = notes('@gliss (0, 4) ((@art(25%) 7), (@art(50%) 11)) 12')
    expect(
      events.map(({ start, duration }) => [start.toFraction(), duration.toFraction()]),
    ).toEqual([
      ['0', '5/4'],
      ['0', '3/2'],
      ['2', '1'],
    ])
  })

  it('keeps the glide duration separate from a held target', () => {
    const targetHold = notes('@gliss C G')
    const continuedTargetHold = notes('@gliss C G =')
    const extendedGlide = notes('@gliss C= G?')

    expect(targetHold[0]!.duration.valueOf()).toBe(2)
    expect(targetHold[0]!.automation?.duration.valueOf()).toBe(1)
    expect(continuedTargetHold[0]!.duration.valueOf()).toBe(3)
    expect(continuedTargetHold[0]!.automation?.duration.valueOf()).toBe(1)
    expect(extendedGlide[0]!.duration.valueOf()).toBe(2)
    expect(extendedGlide[0]!.automation?.duration.valueOf()).toBe(2)
  })

  it('treats a detached continuation after a barline like an attached gliss continuation', () => {
    const attached = notes('@gliss 0 @gliss 7= 2')
    const detached = notes('@gliss 0 @gliss 7|= 2')

    expect(detached.map(({ duration }) => duration.toFraction())).toEqual(
      attached.map(({ duration }) => duration.toFraction()),
    )
    expect(
      detached[0]!.automation?.segments?.map(({ start, duration }) => [
        start.toFraction(),
        duration.toFraction(),
      ]),
    ).toEqual(
      attached[0]!.automation?.segments?.map(({ start, duration }) => [
        start.toFraction(),
        duration.toFraction(),
      ]),
    )
  })

  it('treats a detached continuation cluster like attached gliss continuations', () => {
    const attached = notes(
      'MOS{4L5s<3>} @gliss Q @gliss Q= @gliss j@==== @gliss j@ @gliss P== @gliss P k',
    )
    const detached = notes(
      'MOS{4L5s<3>} @gliss Q @gliss Q= @gliss j@ ==== @gliss j@ @gliss P== @gliss P k',
    )
    const glissTiming = (events: ReturnType<typeof notes>) =>
      events.map(({ duration, automation }) => ({
        duration: duration.toFraction(),
        segments: automation?.segments?.map(({ start, duration: segmentDuration }) => [
          start.toFraction(),
          segmentDuration.toFraction(),
        ]),
      }))

    expect(glissTiming(detached)).toEqual(glissTiming(attached))
  })

  it('keeps alternate-ending gliss continuations attached across a newline', () => {
    const inline = notes(
      'MOS{4L5s<3>} @time(5/4) [L M] M& . [O Q] O | [Q Q] O [. M N] . N& |¹ ' +
        '[J j] [P O Q k j@] @gliss K= L :|² [J j] [P O Q k j@] @gliss K= = |=== L?',
    )
    const wrapped = notes(
      'MOS{4L5s<3>} @time(5/4) [L M] M& . [O Q] O | [Q Q] O [. M N] . N& |¹ ' +
        '[J j] [P O Q k j@] @gliss K= L :|² [J j] [P O Q k j@] @gliss K= = |\n=== L?',
    )

    const timing = (events: ReturnType<typeof notes>) =>
      events.map(({ start, duration, automation }) => ({
        start: start.toFraction(),
        duration: duration.toFraction(),
        segments: automation?.segments?.map(
          ({ start: segmentStart, duration: segmentDuration }) => [
            segmentStart.toFraction(),
            segmentDuration.toFraction(),
          ],
        ),
      }))

    expect(timing(wrapped)).toEqual(timing(inline))
  })

  it('chains adjacent gliss directives into one held note', () => {
    const chained = notes('@gliss E @gliss F G')

    expect(chained).toHaveLength(1)
    expect(chained[0]!.duration.valueOf()).toBe(3)
    expect(chained[0]!.automation?.duration.valueOf()).toBe(1)
    const segments = chained[0]!.automation?.segments
    expect(segments).toHaveLength(2)
    expect(segments?.map(({ start, duration }) => [start.valueOf(), duration.valueOf()])).toEqual([
      [0, 1],
      [1, 1],
    ])
    expect(segments?.[0]!.to.value.valueOf()).toBeCloseTo(segments?.[1]!.from.value.valueOf() ?? 0)
    expect(segments?.[0]!.from.value.valueOf()).toBeCloseTo(407.82)
    expect(segments?.[1]!.to.value.valueOf()).toBeCloseTo(701.955)
  })

  it('trims composite tails without rescaling earlier notes', () => {
    expect(notes('(C D)?').map((event) => event.duration.valueOf())).toEqual([1, 0])
  })

  it('warns and preserves unknown directives', () => {
    const result = compile('@mystery C')
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'XP_UNKNOWN_DIRECTIVE', severity: 'warning' }),
    )
    expect(
      'score' in result &&
        result.score.events.some((event) => event.kind === 'marker' && event.label === '@mystery'),
    ).toBe(true)
  })
})
