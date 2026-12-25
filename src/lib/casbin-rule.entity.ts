import { type Document, type Filter, ObjectId } from 'mongodb';

/**
 * A stored Casbin rule. The values of the rule are in `v0`, `v1` and so on.
 */
export interface CasbinRule {
  ptype?: string;
  [field: `v${number}`]: string | undefined;
  createdAt?: string;
  updatedAt?: string;
}

/** The value fields every query looks at, whatever the length of the rule. */
const COMMON_FIELDS = 6;

const field = (index: number) => `v${index}` as const;

export const isMissing = (value: unknown): boolean =>
  value === undefined || value === null;

/**
 * Casbin compares text, so values are stored and looked up as text. Plain
 * objects and arrays are refused, because they have no useful text form.
 */
function toText(value: unknown): string {
  const text = String(value);
  if (Array.isArray(value) || text === '[object Object]') {
    throw new TypeError('Casbin rule values must be text');
  }
  return text;
}

/**
 * Every stored value that loads as the given one. Rows can hold numbers,
 * booleans and ObjectIds, and those load as text.
 */
function storedForms(value: unknown): unknown[] {
  if (isMissing(value) || value === '') {
    return [null, ''];
  }
  const text = toText(value);
  const forms: unknown[] = [text];
  if (String(Number(text)) === text) {
    forms.push(Number(text));
  }
  if (text === 'true' || text === 'false') {
    forms.push(text === 'true');
  }
  if (/^[0-9a-f]{24}$/.test(text)) {
    forms.push(new ObjectId(text));
  }
  return forms;
}

/** Drops missing values from the end of a rule. */
function trimMissing(values: readonly unknown[]): unknown[] {
  return values.slice(0, values.findLastIndex((v) => !isMissing(v)) + 1);
}

/** The value fields to store for a rule, without gaps. */
export function toFields(rule: readonly unknown[]): CasbinRule {
  const fields: CasbinRule = {};
  trimMissing(rule).forEach((value, i) => {
    fields[field(i)] = isMissing(value) ? '' : toText(value);
  });
  return fields;
}

/** A new row for a rule. */
export function toRow(ptype: string, rule: readonly unknown[]): CasbinRule {
  const now = new Date().toISOString();
  return {
    createdAt: now,
    updatedAt: now,
    ptype: toText(ptype),
    ...toFields(rule),
  };
}

/**
 * Reads a rule from a row field by field. Going through a line of text would
 * split values with commas and trim or unquote others, and a changed value can
 * no longer be matched when the rule is removed.
 *
 * @param size the number of values in the policy definition of the model.
 */
export function toRule(row: Document, size: number): string[] {
  const values: unknown[] = [];
  for (let i = 0; i < COMMON_FIELDS || field(i) in row; i++) {
    values.push(row[field(i)]);
  }
  const rule = trimMissing(values).map((v) => (isMissing(v) ? '' : String(v)));
  // Some tools fill unused fields with blanks. Drop those past the definition.
  while (rule.length > size && rule.at(-1) === '') {
    rule.pop();
  }
  return rule;
}

/**
 * Matches the stored rows for exactly this rule. Unused fields must be empty,
 * so a short rule never matches a longer one.
 */
export function exactFilter(
  ptype: string,
  rule: readonly unknown[],
): Filter<Document> {
  const filter: Filter<Document> = { ptype: toText(ptype) };
  for (let i = 0; i <= Math.max(COMMON_FIELDS, rule.length); i++) {
    filter[field(i)] = { $in: storedForms(rule[i]) };
  }
  return filter;
}

/** Matches rows by some of their values. A blank value matches anything. */
export function partialFilter(
  ptype: string,
  fieldIndex: number,
  values: readonly unknown[],
): Filter<Document> {
  const filter: Filter<Document> = { ptype: toText(ptype) };
  values.forEach((value, i) => {
    if (value !== '') {
      filter[field(fieldIndex + i)] = { $in: storedForms(value) };
    }
  });
  return filter;
}

/** The update that turns a stored row into another rule. */
export function toUpdate(
  oldRule: readonly unknown[],
  newRule: readonly unknown[],
): Document {
  const fields = toFields(newRule);
  const unused: Document = {};
  for (let i = 0; i < Math.max(COMMON_FIELDS, oldRule.length); i++) {
    if (!(field(i) in fields)) {
      unused[field(i)] = '';
    }
  }
  return {
    $set: { ...fields, updatedAt: new Date().toISOString() },
    ...(Object.keys(unused).length > 0 && { $unset: unused }),
  };
}
