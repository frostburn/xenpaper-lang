import { describe, expect, it } from 'vitest'
import { parse, tryParse } from '../parser.js'

describe('parser results for tools', () => {
  it.each(['(foo, bar)', '[foo, bar]', '(foo bar)', '[foo bar]'])(
    'parses %s as a flat binding pattern with source locations',
    (pattern) => {
      const source = `let ${pattern} <- (0/1, 1/1)\n${pattern} <- (bar, foo + bar)`
      const [sequence] = parse(source).body
      if (sequence?.type !== 'Sequence') throw new Error('Expected a sequence.')
      expect(sequence.items).toMatchObject([
        {
          type: 'DestructuringDeclaration',
          pattern: { type: 'BindingPattern', names: [{ name: 'foo' }, { name: 'bar' }] },
        },
        {
          type: 'DestructuringAssignment',
          pattern: { type: 'BindingPattern', names: [{ name: 'foo' }, { name: 'bar' }] },
        },
      ])
      for (const declaration of sequence.items) {
        if (
          declaration.type !== 'DestructuringDeclaration' &&
          declaration.type !== 'DestructuringAssignment'
        )
          throw new Error('Expected a destructuring statement.')
        expect(
          declaration.pattern.names.map(({ location }) =>
            source.slice(location.start.offset, location.end.offset),
          ),
        ).toEqual(['foo', 'bar'])
      }
    },
  )

  it('keeps adjacent score items and single assignments distinct from a binding pattern', () => {
    const sequence = parse('foo bar <- D').body[0]
    expect(sequence).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'Identifier', name: 'foo' },
        { type: 'BindingAssignment', name: { name: 'bar' } },
      ],
    })
    expect(parse('foo (bar, baz) <- (D, E)').body[0]).toMatchObject({
      type: 'Sequence',
      items: [{ type: 'Identifier', name: 'foo' }, { type: 'DestructuringAssignment' }],
    })
  })

  it('separates a bracketed assignment pattern from an attached index', () => {
    expect(parse('notes[foo mod bar]').body[0]).toMatchObject({
      type: 'IndexExpression',
      index: { type: 'BinaryExpression', operator: 'mod' },
    })
    expect(parse('[foo bar]').body[0]).toMatchObject({
      type: 'NormalizeToSlot',
      expression: { type: 'Sequence' },
    })
    expect(parse('let chosen <- notes[0][foo mod bar] <- (C, D, E)').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'VariableDeclaration', value: { type: 'IndexExpression', index: { value: '0' } } },
        {
          type: 'DestructuringAssignment',
          pattern: { names: [{ name: 'foo' }, { name: 'mod' }, { name: 'bar' }] },
        },
      ],
    })
  })

  it.each(['(foo)', '[foo]', '[foo,]'])(
    'requires the singleton pattern (foo,) in place of %s',
    (pattern) => {
      expect(tryParse(`let ${pattern} <- (C,)`)).toMatchObject({
        diagnostics: [{ code: 'XP_SYNTAX' }],
      })
    },
  )

  it('returns the same program, comments, and source identity as parse', () => {
    const file = { name: 'clip.xp', owner: {} }
    file.owner = file
    const options = { grammarSource: file, drumSamples: ['kick'] }
    const source = '|: kick C# :| # chorus'
    const parsed = tryParse(source, options)
    expect(parsed).toEqual({ program: parse(source, options), diagnostics: [] })
    if (!('program' in parsed)) throw new Error('Expected a program.')
    expect(parsed.program.comments[0]?.location.source).toBe(file)
  })

  it('reports a located syntax diagnostic and propagates invalid parser options', () => {
    expect(tryParse('C\n&', { grammarSource: 'clip' })).toMatchObject({
      diagnostics: [
        {
          code: 'XP_SYNTAX',
          severity: 'error',
          message: expect.any(String),
          locations: [
            { source: 'clip', start: { offset: 2, line: 2, column: 1 }, end: { offset: 3 } },
          ],
        },
      ],
    })
    expect(tryParse('let foo <-')).not.toHaveProperty('program')
    expect(() => parse('C\n&')).toThrow(/Expected/)
    expect(() => tryParse('C', { startRule: 'missing' })).toThrow(/start/i)
  })

  it('locates each folded binary expression and index through its own closing bracket', () => {
    const source = 'foo[1][2] +\n 3 + 4'
    const root = parse(source).body[0]
    if (
      root?.type !== 'BinaryExpression' ||
      root.left.type !== 'BinaryExpression' ||
      root.left.left.type !== 'IndexExpression' ||
      root.left.left.container.type !== 'IndexExpression'
    )
      throw new Error('Expected nested operators and indices.')
    expect(
      [root, root.left, root.left.left, root.left.left.container].map(({ location }) =>
        source.slice(location.start.offset, location.end.offset),
      ),
    ).toEqual([source, 'foo[1][2] +\n 3', 'foo[1][2]', 'foo[1]'])
  })
})

describe('parenthesized parallels', () => {
  it('preserves empty and singleton branches', () => {
    expect(parse('()').body).toMatchObject([{ type: 'Parallel', branches: [] }])
    expect(parse('(C,)').body).toMatchObject([
      { type: 'Parallel', branches: [{ type: 'PitchLiteral', raw: 'C' }] },
    ])
    expect(parse('(C D, # one branch\n)').body).toMatchObject([
      { type: 'Parallel', branches: [{ type: 'Sequence', items: [{ raw: 'C' }, { raw: 'D' }] }] },
    ])
  })

  it('retains grouping and distinguishes parallel values from argument lists', () => {
    expect(parse('(C) (C, D)').body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'Group', expression: { type: 'PitchLiteral' } },
          {
            type: 'Group',
            expression: { type: 'Parallel', branches: [{ raw: 'C' }, { raw: 'D' }] },
          },
        ],
      },
    ])
    expect(parse('phrase()').body).toMatchObject([{ type: 'CallExpression', arguments: [] }])
    expect(parse('phrase((C,))').body).toMatchObject([
      { type: 'CallExpression', arguments: [{ type: 'Parallel', branches: [{ raw: 'C' }] }] },
    ])
    expect(parse('() => C').body).toMatchObject([{ type: 'LambdaExpression', parameters: [] }])
  })
})

describe('call syntax', () => {
  it('distinguishes attached calls from separate score groups', () => {
    expect(parse('bassline (i rd 2)').body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'Identifier', name: 'bassline' },
          { type: 'Group', expression: { type: 'BinaryExpression', operator: 'rd' } },
        ],
      },
    ])
    expect(parse('bassline(i rd 2)').body).toMatchObject([
      {
        type: 'CallExpression',
        callee: 'bassline',
        arguments: [{ type: 'BinaryExpression', operator: 'rd' }],
      },
    ])
    expect(parse('C(D E)').body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'PitchLiteral', raw: 'C' },
          { type: 'Group', expression: { type: 'Sequence', items: [{ raw: 'D' }, { raw: 'E' }] } },
        ],
      },
    ])
  })

  it('groups adjacent expressions into one argument and separates arguments at commas', () => {
    expect(parse('flat(bassline i rd 2)').body).toMatchObject([
      {
        type: 'CallExpression',
        callee: 'flat',
        arguments: [
          {
            type: 'Sequence',
            items: [
              { type: 'Identifier', name: 'bassline' },
              { type: 'BinaryExpression', operator: 'rd' },
            ],
          },
        ],
      },
    ])
    expect(parse('fit(C D, 2beat)').body).toMatchObject([
      {
        type: 'CallExpression',
        callee: 'fit',
        arguments: [
          { type: 'Sequence', items: [{ raw: 'C' }, { raw: 'D' }] },
          { type: 'QuantityLiteral', raw: '2beat' },
        ],
      },
    ])
  })

  it.each(['flat', 'kick'])('reports syntax errors inside an attached %s() call', (name) => {
    const source = `${name}(C $ D)`
    const result = tryParse(source, { grammarSource: 'clip', drumSamples: ['kick'] })
    expect(result).not.toHaveProperty('program')
    expect(result.diagnostics).toMatchObject([
      {
        code: 'XP_SYNTAX',
        severity: 'error',
        locations: [{ source: 'clip', start: { offset: source.indexOf('$') } }],
      },
    ])
  })
})

describe('lexical declarations', () => {
  it('preserves the score sequence and its binding boundaries', () => {
    const declarations = [
      { type: 'VariableDeclaration', name: { name: 'foo' }, value: { degree: '1' } },
      {
        type: 'VariableDeclaration',
        name: { name: 'bar' },
        value: { type: 'Sequence', items: [{ degree: '2' }, { degree: '3' }] },
      },
    ]
    const references = [{ name: 'foo' }, { name: 'bar' }]
    expect(parse('let foo <- 1\nlet bar <- 2 3\n\nfoo bar').body).toMatchObject([
      { type: 'Sequence', items: [...declarations, ...references] },
    ])
    expect(parse('let foo <- 1 $ let bar <- 2 3 $ foo bar').body).toMatchObject([
      ...declarations,
      { type: 'Sequence', items: references },
    ])
  })

  it('continues an unfinished operator expression across a newline', () => {
    expect(parse('let half <- 1/1 /\n  2/1\nhalf').body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'VariableDeclaration', value: { type: 'BinaryExpression', operator: '/' } },
          { type: 'Identifier', name: 'half' },
        ],
      },
    ])
  })

  it.each(['let motif <- [C D]= $ motif==', 'let motif<-[C D]=\nmotif=='])(
    'separates binding arrows from note continuations in %s',
    (source) => {
      const program = parse(source)
      const items = [
        {
          type: 'VariableDeclaration',
          name: { name: 'motif' },
          value: { type: 'PostfixExpression', marks: [{ type: 'DetachedContinue' }] },
        },
        {
          type: 'PostfixExpression',
          expression: { type: 'Identifier', name: 'motif' },
          marks: [{ type: 'DetachedContinue' }, { type: 'DetachedContinue' }],
        },
      ]
      expect(program.body).toMatchObject(
        source.includes('$') ? items : [{ type: 'Sequence', items }],
      )
    },
  )

  it.each([
    'let motif = [C D]',
    'fn phrase(note = C) { ret note }',
    'MOS{5L2s; L=9/8}',
    'let motif < - [C D]',
    '{tuning * <- 102%}',
  ])('rejects obsolete or split assignment operators in %s', (source) => {
    expect(() => parse(source)).toThrow(/Expected/)
  })

  it('allows note continuations in degree mappings without interpreting them as assignments', () => {
    expect(parse('{C= D}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [
            {
              type: 'Sequence',
              items: [
                { type: 'PostfixExpression', marks: [{ type: 'DetachedContinue' }] },
                { type: 'PitchLiteral', raw: 'D' },
              ],
            },
          ],
        },
      ],
    })
  })

  it('allows names that extend a pitch-like prefix', () => {
    expect(parse('let JJv5Gain <- 3/2 $ JJv5Gain').body).toMatchObject([
      { type: 'VariableDeclaration', name: { name: 'JJv5Gain' } },
      { type: 'Identifier', name: 'JJv5Gain' },
    ])
    expect(parse('JJv5_counter(3/2)').body[0]).toMatchObject({
      type: 'CallExpression',
      callee: 'JJv5_counter',
    })
    expect(() => parse('J^5sqrt(2)')).toThrow(/Expected/)
  })

  it.each(['0', '2', '-2', '+2', '2d', '2/1', '2 * 3', '2 3', '^2', '[0 1 2]'])(
    'parses the initializer %s with the score expression rules',
    (source) => {
      const declaration = parse(`let note <- ${source}`).body[0]
      if (declaration.type !== 'VariableDeclaration') throw new Error('Expected a variable.')
      expect(declaration.value.type).toBe(parse(source).body[0].type)
    },
  )

  it('distinguishes explicit degrees from contextual degrees and ratios', () => {
    expect(parse('3d 3 3/1').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'DegreeLiteral', degree: '3', explicit: true, raw: '3d' },
        { type: 'DegreeLiteral', degree: '3', raw: '3' },
        { type: 'RatioLiteral', numerator: '3', denominator: '1', raw: '3/1' },
      ],
    })
    expect(parse('0d -2d +3d').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { degree: '0', explicit: true, raw: '0d' },
        { degree: '-2', explicit: true, raw: '-2d' },
        { degree: '3', explicit: true, raw: '+3d' },
      ],
    })
  })

  it('distinguishes the MOS pitch or from the logical operator @or', () => {
    expect(parse('or @or J').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '@or',
      left: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'or' } },
      right: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'J' } },
    })
  })

  it('allows explicit degrees in arithmetic and under existing inflections', () => {
    expect(parse('2d * 3/1').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '*',
      left: { type: 'DegreeLiteral', explicit: true },
      right: { type: 'RatioLiteral' },
    })
    expect(parse('^1d').body[0]).toMatchObject({
      type: 'PitchModifierExpression',
      modifier: { kind: 'up' },
      operand: { type: 'DegreeLiteral', degree: '1', explicit: true },
    })
    expect(parse('3/1 / 2d').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '/',
      right: { type: 'DegreeLiteral', explicit: true },
    })
  })

  it('uses numeric suffix boundaries without consuming decibel quantities', () => {
    for (const source of ['3dog', '3d2']) expect(() => parse(source)).toThrow(/but "d" found\./)
    expect(parse('3dB').body[0]).toMatchObject({ type: 'QuantityLiteral', unit: 'dB' })
    // A dot still separates score items as a rest; it cannot form a fractional degree.
    expect(parse('1.5d').body[0]).toMatchObject({
      type: 'Sequence',
      items: [{ degree: '1' }, { type: 'Rest' }, { degree: '5', explicit: true }],
    })
  })

  it('retains complete declaration and parameter-name locations', () => {
    const source = 'fn transpose(note, interval) { ret note + interval } # closure'
    const declaration = parse(source).body[0]
    expect(declaration).toMatchObject({
      type: 'FunctionDeclaration',
      name: { name: 'transpose' },
      parameters: [{ name: { name: 'note' } }, { name: { name: 'interval' } }],
      body: {
        type: 'FunctionBody',
        statements: [{ type: 'ReturnStatement', value: { operator: '+' } }],
      },
    })
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected function.')
    expect(declaration.location.start.offset).toBe(0)
    expect(declaration.location.end.offset).toBe(source.indexOf(' #'))
    expect(declaration.parameters.map((parameter) => parameter.location.start.offset)).toEqual([
      13, 19,
    ])
  })

  it('parses parameter coercions and defaults', () => {
    const declaration = parse(
      'fn choose(values: container<ratio>, fallback: ratio <- 3/2) { ret values[0] al fallback }',
    ).body[0]
    expect(declaration).toMatchObject({
      type: 'FunctionDeclaration',
      parameters: [
        {
          name: { name: 'values' },
          coercion: {
            type: 'CoercionAnnotation',
            name: 'container',
            element: { type: 'CoercionAnnotation', name: 'ratio', element: null, raw: 'ratio' },
            raw: 'container<ratio>',
          },
          defaultValue: null,
        },
        {
          name: { name: 'fallback' },
          coercion: { type: 'CoercionAnnotation', name: 'ratio', element: null, raw: 'ratio' },
          defaultValue: { type: 'RatioLiteral' },
        },
      ],
    })
  })

  it('keeps early and trailing returns in source order', () => {
    const declaration = parse('fn choose() { let note <- C $ ret note $ ret D }').body[0]
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected a function.')
    expect(declaration.body.statements.map((statement) => statement.type)).toEqual([
      'VariableDeclaration',
      'ReturnStatement',
      'ReturnStatement',
    ])
    expect(declaration.body).not.toHaveProperty('returnStatement')
  })

  it('binds ret loosely across complete score sequences', () => {
    const declaration = parse('fn LICC() { ret @2 D E F G E= C D== }').body[0]
    expect(declaration).toMatchObject({
      type: 'FunctionDeclaration',
      body: { statements: [{ type: 'ReturnStatement', value: { type: 'Sequence' } }] },
    })
    if (declaration.type !== 'FunctionDeclaration') throw new Error('Expected function.')
    const [returned] = declaration.body.statements
    if (returned?.type !== 'ReturnStatement' || returned.value.type !== 'Sequence')
      throw new Error('Expected returned sequence.')
    expect(returned.value.items.slice(0, 3)).toMatchObject([
      { type: 'Directive', name: 'subdivision' },
      { type: 'PitchLiteral', raw: 'D' },
      { type: 'PitchLiteral', raw: 'E' },
    ])
  })

  it('reserves declaration keywords and rejects malformed parameter lists', () => {
    expect(() => parse('let')).toThrow(/./)
    expect(() => parse('ret')).toThrow(/./)
    expect(() => parse('fn f(a,) { ret a }')).toThrow(/./)
    expect(() => parse('fn f(a) { a }')).toThrow(/./)
    expect(parse('letter').body[0]).not.toMatchObject({ type: 'VariableDeclaration' })
  })

  it('allows declarations in repeated text', () => {
    for (const source of [
      '|: let interval <- 3/2 $ interval :|',
      '|: C |@^1 fn transform() { ret 3/2 } transform() ||',
      'let interval <- 3/2\ninterval :|',
      'fn transform() { ret 3/2 } transform() :|',
    ])
      expect(() => parse(source)).not.toThrow()
  })

  it('does not allow declarations to claim musical spellings', () => {
    for (const source of ['let C <- 3/2', 'let x <- 3/2', 'fn f() { ret 3/2 }']) {
      expect(() => parse(source)).toThrow(/./)
    }
  })
})

describe('grammar boundary roles', () => {
  it('shares rhythm while interpreting enumerated drum words as sample leaves', () => {
    expect(parse('bd').body[0]).toMatchObject({
      type: 'PitchLiteral',
      nominal: { system: 'latin', value: 'b' },
      accidentals: [{ value: 'd' }],
    })
    expect(
      parse('|:@x2 [bd sd] :|, hh?', { drumSamples: ['bd', 'sd', 'hh'] }).body[0],
    ).toMatchObject({
      type: 'Parallel',
      branches: [
        {
          type: 'Repeat',
          body: [
            {
              type: 'NormalizeToSlot',
              expression: {
                type: 'Sequence',
                items: [
                  { type: 'DrumSampleLiteral', sample: 'bd' },
                  { type: 'DrumSampleLiteral', sample: 'sd' },
                ],
              },
            },
          ],
        },
        {
          type: 'PostfixExpression',
          expression: { type: 'DrumSampleLiteral', sample: 'hh' },
        },
      ],
    })
    expect(parse('pi sqrt(2)', { drumSamples: ['bd'] }).body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'Identifier', name: 'pi' },
        { type: 'CallExpression', callee: 'sqrt', arguments: [{ type: 'DegreeLiteral' }] },
      ],
    })
    expect(parse('pi sqrt(2)').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'Identifier', name: 'pi' },
        { type: 'CallExpression', callee: 'sqrt' },
      ],
    })
  })

  it('keeps signed degrees as sequence items while allowing explicit scalar arithmetic', () => {
    expect(parse('-1 -2 0 +1').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'DegreeLiteral', degree: '-1' },
        { type: 'DegreeLiteral', degree: '-2' },
        { type: 'DegreeLiteral', degree: '0' },
        { type: 'DegreeLiteral', degree: '1' },
      ],
    })
    expect(parse('-1/1 - 2/1').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '-' })
    expect(parse('0 + 5').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '+' })
    expect(parse('2 * M2').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '*' })
  })

  it('distinguishes attached pitch arithmetic, signed items, and slash roles', () => {
    expect(parse('G-n3').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '-' })
    expect(parse('D -n3').body[0]).toMatchObject({ type: 'Sequence' })
    expect(parse('D - n3').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '-' })
    expect(parse('m7 / 2').body[0]).toMatchObject({ type: 'BinaryExpression', operator: '/' })
    expect(parse('81/64 /_ 9/8').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '/_',
    })
    expect(parse('/2 /cb').body[0]).toMatchObject({ type: 'Sequence' })
    expect(parse('3/2').body[0]).toMatchObject({ type: 'RatioLiteral' })
  })

  it('supports interordinals and adjacent self-delimiting sequence items', () => {
    expect(parse('P4½ P4h').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'IntervalLiteral', number: '4.5' },
        { type: 'IntervalLiteral', number: '4.5' },
      ],
    })
    expect(parse('P4.5').body[0]).toMatchObject({
      type: 'Sequence',
      items: [{ type: 'IntervalLiteral', number: '4' }, { type: 'Rest' }, { degree: '5' }],
    })
  })
})

describe('enumerated chords', () => {
  it('preserves chords in the syntax tree with chord-tight arithmetic precedence', () => {
    expect(parse('3/2 * 4:5:6').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '*',
      right: {
        type: 'EnumeratedChord',
        enumerands: [{ value: '4' }, { value: '5' }, { value: '6' }],
      },
    })
    expect(parse('4:(4 + 1):6').body[0]).toMatchObject({
      type: 'EnumeratedChord',
      enumerands: [
        { value: '4' },
        { type: 'Group', expression: { operator: '+' } },
        { value: '6' },
      ],
    })
  })

  it('enumerates inclusive integer ranges and inverts before normalization', () => {
    expect(parse('4::7').body[0]).toMatchObject({
      type: 'EnumeratedChord',
      first: { value: '4' },
      rangeEnd: { value: '7' },
    })
    expect(parse('/6::4').body[0]).toMatchObject({
      type: 'EnumeratedChord',
      inverted: true,
      first: { value: '6' },
      rangeEnd: { value: '4' },
    })
  })

  it('preserves exact integers beyond the safe Number range', () => {
    expect(parse('9007199254740993::9007199254740994').body[0]).toMatchObject({
      type: 'EnumeratedChord',
      first: { value: '9007199254740993' },
      rangeEnd: { value: '9007199254740994' },
    })
  })

  it('does not expand ranges while parsing', () => {
    expect(parse('1::1000000000').body[0]).toMatchObject({ type: 'EnumeratedChord' })
  })

  it('preserves an enumerated chord used as a scale', () => {
    expect(parse('{/6::3}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [{ type: 'EnumeratedChord', inverted: true, rangeEnd: { value: '3' } }],
        },
      ],
    })
  })

  it('parses integer scale entries as degrees', () => {
    expect(parse('{3 6 8}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [
            {
              type: 'Sequence',
              items: [
                { type: 'DegreeLiteral', degree: '3' },
                { type: 'DegreeLiteral', degree: '6' },
                { type: 'DegreeLiteral', degree: '8' },
              ],
            },
          ],
        },
      ],
    })
  })

  it('parses an expression-based scale construction', () => {
    expect(parse('{scale <- myScale()}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [{ type: 'CallExpression', callee: 'myScale' }],
        },
      ],
    })
  })

  it('keeps semicolon-separated assignments after an expression-based scale', () => {
    expect(parse('{scale <- cps([1 7 11 13], 2); mode <- 4}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [{ type: 'CallExpression', callee: 'cps' }],
        },
        {
          type: 'ContextAssignment',
          target: { type: 'ContextNameTarget', name: 'mode' },
          value: { type: 'IntegerLiteral', value: '4' },
        },
      ],
    })
  })

  it('keeps semicolon bar rests outside pitch-context blocks', () => {
    expect(parse('C; A = D').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'PitchLiteral', nominal: { value: 'C' } },
        { type: 'BarRest' },
        { type: 'PitchLiteral', nominal: { value: 'A' } },
        { type: 'DetachedContinue' },
        { type: 'PitchLiteral', nominal: { value: 'D' } },
      ],
    })
  })

  it('parses degree mappings with the ordinary sequence and parallel grammar', () => {
    expect(parse('{3/2 5/4, 7/4}').body[0]).toMatchObject({
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [
            {
              type: 'Parallel',
              branches: [{ type: 'Sequence' }, { type: 'RatioLiteral' }],
            },
          ],
        },
      ],
    })
  })

  it('keeps a single bare integer as a degree mapping rather than a preset', () => {
    expect(parse('{2}').body[0]).toMatchObject({
      statements: [
        {
          type: 'ContextDegreeMapping',
          values: [{ type: 'DegreeLiteral', degree: '2' }],
        },
      ],
    })
  })

  it('parses a root integer assignment as a scale degree', () => {
    expect(parse('{root <- 3}').body[0]).toMatchObject({
      statements: [{ target: { name: 'root' }, value: { type: 'DegreeLiteral', degree: '3' } }],
    })
  })

  it('parses an equave-shifted root degree', () => {
    expect(parse("{root <- '0}").body[0]).toMatchObject({
      statements: [
        {
          target: { name: 'root' },
          value: {
            type: 'PitchModifierExpression',
            modifier: { kind: 'equaveUp' },
            operand: { degree: '0' },
          },
        },
      ],
    })
  })

  it('accepts generic expressions in root assignments', () => {
    expect(parse('{root <- C#}').body[0]).toMatchObject({
      statements: [
        {
          type: 'ContextAssignment',
          target: { name: 'root' },
          value: { type: 'PitchLiteral', raw: 'C#' },
        },
      ],
    })
    expect(parse('{root <- C# + M3}').body[0]).toMatchObject({
      statements: [
        {
          type: 'ContextAssignment',
          target: { name: 'root' },
          value: {
            type: 'BinaryExpression',
            operator: '+',
            left: { type: 'PitchLiteral', raw: 'C#' },
            right: { type: 'IntervalLiteral', raw: 'M3' },
          },
        },
      ],
    })
  })

  it.each(['{tuning *<- 102%}', '{tuning*<-102%}', '{TUNING # stretch\n *<- 102%}'])(
    'parses tuning stretches as pitch-context statements in %s',
    (source) => {
      expect(parse(source).body[0]).toMatchObject({
        type: 'PitchContextChange',
        statements: [
          {
            type: 'TuningStretch',
            factor: { type: 'QuantityLiteral', unit: '%' },
          },
        ],
      })
    },
  )

  it('parses root associations in both directions and rejects assignment syntax', () => {
    for (const source of ['{root as D}', '{D as root}', "{root as 'A}", "{'A as root}"]) {
      expect(parse(source).body[0]).toMatchObject({
        type: 'PitchContextChange',
        statements: [
          {
            type: 'ContextAssignment',
            target: { type: 'ContextPitchTarget' },
            value: { type: 'Identifier', name: 'root' },
          },
        ],
      })
    }
    expect(parse("{root as 'A}").body[0]).toMatchObject({
      statements: [
        {
          target: {
            pitch: { nominal: { value: 'A' }, modifiers: [{ kind: 'equaveUp', raw: "'" }] },
          },
        },
      ],
    })
    expect(() => parse('{D <- root}')).toThrow(/Expected/)
  })
})

describe('Diamond-MOS tokens', () => {
  it('requires semicolons around MOS assignments and accepts a key UDP selector', () => {
    expect(() => parse('MOS{5L2s key<-K L<-2\\12}')).toThrow(/semicolon/)
    expect(parse('MOS{5L2s; key<-K 2|4; L<-2\\12}').body[0]).toMatchObject({
      statements: [
        {
          elements: [
            { type: 'MosPatternCounts' },
            { type: 'SignatureDeclaration', kind: 'key', udp: { up: '2', down: '4' } },
            { type: 'MosStepAssignment', target: 'L' },
          ],
        },
      ],
    })
    expect(() => parse('{sig<-C# key<-G}')).toThrow(/Expected/)
    expect(parse('{sig<-C#; key<-G}').body[0]).toMatchObject({ statements: [{}, {}] })
    expect(parse('{key<-D minor}').body[0]).toMatchObject({
      statements: [{ type: 'SignatureDeclaration', kind: 'key', mode: 'minor' }],
    })
    expect(parse('{key<-F LYDIAN}').body[0]).toMatchObject({
      statements: [{ type: 'SignatureDeclaration', kind: 'key', mode: 'lydian' }],
    })
    expect(() => parse('{key<-D melodic}')).toThrow(/Expected/)
  })

  it('parses the MOS sub-language structurally in any element order', () => {
    const elements = (source: string) =>
      (parse(source).body[0] as { statements: { elements: { type: string }[] }[] }).statements[0]!
        .elements

    expect(elements('MOS{5L2s 3:2 2|4}').map((element) => element.type)).toEqual([
      'MosPatternCounts',
      'MosHardness',
      'MosUdp',
    ])
    expect(elements('MOS{2|4 5L2s 3:2}').map((element) => element.type)).toEqual([
      'MosUdp',
      'MosPatternCounts',
      'MosHardness',
    ])
    expect(elements('MOS{4L5s<3>}').map((element) => element.type)).toEqual([
      'MosPatternCounts',
      'MosEquave',
    ])
  })

  it('does not consume ordinary identifiers as multi-letter MOS pitches', () => {
    expect(parse('@test(sqrt(2))').body[0]).toMatchObject({
      type: 'Directive',
      arguments: [{ type: 'CallExpression', callee: 'sqrt' }],
    })
    expect(parse('{root <- 220Hz}').body[0]).toMatchObject({
      type: 'PitchContextChange',
      statements: [{ target: { type: 'ContextNameTarget', name: 'root' } }],
    })
  })

  it('parses extended MOS nominals through ZZ', () => {
    expect(parse('JJ KZ ZZ').body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'PitchLiteral', nominal: { system: 'mos', value: 'JJ' } },
          { type: 'PitchLiteral', nominal: { system: 'mos', value: 'KZ' } },
          { type: 'PitchLiteral', nominal: { system: 'mos', value: 'ZZ' } },
        ],
      },
    ])
  })

  it('parses down-shifted MOS pitches as unary expressions', () => {
    expect(parse('vK vZZ').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'K' } },
        },
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'ZZ' } },
        },
      ],
    })
  })

  it('parses MOS pitches as context-assignment targets and rejects FJS suffixes', () => {
    expect(parse('MOS{5L2s} {K as root}').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'PitchContextChange', statements: [{ type: 'MosDeclaration' }] },
        {
          type: 'PitchContextChange',
          statements: [
            { target: { type: 'ContextPitchTarget', pitch: { nominal: { value: 'K' } } } },
          ],
        },
      ],
    })
    expect(() => parse('MOS{5L2s} J^5')).toThrow(/Expected/)
    expect(() => parse('MOS{5L2s} JJ^5')).toThrow(/Expected/)
    expect(() => parse('MOS{5L2s} KZ^5')).toThrow(/Expected/)
    expect(() => parse('MOS{5L2s} ZZ^5')).toThrow(/Expected/)
  })

  it('keeps musical name restrictions out of directives and explicit sample names', () => {
    expect(parse('@JJv5(JJv5: 3/2)').body[0]).toMatchObject({
      type: 'Directive',
      name: 'jjv5',
      arguments: [{ type: 'NamedArgument', name: 'JJv5', value: { type: 'RatioLiteral' } }],
    })
    expect(parse('JJv5', { drumSamples: ['JJv5'] }).body[0]).toMatchObject({
      type: 'DrumSampleLiteral',
      sample: 'JJv5',
    })
    expect(() => parse('JJv5')).toThrow(/Expected/)
    expect(() => parse('let JJv5 <- 3/2')).toThrow(/Expected/)
  })
})

const score = String.raw`# FJS and prefix modifiers
E^5 Ebv5 P1v5 Cv5 E_
/'C '/C vDb C#

# Context changes
{24edo}
{^ <- 1\24}
{/ <- 5\24}
{map <- <24\24 38\24 56\24 67\24 83\24]}

# Parallel composition; duration checks happen after parsing
C D,
E F G,
A B . ||

# Repeat remains an AST macro
{root <- 220Hz}
{${'`'}A as root}
{41edo}
|:@x10
[${'`'}A, Cv5, E]
[Cv5, E, Gv5]
[${'`'}B, Dv5, Gv5]
[${'`'}Av5, Dv5, F#]
{root <- ${'`'}Av5}
:|`

type SyntaxNode = {
  type: string
  [property: string]: unknown
}

describe('Xenpaper surface grammar', () => {
  it('parses monzo vectors and optional subgroups', () => {
    expect(parse('[-4 4 -1>@').body[0]).toMatchObject({
      type: 'MonzoLiteral',
      components: ['-4', '4', '-1'],
      subgroup: [],
      continuation: true,
    })
    expect(parse('[1 -2 0 -2>@101.2..').body[0]).toMatchObject({
      type: 'MonzoLiteral',
      subgroup: ['101', '2'],
      continuation: true,
    })
    expect(parse('[2, -1>@').body[0]).toMatchObject({
      type: 'MonzoLiteral',
      components: ['2', '-1'],
    })
    expect(parse('[4 -4 1⟩').body[0]).toMatchObject({
      type: 'MonzoLiteral',
      components: ['4', '-4', '1'],
    })
    expect(parse('[1 -2 0 -2⟩@101.2..').body[0]).toMatchObject({
      type: 'MonzoLiteral',
      subgroup: ['101', '2'],
      continuation: true,
    })
  })

  it('accepts optional commas between mapping components', () => {
    const change = parse('{map <- <1222c, 1999c]}').body[0] as SyntaxNode
    const mapping = (change.statements as SyntaxNode[])[0]!.value as SyntaxNode

    expect(mapping).toMatchObject({
      type: 'MappingLiteral',
      values: [
        { type: 'QuantityLiteral', magnitude: '1222', unit: 'c' },
        { type: 'QuantityLiteral', magnitude: '1999', unit: 'c' },
      ],
      closingDelimiter: ']',
    })

    const angledChange = parse('{map <- ⟨1222¢ 1999¢]}').body[0] as SyntaxNode
    const angledMapping = (angledChange.statements as SyntaxNode[])[0]!.value as SyntaxNode
    expect(angledMapping).toMatchObject({
      type: 'MappingLiteral',
      values: [
        { type: 'QuantityLiteral', magnitude: '1222', unit: '¢' },
        { type: 'QuantityLiteral', magnitude: '1999', unit: '¢' },
      ],
    })
  })
  it('parses rests attached to surrounding notes as sequence items', () => {
    const items = (parse('C. .D').body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual(['PitchLiteral', 'Rest', 'Rest', 'PitchLiteral'])
    expect(items.map((item) => item.raw)).toEqual(['C', '.', '.', 'D'])
  })

  it('preserves degrees and rest clusters when rests are attached to numbers', () => {
    const singleRest = (parse('1.C').body[0] as SyntaxNode).items as SyntaxNode[]
    const clusterRest = (parse('1...C').body[0] as SyntaxNode).items as SyntaxNode[]

    expect(singleRest.map((item) => [item.type, item.raw])).toEqual([
      ['DegreeLiteral', '1'],
      ['Rest', '.'],
      ['PitchLiteral', 'C'],
    ])
    expect(clusterRest.map((item) => [item.type, item.raw])).toEqual([
      ['DegreeLiteral', '1'],
      ['Rest', '...'],
      ['PitchLiteral', 'C'],
    ])
  })

  it('starts new notes immediately after attached continues', () => {
    const compact = parse('0.2.3...3=2=0==.').body[0] as SyntaxNode
    const spaced = parse('0 . 2 . 3 ... 3= 2= 0== .').body[0] as SyntaxNode
    const summarize = (sequence: SyntaxNode) =>
      (sequence.items as SyntaxNode[]).map((item) => ({
        type: item.type,
        raw: item.raw,
        degree: item.degree,
        expression: (item.expression as SyntaxNode | undefined)?.degree,
        continues: (item.marks as SyntaxNode[] | undefined)?.length,
      }))

    expect(summarize(compact)).toEqual(summarize(spaced))
  })

  it('compiles and parses the representative score syntax', () => {
    const program = parse(score)

    expect(program.type).toBe('Program')
    expect(program.source).toBe(score)
    expect((program.comments as SyntaxNode[]).map((comment) => comment.value)).toEqual([
      ' FJS and prefix modifiers',
      ' Context changes',
      ' Parallel composition; duration checks happen after parsing',
      ' Repeat remains an AST macro',
    ])
  })

  it('collects comments after choosing the successful syntax alternative', () => {
    const program = parse('vF# G A # one # comment')

    expect(program.comments).toMatchObject([
      { type: 'Comment', raw: '# one # comment', value: ' one # comment' },
    ])
    expect(program.comments[0]!.location.start.offset).toBe(8)
  })

  it('keeps hashes in record keys and strings out of the comment list', () => {
    expect(
      parse('let data <- record { <<#key>>: «#value» } # real comment').comments,
    ).toMatchObject([{ raw: '# real comment' }])
  })

  it.each([
    ['<<>>', ''],
    ['«»', ''],
    [String.raw`<<a\n\>><<»"\u266F>>`, 'a\n>><<»"♯'],
    [String.raw`«a\n\»«>>"\u266F»`, 'a\n»«>>"♯'],
    [String.raw`<<end\>>>`, 'end>'],
  ])('parses %s as a string literal', (source, value) => {
    expect(parse(source).body[0]).toMatchObject({ type: 'StringLiteral', value })
  })

  it.each([
    ['<<', '>>'],
    ['«', '»'],
  ])('preserves literal line endings in %s…%s strings', (opening, closing) => {
    const value = 'first\nsecond\r\nthird\rfourth'
    expect(parse(opening + value + closing).body).toMatchObject([{ type: 'StringLiteral', value }])
    expect(tryParse(opening + 'raw\ttab' + closing).diagnostics).toMatchObject([
      { code: 'XP_SYNTAX' },
    ])
  })

  it('keeps multiline strings within their binding and recognizes following score items', () => {
    const value = 'first\n# text inside the string'
    const program = parse(`let message <- «${value}»\nC # score comment`)
    expect(program.body).toMatchObject([
      {
        type: 'Sequence',
        items: [
          { type: 'VariableDeclaration', value: { type: 'StringLiteral', value } },
          { type: 'PitchLiteral', raw: 'C' },
        ],
      },
    ])
    expect(program.comments).toMatchObject([{ raw: '# score comment' }])
  })

  it.each(['<<missing»', '«missing>>'])('rejects mismatched string delimiters in %s', (source) => {
    expect(() => parse(source)).toThrow(/end of input/)
  })

  it.each(['"C "D', '"C" D'])('reads %s as two double-equave-shifted notes', (source) => {
    expect(parse(source).body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'PitchModifierExpression', modifier: { kind: 'doubleEquaveUp' } },
        { type: 'PitchModifierExpression', modifier: { kind: 'doubleEquaveUp' } },
      ],
    })
  })

  it('collects syntax hashes once for sharp-heavy sources', () => {
    const source = Array.from({ length: 512 }, () => 'C#').join(' ')

    expect(parse(source).comments).toEqual([])
  })

  it.each([
    ['{13edo}C D E', ['PitchContextChange', 'PitchLiteral', 'PitchLiteral', 'PitchLiteral']],
    ['{Pythagorean}C', ['PitchContextChange', 'PitchLiteral']],
    ['{JustIntonation}C', ['PitchContextChange', 'PitchLiteral']],
    ['{JI}C', ['PitchContextChange', 'PitchLiteral']],
    ['{Untempered}C', ['PitchContextChange', 'PitchLiteral']],
    ['[C D]E', ['NormalizeToSlot', 'PitchLiteral']],
    ['(C D)E', ['Group', 'PitchLiteral']],
    ['C[D E]F', ['PitchLiteral', 'NormalizeToSlot', 'PitchLiteral']],
    ['C{13edo}D', ['PitchLiteral', 'PitchContextChange', 'PitchLiteral']],
  ])('does not require whitespace around structural notation in %s', (source, types) => {
    const items = (parse(source).body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual(types)
  })

  it('distinguishes attached FJS inflections and unary pitch operators', () => {
    const program = parse("E^5 Ebv5 P1v5 Cv5 E_ /'C '/C vDb C#")
    const items = (program.body as SyntaxNode[])[0].items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual([
      'PitchLiteral',
      'PitchLiteral',
      'IntervalLiteral',
      'PitchLiteral',
      'PitchLiteral',
      'PitchModifierExpression',
      'PitchModifierExpression',
      'PitchModifierExpression',
      'PitchLiteral',
    ])
    expect(items.slice(0, 5).map((item) => item.raw)).toEqual(['E^5', 'Ebv5', 'P1v5', 'Cv5', 'E_'])
    expect(items.slice(5, 8).map((item) => item.type)).toEqual([
      'PitchModifierExpression',
      'PitchModifierExpression',
      'PitchModifierExpression',
    ])
    expect((items[4].accidentals as SyntaxNode[]).map((accidental) => accidental.value)).toEqual([
      '_',
    ])
    expect(parse('E_5').body[0]).toMatchObject({ type: 'Identifier', name: 'E_5' })
  })

  it('parses ASCII and Unicode naturals on Diamond-MOS pitches', () => {
    const program = parse('MOS{5L2s} J_ K♮')
    const items = ((program.body as SyntaxNode[])[0].items as SyntaxNode[]).slice(1)

    expect(items.map((item) => item.raw)).toEqual(['J_', 'K♮'])
    expect(
      items.map((item) => (item.accidentals as SyntaxNode[]).map((accidental) => accidental.value)),
    ).toEqual([['_'], ['♮']])
  })

  it('keeps parallel branches and repeats as syntax-tree nodes', () => {
    const program = parse('C D,\nE F G,\nA B . ||\n|:@x10 [C, E, G] :|')
    const body = program.body as SyntaxNode[]

    expect(body.map((item) => item.type)).toEqual(['Parallel', 'HardBoundary', 'Repeat'])
    expect((body[0].branches as SyntaxNode[]).map((branch) => branch.type)).toEqual([
      'Sequence',
      'Sequence',
      'Sequence',
    ])
    expect((body[2].count as SyntaxNode).value).toBe('10')
  })

  it('admits equave shifts with negative degrees', () => {
    const expression = parse('"-2').body[0]

    expect(expression.type).toBe('PitchModifierExpression')
    expect(expression.modifier).toMatchObject({ kind: 'doubleEquaveUp', raw: '"' })
    expect((expression.operand as SyntaxNode).type).toBe('DegreeLiteral')
    expect((expression.operand as SyntaxNode).degree).toBe('-2')
  })

  it('admits equave shifts with ratios', () => {
    const expression = parse('"3/2').body[0]

    expect(expression.type).toBe('PitchModifierExpression')
    expect(expression.modifier).toMatchObject({ kind: 'doubleEquaveUp', raw: '"' })
    expect((expression.operand as SyntaxNode).type).toBe('RatioLiteral')
  })

  it('distinguishes attached negated intervals from spaced subtraction', () => {
    const sequence = parse('D -n3').body[0]
    const subtraction = parse('D - n3').body[0]
    const attachedSubtraction = parse('D-n3').body[0]

    expect(sequence).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'PitchLiteral', raw: 'D' },
        { type: 'UnaryExpression', operator: '-', operand: { type: 'IntervalLiteral', raw: 'n3' } },
      ],
    })
    expect(subtraction).toMatchObject({
      type: 'BinaryExpression',
      operator: '-',
      left: { type: 'PitchLiteral', raw: 'D' },
      right: { type: 'IntervalLiteral', raw: 'n3' },
    })
    expect(attachedSubtraction).toMatchObject({
      type: 'BinaryExpression',
      operator: '-',
      left: { type: 'PitchLiteral', raw: 'D' },
      right: { type: 'IntervalLiteral', raw: 'n3' },
    })
  })

  it('parses explicitly marked numeric literals as sequence items before degrees', () => {
    const program = parse(String.raw`3/2 1\12 3.5e 3.5r`)
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual([
      'RatioLiteral',
      'EqualDivisionLiteral',
      'DecimalLiteral',
      'RealLiteral',
    ])
  })

  it('treats an unmarked decimal-looking token as music', () => {
    const items = (parse('1.2').body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => [item.type, item.raw])).toEqual([
      ['DegreeLiteral', '1'],
      ['Rest', '.'],
      ['DegreeLiteral', '2'],
    ])
  })

  it('parses a sequence of degrees followed by binary operation of integers', () => {
    const program = parse('0 1 2 - 3')
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual([
      'DegreeLiteral',
      'DegreeLiteral',
      'BinaryExpression',
    ])
    expect(items[2].operator).toBe('-')
  })

  it('keeps to as a MOS pitch and recognizes @to beside a MOS pitch', () => {
    expect(parse('to@to 1/16').body[0]).toMatchObject({
      type: 'BinaryExpression',
      operator: '@to',
      left: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'to' } },
      right: { type: 'RatioLiteral' },
    })
    expect(parse('@tone').body[0]).toMatchObject({ type: 'Directive', name: 'tone' })
  })

  it('parses a parallel composition of degrees', () => {
    const program = parse('0, 1, 2, -3')
    const branches = (program.body[0] as SyntaxNode).branches as SyntaxNode[]

    expect(branches.map((branch) => branch.type)).toEqual([
      'DegreeLiteral',
      'DegreeLiteral',
      'DegreeLiteral',
      'DegreeLiteral',
    ])
    expect(branches.map((branch) => branch.degree)).toEqual(['0', '1', '2', '-3'])
  })

  it('parses holds', () => {
    const program = parse('0= = | =')
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual([
      'PostfixExpression',
      'DetachedContinue',
      'Barline',
      'DetachedContinue',
    ])
    expect(((items[0].marks as SyntaxNode[])[0] as SyntaxNode).type).toBe('DetachedContinue')
  })

  it('parses a hold within a pitch modifier expression', () => {
    expect(parse("'a=").body[0]).toMatchObject({
      type: 'PitchModifierExpression',
      modifier: { kind: 'equaveUp' },
      operand: {
        type: 'PostfixExpression',
        expression: { type: 'PitchLiteral', nominal: { value: 'a' } },
        marks: [{ type: 'DetachedContinue', raw: '=' }],
      },
    })
  })

  it('parses hold-until-container-end marks', () => {
    expect(parse('(0 5 7)!=')).toMatchObject({
      body: [
        {
          type: 'PostfixExpression',
          expression: { type: 'Group' },
          marks: [
            { type: 'HoldUntilEnd', raw: '!' },
            { type: 'DetachedContinue', raw: '=' },
          ],
        },
      ],
    })
  })

  it('parses double barlines as hard boundaries', () => {
    const items = parse('C || D').body as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual(['PitchLiteral', 'HardBoundary', 'PitchLiteral'])
  })

  it('uses barlines and repeat markers as sequence gaps', () => {
    const items = (parse('C|D| E|:F G:||').body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual([
      'PitchLiteral',
      'Barline',
      'PitchLiteral',
      'Barline',
      'PitchLiteral',
      'Repeat',
      'Barline',
    ])
    expect(((items[5].body as SyntaxNode[])[0] as SyntaxNode).type).toBe('Sequence')
  })

  it('represents pitch syntax as structured modifier expressions', () => {
    const program = parse("^M2 'P4")
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items).toMatchObject([
      {
        type: 'PitchModifierExpression',
        modifier: { kind: 'up' },
        operand: { type: 'IntervalLiteral', quality: 'M' },
      },
      {
        type: 'PitchModifierExpression',
        modifier: { kind: 'equaveUp' },
        operand: { type: 'IntervalLiteral', quality: 'P' },
      },
    ])
  })

  it('preserves identifiers beginning with v', () => {
    expect(parse('@test(value, vfoo)').body[0]).toMatchObject({
      arguments: [
        { type: 'Identifier', name: 'value' },
        { type: 'Identifier', name: 'vfoo' },
      ],
    })
    expect(parse('vC').body[0]).toMatchObject({
      type: 'PitchModifierExpression',
      modifier: { kind: 'down' },
      operand: { type: 'PitchLiteral', raw: 'C' },
    })
  })

  it('parses down before every unambiguous operand start', () => {
    expect(parse('vvC vj v[0, 5, 7] v(0, 7)').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: {
            type: 'PitchModifierExpression',
            modifier: { kind: 'down' },
            operand: { type: 'PitchLiteral', raw: 'C' },
          },
        },
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'PitchLiteral', nominal: { value: 'j' } },
        },
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'NormalizeToSlot', expression: { type: 'Parallel' } },
        },
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'Group', expression: { type: 'Parallel' } },
        },
      ],
    })
  })

  it('uses ṽ to disambiguate octave-shifted MOS nominals', () => {
    expect(parse('v ṽ vv ṽṽ').body[0]).toMatchObject({
      type: 'Sequence',
      items: [
        { type: 'PitchLiteral', nominal: { system: 'mos', value: 'v' }, raw: 'v' },
        { type: 'PitchLiteral', nominal: { system: 'mos', value: 'v' }, raw: 'ṽ' },
        {
          type: 'PitchModifierExpression',
          modifier: { kind: 'down' },
          operand: { type: 'PitchLiteral', nominal: { system: 'mos', value: 'v' } },
        },
        { type: 'PitchLiteral', nominal: { system: 'mos', value: 'vv' }, raw: 'ṽṽ' },
      ],
    })
  })

  it('prioritizes attached musical inflections over spaced division', () => {
    const program = parse(String.raw`{^ <- 1\24; / <- 5\25}
0 ^0 1 v2 2 /0`)
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.slice(1).map((item) => item.type)).toEqual([
      'DegreeLiteral',
      'PitchModifierExpression',
      'DegreeLiteral',
      'PitchModifierExpression',
      'DegreeLiteral',
      'PitchModifierExpression',
    ])
    expect(items.slice(2).filter((item) => item.type === 'PitchModifierExpression')).toMatchObject([
      { modifier: { kind: 'up' }, operand: { type: 'DegreeLiteral', degree: '0' } },
      { modifier: { kind: 'down' }, operand: { type: 'DegreeLiteral', degree: '2' } },
      { modifier: { kind: 'lift' }, operand: { type: 'DegreeLiteral', degree: '0' } },
    ])
  })

  it('sequences a pitch with an attached up modifier instead of treating it as power', () => {
    const expression = parse('C ^D').body[0]
    const items = expression.items as SyntaxNode[]

    expect(expression.type).toBe('Sequence')
    expect(items).toMatchObject([
      { type: 'PitchLiteral' },
      {
        type: 'PitchModifierExpression',
        modifier: { kind: 'up' },
        operand: { type: 'PitchLiteral', raw: 'D' },
      },
    ])
  })

  it('supports multiple augmentation and diminution of pitch offsets', () => {
    const program = parse('AAA4 dd5')
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.type)).toEqual(['IntervalLiteral', 'IntervalLiteral'])
    expect(items.map((item) => item.quality)).toEqual(['AAA', 'dd'])
    expect(items.map((item) => item.number)).toEqual(['4', '5'])
  })

  it('supports semi-augmented and semi-diminished pitch offsets', () => {
    const program = parse('SA4 SAA4 sd5 sdd5')
    const items = (program.body[0] as SyntaxNode).items as SyntaxNode[]

    expect(items.map((item) => item.quality)).toEqual(['SA', 'SAA', 'sd', 'sdd'])
  })
})
