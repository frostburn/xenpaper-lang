import { describe, expect, it } from 'vitest'
import { Fraction } from 'xen-dev-utils/fraction'
import { parse, type Expression } from '../parser.js'
import { evaluateDeclaration, evaluateExpression } from '../runtime/expressions.js'
import { fjsInflection, groupFjsInflections } from '../runtime/fjs.js'
import {
  DEFAULT_PITCH_CONTEXT,
  applyPitchContextChange,
  edoMapping,
  spellIntervalFormula,
} from '../runtime/pitches.js'
import { Value } from '../value.js'

function expression(source: string): Expression {
  const directive = parse(`@test(${source})`).body[0]
  if (directive.type !== 'Directive') throw new Error('Expected a directive.')
  return directive.arguments[0]!
}

function evaluate(source: string) {
  const evaluated = evaluateExpression(expression(source))
  expect(evaluated.diagnostics).toEqual([])
  if (!('value' in evaluated)) throw new Error('Expected a value.')
  return evaluated.value
}

describe('arithmetic expression evaluation', () => {
  it('reports errors in both operands of indexing', () => {
    expect(evaluateExpression(expression('missingItems[missingIndex]')).diagnostics).toMatchObject([
      { code: 'XP_UNDEFINED_NAME', message: 'Undefined name missingItems.' },
      { code: 'XP_UNDEFINED_NAME', message: 'Undefined name missingIndex.' },
    ])
  })

  it('gathers repeated and negative indices in the indexing container’s order', () => {
    const selected = evaluate('[10/1, 20/1, 30/1][(-1 0 2)]')
    if (selected.kind !== 'container') throw new Error('Expected a container.')
    expect(selected).toMatchObject({ composition: 'sequence', grouped: true })
    expect(selected.normalized).toBeUndefined()
    expect(selected.values.map(({ value }) => value.valueOf())).toEqual([30, 10, 30])
  })

  it('preserves nested index shapes and keeps each selected element intact', () => {
    const selected = evaluate('[(10/1 11/1) (20/1 21/1)][[1, (0, 1)]]')
    expect(selected).toMatchObject({
      kind: 'container',
      composition: 'parallel',
      normalized: true,
      values: [
        {
          kind: 'container',
          composition: 'sequence',
          values: [expect.anything(), expect.anything()],
        },
        {
          kind: 'container',
          grouped: true,
          composition: 'parallel',
          values: [
            { kind: 'container', composition: 'sequence' },
            { kind: 'container', composition: 'sequence' },
          ],
        },
      ],
    })
  })

  it('uses computed Boolean flags as a mask and preserves their container’s shape', () => {
    const selected = evaluate(
      '[10/1 20/1 30/1][arrayMap((value) => value @gt 15, [10/1, 20/1, 30/1])]',
    )
    if (selected.kind !== 'container') throw new Error('Expected a container.')
    expect(selected).toMatchObject({ composition: 'parallel', normalized: true })
    expect(selected.values.map(({ value }) => value.valueOf())).toEqual([20, 30])
  })

  it('returns an empty slot from an all-false normalized mask', () => {
    const selected = evaluate('[10/1, 20/1][[false, false]]')
    expect(selected).toMatchObject({ kind: 'container', values: [], normalized: true })
    expect(selected.kind === 'container' && selected.composition).toBeUndefined()
  })

  it.each([
    ['len([(1 2) [3, 4] 5])', 3],
    ['len(())', 0],
    ['len(record { title: «test», notes: [C D E] })', 2],
    ['len(«a🎶e\\u0301»)', 4],
  ] as const)('counts the top-level elements for %s', (source, count) => {
    const value = evaluate(source)
    expect(value.kind === 'scalar' && value.value.exactRational()?.n).toBe(count)
  })

  it.each([
    ['slice(-2, niente)', [30, 40]],
    ['slice(2)', [10, 20]],
    ['slice(-20, 20, 2)', [10, 30]],
    ['slice(20, -20, -2)', [40, 20]],
    ['slice(niente, niente, -1)', [40, 30, 20, 10]],
    ['slice(niente, -1, -1)', []],
    ['slice(10, niente)', []],
  ] as const)('resolves %s against the length and keeps source rhythm', (selector, expected) => {
    const selected = evaluate(`[10/1 20/1 30/1 40/1][${selector}]`)
    if (selected.kind !== 'container') throw new Error('Expected a container.')
    expect(selected.normalized).toBe(true)
    expect(selected.values.map((item) => item.kind === 'scalar' && item.value.valueOf())).toEqual(
      expected,
    )
  })

  it('slices strings by Unicode code point', () => {
    expect(evaluate('«a🎶🎵b»[slice(1, -1)]')).toMatchObject({ kind: 'string', text: '🎶🎵' })
    expect(evaluate('«a🎶»[slice(niente, niente, -1)]')).toMatchObject({
      kind: 'string',
      text: '🎶a',
    })
  })

  it.each([
    ['len(3/2)', 'len() expects a container, record, or string.'],
    ['slice(0, 2, 0)', 'Slice step must be nonzero.'],
    ['slice(1/2, 2)', 'Slice start must be an integer.'],
    ['slice(0, 2, 1/2)', 'Slice step must be an integer.'],
    ['record { title: «test» }[slice(1)]', 'Slice indexing requires a container or string.'],
    ['slice(1) + 1/1', 'Operator + requires numeric operands.'],
  ] as const)('reports invalid length or slice operations for %s', (source, message) => {
    expect(evaluateExpression(expression(source)).diagnostics).toMatchObject([
      { code: 'XP_TYPE_MISMATCH', message },
    ])
  })

  it.each([
    ['[10/1 20/1][[true]]', 'Boolean mask length must match the number of container elements.'],
    ['[10/1 20/1][[1, false]]', 'Boolean masks must be flat and contain only Booleans.'],
    ['[10/1 20/1][[(true, false)]]', 'Boolean masks must be flat and contain only Booleans.'],
    ['[10/1 20/1][[0 2]]', 'Container index is out of range.'],
    ['[10/1 20/1][[-3]]', 'Container index is out of range.'],
    ['[10/1 20/1][[1/2]]', 'Container index must be an integer.'],
  ])('reports invalid container indexing in %s', (source, message) => {
    const node = expression(source)
    expect(evaluateExpression(node).diagnostics).toMatchObject([
      { code: 'XP_TYPE_MISMATCH', message, locations: [node.location] },
    ])
  })

  it('consults a custom prime mapping only when the expression needs it', () => {
    const mapping = {
      id: 'unmapped',
      mapPrime() {
        throw new Error('Prime unavailable.')
      },
    }
    const scalar = evaluateExpression(expression('sqrt(4)'), mapping)
    expect(scalar.diagnostics).toEqual([])
    expect('value' in scalar && scalar.value.value.equals(2)).toBe(true)

    const degree = expression('1d')
    expect(evaluateExpression(degree, mapping).diagnostics).toMatchObject([
      { code: 'XP_TYPE_MISMATCH', message: 'Prime unavailable.', locations: [degree.location] },
    ])
  })

  it('coerces tuned pitches for ratio-taking built-ins', () => {
    expect(evaluate('pitch(2d)').value.equals(evaluate('2d').value)).toBe(true)
    expect(evaluate('pitch((2d))').value.equals(evaluate('2d').value)).toBe(true)
    expect(evaluate('pitch(^2d)').value.equals(evaluate('^2d').value)).toBe(true)
    expect(evaluate('pitch(200c)').value.equals(Value.cents(200))).toBe(true)
    expect(evaluate('pitch(2)').value.equals(Value.cents(1200))).toBe(true)

    for (const source of ['pitch([1d 2d])', 'pitch(sorted([2d 1d]))']) {
      const pitches = evaluate(source)
      if (pitches.kind !== 'container') throw new Error('Expected a container.')
      expect(pitches.values.map((item) => item.value.valueOf())).toEqual([100, 200])
    }

    const nested = evaluate('pitch([[1d] [2d]])')
    if (nested.kind !== 'container') throw new Error('Expected a container.')
    expect(
      nested.values.map((item) => {
        if (item.kind !== 'container') throw new Error('Expected a nested container.')
        return item.values[0]!.value.valueOf()
      }),
    ).toEqual([100, 200])
  })

  it('resolves explicit degrees as pitches before ratio coercion', () => {
    expect(evaluate('3d').kind).toBe('pitchOffset')
    expect(evaluate('3d').value.equals(Value.cents(300))).toBe(true)
    expect(evaluate('3/1').value.equals(3)).toBe(true)
    expect(evaluate('sqrt(2d)').kind).toBe('scalar')
    expect(evaluate('sqrt(2d)').value.equals(evaluate('ratio(1d)').value)).toBe(true)
    expect(evaluate('pitch(sqrt(2d))').value.equals(evaluate('1d').value)).toBe(true)
    expect(evaluate('sqrt(2)').value.equals(new Value(2).pow(new Fraction(1, 2)))).toBe(true)
    expect(evaluate('2d * 3/1').value.equals(Value.cents(600))).toBe(true)
    expect(evaluate('^1d').value.equals(evaluate('^1').value)).toBe(true)
    expect(evaluate('-1d').value.equals(Value.cents(-100))).toBe(true)
    expect(evaluate('13d').value.equals(Value.cents(1300))).toBe(true)
  })

  it('coerces explicit degrees through nested containers and function defaults', () => {
    const declaration = parse(
      'fn select(values: container<container<ratio>>, fallback: ratio <- 2d) { ret values[0][0] al fallback }',
    ).body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    const declared = evaluateDeclaration(declaration)
    expect(declared.diagnostics).toEqual([])
    for (const [source, expected] of [
      ['select([[2d]])', Value.ratio(Value.cents(200))],
      ['select([[2]])', new Value(2)],
      ['select([[2 3] [5 7]])', new Value(2)],
      ['select(((2 3) (5 7)))', new Value(2)],
      ['select(((2d 3), (5 7)))', Value.ratio(Value.cents(200))],
      ['select([[niente]])', Value.ratio(Value.cents(200))],
    ] as const) {
      const evaluated = evaluateExpression(
        expression(source),
        DEFAULT_PITCH_CONTEXT,
        declared.environment,
      )
      expect(evaluated.diagnostics).toEqual([])
      expect('value' in evaluated && evaluated.value.value.equals(expected)).toBe(true)
    }
  })

  it.each(['integer', 'boolean'])('does not reinterpret an explicit degree as %s', (coercion) => {
    const declaration = parse(`fn accept(value: ${coercion}) { ret value }`).body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    const declared = evaluateDeclaration(declaration)
    const bare = evaluateExpression(
      expression('accept(1)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect(bare.diagnostics).toEqual([])
    const explicit = evaluateExpression(
      expression('accept(1d)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect('value' in explicit).toBe(false)
    expect(explicit.diagnostics).toMatchObject([
      { message: `value: Value cannot be coerced to ${coercion}.` },
    ])
  })

  it('does not reinterpret an explicit degree as a built-in integer argument', () => {
    const evaluated = evaluateExpression(expression('kCombinations([1/1, 3/1], 1d)'))
    expect('value' in evaluated).toBe(false)
    expect(evaluated.diagnostics).toMatchObject([{ message: expect.stringContaining('integer') }])
  })

  it('retains Diamond-MOS interval spelling when subtracting MOS pitches', () => {
    const declaration = parse('MOS{5L2s}').body[0]
    if (declaration.type !== 'PitchContextChange') throw new Error('Expected a MOS declaration.')
    const context = applyPitchContextChange(declaration)
    const difference = evaluateExpression(expression('K - J'), context)

    expect(difference.diagnostics).toEqual([])
    if (!('value' in difference) || difference.value.kind !== 'pitchOffset')
      throw new Error('Expected a MOS pitch offset.')
    expect(difference.value.spelling).toMatchObject({
      quality: 'M',
      number: 1n,
      raw: 'M1ms',
    })
  })

  it('adds cents as pitch displacement', () => {
    const sum = evaluate('700c + 700c')

    expect(sum.kind).toBe('pitchOffset')
    expect(sum.value.equals(Value.cents(1400))).toBe(true)
    expect(evaluate('700¢ + 700c').value.equals(Value.cents(1400))).toBe(true)
    expect(expression('700¢')).toMatchObject({
      type: 'QuantityLiteral',
      magnitude: '700',
      unit: '¢',
    })
  })

  it('adds ratios arithmetically rather than stacking them as pitches', () => {
    const sum = evaluate('3/2 + 3/2')

    expect(sum.kind).toBe('scalar')
    expect(sum.value.equals(3)).toBe(true)
  })

  it('tempers ratios and converts them to pitch offsets', () => {
    const tempered = evaluateExpression(expression('~81/64'), edoMapping(12))
    expect(tempered.diagnostics).toEqual([])
    if (!('value' in tempered)) throw new Error('Expected a value.')
    expect(tempered.value.kind).toBe('pitchOffset')
    expect(tempered.value.value.equals(Value.cents(400))).toBe(true)
    expect(tempered.value).toMatchObject({
      formula: new Map([
        [2, new Fraction(-6)],
        [3, new Fraction(4)],
      ]),
    })

    const radical = evaluateExpression(expression('~sqrt(2)'), edoMapping(12))
    expect(radical.diagnostics).toEqual([])
    if (!('value' in radical)) throw new Error('Expected a value.')
    expect(radical.value.value.equals(Value.cents(600))).toBe(true)

    const underflow = evaluate('~(2 ** -2000)')
    expect(underflow.kind).toBe('pitchOffset')
    expect(underflow.value.equals(Value.pitch(new Value(2).pow(-2000)))).toBe(true)

    const sum = evaluate('~3/2 + ~3/2')
    expect(sum.kind).toBe('pitchOffset')
    expect(sum.value.equals(Value.pitch(new Value(9n, 4n)))).toBe(true)
  })

  it('supports exact scalar arithmetic and right-associative powers', () => {
    expect(evaluate('(5/2 - 1/2) * 3/4').value.equals(new Fraction(3, 2))).toBe(true)
    expect(evaluate('2 ** 3 ** 2').value.equals(512)).toBe(true)
    expect(evaluate('-5 mod 3').value.equals(1)).toBe(true)
  })

  it('supports modulo for any values that can be subtracted and compared', () => {
    expect(evaluate('sqrt(3) mod sqrt(2)').value.equals(evaluate('sqrt(3) - sqrt(2)').value)).toBe(
      true,
    )
    const pitch = evaluate('P8 mod P5')
    expect(pitch.kind).toBe('pitchOffset')
    expect(pitch.value.equals(evaluate('P4').value)).toBe(true)
    expect(pitch.spelling).toMatchObject({ quality: 'P', number: 4n })
  })

  it('supports geometric ratio modulo with rd', () => {
    expect(evaluate('2 rd 3/2').value.equals(new Fraction(4, 3))).toBe(true)
  })

  it.each([
    ['sqrt(2) rd 2', 'sqrt(2)'],
    ['2 rd sqrt(2)', '1'],
    ['2 rdc sqrt(2)', 'sqrt(2)'],
    ['2 ** 60 rdc 2', '2'],
    ['2 ** -2000 rd 2', '1'],
  ])('reduces %s without narrowing the input to a fraction', (source, expected) => {
    expect(evaluate(source).value.strictEquals(evaluate(expected).value)).toBe(true)
  })

  it('reduces inexact positive ratios with the same endpoint rules', () => {
    expect(evaluate('5.0r rd 2').value.valueOf()).toBeCloseTo(1.25)
    expect(evaluate('4.0r rdc 2').value.valueOf()).toBe(2)
  })

  it.each([
    ['0 modc 3', 3],
    ['-6 modc 3', 3],
    ['7 modc 3', 1],
    ['-7 modc 3', 2],
    ['7/2 modc 3/2', new Fraction(1, 2)],
    ['1 rdc 2', 2],
    ['4 rdc 2', 2],
    ['1/4 rdc 2', 2],
    ['5 rdc 2', new Fraction(5, 4)],
    ['3/4 rdc 2', new Fraction(3, 2)],
  ])('evaluates %s exactly', (source, expected) => {
    expect(evaluate(source).value.strictEquals(expected)).toBe(true)
  })

  it.each([
    ['modc', '6/1', '3/1', 3],
    ['modc', '7/1', '3/1', 1],
    ['rd', '9/4', '3/2', 1],
    ['rd', '7/4', '3/2', new Fraction(7, 6)],
    ['rdc', '9/4', '3/2', new Fraction(3, 2)],
    ['rdc', '7/4', '3/2', new Fraction(7, 6)],
  ])('broadcasts %s with operands %s and %s', (operator, left, right, expected) => {
    expect(evaluate(`${left} ${operator} ${right}`).value.strictEquals(expected)).toBe(true)
    for (const source of [
      `[${left}] ${operator} ${right}`,
      `${left} ${operator} [${right}]`,
      `[${left}] ${operator} [${right}]`,
    ]) {
      const reduced = evaluate(source)
      if (reduced.kind !== 'container') throw new Error('Expected a container.')
      expect(reduced.values).toHaveLength(1)
      expect(reduced.values[0]!.kind).toBe('scalar')
      expect(reduced.values[0]!.value.strictEquals(expected)).toBe(true)
    }
  })

  it.each(['MODC', 'RDC'])('parses %s at multiplicative precedence', (operator) => {
    expect(evaluate(`1 + 3 ** 2 ${operator} 3 * 2`).value.strictEquals(7)).toBe(true)
  })

  it('applies ceiling modulo to pitch offsets and unitful quantities', () => {
    const pitch = evaluate('P8 modc P8')
    expect(pitch.kind).toBe('pitchOffset')
    expect(pitch.value.strictEquals(Value.cents(1200))).toBe(true)
    expect(evaluate('4s modc 2s').value.strictEquals(Value.seconds(2))).toBe(true)
  })

  it.each([
    ['9/5 @to 1/4', '7/4'],
    ['17/32 @to 1/16', '9/16'],
    ['-5/4 @to -1/2', '-1/1'],
    ['0.23s @to 0.1s', '0.2s'],
    ['1.1r @to 1/2', '1/1'],
    ['(2 ** 2000) @to 1', '2 ** 2000'],
    [String.raw`7\12 @to 1/16`, 'pitch(3/2)'],
    ['7/5 by 2', '1/1'],
    ['10/7 by 2', '2/1'],
    ['sqrt(2) by 2', '2/1'],
    ['sqrt(1/2) by 1/2', '1/1'],
    ['-150c by -100c', '-100c'],
    [String.raw`5/4 by 1\31`, String.raw`ratio(10\31)`],
  ])('rounds %s to %s exactly', (source, expected) => {
    const rounded = evaluate(source)
    const target = evaluate(expected)
    expect(rounded.kind).toBe(target.kind)
    expect(rounded.value.strictEquals(target.value)).toBe(true)
  })

  it.each(['@TO', 'BY'])('parses %s at multiplicative precedence', (operator) => {
    expect(evaluate(`1 + 3 ** 2 ${operator} 3 * 2`).value.strictEquals(19)).toBe(true)
  })

  it('rounds nested containers elementwise and keeps their composition', () => {
    const rounded = evaluate('[(10/7, 7/5) (5/4 4/3)] by 2/1')
    expect(rounded).toMatchObject({ kind: 'container', normalized: true, composition: 'sequence' })
    if (rounded.kind !== 'container') throw new Error('Expected a container.')
    expect(
      rounded.values.map((branch) => {
        if (branch.kind !== 'container') throw new Error('Expected a nested container.')
        return [branch.composition, branch.values.map((note) => note.value.valueOf())]
      }),
    ).toEqual([
      ['parallel', [2, 1]],
      ['sequence', [1, 1]],
    ])
  })

  it.each([
    ['1 @to 0', 'XP_TYPE_MISMATCH', 'Rounding step must be nonzero.'],
    ['1 by 1', 'XP_TYPE_MISMATCH', 'Rounding step must be nonzero.'],
    [
      '-1/1 by 2',
      'XP_DIMENSION_MISMATCH',
      'Pitch conversion requires a positive dimensionless ratio.',
    ],
    ['1s @to 1beat', 'XP_DIMENSION_MISMATCH', 'Cannot round incompatible dimensions'],
  ])('diagnoses an invalid grid or target in %s', (source, code, message) => {
    expect(evaluateExpression(expression(source)).diagnostics).toMatchObject([
      { code, message: expect.stringContaining(message) },
    ])
  })

  it('supports division in the pitch domain and logarithmic division for ratios', () => {
    expect(evaluate('M3 / M2').value.equals(2)).toBe(true)
    expect(evaluate('81/64 /_ 9/8').value.equals(2)).toBe(true)
    expect(evaluate('-8/1 /_ -2/1').value.equals(3)).toBe(true)
    expect(evaluate('(100 * 1Hz**2) /_ 10Hz').value.equals(2)).toBe(true)
  })

  it('rejects logarithmic division between pitches', () => {
    expect(evaluateExpression(expression('M3 /_ M2'))).toMatchObject({
      diagnostics: [
        { code: 'XP_TYPE_MISMATCH', message: 'Logarithmic division requires scalar operands.' },
      ],
    })
  })

  it('scales pitch offsets only by rational scalars', () => {
    expect(evaluate('2 * 350c').value.equals(Value.cents(700))).toBe(true)
    expect(evaluate('700c / 2').value.equals(Value.cents(350))).toBe(true)
    expect(evaluate('P4 / 2').value.equals(Value.pitch(new Value(4n, 3n)).div(new Value(2)))).toBe(
      true,
    )
    expect(evaluate('P8 div 2').spelling).toMatchObject({
      quality: 'P',
      number: new Fraction(9, 2),
    })
  })

  it('coerces a ratio when mixed with a pitch offset', () => {
    const mixed = evaluate('3/2 + 700c')

    expect(mixed.kind).toBe('pitchOffset')
    expect(mixed.value.equals(Value.pitch(new Value(3n, 2n)).add(Value.cents(700)))).toBe(true)
  })

  it('supports explicit pitch and ratio coercion calls', () => {
    expect(evaluate('pitch(3/2)').value.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)
    expect(evaluate('pitch(2)').value.equals(Value.cents(1200))).toBe(true)
    expect(evaluate('ratio(700c)').value.equals(Value.ratio(Value.cents(700)))).toBe(true)
    expect(evaluate('ratio(2)').value.equals(Value.ratio(Value.cents(200)))).toBe(true)
    expect(evaluate(String.raw`ratio(13 * (1\13<3>))`).value.equals(3)).toBe(true)

    const pitches = evaluate('pitch([1 3/2 2])')
    if (pitches.kind !== 'container') throw new Error('Expected a container.')
    const cents = pitches.values.map((item) => item.value.valueOf())
    expect(cents[0]).toBe(0)
    expect(cents[1]).toBeCloseTo(701.955)
    expect(cents[2]).toBe(1200)
  })

  it('evaluates square roots while preserving exact values and dimensions', () => {
    expect(evaluate('sqrt(4)').value.equals(2)).toBe(true)
    expect(evaluate('sqrt(2) * sqrt(2)').value.equals(2)).toBe(true)
    expect(evaluate('√2 * √2').value.equals(2)).toBe(true)

    const duration = evaluate('sqrt(4 * 1s**2)')
    expect(duration.value.equals(Value.seconds(2))).toBe(true)
  })

  it('evaluates pi as a built-in scalar identifier', () => {
    expect(evaluate('pi').value.valueOf()).toBe(Math.PI)
    expect(evaluate('sqrt(pi)').value.valueOf()).toBe(Math.sqrt(Math.PI))
  })

  it('supports niente and al fallback coercion', () => {
    expect(evaluate('niente').kind).toBe('undefined')
    expect(evaluate('niente al 3/2').value.equals(new Value(3n, 2n))).toBe(true)
    expect(evaluate('5/4 al 3/2').value.equals(new Value(5n, 4n))).toBe(true)
    expect(evaluate('1 al (1 / 0)').value.equals(1)).toBe(true)
    expect(evaluate('3/2 if true else (1 / 0)').value.equals(new Value(3n, 2n))).toBe(true)
    expect(evaluate('3/2 if false else 5/4').value.equals(new Value(5n, 4n))).toBe(true)
  })

  it.each([
    ['0/1 @and missing()', new Value(0)],
    ['3/2 @or missing()', new Value(3n, 2n)],
    ['true @and 5/4', new Value(5n, 4n)],
    ['false @or 0/1', new Value(0)],
  ])('preserves the selected numeric value in %s', (source, expected) => {
    const selected = evaluate(source)
    expect(selected.kind).toBe('scalar')
    expect(selected).not.toHaveProperty('boolean')
    expect(selected.value.equals(expected)).toBe(true)
  })

  it('preserves the selected operand type and logical precedence', () => {
    expect(evaluate('false @and missing()')).toMatchObject({ kind: 'scalar', boolean: true })
    expect(evaluate('niente @and missing()').kind).toBe('undefined')
    expect(evaluate('() @and missing()')).toMatchObject({ kind: 'container', values: [] })
    expect(evaluate('«» @or «fallback»')).toMatchObject({ kind: 'string', text: 'fallback' })
    expect(evaluate('«first» @or false @and missing()')).toMatchObject({
      kind: 'string',
      text: 'first',
    })
    expect(evaluate('(true @and record { name: «selected» })[«name»]')).toMatchObject({
      kind: 'string',
      text: 'selected',
    })
  })

  it('opens only immediate child containers in flat()', () => {
    const grouped = evaluate('(1/1, [2/1, [3/1]], 4/1)')
    const flattened = evaluate('flat((1/1, [2/1, [3/1]], 4/1))')
    if (grouped.kind !== 'container' || flattened.kind !== 'container')
      throw new Error('Expected containers.')
    expect(grouped.values.map((item) => item.kind)).toEqual(['scalar', 'container', 'scalar'])
    expect(flattened.composition).toBe('parallel')
    expect(flattened.values.map((item) => item.kind)).toEqual([
      'scalar',
      'scalar',
      'container',
      'scalar',
    ])
    const chord = evaluate('flat((5::6, 2/1))')
    expect(
      chord.kind === 'container' &&
        chord.values.map(({ value }) => value.exactRational()?.toFraction()),
    ).toEqual(['1', '6/5', '2'])
  })

  it('evaluates empty and singleton parallels as containers', () => {
    expect(evaluate('()')).toMatchObject({ kind: 'container', composition: 'parallel', values: [] })
    const singleton = evaluate('(3/2,)')
    if (singleton.kind !== 'container') throw new Error('Expected a singleton container.')
    expect(singleton.composition).toBe('parallel')
    expect(singleton.values).toHaveLength(1)
    expect(singleton.values[0]!.value.equals(new Fraction(3, 2))).toBe(true)
    expect(evaluate('((3/2,) * 2/1)[0]').value.equals(3)).toBe(true)
  })

  it('provides combination and sorting container built-ins', () => {
    const combinations = evaluate('kCombinations([1/1, 3/1, 5/1], 2/1)')
    expect(combinations.kind).toBe('container')
    if (combinations.kind !== 'container') throw new Error('Expected a container.')
    expect(combinations.values).toHaveLength(3)
    const integerCombinations = evaluate('kCombinations([1/1, 3/1, 5/1], 2)')
    expect(integerCombinations.kind).toBe('container')
    if (integerCombinations.kind !== 'container') throw new Error('Expected a container.')
    expect(integerCombinations.values).toHaveLength(3)

    const sorted = evaluate('sorted([3/1, 1/1, 2/1])')
    if (sorted.kind !== 'container') throw new Error('Expected a container.')
    expect(sorted.values.map((item) => item.value.valueOf())).toEqual([1, 2, 3])
    const singleton = evaluate('sorted([2/1])')
    if (singleton.kind !== 'container') throw new Error('Expected a container.')
    expect(singleton.values.map((item) => item.value.valueOf())).toEqual([2])
    const large = evaluate('sorted((2 ** 1025, 2 ** 1024))')
    if (large.kind !== 'container') throw new Error('Expected a container.')
    expect(large.values[0]?.value.equals(new Value(2).pow(1024))).toBe(true)
    expect(evaluate('[1/1][0]').value.equals(1)).toBe(true)
    const degree = evaluate('[1][0]')
    expect(degree.kind).toBe('pitchOffset')
    expect(degree.value.equals(Value.cents(100))).toBe(true)
    expect(evaluate('prod([1 2])').value.equals(Value.ratio(Value.cents(300)))).toBe(true)
    expect(
      evaluate('arrayReduce((total, element) => total + element, [1/1, 2/1, 3/1])').value.equals(6),
    ).toBe(true)

    expect(evaluateExpression(expression('sorted([niente, 2/1, 1/1])'))).toMatchObject({
      diagnostics: [{ code: 'XP_TYPE_MISMATCH', message: 'sorted() expects numeric values.' }],
    })
  })

  it('validates built-in arities consistently', () => {
    expect(evaluateExpression(expression('sorted()'))).toMatchObject({
      diagnostics: [
        { code: 'XP_TYPE_MISMATCH', message: 'sorted() expects 1 argument, but received 0.' },
      ],
    })
    expect(evaluateExpression(expression('sorted([1/1], [2/1])'))).toMatchObject({
      diagnostics: [
        { code: 'XP_TYPE_MISMATCH', message: 'sorted() expects 1 argument, but received 2.' },
      ],
    })
    expect(
      evaluate('arrayReduce((total, element) => total + element, [1/1])').value.equals(1),
    ).toBe(true)
  })

  it.each(['toString', 'constructor', 'hasOwnProperty'])(
    'does not treat Object.prototype.%s as a built-in',
    (name) => {
      expect(evaluateExpression(expression(`${name}(1 / 0)`))).toMatchObject({
        diagnostics: [
          {
            code: 'XP_UNDEFINED_NAME',
            message: `Undefined function ${name}().`,
          },
        ],
      })
    },
  )

  it('does not apply prelude optional arity to shadowing functions', () => {
    const declaration = parse('fn cps(foo) { ret foo }').body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    const declared = evaluateDeclaration(declaration)
    expect(declared.diagnostics).toEqual([])
    const called = evaluateExpression(
      expression('cps(3/2)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect(called.diagnostics).toEqual([])
    expect('value' in called && called.value.value.equals(new Value(3n, 2n))).toBe(true)
  })

  it('implements scale construction helpers in the Xenpaper prelude', () => {
    const values = (source: string) => {
      const evaluated = evaluate(source)
      if (evaluated.kind !== 'container') throw new Error('Expected a container.')
      return evaluated.values.map((item) => item.value)
    }
    const expectRatios = (source: string, ratios: readonly [bigint, bigint][]) =>
      expect(
        values(source).map((value, index) => value.equals(new Value(...ratios[index]!))),
      ).toEqual(ratios.map(() => true))

    expect(evaluate('prod([3/1, 5/1, 7/1])').value.equals(105)).toBe(true)
    expectRatios('ground([3/1, 5/1, 7/1])', [
      [1n, 1n],
      [5n, 3n],
      [7n, 3n],
    ])
    expectRatios('equaveReduce([1/1, 3/2, 2/1], 2/1)', [
      [2n, 1n],
      [3n, 2n],
      [2n, 1n],
    ])
    expectRatios('equaveReduce([1/1, 3/2, 2/1])', [
      [2n, 1n],
      [3n, 2n],
      [2n, 1n],
    ])
    expectRatios('equaveReduce([1/1, 9/4, 7/4, 3/2])', [
      [3n, 2n],
      [3n, 2n],
      [7n, 6n],
      [3n, 2n],
    ])
    expectRatios('cps([1/1, 3/1, 5/1, 7/1], 2/1)', [
      [7n, 6n],
      [5n, 4n],
      [35n, 24n],
      [5n, 3n],
      [7n, 4n],
      [2n, 1n],
    ])
    expectRatios('cps([1/1, 3/1, 5/1, 7/1], 2)', [
      [7n, 6n],
      [5n, 4n],
      [35n, 24n],
      [5n, 3n],
      [7n, 4n],
      [2n, 1n],
    ])
    for (const source of ['cps([1 3 5 7], 2)', 'cps((1 3 5 7), 2)', 'cps((1, 3, 5, 7), 2)']) {
      expectRatios(source, [
        [7n, 6n],
        [5n, 4n],
        [35n, 24n],
        [5n, 3n],
        [7n, 4n],
        [2n, 1n],
      ])
    }
  })

  it('runs function control flow before ret while keeping local updates scoped', () => {
    const declaration = parse(`
fn countOdds(limit: integer) {
  let total <- 0/1
  for(harmonic of 1::limit) {
    if(@not (harmonic mod 2)) { continue }
    total <- total + 1
  } else {
    total <- total + 10
  }
  ret total
}
`).body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    const { environment, diagnostics } = evaluateDeclaration(declaration)
    expect(diagnostics).toEqual([])
    for (const limit of [5, 5, 2]) {
      const result = evaluateExpression(
        expression(`countOdds(${limit})`),
        DEFAULT_PITCH_CONTEXT,
        environment,
      )
      expect(result.diagnostics).toEqual([])
      expect('value' in result && result.value.value.valueOf()).toBe(limit === 5 ? 13 : 11)
    }
  })

  it('evaluates harmonic segments as normalized ratio containers', () => {
    const segment = evaluate('5::8')
    expect(
      segment.kind === 'container' &&
        segment.values.map(({ value }) => value.exactRational()?.toFraction()),
    ).toEqual(['1', '6/5', '7/5', '8/5'])
  })

  it.each([
    ['range(5)', [0, 1, 2, 3, 4]],
    ['range(1, 5)', [1, 2, 3, 4]],
    ['range(1, 7, 2)', [1, 3, 5]],
    ['range(-4, 5, 2)', [-4, -2, 0, 2, 4]],
    ['range(5, 0, -2)', [5, 3, 1]],
    ['range(3, -3, -2)', [3, 1, -1]],
    [
      'range(-6755399441055744, 6755399441055744, 4503599627370496)',
      [-6755399441055744, -2251799813685248, 2251799813685248],
    ],
    ['range(2, 3, 10)', [2]],
    ['range(0)', []],
    ['range(3, 3)', []],
    ['range(2, 0)', []],
    ['range(0, 3, -1)', []],
  ] as const)('returns the integer sequence for %s', (source, expected) => {
    const values = evaluate(source)
    if (values.kind !== 'container') throw new Error('Expected a container.')
    expect(values.composition).toBe('sequence')
    expect(values.values.map((item) => item.value.exactRational()?.toFraction())).toEqual(
      expected.map(String),
    )
  })

  it.each([
    ['range(3, 3, 0)', 'XP_THROW', 'Range step must be nonzero.'],
    ['range(3/2)', 'XP_PARAMETER_COERCION', 'start: Value cannot be coerced to integer.'],
    ['range(1, 3, 1/2)', 'XP_PARAMETER_COERCION', 'step: Value cannot be coerced to integer.'],
    ['range(0, 20001, 2)', 'XP_EXPANSION_LIMIT', undefined],
  ] as const)('reports invalid range arguments in %s', (source, code, message) => {
    expect(evaluateExpression(expression(source)).diagnostics).toMatchObject([
      { code, ...(message && { message }) },
    ])
  })

  it.each([
    [
      'eulerGenus(45)',
      [
        [9, 8],
        [5, 4],
        [45, 32],
        [3, 2],
        [15, 8],
        [2, 1],
      ],
    ],
    [
      'eulerGenus(90, 3)',
      [
        [5, 4],
        [4, 3],
        [3, 2],
        [5, 3],
        [15, 8],
        [2, 1],
      ],
    ],
    [
      'eulerGenus(5, 1, 3)',
      [
        [5, 3],
        [3, 1],
      ],
    ],
    ['eulerGenus(8)', [[2, 1]]],
  ] as const)('returns the sorted Euler genus for %s', (source, ratios) => {
    const genus = evaluate(source)
    if (genus.kind !== 'container') throw new Error('Expected a container.')
    expect(genus.composition).toBe('sequence')
    expect(genus.normalized).toBeUndefined()
    expect(genus.grouped).toBeUndefined()
    expect(genus.values).toHaveLength(ratios.length)
    for (const [index, [numerator, denominator]] of ratios.entries())
      expect(
        genus.values[index]!.value.equals(new Value(BigInt(numerator), BigInt(denominator))),
      ).toBe(true)
  })

  it.each([
    ['eulerGenus(45, 7)', 'Root must divide the guide tone.'],
    ['eulerGenus(0)', 'Guide tone must be a positive integer.'],
    ['eulerGenus(45, 0)', 'Root tone must be a positive integer.'],
    ['eulerGenus(45, 1, 1)', 'Equave must be greater than one.'],
  ])('rejects invalid Euler genus arguments in %s', (source, message) => {
    expect(evaluateExpression(expression(source)).diagnostics).toMatchObject([
      { code: 'XP_THROW', message },
    ])
  })

  it('installs the Euler genus as a playable scale', () => {
    const change = parse('{scale <- eulerGenus(45)}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a scale change.')
    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
    expect(context.degrees).toHaveLength(6)
    expect(context.degrees[0]?.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
    expect(context.degreeEquave.equals(Value.pitch(new Value(2)))).toBe(true)
  })

  it('coerces annotated parameters and evaluates declared defaults', () => {
    const declaration = parse(
      'fn power(value: ratio, exponent: integer <- 2/1) { ret value ** exponent }',
    ).body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    const declared = evaluateDeclaration(declaration)
    expect(declared.diagnostics).toEqual([])

    const squared = evaluateExpression(
      expression('power(3/2)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect('value' in squared && squared.value.value.equals(new Value(9n, 4n))).toBe(true)
    const cubed = evaluateExpression(
      expression('power(3/2, 3)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect('value' in cubed && cubed.value.value.equals(new Value(27n, 8n))).toBe(true)

    const integer = evaluateExpression(
      expression('power(7)'),
      DEFAULT_PITCH_CONTEXT,
      declared.environment,
    )
    expect('value' in integer && integer.value.kind === 'scalar').toBe(true)
    expect('value' in integer && integer.value.value.equals(49)).toBe(true)

    const invalidOrder = parse('fn invalid(optional <- 1/1, required) { ret required }').body[0]
    if (invalidOrder.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    expect(evaluateDeclaration(invalidOrder).diagnostics).toMatchObject([
      { code: 'XP_REQUIRED_PARAMETER_AFTER_DEFAULT' },
    ])

    const unknown = parse('fn invalid(value: mystery) { ret value }').body[0]
    if (unknown.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    expect(evaluateDeclaration(unknown).diagnostics).toMatchObject([
      { code: 'XP_UNKNOWN_COERCION' },
    ])
  })

  it('applies pitch operators uniformly without coercing scalars to pitches', () => {
    expect(evaluate("'sqrt(2)").value.equals(evaluate('sqrt(8)').value)).toBe(true)
    const up = evaluate('^3/2')
    expect(up.kind).toBe('scalar')
    expect(up.value.equals(new Value(3n, 2n).mul(Value.ratio(DEFAULT_PITCH_CONTEXT.up)))).toBe(true)
    expect(up.origins.map((origin) => origin.role)).toEqual(['literal', 'operator'])
    expect(evaluate('∧3/2').value.equals(up.value)).toBe(true)
    expect(evaluate('∨3/2').value.equals(evaluate('v3/2').value)).toBe(true)
  })

  it('keeps the written octave separate from a custom degree equave', () => {
    const change = parse('{3/2}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a pitch context change.')
    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
    const customEvaluate = (source: string) => {
      const result = evaluateExpression(expression(source), context)
      expect(result.diagnostics).toEqual([])
      if (!('value' in result)) throw new Error('Expected a value.')
      return result.value
    }

    const pitch = customEvaluate("'G")
    expect(pitch.kind === 'absolutePitch' && pitch.spelling).toMatchObject({
      nominal: 'G',
      modifiers: ['equaveUp'],
    })
    const lowerC = customEvaluate("'C")
    const upperC = customEvaluate('c')
    expect(lowerC.kind === 'absolutePitch' && lowerC.rootOffset.equals(Value.cents(1200))).toBe(
      true,
    )
    expect(
      lowerC.kind === 'absolutePitch' &&
        upperC.kind === 'absolutePitch' &&
        lowerC.rootOffset.equals(upperC.rootOffset),
    ).toBe(true)
    const interval = customEvaluate("'P5")
    expect(interval.kind === 'pitchOffset' && interval.spelling).toMatchObject({
      quality: 'P',
      number: 5n,
      modifiers: ['equaveUp'],
    })
    expect(interval.value.equals(Value.pitch(new Value(3)))).toBe(true)
    const ratio = customEvaluate("'3/2")
    expect(ratio.kind).toBe('scalar')
    expect(ratio.value.equals(new Value(9n, 4n))).toBe(true)
  })

  it('maps explicit Latin equave shifts like lowercase nominals', () => {
    const change = parse('{19ed3}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a pitch context change.')
    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
    const shifted = evaluateExpression(expression("'C"), context)
    const lowercase = evaluateExpression(expression('c'), context)

    expect(shifted.diagnostics).toEqual([])
    expect(lowercase.diagnostics).toEqual([])
    if (
      !('value' in shifted) ||
      shifted.value.kind !== 'absolutePitch' ||
      !('value' in lowercase) ||
      lowercase.value.kind !== 'absolutePitch'
    )
      throw new Error('Expected absolute pitches.')
    expect(shifted.value.rootOffset.equals(lowercase.value.rootOffset)).toBe(true)
    expect(shifted.value.formula).toEqual(lowercase.value.formula)
  })

  it('falls back to real arithmetic for sums of unrelated square roots', () => {
    const sum = evaluate('sqrt(2) + sqrt(3)')

    expect(sum.value.magnitude.kind).toBe('real')
    expect(sum.value.valueOf()).toBeCloseTo(Math.sqrt(2) + Math.sqrt(3))
  })

  it('rejects pitch arguments and invalid arity for conversion functions', () => {
    expect(evaluate('ratio(3/2)').value.equals(new Value(3n, 2n))).toBe(true)
    expect(
      evaluate('sqrt(700c)').value.equals(Value.ratio(Value.cents(700)).pow(new Fraction(1, 2))),
    ).toBe(true)
    expect(evaluateExpression(expression('sqrt(1, 2)'))).toMatchObject({
      diagnostics: [{ code: 'XP_ARITY', message: 'sqrt() expects 1 argument, but received 2.' }],
    })
  })

  it('preserves literal and operator origins', () => {
    expect(evaluate('1/2 + 1/3').origins.map((origin) => origin.role)).toEqual([
      'literal',
      'literal',
      'operator',
    ])
  })

  it('returns diagnostics for invalid arithmetic instead of throwing', () => {
    expect(evaluateExpression(expression('1s + 2Hz'))).toMatchObject({
      diagnostics: [{ code: 'XP_DIMENSION_MISMATCH' }],
    })
    expect(evaluateExpression(expression('700c * 300c'))).toMatchObject({
      diagnostics: [{ code: 'XP_TYPE_MISMATCH' }],
    })
    expect(evaluateExpression(expression('1 mod 0'))).toMatchObject({
      diagnostics: [{ code: 'XP_DIVISION_BY_ZERO' }],
    })
    expect(evaluateExpression(expression('1 modc 0'))).toMatchObject({
      diagnostics: [{ code: 'XP_DIVISION_BY_ZERO' }],
    })
    expect(evaluateExpression(expression('1.0r / 0.0r'))).toMatchObject({
      diagnostics: [{ code: 'XP_DIVISION_BY_ZERO' }],
    })
  })

  it('evaluates Pythagorean Latin nominals as absolute pitches', () => {
    const c = evaluate('C')
    const g = evaluate('G')
    expect(c.kind).toBe('absolutePitch')
    expect(g.kind).toBe('absolutePitch')
    if (c.kind !== 'absolutePitch' || g.kind !== 'absolutePitch')
      throw new Error('Expected pitches.')
    expect(c.rootOffset.equals(Value.cents(0))).toBe(true)
    expect(g.rootOffset.equals(Value.pitch(new Value(3n, 2n)))).toBe(true)
  })

  it('applies active mappings to formulas without moving C', () => {
    const evaluated = evaluateExpression(expression('G'), edoMapping(12))
    expect(evaluated.diagnostics).toEqual([])
    if (!('value' in evaluated) || evaluated.value.kind !== 'absolutePitch')
      throw new Error('Expected a pitch.')
    expect(evaluated.value.rootOffset.equals(Value.cents(700))).toBe(true)
  })

  it('subtracts absolute pitches as a named relative interval and rejects their sum', () => {
    const difference = evaluate('G - D')
    expect(difference.kind).toBe('pitchOffset')
    if (difference.kind !== 'pitchOffset') throw new Error('Expected an interval.')
    expect(difference.value.equals(Value.pitch(new Value(4n, 3n)))).toBe(true)
    expect(difference.spelling).toMatchObject({ quality: 'P', number: 4n, raw: 'P4' })
    expect(evaluateExpression(expression('G + D'))).toMatchObject({
      diagnostics: [{ code: 'XP_TYPE_MISMATCH' }],
    })
  })

  it('retains the diatonic result of pitch and interval arithmetic', () => {
    const pitch = evaluate('G - n3')
    const attachedPitch = evaluate('G-n3')
    const interval = evaluate('M3-n3')

    expect(pitch.kind === 'absolutePitch' && pitch.spelling).toMatchObject({ nominal: 'E' })
    expect(attachedPitch.kind === 'absolutePitch' && attachedPitch.spelling).toMatchObject({
      nominal: 'E',
    })
    expect(interval.kind).toBe('pitchOffset')
    expect(interval.value.equals(evaluate('M3 - n3').value)).toBe(true)
  })

  it('adds relative intervals to absolute pitches in either order', () => {
    for (const source of ['C + P5', 'P5 + C']) {
      const pitch = evaluate(source)

      expect(pitch.kind).toBe('absolutePitch')
      expect(
        pitch.kind === 'absolutePitch' && pitch.rootOffset.equals(Value.pitch(new Value(3n, 2n))),
      ).toBe(true)
      expect(pitch.kind === 'absolutePitch' && pitch.spelling).toMatchObject({ nominal: 'G' })
    }
  })

  it('updates the exact pitch formula when transposing an absolute pitch', () => {
    const transposed = evaluate('A + M3')
    const difference = evaluate('(A + M3) - C')
    const expected = evaluate('c#')

    expect(transposed.kind === 'absolutePitch' && transposed.formula).toEqual(
      expected.kind === 'absolutePitch' ? expected.formula : undefined,
    )
    expect(difference.kind === 'pitchOffset' && difference.spelling).toMatchObject({
      quality: 'A',
      number: 8n,
    })
  })

  it('evaluates compound and chromatically altered relative intervals', () => {
    expect(evaluate('P4').value.equals(Value.pitch(new Value(4n, 3n)))).toBe(true)
    expect(evaluate('m10').value.equals(Value.pitch(new Value(64n, 27n)))).toBe(true)
    expect(evaluate('A1').value.equals(Value.pitch(new Value(2187n, 2048n)))).toBe(true)
  })

  it('evaluates Greek and ASCII semioctave nominals', () => {
    for (const source of ['γ', 'gam']) {
      const pitch = evaluate(source)
      expect(pitch.kind).toBe('absolutePitch')
      if (pitch.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
      expect(pitch.rootOffset.equals(Value.cents(1800))).toBe(true)
    }
    for (const source of ['Γ', 'Gam']) {
      const pitch = evaluate(source)
      if (pitch.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
      expect(pitch.rootOffset.equals(Value.cents(600))).toBe(true)
    }
  })

  it('evaluates and derives interordinal intervals', () => {
    const direct = evaluate('P4h')
    expect(direct.value.equals(Value.equalDivision(1, 2, new Value(2)))).toBe(true)
    const difference = evaluate('Gam - C')
    expect(difference.kind).toBe('pitchOffset')
    if (difference.kind !== 'pitchOffset') throw new Error('Expected an interval.')
    expect(difference.value.equals(direct.value)).toBe(true)
    expect(difference.spelling?.raw).toBe('P4h')
  })

  it('round-trips every class of spellable interordinal quality', () => {
    const perfectNumbers = ['1h', '4h', '7h']
    const imperfectNumbers = ['2h', '3h', '5h', '6h']
    const perfectQualities = ['P', 'A', 'AA', 'd', 'dd', 'SA', 'SAA', 'sd', 'sdd']
    const imperfectQualities = ['M', 'm', 'n', 'A', 'AA', 'd', 'dd', 'SA', 'SAA', 'sd', 'sdd']

    for (const [numbers, qualities] of [
      [perfectNumbers, perfectQualities],
      [imperfectNumbers, imperfectQualities],
    ] as const) {
      for (const number of numbers) {
        for (const quality of qualities) {
          const original = evaluate(`${quality}${number}`)
          if (original.kind !== 'pitchOffset' || !original.formula)
            throw new Error('Expected an exact interval formula.')
          const spelling = spellIntervalFormula(original.formula)
          expect(spelling, `${quality}${number}`).toBeDefined()
          const roundTrip = evaluate(spelling!.raw)
          expect(
            roundTrip.value.equals(original.value),
            `${quality}${number} -> ${spelling!.raw}`,
          ).toBe(true)
        }
      }
    }
  })

  it('does not invent an unparseable quality for unspellable interordinal formulas', () => {
    const divided = evaluate('d6 / 2')
    expect(divided.kind).toBe('pitchOffset')
    expect(divided.kind === 'pitchOffset' && divided.spelling).toBeUndefined()
  })

  it('derives traditional quality and direction from pitch differences', () => {
    const descending = evaluate('C - D')
    const altered = evaluate('Eb - C')
    const compoundDescending = evaluate("C - 'D")
    const loweredRight = evaluate('C - `D')

    expect(descending.kind === 'pitchOffset' && descending.spelling).toMatchObject({
      quality: 'M',
      number: 2n,
      direction: 'descending',
    })
    expect(altered.kind === 'pitchOffset' && altered.spelling).toMatchObject({
      quality: 'm',
      number: 3n,
    })
    expect(compoundDescending.kind === 'pitchOffset' && compoundDescending.spelling).toMatchObject({
      quality: 'M',
      number: 9n,
      direction: 'descending',
    })
    expect(loweredRight.kind === 'pitchOffset' && loweredRight.spelling).toMatchObject({
      quality: 'm',
      number: 7n,
    })
  })

  it('supports neutral intervals and half accidentals', () => {
    expect(evaluate('n3').value.equals(Value.pitch(new Value(3n, 2n)).div(new Value(2)))).toBe(true)
    expect(evaluate('n3').value.equals(evaluate('Ed - C').value)).toBe(true)
    expect(evaluate('n4').value.equals(evaluate('Ft - C').value)).toBe(true)
    expect(evaluate('n5').value.equals(evaluate('Gd - C').value)).toBe(true)
    expect(evaluate('P4½').value.equals(evaluate('Gam - C').value)).toBe(true)
    expect(evaluate('P4h').value.equals(evaluate('Γ - C').value)).toBe(true)
    expect(
      evaluate('n4').value.equals(
        Value.pitch(new Value(3).pow(new Value(5n, 2n)).div(new Value(2).pow(new Value(7n, 2n)))),
      ),
    ).toBe(true)
    expect(evaluate('SA4').value.equals(evaluate('n4').value)).toBe(true)
    expect(evaluate('sd5').value.equals(evaluate('n5').value)).toBe(true)
    expect(evaluate('SAA4').spelling?.quality).toBe('SAA')
    expect(evaluate('sdd5').spelling?.quality).toBe('sdd')
    const halfSharp = evaluate('Ct')
    if (halfSharp.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
    expect(
      halfSharp.rootOffset.equals(Value.pitch(new Value(2187n, 2048n)).div(new Value(2))),
    ).toBe(true)
  })

  it('retains named interval spelling when negating an interval', () => {
    const interval = evaluate('-n3')

    expect(interval.kind).toBe('pitchOffset')
    expect(interval.value.equals(Value.pitch(new Value(3n, 2n)).div(new Value(2)).neg())).toBe(true)
    expect(interval.kind === 'pitchOffset' && interval.spelling?.raw).toBe('n3')
    expect(interval.kind === 'pitchOffset' && interval.spelling?.direction).toBe('descending')
  })

  it('applies the Xenpaper 2 default up and lift offsets', () => {
    const up = evaluate('^C')
    const lift = evaluate('/C')
    if (up.kind !== 'absolutePitch' || lift.kind !== 'absolutePitch')
      throw new Error('Expected pitches.')
    expect(up.rootOffset.equals(Value.pitch(new Value(243n, 242n)).div(2))).toBe(true)
    expect(lift.rootOffset.equals(Value.pitch(new Value(50n, 49n)).div(2))).toBe(true)
  })

  it('reassociates a spelled pitch with the root', () => {
    const change = parse('{A as root}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')
    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
    const a = evaluateExpression(expression('A'), context)
    const b = evaluateExpression(expression('B'), context)
    if (
      !('value' in a) ||
      a.value.kind !== 'absolutePitch' ||
      !('value' in b) ||
      b.value.kind !== 'absolutePitch'
    )
      throw new Error('Expected pitches.')
    expect(a.value.rootOffset.equals(Value.cents(0))).toBe(true)
    expect(b.value.rootOffset.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
    const middleC = Value.hertz(new Value(440).div(new Value(2).pow(new Fraction(3, 4))))
    expect(context.rootFrequency.equals(middleC)).toBe(true)
  })

  it.each(["{root as 'A}", "{'A as root}"])(
    'reassociates an octave-shifted nominal with the root using %s',
    (source) => {
      const change = parse(source).body[0]
      if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')
      const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
      const unshiftedChange = parse('{A as root}').body[0]
      if (unshiftedChange.type !== 'PitchContextChange')
        throw new Error('Expected a context change.')
      const unshifted = applyPitchContextChange(unshiftedChange, DEFAULT_PITCH_CONTEXT)
      expect(context.rootPitch.spelling.raw).toBe("'A")
      expect(
        context.rootPitch.rootOffset.sub(unshifted.rootPitch.rootOffset).equals(Value.cents(1200)),
      ).toBe(true)
    },
  )

  it('reassociates a Diamond-MOS pitch with the root', () => {
    const declaration = parse('MOS{5L2s 5|1; L<-9/8}').body[0]
    if (declaration.type !== 'PitchContextChange') throw new Error('Expected a MOS declaration.')
    const mosContext = applyPitchContextChange(declaration, DEFAULT_PITCH_CONTEXT)
    expect(mosContext.up).toBe(DEFAULT_PITCH_CONTEXT.up)
    expect(mosContext.lift).toBe(DEFAULT_PITCH_CONTEXT.lift)
    expect(mosContext.mos?.up).toBeUndefined()
    expect(mosContext.mos?.lift).toBeUndefined()
    const change = parse('{K as root}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')
    const context = applyPitchContextChange(change, mosContext)
    const j = evaluateExpression(expression('J'), context)
    const k = evaluateExpression(expression('K'), context)
    if (
      !('value' in j) ||
      j.value.kind !== 'absolutePitch' ||
      !('value' in k) ||
      k.value.kind !== 'absolutePitch'
    )
      throw new Error('Expected pitches.')
    expect(k.value.rootOffset.equals(Value.cents(0))).toBe(true)
    expect(j.value.rootOffset.equals(Value.pitch(new Value(8n, 9n)))).toBe(true)
  })

  it('uses a pitch frequency assignment as a root frequency and spelling shorthand', () => {
    const shorthand = parse('{A <- 440Hz}').body[0]
    const expanded = parse('{root <- 440Hz; A as root}').body[0]
    if (shorthand.type !== 'PitchContextChange' || expanded.type !== 'PitchContextChange')
      throw new Error('Expected context changes.')

    const shorthandContext = applyPitchContextChange(shorthand, DEFAULT_PITCH_CONTEXT)
    const expandedContext = applyPitchContextChange(expanded, DEFAULT_PITCH_CONTEXT)

    expect(shorthandContext.rootFrequency.equals(expandedContext.rootFrequency)).toBe(true)
    expect(shorthandContext.rootDisplacement.equals(expandedContext.rootDisplacement)).toBe(true)
    expect(shorthandContext.rootPitch.rootOffset.equals(expandedContext.rootPitch.rootOffset)).toBe(
      true,
    )
    expect(shorthandContext.rootPitch.spelling).toEqual(expandedContext.rootPitch.spelling)
  })

  it('moves the root frequency when assigning a pitch to root', () => {
    const change = parse('{root <- D}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')
    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)
    const c = evaluateExpression(expression('C'), context)
    const d = evaluateExpression(expression('D'), context)
    if (
      !('value' in c) ||
      c.value.kind !== 'absolutePitch' ||
      !('value' in d) ||
      d.value.kind !== 'absolutePitch'
    )
      throw new Error('Expected pitches.')
    expect(context.rootDisplacement.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
    const expectedFrequency = Value.hertz(
      new Value(440).div(new Value(2).pow(new Fraction(3, 4))).mul(new Fraction(9, 8)),
    )
    expect(context.rootFrequency.equals(expectedFrequency)).toBe(true)
    expect(c.value.rootOffset.equals(Value.cents(0))).toBe(true)
    expect(d.value.rootOffset.equals(Value.pitch(new Value(9n, 8n)))).toBe(true)
  })

  it('moves the root frequency when assigning an absolute-pitch expression to root', () => {
    const change = parse('{root <- C# + M3}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')
    const target = evaluateExpression(expression('C# + M3'), DEFAULT_PITCH_CONTEXT)
    if (!('value' in target) || target.value.kind !== 'absolutePitch')
      throw new Error('Expected an absolute pitch.')

    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)

    expect(context.rootDisplacement.equals(target.value.rootOffset)).toBe(true)
    expect(
      context.rootFrequency.equals(
        DEFAULT_PITCH_CONTEXT.rootFrequency.mul(Value.ratio(target.value.rootOffset)),
      ),
    ).toBe(true)
  })

  it('normalizes a root frequency ratio against the current frequency', () => {
    const change = parse('{root <- 8/9}').body[0]
    if (change.type !== 'PitchContextChange') throw new Error('Expected a context change.')

    const context = applyPitchContextChange(change, DEFAULT_PITCH_CONTEXT)

    expect(
      context.rootFrequency.equals(DEFAULT_PITCH_CONTEXT.rootFrequency.mul(new Fraction(8, 9))),
    ).toBe(true)
    expect(context.rootDisplacement.equals(Value.pitch(new Value(8n, 9n)))).toBe(true)
  })

  it('applies FJS inflections and normalizes scaled interval spelling', () => {
    const e5 = evaluate('E^5')
    if (e5.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
    expect(e5.rootOffset.equals(Value.pitch(new Value(5n, 4n)))).toBe(true)

    const doubled = evaluate('2 * m3v5')
    expect(doubled.kind).toBe('pitchOffset')
    if (doubled.kind !== 'pitchOffset') throw new Error('Expected an interval.')
    expect(doubled.value.equals(Value.pitch(new Value(36n, 25n)))).toBe(true)
    expect(doubled.spelling?.raw).toBe('d5v25')

    const neutralMultiples = Array.from({ length: 14 }, (_, index) => evaluate(`${index + 1} * n3`))
    expect(
      neutralMultiples.every((interval) => interval.kind === 'pitchOffset' && interval.spelling),
    ).toBe(true)
    expect(neutralMultiples.map((interval) => interval.spelling?.quality)).toEqual([
      'n',
      'P',
      'n',
      'M',
      'SA',
      'M',
      'SA',
      'M',
      'SA',
      'M',
      'SA',
      'A',
      'SA',
      'A',
    ])
    expect(evaluate('19 * n3 - 5 * P8').spelling?.raw).toBe('SAA4')
    expect(evaluate('6 * P8 - 19 * n3').spelling?.raw).toBe('sdd5')
  })

  it('parses superscript and subscript digits as FJS inflections', () => {
    const augmentedFourth = evaluate('A4⁵₇')
    expect(augmentedFourth.kind).toBe('pitchOffset')
    expect(augmentedFourth.value.equals(Value.pitch(new Value(10n, 7n)))).toBe(true)
    expect(expression('A4⁵₇')).toMatchObject({
      raw: 'A4⁵₇',
      inflections: [
        { direction: 'numerator', marker: '^', prime: '5', raw: '⁵' },
        { direction: 'denominator', marker: 'v', prime: '7', raw: '₇' },
      ],
    })

    const augmentedUnison = evaluate('A1²⁵')
    expect(augmentedUnison.kind).toBe('pitchOffset')
    expect(augmentedUnison.value.equals(Value.pitch(new Value(25n, 24n)))).toBe(true)
    expect(expression('A1²⁵')).toMatchObject({
      inflections: [{ direction: 'numerator', marker: '^', prime: '25', raw: '²⁵' }],
    })
  })

  it('groups two-digit products in generated FJS inflections', () => {
    const products = [25n, 35n, 49n, 55n, 65n, 77n, 85n, 91n, 95n]
    const factors = [
      [5n, 5n],
      [5n, 7n],
      [7n, 7n],
      [5n, 11n],
      [5n, 13n],
      [7n, 11n],
      [5n, 17n],
      [7n, 13n],
      [5n, 19n],
    ]
    expect(
      factors.map(([left, right]) =>
        groupFjsInflections([
          { direction: 'denominator', prime: left! },
          { direction: 'denominator', prime: right! },
        ]),
      ),
    ).toEqual(products.map((prime) => [{ direction: 'denominator', prime }]))
  })

  it('factors FJS labels, ignores 2- and 3-limit factors, and supports neutral FJS', () => {
    const fraction = evaluate('Eb^6v5')
    if (fraction.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
    expect(fraction.rootOffset.equals(Value.pitch(new Value(6n, 5n)))).toBe(true)

    expect(evaluate('n3^11n').value.equals(Value.pitch(new Value(11n, 9n)))).toBe(true)
    const absolute = evaluate('Ed^11n')
    if (absolute.kind !== 'absolutePitch') throw new Error('Expected a pitch.')
    expect(absolute.rootOffset.equals(Value.pitch(new Value(11n, 9n)))).toBe(true)

    const highPrime = evaluate('P1^101')
    expect(highPrime.kind).toBe('pitchOffset')
    if (highPrime.kind !== 'pitchOffset') throw new Error('Expected an interval.')
    expect(highPrime.formula?.get(101)?.equals(1)).toBe(true)
  })

  it('supports Helmholtz-Ellis, HEWM53, Lumi, and syntonic-rastmic FJS', () => {
    expect(fjsInflection(5, 'h')).toEqual(
      new Map([
        [2, new Fraction(-4)],
        [3, new Fraction(4)],
        [5, new Fraction(-1)],
      ]),
    )
    expect(fjsInflection(17, 'm')).toEqual(
      new Map([
        [2, new Fraction(1)],
        [3, new Fraction(2)],
        [17, new Fraction(-1)],
      ]),
    )

    // Lumi and syntonic-rastmic labels stack digit commas instead of factoring the label.
    expect(fjsInflection(12, 'l')).toEqual(
      new Map([
        [2, new Fraction(-19, 4)],
        [3, new Fraction(15, 4)],
        [5, new Fraction(1)],
        [11, new Fraction(-1)],
      ]),
    )
    expect(fjsInflection(0, 'l')).toEqual(
      new Map([
        [2, new Fraction(-25, 4)],
        [3, new Fraction(17, 4)],
        [5, new Fraction(1)],
        [7, new Fraction(-1)],
      ]),
    )
    expect(fjsInflection(12, 's')).toEqual(
      new Map([
        [2, new Fraction(-3, 2)],
        [3, new Fraction(15, 2)],
        [11, new Fraction(-3)],
      ]),
    )

    expect(expression('P1^12l')).toMatchObject({ inflections: [{ prime: '12', flavor: 'l' }] })
    expect(expression('P1^0l')).toMatchObject({ inflections: [{ prime: '0', flavor: 'l' }] })
    expect(expression('P1v12s')).toMatchObject({ inflections: [{ prime: '12', flavor: 's' }] })
  })
})
