import type { JsonSchemaInternal } from '../json-schema-versions.js';
import type { Report } from '../report.js';
import type { ZSchemaBase } from '../z-schema-base.js';
import type { BuildState, Check } from './fast-shared.js';

import { expectNumber } from './fast-shared.js';
import { shouldSkipValidate } from './shared.js';

// ---------------------------------------------------------------------------
// multipleOf
// ---------------------------------------------------------------------------

// A divisor with at most 20 binary digits after the point is an integer once scaled by this.
const BINARY_FRACTION_SCALE = 2 ** 20;

interface DecimalScale {
  readonly factor: number;
  readonly scaledDivisor: number;
}

const decimalScaleCache = new Map<number, DecimalScale | null>();

function decimalPlaces(text: string): number {
  const exponentIndex = text.indexOf('e');
  const exponent = exponentIndex === -1 ? 0 : Number(text.slice(exponentIndex + 1));
  const mantissa = exponentIndex === -1 ? text : text.slice(0, exponentIndex);
  const dotIndex = mantissa.indexOf('.');
  const fractionDigits = dotIndex === -1 ? 0 : mantissa.length - dotIndex - 1;
  return fractionDigits - exponent;
}

function getDecimalScale(multipleOf: number): DecimalScale | null {
  if (decimalScaleCache.has(multipleOf)) {
    return decimalScaleCache.get(multipleOf) ?? null;
  }

  let scale: DecimalScale | null = null;
  const places = decimalPlaces(multipleOf.toString());
  if (places > 0 && places <= 12) {
    const factor = 10 ** places;
    const scaledDivisor = Math.round(multipleOf * factor);
    if (Number.isSafeInteger(scaledDivisor) && scaledDivisor > 0) {
      scale = { factor, scaledDivisor };
    }
  }

  decimalScaleCache.set(multipleOf, scale);
  return scale;
}

/**
 * Exact decimal-literal decision for ordinary money-style divisors. Scaling both operands by the
 * same power of ten turns the divisor into an integer; floating-point rounding is tolerated only by
 * the few ULPs expected from the multiplication. Returns `undefined` when the value is too large or
 * the divisor has too many decimal places for this fast path.
 */
function isDecimalMultipleOf(json: number, multipleOf: number): boolean | undefined {
  const scale = getDecimalScale(multipleOf);
  if (scale === null) {
    return undefined;
  }

  const scaledValue = json * scale.factor;
  if (!Number.isFinite(scaledValue) || Math.abs(scaledValue) > Number.MAX_SAFE_INTEGER) {
    return undefined;
  }

  const roundedValue = Math.round(scaledValue);
  const representationError = Math.abs(scaledValue - roundedValue);
  const roundingTolerance = Number.EPSILON * Math.max(1, Math.abs(roundedValue)) * 4;
  if (representationError > roundingTolerance) {
    return false;
  }
  if (!Number.isSafeInteger(roundedValue)) {
    return undefined;
  }

  return roundedValue % scale.scaledDivisor === 0;
}

/** Pure decision behind `multipleOf`: whether the number `json` is a multiple of `multipleOf`. */
export function isMultipleOf(json: number, multipleOf: number): boolean {
  if (!(multipleOf > 0) || !Number.isFinite(json)) {
    return false;
  }

  // Beyond the safe integers the quotient can't be trusted: it has no bits left for
  // a fraction (1e20 / 3 is an integer), and it can overflow. The remainder of two
  // doubles is exact at any magnitude, but costs more than the division, so only
  // these values take it.
  if (json > Number.MAX_SAFE_INTEGER || json < -Number.MAX_SAFE_INTEGER) {
    if (json % multipleOf === 0) {
      return true;
    }
    // A non-zero remainder settles it when the double is the divisor that was
    // written: an integer, or a short binary fraction such as 1.5 or 0.25.
    if (Number.isInteger(multipleOf) || Number.isInteger(multipleOf * BINARY_FRACTION_SCALE)) {
      return false;
    }
    // Any other decimal (0.1, 0.01) is only approximated by its double, and at this
    // magnitude that error exceeds the divisor, so neither the remainder nor the
    // quotient can tell. It keeps the outcome of the quotient check below, as before:
    // accepted, unless the quotient overflows.
  }
  const decimalMultiple = isDecimalMultipleOf(json, multipleOf);
  if (decimalMultiple !== undefined) {
    return decimalMultiple;
  }

  const result = json / multipleOf;
  return Number.isFinite(result) && Math.abs(result - Math.round(result)) < 1e-10;
}

export function multipleOfValidator(ctx: ZSchemaBase, report: Report, schema: JsonSchemaInternal, json: unknown) {
  // http://json-schema.org/latest/json-schema-validation.html#rfc.section.5.1.1.2
  if (shouldSkipValidate(ctx.validateOptions, ['MULTIPLE_OF'])) {
    return;
  }
  if (typeof json !== 'number') {
    return;
  }

  const multipleOf = schema.multipleOf!;
  if (!isMultipleOf(json, multipleOf)) {
    report.addError('MULTIPLE_OF', [json, multipleOf], undefined, schema, 'multipleOf');
  }
}

export function compileMultipleOf(_state: BuildState, node: JsonSchemaInternal, checks: Check[]): void {
  const multipleOf = expectNumber(node.multipleOf);
  checks.push((json) => typeof json !== 'number' || isMultipleOf(json, multipleOf));
}

// ---------------------------------------------------------------------------
// maximum
// ---------------------------------------------------------------------------

export function maximumValidator(ctx: ZSchemaBase, report: Report, schema: JsonSchemaInternal, json: unknown) {
  // http://json-schema.org/latest/json-schema-validation.html#rfc.section.5.1.2.2
  if (shouldSkipValidate(ctx.validateOptions, ['MAXIMUM', 'MAXIMUM_EXCLUSIVE'])) {
    return;
  }
  if (typeof json !== 'number') {
    return;
  }
  if (schema.exclusiveMaximum !== true) {
    if (json > schema.maximum!) {
      report.addError('MAXIMUM', [json, schema.maximum!], undefined, schema, 'maximum');
    }
  } else if (json >= schema.maximum!) {
    report.addError('MAXIMUM_EXCLUSIVE', [json, schema.maximum!], undefined, schema, 'maximum');
  }
}

export function compileMaximum(_state: BuildState, node: JsonSchemaInternal, checks: Check[]): void {
  const maximum = expectNumber(node.maximum);
  if (node.exclusiveMaximum === true) {
    checks.push((json) => typeof json !== 'number' || !(json >= maximum));
  } else {
    checks.push((json) => typeof json !== 'number' || !(json > maximum));
  }
}

// ---------------------------------------------------------------------------
// exclusiveMaximum
// ---------------------------------------------------------------------------

export function exclusiveMaximumValidator(ctx: ZSchemaBase, report: Report, schema: JsonSchemaInternal, json: unknown) {
  // In draft-06+, exclusiveMaximum is a standalone number
  if (typeof schema.exclusiveMaximum === 'number') {
    if (shouldSkipValidate(ctx.validateOptions, ['MAXIMUM_EXCLUSIVE'])) {
      return;
    }
    if (typeof json !== 'number') {
      return;
    }
    if (json >= schema.exclusiveMaximum) {
      report.addError('MAXIMUM_EXCLUSIVE', [json, schema.exclusiveMaximum], undefined, schema, 'exclusiveMaximum');
    }
  }
  // In draft-04, exclusiveMaximum is a boolean handled inside the `maximum` validator
}

export function compileExclusiveMaximum(_state: BuildState, node: JsonSchemaInternal, checks: Check[]): void {
  const bound = node.exclusiveMaximum;
  if (typeof bound === 'number') {
    checks.push((json) => typeof json !== 'number' || !(json >= bound));
  }
}

// ---------------------------------------------------------------------------
// minimum
// ---------------------------------------------------------------------------

export function minimumValidator(ctx: ZSchemaBase, report: Report, schema: JsonSchemaInternal, json: unknown) {
  // http://json-schema.org/latest/json-schema-validation.html#rfc.section.5.1.3.2
  if (shouldSkipValidate(ctx.validateOptions, ['MINIMUM', 'MINIMUM_EXCLUSIVE'])) {
    return;
  }
  if (typeof json !== 'number') {
    return;
  }
  if (schema.exclusiveMinimum !== true) {
    if (json < schema.minimum!) {
      report.addError('MINIMUM', [json, schema.minimum!], undefined, schema, 'minimum');
    }
  } else if (json <= schema.minimum!) {
    report.addError('MINIMUM_EXCLUSIVE', [json, schema.minimum!], undefined, schema, 'minimum');
  }
}

export function compileMinimum(_state: BuildState, node: JsonSchemaInternal, checks: Check[]): void {
  const minimum = expectNumber(node.minimum);
  // Negated comparisons, exactly as the interpreter's error conditions, so NaN passes in both.
  if (node.exclusiveMinimum === true) {
    checks.push((json) => typeof json !== 'number' || !(json <= minimum));
  } else {
    checks.push((json) => typeof json !== 'number' || !(json < minimum));
  }
}

// ---------------------------------------------------------------------------
// exclusiveMinimum
// ---------------------------------------------------------------------------

export function exclusiveMinimumValidator(ctx: ZSchemaBase, report: Report, schema: JsonSchemaInternal, json: unknown) {
  // In draft-06+, exclusiveMinimum is a standalone number
  if (typeof schema.exclusiveMinimum === 'number') {
    if (shouldSkipValidate(ctx.validateOptions, ['MINIMUM_EXCLUSIVE'])) {
      return;
    }
    if (typeof json !== 'number') {
      return;
    }
    if (json <= schema.exclusiveMinimum) {
      report.addError('MINIMUM_EXCLUSIVE', [json, schema.exclusiveMinimum], undefined, schema, 'exclusiveMinimum');
    }
  }
  // In draft-04, exclusiveMinimum is a boolean handled inside the `minimum` validator
}

// draft-06+ standalone numeric form; the draft-04 boolean form is handled by minimum/maximum
export function compileExclusiveMinimum(_state: BuildState, node: JsonSchemaInternal, checks: Check[]): void {
  const bound = node.exclusiveMinimum;
  if (typeof bound === 'number') {
    checks.push((json) => typeof json !== 'number' || !(json <= bound));
  }
}
