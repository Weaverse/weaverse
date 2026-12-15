# Component schema preview image

Issue: [#504](https://github.com/Weaverse/weaverse/issues/504)

Parent: [Weaverse/builder#2682](https://github.com/Weaverse/builder/issues/2682)

## Outcome

Theme authors can declare a static preview image on a component schema, and
Builder Studio can read that metadata from the schema registered by a
storefront preview runtime.

## Scope & contract

- Add an optional `previewImage?: string` field to the shared component schema
  contract in `@weaverse/schema`.
- Expose the field through the component schema types used by the React Router
  and Next.js adapters in `@weaverse/hydrogen`.
- Preserve the field through schema validation, parsing, migration, registry
  normalization, and the schema object made available to the Studio bridge.
- Keep schemas that omit the field backward compatible.
- Do not add storefront rendering behavior or Studio UI behavior.

## Acceptance

- `createSchema` accepts a string `previewImage` without a TypeScript error.
- Runtime schema parsing retains `previewImage` unchanged.
- Hydrogen and Next.js component registrations retain the field for Studio.
- Existing component schemas behave unchanged when the field is omitted.

## Approach

- Extend the source-of-truth `SchemaType` interface and its Zod validator.
- Keep adapter types derived from `SchemaType` instead of duplicating the
  field in framework-specific contracts.
- Add focused type and runtime regression coverage for parsing and adapter
  registration.
- Update generated public API reports for the intentional contract addition.

## Verification

- Run the focused schema and adapter tests.
- Run package typechecks and public API checks.
- Inspect the generated API report diff to confirm that only the optional
  schema field and corresponding validator shape changed.
