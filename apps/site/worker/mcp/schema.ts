import { FaultOfCaller } from './faults.ts'

// The check of the input of a caller against the schema that the server shows
// (issue 23): one form gives both, so the two never differ. It reads the few
// keywords of JSON Schema that the tools use. It goes as deep as the schema,
// never as deep as the input, and its messages hold no text of the caller.

/** The part of JSON Schema that the tools use. */
export type Schema =
    | {
          readonly type: 'string'
          readonly description?: string
          readonly minLength?: number
          readonly maxLength?: number
          readonly enum?: readonly string[]
          readonly default?: string
      }
    | {
          readonly type: 'integer'
          readonly description?: string
          readonly minimum: number
          readonly maximum: number
          readonly default?: number
      }
    | { readonly type: 'boolean'; readonly description?: string; readonly default?: boolean }
    | {
          readonly type: 'array'
          readonly description?: string
          readonly items: Schema
          readonly minItems: number
          readonly maxItems: number
      }
    | ObjectSchema

/** An object with known fields only. `additionalProperties: true` is for an object that is checked later. */
export interface ObjectSchema {
    readonly type: 'object'
    readonly description?: string
    readonly properties: Readonly<Record<string, Schema>>
    readonly required?: readonly string[]
    readonly additionalProperties: boolean
}

/** The fields of an object of the input, or `undefined` when it is none. */
export function fieldsOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
}

/** Refuses a value that does not have the form of the schema. `place` names the value in the message. */
export function check(schema: Schema, value: unknown, place: string): void {
    const refuse = (what: string): never => {
        throw new FaultOfCaller(`${place} must be ${what}.`)
    }
    switch (schema.type) {
        case 'string': {
            if (typeof value !== 'string') return refuse('a text')
            if (schema.enum !== undefined && !schema.enum.includes(value)) {
                return refuse(`one of: ${schema.enum.join(', ')}`)
            }
            // A text has at most as many code points as UTF-16 units: the units settle most texts.
            const most = schema.maxLength ?? Number.POSITIVE_INFINITY
            if (value.length > most * 2 || Array.from(value).length > most) {
                return refuse(`a text of ${String(most)} characters at most`)
            }
            return value.trim().length < (schema.minLength ?? 0)
                ? refuse('a text that is not empty')
                : undefined
        }
        case 'integer':
            return typeof value === 'number' &&
                Number.isInteger(value) &&
                value >= schema.minimum &&
                value <= schema.maximum
                ? undefined
                : refuse(
                      `a whole number from ${String(schema.minimum)} to ${String(schema.maximum)}`
                  )
        case 'boolean':
            return typeof value === 'boolean' ? undefined : refuse('true or false')
        case 'array': {
            if (
                !Array.isArray(value) ||
                value.length < schema.minItems ||
                value.length > schema.maxItems
            ) {
                return refuse(
                    `a list of ${String(schema.minItems)} to ${String(schema.maxItems)} items`
                )
            }
            value.forEach((item, index) => {
                check(schema.items, item, `${place}[${String(index)}]`)
            })
            return
        }
        case 'object': {
            const fields = fieldsOf(value)
            if (fields === undefined) return refuse('an object')
            const known = Object.keys(schema.properties)
            if (
                !schema.additionalProperties &&
                Object.keys(fields).some((key) => !known.includes(key))
            ) {
                return refuse(
                    known.length === 0
                        ? 'an object with no field'
                        : `an object with these fields only: ${known.join(', ')}`
                )
            }
            for (const [key, field] of Object.entries(schema.properties)) {
                if (Object.hasOwn(fields, key)) {
                    check(field, fields[key], `${place}.${key}`)
                } else if (schema.required?.includes(key) === true) {
                    throw new FaultOfCaller(`${place}.${key} is missing.`)
                }
            }
        }
    }
}
