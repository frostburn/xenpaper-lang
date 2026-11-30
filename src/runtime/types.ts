import type {
  Directive,
  Expression,
  FunctionBody,
  FunctionDeclaration,
  FunctionParameter,
  Node,
  PitchLiteral,
  PostfixExpression,
  Program,
} from '../parser.generated.js'
import type { Diagnostic } from '../diagnostics.js'
import type { Value } from '../value.js'
import type { LocationRange } from 'peggy'
import type { Fraction, FractionValue } from 'xen-dev-utils/fraction'

/** Immutable, extension-owned prevailing state, keyed by extension name. */
export type DirectiveExtensionState = Readonly<Record<string, unknown>>

export interface DirectiveExtensionResult {
  readonly state: unknown
  readonly diagnostics?: readonly Diagnostic[]
}

/** A second-party prevailing directive interpreted outside Xenpaper's core vocabulary. */
export interface DirectiveExtension {
  readonly name: string
  /** State key shared by directive aliases; defaults to the extension name. */
  readonly stateKey?: string
  readonly initialState?: unknown
  /** Pure state transition; return immutable state so earlier snapshots remain stable. */
  readonly apply: (
    directive: Directive,
    context: PitchContext,
    previousState: unknown,
  ) => DirectiveExtensionResult
}

export interface ExpansionStep {
  /** Source identity supplied to parse(), when available. */
  readonly source?: unknown
  readonly repeatOffset: number
  readonly iteration: number
}

export type ExpansionPath = readonly ExpansionStep[]

/** These nodes retain their written operands until the runtime executes them. */
export const deferredRepeatNodes = [
  'IfBlock',
  'TryBlock',
  'ForBlock',
  'WhileBlock',
  'VariableDeclaration',
  'DestructuringDeclaration',
  'BindingAssignment',
  'DestructuringAssignment',
  'FunctionDeclaration',
  'CallExpression',
] as const satisfies readonly Expression['type'][]

type ExpandedChild<T> = T extends Node
  ? ExpandedNode<T>
  : T extends (infer Item)[]
    ? ExpandedChild<Item>[]
    : T

/** A visited syntax node carries the repeat occurrence that produced it. */
export type ExpandedNode<T extends Node = Expression> = {
  readonly expansionPath: ExpansionPath
} & (T extends { type: (typeof deferredRepeatNodes)[number] | 'Repeat' | 'RepeatChain' }
  ? T
  : { [Key in keyof T]: ExpandedChild<T[Key]> })

export interface ExpandedProgram extends Omit<Program, 'body'> {
  readonly body: readonly ExpandedNode[]
  readonly expansionPath: ExpansionPath
}

export interface RepeatExpansionOptions {
  readonly expansionLimit?: number
  /** Retain repeat boundaries as zero-duration barlines for grid diagnostics. */
  readonly preserveBarlines?: boolean
}

export interface ScoreShapeOptions extends RepeatExpansionOptions {
  /** Inherited global grid and enclosing lexical initialization. */
  readonly initialization?: ScoreInitialization
  /** Allow project-level tempo directives. These are invalid in ordinary score sources. */
  readonly allowTempoDirective?: boolean
  readonly tempo?: FractionValue
  readonly pulse?: FractionValue
  readonly dynamic?: DynamicMark
  readonly articulation?: FractionValue
  readonly articulationMarks?: readonly string[]
  readonly pitchContext?: PitchContext
  readonly directiveState?: DirectiveExtensionState
  readonly directiveExtensions?: readonly DirectiveExtension[]
  /** Prevailing signature before the score starts, aligned to absolute beat zero. */
  readonly timeSignature?: {
    readonly numerator: number
    readonly denominator: number
    readonly origin?: Fraction
  }
  /** Absolute meter changes inherited from an enclosing project timeline. */
  readonly timeSignatureChanges?: readonly {
    readonly beat: FractionValue
    readonly numerator: number
    readonly denominator: number
  }[]
  /** Absolute beat of the score's start when resolving measure-aware notation. */
  readonly beatOffset?: Fraction
  /** Lexical declarations inherited from an enclosing source. */
  readonly lexicalEnvironment?: LexicalEnvironment
}

/** Persistent lexical scope. Definitions and assignable variables use separate maps. */
export interface LexicalEnvironment {
  readonly parent?: LexicalEnvironment
  readonly variables: ReadonlyMap<string, EvaluatedLiteral>
  readonly functions: ReadonlyMap<string, FunctionDefinition>
  /** Definition identities currently being invoked, used to diagnose prohibited recursion. */
  readonly calls: ReadonlySet<FunctionDefinition | symbol>
  readonly functionBudget?: { remaining: number }
}

export interface FunctionDefinition {
  readonly declaration: FunctionDeclaration
  readonly parameters: readonly FunctionParameter[]
  readonly body: FunctionBody
  readonly environment: LexicalEnvironment
}

export const EMPTY_LEXICAL_ENVIRONMENT: LexicalEnvironment = {
  variables: new Map(),
  functions: new Map(),
  calls: new Set(),
}

export function extendLexicalEnvironment(
  environment: LexicalEnvironment,
  additions: {
    readonly variables?: ReadonlyMap<string, EvaluatedLiteral>
    readonly functions?: ReadonlyMap<string, FunctionDefinition>
    readonly calls?: LexicalEnvironment['calls']
    readonly functionBudget?: { remaining: number }
  },
): LexicalEnvironment {
  return {
    parent: environment,
    variables: additions.variables ?? new Map(),
    functions: additions.functions ?? new Map(),
    calls: additions.calls ?? environment.calls,
    functionBudget: additions.functionBudget ?? environment.functionBudget,
  }
}

export type ScoreShapeEvaluationResult =
  | {
      readonly shape: ScoreShape
      readonly diagnostics: readonly Diagnostic[]
      readonly pitchContext?: PitchContext
      readonly directiveState?: DirectiveExtensionState
      readonly lexicalEnvironment?: LexicalEnvironment
      /** Complete prevailing visitor context after evaluating the expression. */
      readonly visitorContext?: ScoreVisitorContext
    }
  | { readonly diagnostics: readonly Diagnostic[] }

/** Serializable public projection of the score visitor's prevailing scope. */
export interface ScoreVisitorContext {
  readonly tempo?: Fraction
  readonly timeSignature?: {
    readonly numerator: number
    readonly denominator: number
    readonly origin: Fraction
  }
  readonly pitchContext: PitchContext
  readonly pulse: Fraction
  readonly dynamic: DynamicMark
  readonly articulation: Fraction
  readonly articulationMarks: readonly string[]
  readonly directiveState: DirectiveExtensionState
  readonly lexicalEnvironment?: LexicalEnvironment
}

export interface DirectiveRamp {
  readonly start: Fraction
  readonly duration: Fraction
  readonly curve: string
  readonly stateKey: string
  readonly directiveName: string
  readonly from: unknown
  readonly to: unknown
}

export interface DirectiveRampMarker {
  readonly directiveName: string
  readonly curve: string
  readonly stateKey: string
}

export interface TimedScoreContext {
  readonly start: Fraction
  readonly context: ScoreVisitorContext
}

/** An absolute grid timeline. Its final state prevails until explicitly changed. */
export interface ScoreInitialization {
  readonly context?: ScoreVisitorContext
  readonly changes?: readonly TimedScoreContext[]
  readonly shape?: ScoreShape
  readonly directiveRamps?: readonly DirectiveRamp[]
  readonly timelineShape?: ScoreShape
}

export interface RepeatExpansionResult {
  readonly program?: ExpandedProgram
  readonly diagnostics: readonly Diagnostic[]
}

export interface ScalarValue {
  readonly kind: 'scalar'
  /** Boolean expressions use the existing 0/1 representation. */
  readonly boolean?: true
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

export interface PitchOffsetValue {
  readonly kind: 'pitchOffset'
  readonly value: Value
  /** This offset came from a positive exact rational ratio. */
  readonly justIntonation?: boolean
  /** Root-relative value retained for notation when `value` includes a sounding root displacement. */
  readonly notationValue?: Value
  readonly formula?: PrimeMonzo
  readonly spelling?: IntervalSpelling
  /** Authored numeric scale degree, retained so engraving does not infer an interordinal. */
  readonly scaleDegree?: number
  /** Modifiers on a degree that can be resolved again in a new tuning. */
  readonly degreeModifiers?: readonly string[]
  /** Configuration used by pitch modifiers on a Diamond-MOS interval. */
  readonly mosContext?: MosContext
  readonly origins: readonly SourceOrigin[]
}

export interface AbsolutePitchValue {
  readonly kind: 'absolutePitch'
  readonly rootOffset: Value
  readonly formula: PrimeMonzo
  readonly spelling: PitchSpelling
  readonly origins: readonly SourceOrigin[]
  /** Diamond-MOS ordinal and configuration retained for pitch arithmetic and notation. */
  readonly mos?: {
    readonly rank: number
    readonly context: MosContext
  }
}

/** A pitch specified directly as a positive frequency rather than as an offset from the root. */
export interface FrequencyPitchValue {
  readonly kind: 'frequency'
  /** The authored frequency, retaining its inverse-seconds dimension. */
  readonly frequency: Value
  /** Sounding displacement from the default root, used by playback renderers. */
  readonly value: Value
  /** Root-relative displacement used only to place the pitch in the active notation. */
  readonly notationValue: Value
  readonly origins: readonly SourceOrigin[]
}

/** A first-class collection used by scale-construction helpers. */
export interface ContainerValue {
  readonly kind: 'container'
  /** Preserve authored composition when a collection is played as a score. */
  readonly composition?: 'sequence' | 'parallel'
  readonly normalized?: boolean
  readonly grouped?: boolean
  /** Apply these marks when playing the captured value in the current timing context. */
  readonly postfixMarks?: readonly PostfixExpression['marks'][number][]
  readonly values: readonly EvaluatedLiteral[]
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

/** A scalar operand resolved in its own lexical scope at a score note's tuning. */
export interface ScorePitchOperation {
  readonly operator: Extract<Expression, { type: 'BinaryExpression' }>
  readonly scalar: Expression
  readonly scalarOnLeft: boolean
  readonly environment: LexicalEnvironment
  readonly mapping: PrimeMapping | PitchContext
  readonly initialValue: EvaluatedLiteral
}

/** Score syntax with the lexical bindings of its capture site. */
export interface ScoreFragmentValue {
  readonly kind: 'scoreFragment'
  readonly expression: Expression
  readonly environment: LexicalEnvironment
  readonly targetDuration?: Fraction
  readonly pitchOperations?: readonly ScorePitchOperation[]
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

/** Xenpaper's missing value (`niente`). */
export interface UndefinedValue {
  readonly kind: 'undefined'
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

export interface StringValue {
  readonly kind: 'string'
  readonly text: string
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

export interface RecordValue {
  readonly kind: 'record'
  readonly fields: ReadonlyMap<string, EvaluatedLiteral>
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

/** Bounds resolved against the length of the indexed value on each use. */
export interface SliceValue {
  readonly kind: 'slice'
  readonly start?: number
  readonly end?: number
  readonly step: number
  readonly origins: readonly SourceOrigin[]
}

/** A lexically captured anonymous function. */
export interface LambdaValue {
  readonly kind: 'lambda'
  readonly identity: symbol
  readonly parameters: readonly string[]
  readonly body: Expression
  readonly environment: LexicalEnvironment
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

export interface FunctionValue {
  readonly kind: 'function'
  readonly definition: FunctionDefinition
  readonly value: Value
  readonly origins: readonly SourceOrigin[]
}

export type CallableValue = FunctionValue | LambdaValue

export function isCallableValue(value: EvaluatedLiteral | undefined): value is CallableValue {
  return value?.kind === 'function' || value?.kind === 'lambda'
}

export function callableArity(callable: CallableValue): readonly [number, number] {
  if (callable.kind === 'lambda') return [callable.parameters.length, callable.parameters.length]
  const { parameters } = callable.definition
  return [parameters.filter((parameter) => !parameter.defaultValue).length, parameters.length]
}

export type PrimeMonzo = ReadonlyMap<number, Fraction>

export interface IntervalSpelling {
  readonly quality: string
  readonly number: bigint | Fraction
  readonly raw: string
  /** Direction authored by unary negation; an absent value is ascending. */
  readonly direction?: 'ascending' | 'descending'
  readonly inflections?: readonly FjsSpelling[]
  readonly modifiers?: readonly string[]
}

export interface FjsSpelling {
  readonly direction: 'numerator' | 'denominator'
  readonly prime: bigint
  readonly flavor?: string
}

export interface PitchSpelling {
  readonly nominal: string
  readonly raw: string
  /** The spelling was derived by pitch/interval arithmetic rather than written literally. */
  readonly derived?: boolean
  /** The written decorations came from the active signature rather than this note token. */
  readonly signature?: boolean
  readonly system?: 'latin' | 'greek' | 'mos'
  readonly accidentals?: readonly string[]
  readonly inflections?: readonly FjsSpelling[]
  readonly modifiers?: readonly string[]
}

export interface StaffOperatorInflection {
  readonly kind: 'up' | 'down' | 'lift' | 'drop'
}

export type StaffInflection = FjsSpelling | StaffOperatorInflection

export interface PrimeMapping {
  readonly id: string
  readonly mapPrime: (prime: number) => Value
  /** Equal-division generator, when this mapping is rank-1 equal temperament. */
  readonly equalDivision?: {
    readonly divisions: number
    readonly equave: Value
  }
}

export interface PitchContext {
  readonly mapping: PrimeMapping
  /** Scale degrees. Plain scale declarations initially use the last entry as the equave. */
  readonly degrees: readonly Value[]
  /** Displacement applied when numeric degrees wrap and by each equave modifier. */
  readonly degreeEquave: Value
  /** Sounding displacement of the current root from the default root frequency. */
  readonly rootDisplacement: Value
  /** Absolute frequency used to turn frequency quantities into root-relative notation. */
  readonly rootFrequency: Value
  /** Absolute pitch used as the notation root. */
  readonly rootPitch: AbsolutePitchValue
  readonly up: Value
  readonly lift: Value
  /** Defaults applied to otherwise unaltered written pitch nominals. */
  readonly signature?: ReadonlyMap<string, PitchLiteral>
  /** Active Diamond-MOS notation, installed by a MOS declaration. */
  readonly mos?: MosContext
  /** Whether MOS supplies the default pitch modifiers for pitches outside its notation. */
  readonly useMosModifiers?: boolean
}

export interface MosDegree {
  readonly center: Value
  readonly imperfect: boolean
  readonly mid?: Value
}

export interface MosContext {
  readonly pattern: string
  readonly equave: Value
  readonly period: Value
  readonly large: Value
  readonly small: Value
  /** A single step of the equal temperament hosting this MOS, when one exists. */
  readonly hostStep?: Value
  readonly up?: Value
  readonly lift?: Value
  readonly nominals: ReadonlyMap<string, Value>
  readonly degrees: readonly MosDegree[]
}

export type EvaluatedLiteral =
  | ScalarValue
  | PitchOffsetValue
  | AbsolutePitchValue
  | ContainerValue
  | ScoreFragmentValue
  | UndefinedValue
  | StringValue
  | RecordValue
  | SliceValue
  | CallableValue

/** Renderer-independent description of a note on a treble/bass staff. */
export interface StaffPitch {
  /** Diatonic steps from middle C (C4). */
  readonly staffPosition: number
  /** Normalized written accidentals for the note, in source order. */
  readonly accidentals: readonly string[]
  /** FJS suffixes, such as the `^5` in A^5. */
  readonly inflections?: readonly StaffInflection[]
  /** Greek/interordinal pitches use a triangular head pointing at the other neighbouring line/space. */
  readonly notehead: 'normal' | 'triangle-up' | 'triangle-down' | 'x'
  /** Sounding distance above middle C, retained for positioning refinements by a renderer. */
  readonly cents: number
  /** Diamond-MOS information used to replace the conventional clef and staff guides. */
  readonly diamondMos?: {
    readonly rank: number
    readonly pattern: string
  }
}

/** A change of the notation reference shown at an exact position in the score. */
export type StaffClef =
  | { readonly kind: 'treble' }
  | { readonly kind: 'bass' }
  | { readonly kind: 'diamond-mos'; readonly pattern: string }

type TimingMarker =
  | { readonly marker: 'time-signature'; readonly numerator: number; readonly denominator: number }
  | { readonly marker: 'tempo'; readonly bpm: Fraction }

export type StaffNotationShape = StaffNotationItem & {
  readonly duration: Fraction
  /** Written sources contributing to this engraving. Generated spacing can have no origins. */
  readonly origins?: readonly SourceOrigin[]
}

type StaffNotationItem =
  | {
      readonly kind: 'note'
      readonly pitch: StaffPitch
      readonly displayLabel?: string
      readonly justIntonation?: boolean
      readonly grace?: boolean
      readonly notatedDuration?: Fraction
      readonly articulationMarks?: readonly string[]
      /** Engraved glissando segments owned by this sounding note. */
      readonly glissandi?: readonly {
        readonly start: Fraction
        readonly duration: Fraction
        readonly from: StaffPitch
        readonly to: StaffPitch
      }[]
    }
  | { readonly kind: 'rest'; readonly generated: boolean }
  | {
      readonly kind: 'continue'
      /** False for a glissando target whose time must not lengthen the source notehead. */
      readonly extendsAutomation?: boolean
    }
  | {
      readonly kind: 'barline'
      readonly style: BarlineStyle
      readonly endingNumber?: number
    }
  | ({ readonly kind: 'annotation'; readonly text: string } & (
      | TimingMarker
      | { readonly marker?: undefined }
    ))
  | {
      readonly kind: 'swing'
      readonly straightDurations: readonly Fraction[]
      readonly grooveDurations: readonly Fraction[]
      readonly tuplet?: number
    }
  | { readonly kind: 'dynamic'; readonly mark: DynamicMark }
  | { readonly kind: 'clef'; readonly clef: StaffClef }
  | {
      readonly kind: 'key-signature'
      readonly pitches: readonly StaffPitch[]
    }
  | {
      readonly kind: 'sequence'
      readonly children: readonly StaffNotationShape[]
      readonly normalized?: boolean
      readonly tuplet?: number
    }
  | {
      readonly kind: 'parallel'
      readonly branches: readonly StaffNotationShape[]
    }

export interface SourceOrigin {
  readonly location: LocationRange
  readonly role:
    | 'literal'
    | 'operator'
    | 'duration'
    | 'context'
    | 'directive'
    | 'structural'
    | 'generated'
}

export interface ShapeBase {
  /** Enclosing playback repeats in order from outermost to innermost. */
  readonly expansionPath?: ExpansionPath
  readonly directiveRampStart?: DirectiveRampMarker
  readonly directiveRampEnd?: DirectiveRampMarker
  readonly duration: Fraction
  readonly origins: readonly SourceOrigin[]
  /** Directive state within this shape does not escape to its parent scope. */
  readonly isolatedDirectiveScope?: boolean
  /** Prevailing semantic state established by a zero-duration global-source item. */
  readonly visitorContextChange?: ScoreVisitorContext
}

export interface AttackShape extends ShapeBase {
  readonly kind: 'attack'
  readonly pitch:
    | PitchOffsetValue
    | FrequencyPitchValue
    | (AbsolutePitchValue & { readonly value: Value })
  readonly rootPitch: AbsolutePitchValue
  readonly automation?: PitchAutomation
  /** Grace attacks are engraved small and lead into the following donor note. */
  readonly grace?: boolean
  /** Authored rhythmic value of a grace donor before time was stolen. */
  readonly notatedDuration?: Fraction
  /** Authored pitch expression to show below the staff. */
  readonly displayLabel?: string
  /** Authored pitch expression retained for non-notation renderers such as piano rolls. */
  readonly authoredLabel?: string
  /** An exact ratio sounding without the active prime mapping. */
  readonly justIntonation?: boolean
  /** Sounding duration as a proportion of the occupied rhythmic duration. */
  readonly articulation?: Fraction
  /** Playback release slot of a note sustained through a tie or glissando. */
  readonly release?: NoteRelease
  /** Shorthand marks retained for staff engraving. */
  readonly articulationMarks?: readonly string[]
  /** Extension-owned prevailing state captured at this attack. */
  readonly directiveState: DirectiveExtensionState
  /** Other contexts in which this source attack occurs after repeat expansion. */
  readonly alternateAppearances?: readonly AttackAppearance[]
}

export type DynamicMark = 'ppp' | 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff' | 'fff'

export interface NoteRelease {
  /** Offset from the sounding note's onset to the slot that governs its release. */
  readonly start: Fraction
  readonly duration: Fraction
  readonly articulation: Fraction
}

export interface PitchAutomation {
  readonly curve: string
  readonly from: AttackShape['pitch']
  readonly to: AttackShape['pitch']
  /** Notation context of the source and destination pitches. */
  readonly fromRootPitch?: AbsolutePitchValue
  readonly toRootPitch?: AbsolutePitchValue
  readonly duration: Fraction
  /** Consecutive glides, including this automation's first segment. */
  readonly segments?: readonly PitchAutomationSegment[]
}

export interface PitchAutomationSegment {
  readonly curve: string
  readonly from: AttackShape['pitch']
  readonly to: AttackShape['pitch']
  /** Notation context at each endpoint, which may change during the glide. */
  readonly fromRootPitch?: AbsolutePitchValue
  readonly toRootPitch?: AbsolutePitchValue
  /** Offset from the beginning of the owning attack. */
  readonly start: Fraction
  readonly duration: Fraction
  /** Source articulation before the segment is projected to playback. */
  readonly articulation?: Fraction
}

export interface AttackAppearance {
  readonly pitch: AttackShape['pitch']
  readonly rootPitch: AbsolutePitchValue
}

export interface RestShape extends ShapeBase {
  readonly kind: 'rest'
  readonly generated: boolean
  /** A semicolon whose duration is resolved from the prevailing measure. */
  readonly barRest?: boolean
}

export interface ContinueShape extends ShapeBase {
  readonly kind: 'continue'
  /** Whether this continuation also stretches pitch automation on the active attack. */
  readonly extendsAutomation?: boolean
  /** Playback timing of the glissando targets in attack order. */
  readonly glissandoTargets?: readonly Pick<AttackShape, 'duration' | 'articulation' | 'release'>[]
}

export interface BarlineShape extends ShapeBase {
  readonly kind: 'barline'
  readonly style: BarlineStyle
  readonly endingNumber?: number
}

export interface AnnotationShape extends ShapeBase {
  readonly kind: 'annotation'
  readonly text: string
}

export interface DynamicShape extends ShapeBase {
  readonly kind: 'dynamic'
  readonly mark: DynamicMark
}

export interface ClefShape extends ShapeBase {
  readonly kind: 'clef'
  readonly clef: StaffClef
}

/** Establishes the prevailing measure length used to check structural barlines. */
export interface TimeSignatureShape extends ShapeBase {
  readonly kind: 'time-signature'
  readonly numerator: number
  readonly denominator: number
}

/** Establishes a project playback tempo, expressed in beats per minute. */
export interface TempoShape extends ShapeBase {
  readonly kind: 'tempo'
  readonly bpm: Fraction
}

export interface KeySignatureShape extends ShapeBase {
  readonly kind: 'key-signature'
  readonly pitches: readonly AbsolutePitchValue[]
}

/** A playback timing cycle. The authored template is retained so staff notation can
 * show the swing equivalence without applying it to engraved note positions. */
export interface GrooveShape extends ShapeBase {
  readonly kind: 'groove'
  readonly template?: ScoreShape
  readonly controlCount?: number
}

/** Starts or stops notes which sustain independently of the rhythmic score. */
export interface DroneShape extends ShapeBase {
  readonly kind: 'drone'
  readonly template?: ScoreShape
}

export type BarlineStyle =
  | 'single'
  | 'double'
  | 'repeat-start'
  | 'repeat-end'
  | 'ending-start'
  | 'ending-end'

export interface SequenceShape extends ShapeBase {
  readonly kind: 'sequence'
  readonly children: readonly ScoreShape[]
  /** Continue the notes reaching the end of a rhythmic edit, or all notes with the legacy mode. */
  readonly continuationTarget?: 'all' | 'end'
  /** Whether the sequence was explicitly normalized into a single rhythmic slot. */
  readonly normalized?: boolean
  /** Number of notes explicitly normalized into a non-binary rhythmic slot. */
  readonly tuplet?: number
}

export interface ParallelShape extends ShapeBase {
  readonly kind: 'parallel'
  readonly branches: readonly ScoreShape[]
  /** Whether the parallel was explicitly normalized into a single rhythmic slot. */
  readonly normalized?: boolean
}

export type ScoreShape =
  | AttackShape
  | RestShape
  | ContinueShape
  | BarlineShape
  | AnnotationShape
  | DynamicShape
  | ClefShape
  | TimeSignatureShape
  | TempoShape
  | KeySignatureShape
  | GrooveShape
  | DroneShape
  | SequenceShape
  | ParallelShape

interface BeatTimedEventBase {
  readonly start: Fraction
  readonly origins: readonly SourceOrigin[]
  /** Repeat iterations active at this event's onset. Omitted outside repeats. */
  readonly expansionPath?: ExpansionPath
}

/** A sounding note with exact beat timing. */
export interface BeatTimedNoteEvent extends BeatTimedEventBase {
  readonly kind: 'note'
  readonly duration: Fraction
  readonly pitch: AttackShape['pitch']
  readonly rootPitch?: AbsolutePitchValue
  /** Effective amplitude from either the prevailing dynamic or a one-shot velocity. */
  readonly dynamic: Fraction
  /** Extension-owned prevailing state captured at this note's attack. */
  readonly directiveState: DirectiveExtensionState
  readonly automation?: PitchAutomation
  /** Faithful authored pitch expression, when one exists. */
  readonly label?: string
}

export type BeatTimedMarkerEvent = BeatTimedEventBase & {
  readonly kind: 'marker'
  readonly label: string
} & (
    | TimingMarker
    | { readonly marker: 'barline'; readonly style: BarlineStyle; readonly endingNumber?: number }
    | { readonly marker: 'dynamic'; readonly mark: DynamicMark }
    | { readonly marker: 'annotation' }
  )

export type BeatTimedEvent = BeatTimedNoteEvent | BeatTimedMarkerEvent

export interface BeatTimedScore {
  readonly duration: Fraction
  readonly events: readonly BeatTimedEvent[]
}
